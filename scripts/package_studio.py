#!/usr/bin/env python3
"""Package Studio on its target host with the native engine and offline author tools."""

import argparse
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import platform
import re
import shutil
import struct
import subprocess
import sys
import tempfile


ROOT = Path(__file__).resolve().parents[1]
if __name__ == "__main__" and sys.flags.isolated:
    sys.path.insert(0, str(ROOT / "scripts"))

TOOLCHAIN_SCHEMA = 1
STUDIO_PROTOCOL = 1
TOOLCHAIN_FILE = "STUDIO-TOOLCHAIN.json"
SCRIPT_TYPES = (".py", ".lua", ".Ksn", ".ks", ".js", ".mjs", ".cjs", ".json", ".txt", ".java")
TEMPLATE_TYPES = (".json", ".lua", ".Ksn", ".ks", ".png")


@dataclass(frozen=True)
class Target:
    name: str
    builder: str
    arch: str
    engine: str
    python: str
    node: str
    lua: str
    sdl_pattern: str
    resources: tuple[str, ...]
    artifact: str


TARGETS = {
    ("win32", "x86_64"): Target(
        "windows-x64", "--win", "--x64", "CaesuraAmeKAG.exe", "python.exe", "node.exe",
        "external/lua/lua.exe", "SDL3.dll", ("win-unpacked/resources",), "Windows-x64.exe",
    ),
    ("linux", "x86_64"): Target(
        "linux-x64", "--linux", "--x64", "CaesuraAmeKAG", "bin/python3", "bin/node",
        "external/lua/lua", "libSDL3.so.*", ("linux-unpacked/resources",), "Linux-x86_64.AppImage",
    ),
    ("darwin", "arm64"): Target(
        "macos-arm64", "--mac", "--arm64", "CaesuraAmeKAG", "bin/python3", "bin/node",
        "external/lua/lua", "libSDL3*.dylib",
        ("mac-arm64/Caesura Studio.app/Contents/Resources", "mac/Caesura Studio.app/Contents/Resources"),
        "macOS-arm64.dmg",
    ),
}


def host_target(system, machine):
    normalized = {"amd64": "x86_64", "aarch64": "arm64"}.get(machine.lower(), machine.lower())
    try:
        return TARGETS[system, normalized]
    except KeyError as error:
        raise ValueError(f"Unsupported Studio host {system}/{machine}.") from error


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _mach_arm64(stream, header):
    magic = header[:4]
    if magic in (b"\xcf\xfa\xed\xfe", b"\xfe\xed\xfa\xcf"):
        order = "<" if magic[0] == 0xCF else ">"
        return struct.unpack_from(order + "I", header, 4)[0] == 0x0100000C
    fat = {
        b"\xca\xfe\xba\xbe": (">", 20), b"\xbe\xba\xfe\xca": ("<", 20),
        b"\xca\xfe\xba\xbf": (">", 32), b"\xbf\xba\xfe\xca": ("<", 32),
    }.get(magic)
    if fat is None:
        return False
    order, entry_size = fat
    count = struct.unpack_from(order + "I", header, 4)[0]
    if not 1 <= count <= 32:
        return False
    stream.seek(8)
    entries = stream.read(count * entry_size)
    return len(entries) == count * entry_size and any(
        struct.unpack_from(order + "I", entries, offset)[0] == 0x0100000C
        for offset in range(0, len(entries), entry_size)
    )


def matches_target(executable, target):
    with executable.open("rb") as stream:
        header = stream.read(64)
        if len(header) < 64:
            return False
        if target.name == "windows-x64":
            if header[:2] != b"MZ":
                return False
            stream.seek(struct.unpack_from("<I", header, 60)[0])
            return stream.read(6) == b"PE\0\0\x64\x86"
        if target.name == "linux-x64":
            return header[:6] == b"\x7fELF\x02\x01" and struct.unpack_from("<H", header, 18)[0] == 62
        return _mach_arm64(stream, header)


def require_file(path):
    if not path.is_file():
        raise ValueError(f"Missing packaging input {path}.")
    return path


def require_executable(path, target):
    require_file(path)
    if not matches_target(path, target):
        raise ValueError(f"Packaged binary does not match {target.name}: {path}")
    if os.name != "nt" and not os.access(path, os.X_OK):
        raise ValueError(f"Packaged binary is not executable: {path}")
    return path


def license_file(distribution, *names):
    for name in names:
        candidate = distribution / name
        if candidate.is_file() and candidate.stat().st_size:
            return candidate
    raise ValueError(f"Missing redistributable license in {distribution}.")


def copy_distribution(source, destination, *, ignore=None):
    # Standalone Python uses relative links, notably bin/python3 on Unix.
    # Keep those links while preventing dependency resolution into the host.
    source = source.resolve(strict=True)
    for entry in source.rglob("*"):
        if entry.is_symlink():
            link = entry.readlink()
            if link.is_absolute() or not entry.resolve(strict=True).is_relative_to(source):
                raise ValueError(f"Distribution link leaves its input tree: {entry}")
        elif getattr(entry.lstat(), "st_file_attributes", 0) & 0x400:
            raise ValueError(f"Distribution contains a junction: {entry}")
    shutil.copytree(source, destination, symlinks=True, ignore=ignore)


def stage_python(source, destination):
    # Imported caches can contain local absolute filenames and can be stale
    # after extraction. Keep source, licenses and any bytecode-only modules
    # outside __pycache__, with the same link validation as other payloads.
    copy_distribution(source, destination, ignore=shutil.ignore_patterns("__pycache__", "*.pdb"))


