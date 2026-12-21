#!/usr/bin/env python3
"""Stage an explicitly supplied, pinned VSCodium distribution for Advanced Studio."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile

if __name__ == "__main__" and sys.flags.isolated:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from package_verification import inspect_inventory, prepare_package


ROOT = Path(__file__).resolve().parents[1]
VERSION = "1.143.17232"
ARCHIVE_SHA256 = {
    "windows-x64": "a1090868af8ac0ac04c22d79fdd02246fa115a78daf38a741d8db06df1753c1d",
    "linux-x64": "ca1895aa040bd91a09c709d79eac7862d8c1aa0237fdc25b503deeb8bcd87efd",
    "macos-arm64": "ade8f5e0ebf47e5ea9e2478844f150c68e43def192b6f8be05d0329d25ec0917",
}
LAYOUTS = {
    "windows-x64": ("VSCodium.exe", "resources/app"),
    "linux-x64": ("codium", "resources/app"),
    "macos-arm64": ("VSCodium.app/Contents/MacOS/VSCodium", "VSCodium.app/Contents/Resources/app"),
}
RUNTIME_HELPERS = ("game-tasks.cjs", "workspace.cjs", "export-jobs.cjs")
MANIFEST = "CAESURA-WORKBENCH.json"


def payload_sha256(root):
    inventory = inspect_inventory(root)
    records = [entry for entry in inventory["entries"] if entry["path"] != MANIFEST]
    identity = {"schema": inventory["schema"], "entries": records}
    encoded = json.dumps(identity, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def file_sha256(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def verify_workbench(root, target_name, *, expected=None):
    """Check the packaged host and installed extension using the recorded byte identities."""
    from package_studio import TARGETS, require_executable

    root = Path(root)
    record = json.loads((root / MANIFEST).read_text(encoding="utf-8"))
    if expected is not None and record != expected:
        raise ValueError("Packaged Advanced Studio manifest differs from its staged input.")
    executable, app_root = LAYOUTS[target_name]
    extension = str(Path(app_root) / "extensions/caesura-studio-workbench").replace("\\", "/")
    if (record.get("schema") != 1 or record.get("release") != VERSION
            or record.get("target") != target_name or record.get("archiveSha256") != ARCHIVE_SHA256[target_name]
            or record.get("executable") != executable or record.get("extension") != extension):
        raise ValueError("Invalid Advanced Studio distribution identity.")
    target = next(value for value in TARGETS.values() if value.name == target_name)
    require_executable(root / executable, target)
    if file_sha256(root / executable) != record.get("executableSha256"):
        raise ValueError("Packaged Advanced Studio executable changed.")
    for name in ("LICENSE.txt", "ThirdPartyNotices.txt"):
        path = root / app_root / name
        if not path.is_file() or not path.stat().st_size:
            raise ValueError(f"Missing VSCodium notice {name}.")
    if inspect_inventory(root / extension)["sha256"] != record.get("extensionSha256"):
        raise ValueError("Packaged Advanced Studio extension changed.")
    if payload_sha256(root) != record.get("payloadSha256"):
        raise ValueError("Packaged Advanced Studio distribution changed.")
    return record


def stage_workbench(archive, destination, target_name, *, repo=ROOT):
    """Verify before extraction, then publish a new complete workbench directory."""
    from package_studio import copy_distribution, stage_professional, TARGETS, require_executable

    archive, destination, repo = Path(archive), Path(destination), Path(repo)
    if target_name not in LAYOUTS:
        raise ValueError(f"Unsupported Advanced Studio target {target_name}.")
    if os.path.lexists(destination):
        raise FileExistsError(f"Advanced Studio output already exists: {destination}")
    if file_sha256(archive) != ARCHIVE_SHA256[target_name]:
        raise ValueError(f"VSCodium {VERSION} {target_name} archive SHA-256 mismatch.")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".caesura-workbench-", dir=destination.parent) as temporary:
        scratch = Path(temporary)
        prepared = prepare_package(archive, scratch / "archive", expected_sha256=ARCHIVE_SHA256[target_name])
        root = Path(prepared["package_path"])
        executable, app_root = LAYOUTS[target_name]
        target = next(value for value in TARGETS.values() if value.name == target_name)
        require_executable(root / executable, target)
        product = json.loads((root / app_root / "product.json").read_text(encoding="utf-8"))
        if product.get("applicationName") != "codium" or product.get("version") != VERSION:
            raise ValueError("The pinned Advanced Studio distribution is not VSCodium.")
        extension = root / app_root / "extensions/caesura-studio-workbench"
        if os.path.lexists(extension):
            raise ValueError("VSCodium archive already contains a Caesura workbench extension.")
        copy_distribution(repo / "editor/workbench-extension", extension)
        stage_professional(repo / "editor", extension / "professional")
        for test_file in extension.glob("*.node-tests.cjs"):
            test_file.unlink()
        package = json.loads((extension / "package.json").read_text(encoding="utf-8"))
        if package.get("name") != "studio-workbench" or package.get("publisher") != "caesura":
            raise ValueError("Unexpected Caesura workbench extension package.")
        main = package.get("main")
        if main not in ("extension.cjs", "./extension.cjs") or not (extension / main).is_file():
            raise ValueError("The Caesura workbench extension entry is missing.")
        runtime = extension / "runtime"
        runtime.mkdir()
        for name in RUNTIME_HELPERS:
            shutil.copy2(repo / "editor/electron" / name, runtime / name)
        record = {
            "schema": 1, "distribution": "VSCodium", "release": VERSION,
            "target": target_name, "archiveSha256": ARCHIVE_SHA256[target_name],
            "executable": executable, "executableSha256": file_sha256(root / executable),
            "extension": extension.relative_to(root).as_posix(),
            "extensionSha256": inspect_inventory(extension)["sha256"],
            "payloadSha256": payload_sha256(root),
            "signatureVerification": "NOT_PERFORMED",
        }
        (root / MANIFEST).write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
        verify_workbench(root, target_name, expected=record)
        root.rename(destination)
    return record


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--target", choices=tuple(LAYOUTS), required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    record = stage_workbench(args.archive, args.out, args.target)
    print(json.dumps(record, indent=2))


if __name__ == "__main__":
    main()
