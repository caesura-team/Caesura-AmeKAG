"""Build and verify the Finder application around an already finalized Mac install.

The .tar.gz remains a command-line development kit. The DMG has a single app.
The original @loader_path and @rpath load commands remain valid in both layouts.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile

from macho_dependencies import inspect_package_closure
from macos_finder_layout import TEMPLATE
from package_verification import inspect_inventory, _plain_root, _sha256_file
from verify_native_package import _configuration

APP = "Caesura.app"
ENGINE = "CaesuraAmeKAG"
CONTENT = "Contents/Resources/CaesuraContent"
BUNDLE_ID = "com.caesura.amekag"
LUA = "external/lua/lua"
REQUIRED = ("scripts/config.lua", "scripts/kag/init.lua", "demo/entry.lua", "demo/galgame_demo.Ksn",
            "assets/fonts/NotoSansCJKsc-Regular.otf", "assets/icon-512.png",
            "web-editor/dist/index.html", "tools/project_templates/manifest.json")
# These are the installation roots, not names discovered from the host.
RESOURCES = {"scripts", "assets", "demo", "projects", "shaders", "tools", "web-editor", "android", "docs",
             "editor", "README.md", "CHANGELOG.md", "LICENSE", "licenses",
             "FrameworkMetallibs", "FrameworkShaders"}
# Dependency development files installed by third-party CMake projects.
SDK_ONLY = {"include", "lib", "share"}


def _need(ok, message):
    if not ok:
        raise ValueError(message)


def _libraries(metadata):
    _need(metadata["schema"] == "caesura.package-build.v1" and metadata["platform"] == "macos"
          and metadata["engine_relative_path"] == ENGINE and metadata["lua_relative_path"] == LUA,
          "Expected desktop Mac build metadata")
    _need(re.fullmatch(r"[0-9]+(?:\.[0-9]+){2,3}", metadata["version"]), "Unexpected version")
    _, names = _configuration("macos", metadata["required_configuration"])
    _need(all(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._+-]*\.dylib", name) for name in names),
          "Expected top-level Mac dylib names")
    return names


def _regular(path):
    _need(not path.is_symlink() and path.is_file() and path.stat().st_size > 0
          and path.stat().st_nlink == 1, f"Missing or unsafe {path}")


def _check_docs(root):
    # CMake installs a single guide. Do not admit the rest of a checkout's docs tree.
    guide = "docs/guides/engine-mcp.md"
    items = {p.relative_to(root).as_posix() for p in (root / "docs").rglob("*")}
    _need(items == {"docs/guides", guide}, "Unexpected or incomplete docs payload")
    _regular(root / guide)


def _check_android_sources(root):
    # Older CLI kits lack this tree. A kit that includes it must preserve
    # exactly the SDL Java inputs used by the mobile project exporter.
    android = root / "android"
    if not android.exists():
        return
    from studio_mobile_project import SDL_JAVA
    package = android / "app/src/main/java/org/libsdl/app"
    expected = {package / name for name in SDL_JAVA}
    _need({p for p in android.rglob("*") if p.is_file()} == expected,
          "Unexpected or incomplete Android export sources")
    for source in expected:
        _regular(source)


def _plist(version):
    return {"CFBundleName": "Caesura", "CFBundleDisplayName": "Caesura",
            "CFBundleIdentifier": BUNDLE_ID, "CFBundleExecutable": ENGINE,
            "CFBundlePackageType": "APPL", "CFBundleInfoDictionaryVersion": "6.0",
            "CFBundleShortVersionString": version, "CFBundleVersion": version,
            "CFBundleIconFile": "Caesura.icns", "NSHighResolutionCapable": True}


def _icon(source, output):
    with tempfile.TemporaryDirectory(prefix="caesura-icon-") as temp:
        icons = Path(temp) / "Caesura.iconset"
        icons.mkdir()
        for points in (16, 32, 128, 256, 512):
            for scale in (1, 2):
                size = str(points * scale)
                label = f"icon_{points}x{points}" + ("@2x" if scale == 2 else "") + ".png"
                subprocess.run(["/usr/bin/sips", "-z", size, size, source, "--out", icons / label],
                               check=True, timeout=30, stdout=subprocess.DEVNULL)
        subprocess.run(["/usr/bin/iconutil", "-c", "icns", "-o", output, icons], check=True, timeout=30)


def _sign(app, names):
    # Sign inside out. This local signature seals the bundle but carries
    # neither a Developer ID nor a notarization ticket.
    for path in [*(app / "Contents/Frameworks" / name for name in names),
                 app / "Contents/Helpers/lua", app]:
        subprocess.run(["/usr/bin/codesign", "--force", "--sign", "-", "--timestamp=none", path],
                       check=True, timeout=60)
    subprocess.run(["/usr/bin/codesign", "--verify", "--strict", "--deep", app], check=True, timeout=60)


def assemble(stage: Path, metadata: dict):
    """Only replace the generator's private DragNDrop stage, never a local installation."""
    names = _libraries(metadata)
    _need(stage.is_absolute() and stage.parent.name == "DragNDrop" and stage.name == metadata["archive_basename"]
          and _plain_root(stage, directory=True) == stage, "Unexpected DragNDrop stage")
    initial = inspect_inventory(stage)
    _need(not any(e["type"] == "symlink" for e in initial["entries"]), "Unexpected link in CPack install")
    unexpected = {p.name for p in stage.iterdir()} - RESOURCES - SDK_ONLY - {ENGINE, "external", *names}
    _need(not unexpected, f"Unexpected install items: {sorted(unexpected)}")
    _check_docs(stage)
    _check_android_sources(stage)
    for relative in (ENGINE, LUA, *names, *REQUIRED):
        _regular(stage / relative)
    _need({p.relative_to(stage).as_posix() for p in (stage / "external").rglob("*") if p.is_file()} == {LUA},
          "Unexpected external tools")
    with tempfile.TemporaryDirectory(prefix="caesura-app-", dir=stage.parent) as temp:
        app = Path(temp) / APP
        contents = app / "Contents"
        resources = app / CONTENT
        for path in (resources, contents / "MacOS", contents / "Frameworks", contents / "Helpers"):
            path.mkdir(parents=True)
        for item in stage.iterdir():
            if item.name in RESOURCES:
                if item.is_dir():
                    shutil.copytree(item, resources / item.name, symlinks=True, copy_function=shutil.copy)
                else:
                    shutil.copy(item, resources / item.name)
        shutil.copy(stage / ENGINE, contents / "MacOS" / ENGINE)
        shutil.copy(stage / LUA, contents / "Helpers/lua")
        for name in names:
            shutil.copy(stage / name, contents / "Frameworks" / name)
            # The installed CLI resolves its dependencies beside itself. Keep
            # a single physical library in Frameworks and only in-bundle links.
            (contents / "MacOS" / name).symlink_to("../Frameworks/" + name)
        (contents / "Info.plist").write_bytes(plistlib.dumps(_plist(metadata["version"])))
        _icon(resources / "assets/icon-512.png", contents / "Resources/Caesura.icns")
        _sign(app, names)
        _need(inspect_inventory(stage) == initial, "CPack stage changed while assembling the app")
        original = Path(temp) / "original"
        stage.rename(original)
        try:
            stage.mkdir()
            app.rename(stage / APP)
        except BaseException:
            if stage.is_dir() and not any(stage.iterdir()):
                stage.rmdir()
            if not os.path.lexists(stage):
                original.rename(stage)
            raise