def add_web_player(player, staged):
    profile_file = player / "capabilities-build.json"
    profile = json.loads(profile_file.read_text(encoding="utf-8"))
    files = profile.get("source_files")
    if not isinstance(files, dict) or not files:
        raise ValueError("The Web player is missing its build source inventory.")
    for name, digest in files.items():
        if not isinstance(name, str) or not isinstance(digest, str) or len(digest) != 64:
            raise ValueError("Invalid entry in the Web build source inventory.")
        relative = PurePosixPath(name)
        if relative.is_absolute() or not relative.parts or relative.as_posix() != name or (
            ".." in relative.parts or "\\" in name or ":" in name
        ):
            raise ValueError(f"Invalid Web build input {name}.")
        source = ROOT / relative
        output = staged / relative
        if relative.parts[0] in {"web", "config"} or name in {
            "package.json", "package-lock.json", "npm-shrinkwrap.json",
        }:
            output.parent.mkdir(parents=True, exist_ok=True)
            if not source.resolve(strict=True).is_relative_to(ROOT):
                raise ValueError(f"Web input leaves the source tree: {name}.")
            shutil.copy2(source, output)
        elif relative.parts[0] != "scripts":
            raise ValueError(f"Unexpected Web build input {name}.")
        if not output.is_file() or sha256(output) != digest:
            raise ValueError(f"Build a matching Web player before packaging Studio. Mismatch in {name}.")
    copy_distribution(player, staged / "web/dist")
    return sha256(profile_file)


def verify_web_player(engine, node):
    # Exercise the same byte inventory and runtime catalog check that the
    # shipped offline Web export invokes.
    verifier = """
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const [engine] = process.argv.slice(1)
const helper = pathToFileURL(join(engine, 'scripts', 'web_capability_profile.mjs')).href
const { verifyWebCapabilityProfile } = await import(helper)
const root = join(engine, 'web', 'dist')
const profile = JSON.parse(readFileSync(join(root, 'capabilities-build.json'), 'utf8'))
verifyWebCapabilityProfile(root, profile, { sourceRoot: engine })
"""
    env = {key: value for key, value in os.environ.items() if key not in {"NODE_OPTIONS", "NODE_PATH"}}
    subprocess.run(
        [str(node), "--input-type=module", "-e", verifier, str(engine)],
        cwd=engine, env=env, timeout=60, check=True,
    )


def tool_info(executable):
    return {
        "version": subprocess.check_output([str(executable), "--version"], text=True, timeout=20).strip(),
        "sha256": sha256(executable),
    }


def studio_versions():
    studio = json.loads((ROOT / "editor/package.json").read_text(encoding="utf-8"))["version"]
    project = (ROOT / "CMakeLists.txt").read_text(encoding="utf-8")
    match = re.search(r"project\(\s*CaesuraAmeKAG\s+VERSION\s+(\d+\.\d+\.\d+)\s", project)
    if not match or not re.fullmatch(r"\d+\.\d+\.\d+", studio):
        raise ValueError("Unable to determine Studio or engine version.")
    return studio, match[1]


def validate_versions(manifest, target):
    studio, engine = studio_versions()
    for field, value in (("schema", TOOLCHAIN_SCHEMA), ("protocolVersion", STUDIO_PROTOCOL),
                         ("platform", target.name), ("studioVersion", studio), ("engineVersion", engine)):
        if type(manifest.get(field)) is not type(value) or manifest[field] != value:
            raise ValueError(f"Incompatible Studio toolchain {field}.")
    if not re.fullmatch(r"5\.4\.\d+", manifest["luaVersion"]):
        raise ValueError("Studio requires Lua 5.4.")
    if not re.fullmatch(r"Python 3\.12\.\d+", manifest["python"]["version"]):
        raise ValueError("Studio requires Python 3.12.")
    if "node" in manifest:
        version = re.fullmatch(r"v(22|24)\.(\d+)\.(\d+)", manifest["node"]["version"])
        if not version or tuple(map(int, version.groups())) < ((22, 22, 2) if version[1] == "22" else (24, 15, 0)):
            raise ValueError("Studio requires Node 22.22.2+ on 22.x or 24.15+ on 24.x.")


def inventory(root, files):
    result = {}
    base = root.resolve(strict=True)
    for path in sorted(files):
        if not path.is_file():
            continue
        name = path.relative_to(root).as_posix()
        if not path.resolve(strict=True).is_relative_to(base):
            raise ValueError(f"Packaged toolchain file escapes its component: {name}")
        result[name] = sha256(path)
    return result


def deployment_files(engine, python, web):
    scripts = engine / "scripts"
    templates = engine / "tools/project_templates"
    runtime = [engine / "assets/fonts/NotoSansCJKsc-Regular.otf", engine / "assets/icon-512.png",
               engine / "cmake/macos/CaesuraFinder.dsstore"]
    runtime.extend((engine / "android/app/src/main/java/org/libsdl/app").glob("*.java"))
    for directory in (engine, engine / "external/lua"):
        runtime.extend(file for file in directory.iterdir()
                       if file.suffix.lower() in (".dll", ".dylib", ".so") or ".so." in file.name)
    files = {
        "scripts": inventory(scripts, (p for p in scripts.rglob("*") if p.suffix in SCRIPT_TYPES)),
        "templates": inventory(templates, (p for p in templates.rglob("*") if p.suffix in TEMPLATE_TYPES)),
        "runtime": inventory(engine, runtime),
        "pythonFiles": inventory(python, (p for p in python.rglob("*")
                                          if p.suffix.lower() in (".py", ".pyd", ".dll", ".pth", ".dylib",
                                                                 ".pyc", ".so", ".zip") or ".so." in p.name)),
    }
    if web:
        files["web"] = inventory(engine, [*(engine / "web").rglob("*"), engine / "config/runtime-capabilities.json",
                                          engine / "package.json", engine / "package-lock.json",
                                          engine / "npm-shrinkwrap.json"])
    return files


