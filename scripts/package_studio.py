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
    for reading in ("scripts/caesura.py", "scripts/caesura_build.py", "scripts/studio_export.py",
                    "scripts/studio_preview_build.py", "scripts/config.lua", "scripts/kag/init.lua",
                    "scripts/kag_runner.lua", "scripts/studio_preview_layers.lua",
                    "scripts/validation_process.py", "tools/project_templates/manifest.json",
                    "assets/fonts/NotoSansCJKsc-Regular.otf", "assets/fonts/LICENSE-NotoSansCJK.txt"):
        require_file(engine / reading)
    # Match the three templates offered by GameTasks.createProject, even in native-only packages.
    for template in ("blank", "basic", "showcase"):
        for name in ("caesura.project.json", "entry.lua", "story.ks"):
            require_file(engine / "tools/project_templates" / template / name)
    license_file(engine, "LICENSE", "LICENSE.txt")
    if not any(path.is_file() for path in engine.glob(target.sdl_pattern)):
        raise ValueError(f"Missing native runtime library {target.sdl_pattern}.")
    executables = [engine / target.engine, engine / target.lua, python / target.python]
    license_file(python, "LICENSE.txt", "LICENSE", "lib/python3.12/LICENSE.txt")
    if node:
        executables.append(node / target.node)
        license_file(node, "LICENSE")
    for executable in executables:
        require_executable(executable, target)
        if target.name == "windows-x64":
            check_windows_crt(executable, target)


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
    "language.cjs", "kag-service.lua", "session.cjs", "debug-expression.cjs",
    "debug-model.cjs", "debug-visual.cjs", "debug-session.lua", "debug-stage.lua",
    "debug-history.lua", "debug-breakpoints.lua", "placement.cjs", "placement.lua",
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
    manifest = {}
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
        "terminal-worker.cjs", "LICENSE", "LICENSE-xterm", "LICENSE-addon-fit"}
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
    embedded = json.loads(require_file(engine / "STUDIO-TOOLCHAIN.json").read_text(encoding="utf-8"))
    if embedded != expected:
        raise ValueError("Packaged Studio toolchain manifest changed.")
    verify_professional(resources / "professional", expected["professional"])
    tools = {
        engine / target.engine: expected["engineSha256"],
        engine / target.lua: expected.get("luaSha256"),
        python / target.python: expected["python"]["sha256"],
    }
    if node:
        verify_terminal(resources / "studio-pty", expected["terminal"], target, unsigned)
        tools[node / target.node] = expected["node"]["sha256"]
        if sha256(engine / "web/dist/capabilities-build.json") != expected["webProfileSha256"]:
            raise ValueError("Packaged Studio Web capability profile changed.")
    if "workbench" in expected:
        from stage_studio_workbench import verify_workbench
        verify_workbench(resources / "workbench", target.name, expected=expected["workbench"])
    # macOS signing can rewrite nested Mach-O executables. Accept changed
    # bytes only after verifying the enclosing bundle and its nested code.
    signed_mac = target.name == "macos-arm64" and not unsigned
    for binary, digest in tools.items():
        if not digest or (sha256(binary) != digest and not signed_mac):
            raise ValueError(f"Packaged Studio tool differs from its verified input: {binary.relative_to(resources)}")
    if signed_mac:
        subprocess.run(["codesign", "--verify", "--deep", "--strict", str(resources.parent.parent)], check=True)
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
        env = os.environ.copy()
        env["CAESURA_STUDIO_PROFESSIONAL_ROOT"] = os.path.relpath(payload / "professional", editor)
        env.pop("CAESURA_STUDIO_NODE_ROOT", None)
        env.pop("CAESURA_STUDIO_PTY_ROOT", None)
        env.pop("CAESURA_STUDIO_WORKBENCH_ROOT", None)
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
            verify_web_player(staged, node_stage / target.node)
            env["CAESURA_STUDIO_NODE_ROOT"] = os.path.relpath(node_stage, editor)
        (staged / "STUDIO-TOOLCHAIN.json").write_text(
            json.dumps(toolchain, indent=2) + "\n", encoding="utf-8",
        )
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