def check_volume(app: Path):
    """The system drag destination is never traversed or copied into the test package."""
    volume = app.parent
    shortcut = volume / "Applications"
    _need(app.name == APP and app.is_dir() and not app.is_symlink(), "Missing Caesura.app")
    _need(shortcut.is_symlink() and os.readlink(shortcut) == "/Applications",
          "Expected the Applications drag target")
    extras = {p.name for p in volume.iterdir()} - {APP, "Applications", ".DS_Store"}
    _need(not extras, f"Unexpected volume items: {sorted(extras)}")
    _need(_sha256_file(volume / ".DS_Store") == _sha256_file(TEMPLATE), "Finder layout mismatch")


def _check_app(app, metadata):
    names = _libraries(metadata)
    contents = app / "Contents"
    resources = app / CONTENT
    inventory = inspect_inventory(app)
    links = {e["path"]: e["target"] for e in inventory["entries"] if e["type"] == "symlink"}
    expected = {f"Contents/MacOS/{n}": "../Frameworks/" + n for n in names}
    _need(links == expected, "Unexpected app symlink or missing Frameworks alias")
    for path, allowed in ((app, {"Contents"}),
                          (contents, {"Info.plist", "MacOS", "Resources", "Frameworks", "Helpers", "_CodeSignature"}),
                          (contents / "MacOS", {ENGINE, *names}), (contents / "Frameworks", set(names)),
                          (contents / "Helpers", {"lua"}), (contents / "Resources", {"CaesuraContent", "Caesura.icns"})):
        _need({p.name for p in path.iterdir()} == allowed, f"Unexpected app layout in {path.name}")
    _need({p.name for p in resources.iterdir()} <= RESOURCES, "Unexpected resource or toolkit shadow")
    _check_docs(resources)
    _check_android_sources(resources)
    for path in (contents / "Info.plist", contents / "Resources/Caesura.icns",
                 contents / "_CodeSignature/CodeResources", contents / "MacOS" / ENGINE,
                 contents / "Helpers/lua", *(contents / "Frameworks" / name for name in names),
                 *(resources / name for name in REQUIRED)):
        _regular(path)
    info = plistlib.loads((contents / "Info.plist").read_bytes())
    _need(info == _plist(metadata["version"]), "Invalid app identity or version")
    _need((contents / "Resources/Caesura.icns").read_bytes()[:4] == b"icns", "Invalid app icon")
    return inventory