def verify_author_sources(engine, manifest):
    """Compare the selected installation to the checkout before pinning it.

    Only this comparison tolerates Git's CRLF conversion. The manifest and
    runtime always use SHA-256 of the exact staged bytes.
    """
    def comparable(path):
        content = path.read_bytes()
        return content if path.suffix == ".png" else content.replace(b"\r\n", b"\n")

    for group, folder, suffixes in (("scripts", "scripts", SCRIPT_TYPES),
                                    ("templates", "tools/project_templates", TEMPLATE_TYPES)):
        source = ROOT / folder
        names = {p.relative_to(source).as_posix() for p in source.rglob("*")
                 if p.suffix in suffixes and p.is_file()}
        for name in sorted(names | set(manifest[group])):
            # The build driver itself is never used by the authoring tools.
            # A previous engine install can legitimately carry an older copy.
            if group == "scripts" and name == "package_studio.py":
                continue
            staged = engine / folder / name
            reference = source / name
            if (name not in names or name not in manifest[group] or reference.is_symlink()
                    or staged.is_symlink() or comparable(reference) != comparable(staged)):
                raise ValueError(f"Installed Studio input does not match this checkout: {folder}/{name}")


def mac_code_identity(path):
    """Fingerprint the arm64 image outside its replaceable Mach-O signature.

    Re-signing ad-hoc arm64 code can resize __LINKEDIT and LC_CODE_SIGNATURE.
    All other bytes up to the signature, including loader commands, stay pinned.
    Unrecognized layouts never receive a relaxed digest.
    """
    data = path.read_bytes()
    fat = {b"\xca\xfe\xba\xbe": ">IIIII", b"\xbe\xba\xfe\xca": "<IIIII",
           b"\xca\xfe\xba\xbf": ">IIQQII", b"\xbf\xba\xfe\xca": "<IIQQII"}.get(data[:4])
    if fat:
        if len(data) < 8:
            return None
        count = struct.unpack_from(fat[0] + "I", data, 4)[0]
        end = 8 + count * struct.calcsize(fat)
        if not 1 <= count <= 32 or end > len(data):
            return None
        slices = [(row[2], row[3]) for row in struct.iter_unpack(fat, data[8:end]) if row[0] == 0x0100000c]
        if len(slices) != 1:
            return None
        start, size = slices[0]
        if start < end or start + size > len(data):
            return None
        data = data[start:start + size]
    if len(data) < 32 or struct.unpack_from("<2I", data) != (0xfeedfacf, 0x0100000c):
        return None
    count, commands = struct.unpack_from("<2I", data, 16)
    cursor, end = 32, 32 + commands
    if end > len(data) or count > 4096:
        return None
    link = signature = None
    for _ in range(count):
        if cursor + 8 > end:
            return None
        command, size = struct.unpack_from("<2I", data, cursor)
        if size < 8 or size % 8 or cursor + size > end:
            return None
        if command == 0x19 and size >= 72 and data[cursor+8:cursor+24].rstrip(b"\0") == b"__LINKEDIT":
            link = cursor
        if command == 0x1d and size == 16:
            signature = cursor
        cursor += size
    if cursor != end or link is None or signature is None:
        return None
    length, signature_size = struct.unpack_from("<2I", data, signature + 8)
    if (length < end or length + signature_size != len(data)
            or data[length:length+4] != b"\xfa\xde\x0c\xc0"):
        return None
    body = bytearray(data[:length])
    for offset in (link + 32, link + 48):
        body[offset:offset+8] = bytes(8)
    body[signature+12:signature+16] = bytes(4)
    return {"length": length, "linkEdit": link, "signature": signature,
            "sha256": hashlib.sha256(body).hexdigest()}


def binary_inputs(engine, python, target, manifest):
    tools = {engine / target.engine: manifest["engineSha256"], engine / target.lua: manifest["luaSha256"],
             python / target.python: manifest["python"]["sha256"]}
    if "node" in manifest:
        tools[python.parent / "node" / target.node] = manifest["node"]["sha256"]
        tools.update({engine.parent / "studio-pty" / name: digest for name, digest in manifest["terminal"].items()
                      if name.startswith("build/")})
    return tools


def matches_installed(path, observed, digest, manifest, signed_mac):
    if digest and observed == digest:
        return True
    anchor = manifest.get("macCode", {}).get(digest) if signed_mac else None
    return anchor is not None and observed is not None and mac_code_identity(path) == anchor


