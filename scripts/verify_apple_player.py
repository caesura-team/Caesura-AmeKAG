#!/usr/bin/env python3
"""Check a built Apple player before installing it or synchronizing test fixtures."""
from pathlib import Path
import argparse
import plistlib
import sys


RESOURCE_MANIFEST = Path(__file__).resolve().parents[1] / "cmake/PlayerResources.txt"


def verify(app: Path, ios: bool) -> None:
    root = app if ios else app / "Contents"
    base = root if ios else root / "Resources"
    resources = base / "CaesuraContent"
    with (root / "Info.plist").open("rb") as stream:
        info = plistlib.load(stream)
    if not isinstance(info, dict):
        raise ValueError("Malformed player Info.plist")
    missing = []
    for key in ("CFBundleExecutable", "CFBundleIdentifier", "CFBundleShortVersionString", "CFBundleVersion"):
        if not isinstance(info.get(key), str) or not info[key].strip():
            missing.append(key)
    executable = info.get("CFBundleExecutable")
    executable_dir = root if ios else root / "MacOS"
    if (not isinstance(executable, str) or not executable or Path(executable).name != executable
            or not (executable_dir / executable).is_file()
            or (executable_dir / executable).is_symlink()
            or not (executable_dir / executable).resolve().is_relative_to(app.resolve())):
        missing.append("player executable")
    if ios:
        families = info.get("UIDeviceFamily")
        if (not isinstance(families, list) or not all(type(item) is int for item in families)
                or sorted(families) != [1, 2]):
            missing.append("iPhone and iPad device families")
        if info.get("UIApplicationSupportsIndirectInputEvents") is not True:
            missing.append("indirect input")
        orientations = info.get("UISupportedInterfaceOrientations", [])
        if not isinstance(orientations, list):
            raise ValueError("Invalid iOS orientations")
        for side in ("Left", "Right"):
            if "UIInterfaceOrientationLandscape" + side not in orientations:
                missing.append("landscape " + side)
        if "UILaunchScreen" not in info and not info.get("UILaunchStoryboardName"):
            missing.append("launch screen")
    if app.is_symlink() or root.is_symlink() or base.is_symlink() or resources.is_symlink():
        raise ValueError("Redirected player resource root")
    if any((base / name).exists() for name in ("assets", "demo", "scripts", "tests")):
        raise ValueError("Unexpected test fixture tree outside CaesuraContent")
    expected_resources = set(RESOURCE_MANIFEST.read_text(encoding="utf-8").splitlines())
    actual_resources = set()
    for path in app.rglob("*"):
        signed_profile = ios and path == app / "embedded.mobileprovision" and path.is_file()
        sensitive = path.suffix.lower() in {".p12", ".pfx", ".mobileprovision", ".provisionprofile", ".pem", ".key"}
        if path.is_symlink() or (sensitive and not signed_profile):
            raise ValueError(f"Unsafe player resource: {path.name}")
        if path.is_file() and path.is_relative_to(resources):
            actual_resources.add(path.relative_to(resources).as_posix())
    unexpected = actual_resources - expected_resources
    if unexpected:
        raise ValueError("Unlisted player resources: " + ", ".join(sorted(unexpected)))
    missing.extend(sorted(expected_resources - actual_resources))
    for name in ("LICENSE", "scripts/config.lua", "scripts/kag/init.lua", "scripts/kag_runner.lua", "scripts/layers.lua",
                 "demo/entry.lua", "demo/galgame_demo.Ksn", "assets/fonts/NotoSansCJKsc-Regular.otf",
                 "assets/bg/classroom.png", "assets/bg/hana.png", "assets/bgm/daily.wav",
                 "assets/fg/girl_uniform.png", "assets/se/click.wav", "assets/voice/line01.wav"):
        path = resources / name
        if not path.is_file() or path.stat().st_size == 0 or not path.resolve().is_relative_to(app.resolve()):
            missing.append(name)
    if missing:
        raise ValueError("Incomplete player bundle: " + ", ".join(dict.fromkeys(missing)))
    if any((directory / name).exists() for directory in (base, resources)
           for name in ("projects", "libSDL3.a")):
        raise ValueError("The player must not contain author projects or the SDL static archive")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", type=Path)
    parser.add_argument("--platform", choices=("ios", "macos"), required=True)
    args = parser.parse_args()
    try:
        verify(args.app, args.platform == "ios")
    except (OSError, ValueError, plistlib.InvalidFileException) as error:
        print(error, file=sys.stderr)
        return 1
    print(f"Verified {args.platform} player metadata and runtime files in {args.app}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