def inspect_dmg(report, image, app, environment, timeout, *, metadata):
    """Validate the actual mounted image before the owned-device detach."""
    from verify_studio_macos_distribution import _apple_command
    check_volume(app)
    inventory = _check_app(app, metadata)
    run = _apple_command(report, environment, timeout)
    run("app-signature", "/usr/bin/codesign", "--verify", "--strict", "--deep", str(app))
    main = app / "Contents/MacOS" / ENGINE
    libraries = [app / "Contents/Frameworks" / n for n in _libraries(metadata)]
    closure = inspect_package_closure(app, [main, app / "Contents/Helpers/lua"], libraries)
    _need(inspect_inventory(app) == inventory, "Mounted application changed during validation")
    report["finder_app"] = dict(status="BUNDLE_VERIFIED", version=metadata["version"],
                                bundle_id=BUNDLE_ID, signature="AD_HOC_VERIFIED", notarization="NOT_RUN",
                                applications_link="/Applications", layout_sha256=_sha256_file(TEMPLATE),
                                app_inventory_sha256=inventory["sha256"], engine_sha256=_sha256_file(main),
                                macho_closure=closure["status"])


def project_toolkit(app: Path, destination: Path, metadata: dict):
    """Exercise the existing SDK gates on the same binaries, without patching them."""
    inventory = _check_app(app, metadata)
    shutil.copytree(app / CONTENT, destination, symlinks=True)
    (destination / LUA).parent.mkdir(parents=True)
    mapping = {ENGINE: "Contents/MacOS/" + ENGINE, LUA: "Contents/Helpers/lua",
               **{n: "Contents/Frameworks/" + n for n in _libraries(metadata)}}
    for dest, src in mapping.items():
        shutil.copy(app / src, destination / dest)
    expected = {p["path"][len(CONTENT)+1:]: p["sha256"] for p in inventory["entries"]
                if p["type"] == "file" and p["path"].startswith(CONTENT + "/")}
    expected.update({dest: _sha256_file(app / src) for dest, src in mapping.items()})
    actual = inspect_inventory(destination)
    _need(expected == {p["path"]:p["sha256"] for p in actual["entries"] if p["type"] == "file"}
          and inventory == inspect_inventory(app), "Tool or resource bytes changed while preparing toolkit")
    return actual["sha256"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stage", required=True, type=Path)
    parser.add_argument("--requirements", required=True, type=Path)
    options = parser.parse_args()
    if sys.platform != "darwin":
        parser.error("Real Apple host tools are required")
    assemble(options.stage, json.loads(options.requirements.read_text(encoding="utf8")))