def write_toolchain(engine, python, target, manifest, *, signed_mac=False):
    """Record installed bytes, not paths to a developer's build or tools."""
    studio, version = studio_versions()
    # The native version marker is the overlay's compiled CAESURA_VERSION.
    # Check it without starting the engine or running the project's scripts.
    image = (engine / target.engine).read_bytes()
    if b"Caesura (AmeKAG) v" + version.encode("ascii") + b"\0" not in image:
        raise ValueError("Studio engine version does not match the selected source.")
    # An explicit, incompatible marker can never take the legacy fallback.
    prefix = b"Caesura.Studio.Workspace/"
    marker = prefix + str(STUDIO_PROTOCOL).encode("ascii") + b"\0"
    if prefix in image:
        supported = all(image.startswith(marker, offset.start()) for offset in re.finditer(re.escape(prefix), image))
    else:
        # S02-rc1 predates the marker. Earlier builds share the two codes
        # but permit installing a new root entry.lua during recovery.
        supported = all(text in image for text in (b"INVALID_ENTRY\0", b"ENTRY_WOULD_CHANGE\0",
                                                   b"A copy cannot install a game bootstrap script.\0"))
    if not supported:
        raise ValueError("Studio workspace protocol requires protected entry handling.")
    lua = re.search(rb"\bLua (\d+\.\d+\.\d+)  Copyright", (engine / target.lua).read_bytes())
    if not lua:
        raise ValueError("Studio cannot determine the Lua version.")
    manifest.update(schema=TOOLCHAIN_SCHEMA, protocolVersion=STUDIO_PROTOCOL, studioVersion=studio,
                    engineVersion=version, luaVersion=lua[1].decode("ascii"), platform=target.name)
    validate_versions(manifest, target)
    manifest.update(deployment_files(engine, python, "node" in manifest))
    verify_author_sources(engine, manifest)
    if signed_mac:
        images = binary_inputs(engine, python, target, manifest)
        for root, group in ((engine, "runtime"), (python, "pythonFiles")):
            images.update({root / name: digest for name, digest in manifest[group].items()
                           if name.endswith((".so", ".dylib"))})
        manifest["macCode"] = {digest: anchor for file, digest in images.items()
                               if (anchor := mac_code_identity(file)) is not None}
    path = engine / TOOLCHAIN_FILE
    path.write_bytes((json.dumps(manifest, indent=2, sort_keys=True) + "\n").encode("utf-8"))
    # Electron-builder embeds extraMetadata into package.json inside app.asar.
    # The inspected loose file cannot grant trust to itself or its siblings.
    return ["--config.extraMetadata.caesuraToolchainSha256=" + sha256(path),
            "--config.extraMetadata.caesuraEngineVersion=" + version]


def verify_app_pin(archive, manifest_path, expected):
    """Read only Electron's framed ASAR header and the embedded package.json."""
    try:
        with archive.open("rb") as stream:
            framing, size, payload, length = struct.unpack("<4I", stream.read(16))
            if framing != 4 or size != payload + 4 or not 0 < length <= size - 8 <= 16 * 1024 * 1024:
                raise ValueError
            package = json.loads(stream.read(length))["files"]["package.json"]
            if not isinstance(package, dict) or package.get("unpacked") or not 0 < package["size"] <= 1024 * 1024:
                raise ValueError
            offset = int(package["offset"])
            if offset < 0:
                raise ValueError
            stream.seek(8 + size + offset)
            metadata = json.loads(stream.read(package["size"]))
            if (metadata["caesuraToolchainSha256"] != sha256(manifest_path)
                    or metadata["caesuraEngineVersion"] != expected["engineVersion"]
                    or metadata["version"] != expected["studioVersion"]):
                raise ValueError
    except (ValueError, KeyError, TypeError, OSError, OverflowError, struct.error) as error:
        raise ValueError("Missing or invalid Studio toolchain pin in app.asar.") from error


def pe_imports(path):
    """Read the normal and delay-load DLL names from a PE32+ image."""
    data = path.read_bytes()
    try:
        coff = struct.unpack_from("<I", data, 60)[0] + 4
        optional = coff + 20
        section_count = struct.unpack_from("<H", data, coff + 2)[0]
        optional_size = struct.unpack_from("<H", data, coff + 16)[0]
        section_table = optional + optional_size
        if optional_size < 112 or struct.unpack_from("<H", data, optional)[0] != 0x20B:
            raise ValueError
        directory_count = struct.unpack_from("<I", data, optional + 108)[0]
        if directory_count > (optional_size - 112) // 8 or section_table + section_count * 40 > len(data):
            raise ValueError
        sections = [
            struct.unpack_from("<III", data, section_table + index * 40 + 12)
            for index in range(section_count)
        ]

        def mapped_range(rva):
            for section_rva, raw_size, raw_start in sections:
                if section_rva <= rva < section_rva + raw_size and raw_start + raw_size <= len(data):
                    return raw_start + (rva - section_rva), raw_start + raw_size
            raise ValueError

        names = set()
        for directory, stride, name_field in ((1, 20, 12), (13, 32, 4)):
            if directory >= directory_count:
                continue
            rva, size = struct.unpack_from("<II", data, optional + 112 + directory * 8)
            if not rva and not size:
                continue
            start, end = mapped_range(rva)
            if start + size > end:
                raise ValueError
            for entry in range(start, start + size - stride + 1, stride):
                descriptor = data[entry:entry + stride]
                if not any(descriptor):
                    break
                if directory == 13 and struct.unpack_from("<I", descriptor)[0] != 1:
                    raise ValueError
                name_start, name_end = mapped_range(struct.unpack_from("<I", descriptor, name_field)[0])
                terminator = data.index(0, name_start, min(name_end, name_start + 260))
                names.add(data[name_start:terminator].decode("ascii").lower())
            else:
                raise ValueError
        return names
    except (ValueError, struct.error) as error:
        raise ValueError(f"Could not read Windows import table: {path}") from error


def check_windows_crt(executable, target):
    pending = [executable]
    checked = {executable}
    for binary in pending:
        for name in sorted(pe_imports(binary)):
            if re.fullmatch(r"(?:msvc[pr]|vcruntime|concrt|vccorlib)140(?:d(?:_\w+)?|_\d+d)\.dll|ucrtbased\.dll", name):
                raise ValueError(f"{binary} imports the Debug CRT {name}. Build a Release Studio engine.")
            if not re.fullmatch(r"[a-z0-9][a-z0-9_.+-]*\.dll", name):
                continue
            library = binary.with_name(name)
            if library in checked:
                continue
            if re.fullmatch(r"(?:msvcp|vcruntime|concrt|vccorlib)140(?:_[a-z0-9_]+)?\.dll", name):
                require_file(library)
            elif not library.is_file():
                continue
            if not matches_target(library, target):
                raise ValueError(f"Packaged dependency does not match {target.name}: {library}")
            checked.add(library)
            pending.append(library)


def check_inputs(engine, python, node, target):
    from package_verification import check_native_runtime_paths
    # cmake --install does not remove old files. Reject a reused prefix
    # before copying it, and apply the same check to the packaged engine.
    check_native_runtime_paths(path.relative_to(engine).as_posix() for path in engine.rglob("*")
                               if path.suffix.casefold() in {".lib", ".a"} and not path.is_dir())
    for reading in ("scripts/caesura.py", "scripts/caesura_build.py", "scripts/studio_export.py",
                    "scripts/studio_ksn.py", "scripts/caesura_mcp.py",
                    "scripts/studio_text_transaction.py", "scripts/studio_game_identity.py", "scripts/studio_timeline.lua",
                    "scripts/studio_player_distribution.py", "scripts/studio_player_icons.py",
                    "scripts/studio_player_update.py", "scripts/studio_player_signature.mjs", "scripts/package_verification.py",
                    "scripts/player_payload.json",
                    "scripts/studio_mobile_project.py", "scripts/studio_android_unsigned.py", "scripts/android_elf.py",
                    "scripts/mobile_templates/ios/CMakeLists.txt", "scripts/mobile_templates/android/MainActivity.java",
                    "scripts/studio_route_explorer.lua", "scripts/studio_route_guard.lua",
                    "scripts/studio_route_trace.lua", "scripts/studio_route_random.lua",
                    "scripts/studio_preview_build.py", "scripts/config.lua", "scripts/kag/init.lua",
                    "scripts/kag_runner.lua", "scripts/studio_preview_layers.lua",
                    "scripts/kag.lua", "scripts/sandbox.lua", "scripts/studio_scene_outline.lua", "scripts/studio_semantics.lua",
                    "scripts/studio_asset_references.py", "scripts/studio_asset_references.lua",
                    "scripts/studio_localization.py", "scripts/studio_localization.lua", "scripts/studio_diagnostics.py",
                    "scripts/validation_process.py", "tools/project_templates/manifest.json",
                    "tools/project_templates/basic/assets/bg/station.png",
                    "assets/fonts/NotoSansCJKsc-Regular.otf", "assets/fonts/LICENSE-NotoSansCJK.txt", "assets/icon-512.png"):
        require_file(engine / reading)
    # Match the three templates offered by GameTasks.createProject, even in native-only packages.
    for template in ("blank", "basic", "showcase"):
        for name in ("caesura.project.json", "entry.lua", "story.Ksn"):
            require_file(engine / "tools/project_templates" / template / name)
    license_file(engine, "LICENSE", "LICENSE.txt")
    if not any(path.is_file() for path in engine.glob(target.sdl_pattern)):
        raise ValueError(f"Missing native runtime library {target.sdl_pattern}.")
    executables = [engine / target.engine, engine / target.lua, python / target.python]
    license_file(python, "LICENSE.txt", "LICENSE", "lib/python3.12/LICENSE.txt")
    if node:
        require_file(engine / "scripts/package_game.mjs")
        require_file(engine / "scripts/web_capability_profile.mjs")
        executables.append(node / target.node)
        license_file(node, "LICENSE")
    for executable in executables:
        require_executable(executable, target)
        if target.name == "windows-x64":
            check_windows_crt(executable, target)


def builder_environment(target):
    env = os.environ.copy()
    if target.name == "windows-x64":
        # Automatic 7-Zip filtering uses ARM64 blocks for pip's distlib
        # launchers. Bundled Nsis7z silently skips those blocks on install.
        env["ELECTRON_BUILDER_7Z_FILTER"] = "BCJ"
    return env


def builder_command(args, target, editor):
    command = ["npm.cmd" if os.name == "nt" else "npm", "exec", "--no", "--", "electron-builder",
               target.builder, target.arch, "--publish", "never", "--config", str(editor / "electron-builder.cjs"),
               "--config.directories.output=" + str(args.out)]
    if args.unpacked:
        command.append("--dir")
    if args.electron_dist:
        command.append("--config.electronDist=" + str(args.electron_dist.resolve()))
    return command


STUDIO_SERVICES = (
    "inspection-worker.cjs",
    "language.cjs", "kag-service.lua", "session.cjs", "debug-expression.cjs",
    "debug-model.cjs", "debug-visual.cjs", "debug-session.lua", "debug-stage.lua", "debug-route.lua",
    "debug-history.lua", "debug-breakpoints.lua", "placement.cjs", "placement.lua", "semantic-index.mjs",
)


def stage_professional(editor, destination):
    """Copy the first-party services explicitly. No VS Code installation is required."""
    source = editor / "professional"
    destination.mkdir()
    manifest = {}
    for name in STUDIO_SERVICES:
        item = require_file(source / name)
        if item.is_symlink() or item.resolve().parent != source.resolve() or not item.stat().st_size:
            raise ValueError(f"Invalid Studio service: {name}")
        manifest[name] = sha256(item)
        shutil.copyfile(item, destination / name)
    verify_professional(destination, manifest)
    return manifest


def verify_professional(root, manifest):
    if root.is_symlink() or not root.is_dir() or set(manifest) != set(STUDIO_SERVICES) or (
            {child.name for child in root.iterdir()} != set(STUDIO_SERVICES)):
        raise ValueError("Unexpected Studio service files.")
    for name, digest in manifest.items():
        item = root / name
        if item.is_symlink() or not item.is_file() or sha256(item) != digest:
            raise ValueError(f"Packaged Studio service changed: {name}")


TERMINAL_JS = (
    "index.js", "eventEmitter2.js", "interfaces.js", "terminal.js", "types.js", "utils.js",
    "unixTerminal.js", "windowsConoutConnection.js", "windowsPtyAgent.js", "windowsTerminal.js",
    "shared/conout.js", "worker/conoutSocketWorker.js", "conpty_console_list_agent.js",
)
TERMINAL_NATIVE = {
    "windows-x64": ("prebuilds/win32-x64", ("conpty.node", "conpty_console_list.node")),
    "macos-arm64": ("prebuilds/darwin-arm64", ("pty.node", "spawn-helper")),
    "linux-x64": ("build/Release", ("pty.node",)),
}
# node-pty's .js files are CommonJS. Without their own package scope,
# portable installs inherit an unrelated ancestor's "type": "module".
TERMINAL_PACKAGE = b'{"type":"commonjs"}\n'


def stage_terminal(editor, destination, target):
    """Keep native addons out of app.asar and load them only with the bundled Node."""
    modules = editor / "node_modules"
    vendor = modules / "node-pty"
    folder, binaries = TERMINAL_NATIVE[target.name]
    sources = {
        "terminal-worker.cjs": editor / "professional/terminal-worker.cjs",
        "LICENSE": vendor / "LICENSE",
        "LICENSE-xterm": modules / "@xterm/xterm/LICENSE",
        "LICENSE-addon-fit": modules / "@xterm/addon-fit/LICENSE",
        **{f"lib/{name}": vendor / "lib" / name for name in TERMINAL_JS},
        **{f"build/Release/{name}": vendor / folder / name for name in binaries},
    }
    destination.mkdir()
    boundary = destination / "package.json"
    boundary.write_bytes(TERMINAL_PACKAGE)
    manifest = {boundary.name: sha256(boundary)}
    for name, item in sources.items():
        require_file(item)
        if item.is_symlink() or item.resolve() != editor.resolve() / item.relative_to(editor) or not item.stat().st_size:
            raise ValueError(f"Invalid terminal component: {name}")
        if name.startswith("build/") and not matches_target(item, target):
            raise ValueError(f"Wrong terminal architecture for {target.name}: {name}")
        output = destination / name
        output.parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(item, output)
        if output.name == "spawn-helper":
            output.chmod(0o755)
        manifest[name] = sha256(item)
    verify_terminal(destination, manifest, target, True)
    return manifest


def verify_terminal(root, manifest, target, unsigned):
    binaries = {f"build/Release/{name}" for name in TERMINAL_NATIVE[target.name][1]}
    names = binaries | {f"lib/{name}" for name in TERMINAL_JS} | {
        "package.json", "terminal-worker.cjs", "LICENSE", "LICENSE-xterm", "LICENSE-addon-fit"}
    if root.is_symlink() or not root.is_dir() or set(manifest) != names:
        raise ValueError("Unexpected terminal manifest.")
    files = set()
    for item in root.rglob("*"):
        if item.is_symlink() or getattr(item.lstat(), "st_file_attributes", 0) & 0x400:
            raise ValueError("Unexpected terminal component link.")
        if not item.is_dir():
            files.add(item.relative_to(root).as_posix())
    if names != files:
        raise ValueError("Unexpected terminal component list.")
    if manifest["package.json"] != hashlib.sha256(TERMINAL_PACKAGE).hexdigest():
        raise ValueError("Invalid terminal module type.")
    for name, digest in manifest.items():
        item = root / name
        if name in binaries:
            if not matches_target(item, target) or (item.name == "spawn-helper" and not os.access(item, os.X_OK)):
                raise ValueError(f"Invalid terminal binary: {name}")
            if target.name == "macos-arm64" and not unsigned:
                # Only the Mach-O code can be rewritten. verify_payload verifies its enclosing bundle.
                continue
        if sha256(item) != digest:
            raise ValueError(f"Packaged terminal component changed: {name}")


def player_tool_pins(target):
    # Keep the package and the runtime on the same tool allow-list. In
    # particular, don't ship the whole developer NSIS plugin directory.
    from studio_player_distribution import APPIMAGE, NSIS_FILES, STDUTILS
    if target.name == "windows-x64":
        return {"nsis/" + name: digest for name, digest in NSIS_FILES.items()} | {"StdUtils.dll": STDUTILS}
    if target.name == "linux-x64":
        builder, runtime = APPIMAGE["x64"]
        return {"linux-x64/mksquashfs": builder, "runtime-x64": runtime}
    raise ValueError(f"External player tools are not used on {target.name}.")


def verify_player_tools(root, target, expected):
    if expected is None:
        if os.path.lexists(root):
            raise ValueError("Unexpected bundled player tools.")
        return
    if (not root.is_dir() or root.resolve() != root.absolute()
            or expected != player_tool_pins(target)):
        raise ValueError("Incorrect bundled player tools for this platform.")
    observed = {}
    for item in root.rglob("*"):
        info = item.lstat()
        if item.is_symlink() or getattr(info, "st_file_attributes", 0) & 0x400:
            raise ValueError("Unexpected link in the bundled player tools.")
        if item.is_dir():
            continue
        if not item.is_file() or info.st_nlink != 1:
            raise ValueError("Invalid file in the bundled player tools.")
        observed[item.relative_to(root).as_posix()] = sha256(item)
    if observed != expected:
        raise ValueError("Bundled player tools have changed.")


def stage_player_tools(target, source, plugin, destination):
    from studio_player_distribution import DistributionError, _tool
    pins = player_tool_pins(target)
    if not source or (target.name == "windows-x64") != bool(plugin):
        raise ValueError("Windows player tools need both NSIS and StdUtils. Linux needs only AppImage tools.")
    destination.mkdir()
    try:
        for name, digest in pins.items():
            origin = plugin if name == "StdUtils.dll" else source / name.removeprefix("nsis/")
            _tool(origin.absolute(), destination / name, digest)
    except DistributionError as error:
        raise ValueError(f"Invalid player tools input {name}: {error}") from error
    verify_player_tools(destination, target, pins)
    return pins


def verify_payload(output, target, expected, unsigned):
    resources = next((output / item for item in target.resources if (output / item / "app.asar").is_file()), None)
    if resources is None:
        raise ValueError(f"Studio unpacked resources are missing in {output}.")
    engine = resources / "engine"
    python = resources / "toolchain/python"
    node = resources / "toolchain/node" if "node" in expected else None
    check_inputs(engine, python, node, target)
    if any(python.rglob("__pycache__")) or any(python.rglob("*.pdb")):
        raise ValueError("Packaged Python contains machine-local cache or debug symbols.")
    manifest = require_file(engine / TOOLCHAIN_FILE)
    embedded = json.loads(manifest.read_text(encoding="utf-8"))
    if embedded != expected:
        raise ValueError("Packaged Studio toolchain manifest changed.")
    validate_versions(embedded, target)
    verify_app_pin(resources / "app.asar", manifest, expected)
    verify_professional(resources / "professional", expected["professional"])
    verify_player_tools(resources / "toolchain/player", target, expected.get("playerTools"))
    if node:
        verify_terminal(resources / "studio-pty", expected["terminal"], target, unsigned)
        if sha256(engine / "web/dist/capabilities-build.json") != expected["webProfileSha256"]:
            raise ValueError("Packaged Studio Web capability profile changed.")
    if "workbench" in expected:
        from stage_studio_workbench import verify_workbench
        verify_workbench(resources / "workbench", target.name, expected=expected["workbench"])
    # macOS signing can rewrite nested Mach-O executables. Accept changed
    # bytes only after verifying the enclosing bundle and its nested code.
    signed_mac = target.name == "macos-arm64" and not unsigned
    for binary, digest in binary_inputs(engine, python, target, expected).items():
        if not matches_installed(binary, sha256(binary), digest, expected, signed_mac):
            raise ValueError(f"Packaged Studio tool differs from its verified input: {binary.relative_to(resources)}")
    if signed_mac:
        subprocess.run(["codesign", "--verify", "--deep", "--strict", str(resources.parent.parent)], check=True)
    for group, observed in deployment_files(engine, python, node is not None).items():
        for relative in sorted(set(expected[group]) | set(observed)):
            file = (python if group == "pythonFiles" else engine) / relative
            if not matches_installed(file, observed.get(relative), expected[group].get(relative), expected, signed_mac):
                raise ValueError(f"Packaged Studio {group} changed: {relative}")
    if node:
        verify_web_player(engine, node / target.node)


def verify_archive(output, target, editor):
    version = json.loads((editor / "package.json").read_text(encoding="utf-8"))["version"]
    artifact = require_file(output / f"Caesura-Studio-{version}-{target.artifact}")
    if target.name == "linux-x64":
        with artifact.open("rb") as stream:
            header = stream.read(11)
        if header[:4] != b"\x7fELF" or header[8:11] != b"AI\x02" or not os.access(artifact, os.X_OK):
            raise ValueError(f"AppImage is missing its executable Type 2 runtime: {artifact}")
    if not artifact.stat().st_size:
        raise ValueError(f"Studio artifact is empty: {artifact}")
    return artifact


def package(args, target):
    editor = ROOT / "editor"
    check_inputs(args.engine, args.python, args.node, target)
    command = builder_command(args, target, editor)
    (ROOT / "build").mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="studio-payload-", dir=ROOT / "build") as temporary:
        payload = Path(temporary)
        staged = payload / "engine"
        python_stage = payload / "python"
        copy_distribution(args.engine, staged)
        if target.name == "macos-arm64":
            layout = staged / "cmake/macos/CaesuraFinder.dsstore"
            layout.parent.mkdir(parents=True, exist_ok=True)
            if os.path.lexists(layout):
                raise ValueError("Unexpected pre-existing Studio Finder layout in the engine payload.")
            shutil.copy2(ROOT / "cmake/macos/CaesuraFinder.dsstore", layout)
        stage_python(args.python, python_stage)
        python_license = license_file(python_stage, "LICENSE.txt", "LICENSE", "lib/python3.12/LICENSE.txt")
        if python_license.parent != python_stage:
            shutil.copy2(python_license, python_stage / "LICENSE.txt")
        shutil.copy2(ROOT / "docs/guides/studio-getting-started.md", staged / "Studio-Guide.txt")
        toolchain = {
            "professional": stage_professional(editor, payload / "professional"),
            "python": tool_info(python_stage / target.python),
            "engineSha256": sha256(staged / target.engine),
            "luaSha256": sha256(staged / target.lua),
            "platform": target.name,
        }
        env = builder_environment(target)
        env["CAESURA_STUDIO_PROFESSIONAL_ROOT"] = os.path.relpath(payload / "professional", editor)
        env.pop("CAESURA_STUDIO_NODE_ROOT", None)
        env.pop("CAESURA_STUDIO_PTY_ROOT", None)
        env.pop("CAESURA_STUDIO_WORKBENCH_ROOT", None)
        env.pop("CAESURA_STUDIO_PLAYER_ROOT", None)
        if args.player_tools or args.nsis_plugin:
            player = payload / "player"
            toolchain["playerTools"] = stage_player_tools(target, args.player_tools, args.nsis_plugin, player)
            env["CAESURA_STUDIO_PLAYER_ROOT"] = os.path.relpath(player, editor)
        if getattr(args, "workbench_dist", None):
            from stage_studio_workbench import stage_workbench
            workbench = payload / "workbench"
            toolchain["workbench"] = stage_workbench(args.workbench_dist, workbench, target.name)
            env["CAESURA_STUDIO_WORKBENCH_ROOT"] = os.path.relpath(workbench, editor)
        if args.node:
            toolchain["terminal"] = stage_terminal(editor, payload / "studio-pty", target)
            env["CAESURA_STUDIO_PTY_ROOT"] = os.path.relpath(payload / "studio-pty", editor)
            node_stage = payload / "node"
            (node_stage / target.node).parent.mkdir(parents=True)
            shutil.copy2(args.node / target.node, node_stage / target.node)
            shutil.copy2(args.node / "LICENSE", node_stage / "LICENSE")
            toolchain["node"] = tool_info(node_stage / target.node)
            toolchain["webProfileSha256"] = add_web_player(args.web_dist, staged)
            env["CAESURA_STUDIO_NODE_ROOT"] = os.path.relpath(node_stage, editor)
        command.extend(write_toolchain(staged, python_stage, target, toolchain,
                                       signed_mac=target.name == "macos-arm64" and not args.unsigned))
        if args.node:
            verify_web_player(staged, node_stage / target.node)
        env["CAESURA_STUDIO_ENGINE_ROOT"] = os.path.relpath(staged, editor)
        env["CAESURA_STUDIO_PYTHON_ROOT"] = os.path.relpath(python_stage, editor)
        env["CAESURA_STUDIO_UNSIGNED"] = "1" if args.unsigned else "0"
        if args.unsigned:
            env["CSC_IDENTITY_AUTO_DISCOVERY"] = "false"
        subprocess.run([command[0], "run", "build"], cwd=editor, check=True)
        subprocess.run(command, cwd=editor, env=env, check=True)
    verify_payload(args.out, target, toolchain, args.unsigned)
    artifact = args.out if args.unpacked else verify_archive(args.out, target, editor)
    print(f"Verified {target.name} Studio package at {artifact}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", type=Path, required=True, help="Flat native CMake installation")
    parser.add_argument("--python", type=Path, required=True, help="Portable CPython distribution")
    parser.add_argument("--node", type=Path, help="Portable Node distribution with its LICENSE")
    parser.add_argument("--web-dist", type=Path, help="Precompiled Web player from this source tree")
    parser.add_argument("--workbench-dist", type=Path,
                        help="Optional pinned VSCodium 1.143.17232 archive for Advanced Studio")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--electron-dist", type=Path)
    parser.add_argument("--player-tools", type=Path,
                        help="Bundle the pinned local NSIS or AppImage tools for offline player installers")
    parser.add_argument("--nsis-plugin", type=Path, help="Windows x86-unicode StdUtils.dll for --player-tools")
    parser.add_argument("--unpacked", action="store_true", help="Package the launchable folder")
    parser.add_argument("--unsigned", action="store_true", help="Disable code signing for a test package")
    args = parser.parse_args()
    if bool(args.node) != bool(args.web_dist):
        parser.error("--node and --web-dist must be provided together.")
    if args.workbench_dist and not args.node:
        parser.error("--workbench-dist requires --node and --web-dist for Studio's offline tools.")
    for name in ("engine", "python", "node", "web_dist", "workbench_dist", "out"):
        value = getattr(args, name)
        if value:
            setattr(args, name, value.resolve())
    try:
        package(args, host_target(sys.platform, platform.machine()))
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        raise SystemExit(f"Studio packaging failed: {error}") from error


if __name__ == "__main__":
    main()
