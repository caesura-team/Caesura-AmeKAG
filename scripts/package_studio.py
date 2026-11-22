#!/usr/bin/env python3
"""Package Studio with its native engine and pinned offline author tools."""

import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parents[1]

def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def add_web_player(player, staged):
    profile_file = player / "capabilities-build.json"
    profile = json.loads(profile_file.read_text(encoding="utf-8"))
    files = profile.get("source_files")
    if not isinstance(files, dict) or not files:
        raise ValueError("The Web player is missing its build source inventory.")
    for name, digest in files.items():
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
            shutil.copy2(source, output)
        elif relative.parts[0] != "scripts":
            raise ValueError(f"Unexpected Web build input {name}.")
        if not output.is_file() or sha256(output) != digest:
            raise ValueError(f"Build a matching Web player before packaging Studio. Mismatch in {name}.")
    shutil.copytree(player, staged / "web/dist")
    return sha256(profile_file)


def tool_info(executable):
    return {
        "version": subprocess.check_output([str(executable), "--version"], text=True).strip(),
        "sha256": sha256(executable),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", type=Path, required=True, help="CMake install directory")
    parser.add_argument("--python", type=Path, required=True, help="Portable CPython distribution")
    parser.add_argument("--node", type=Path, help="Portable Node distribution with node.exe and LICENSE")
    parser.add_argument("--web-dist", type=Path, help="Precompiled Web player from this source tree")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--electron-dist", type=Path)
    parser.add_argument("--unpacked", action="store_true", help="Package the launchable folder")
    parser.add_argument("--unsigned", action="store_true", help="Create an unsigned test package")
    args = parser.parse_args()
    editor = ROOT / "editor"
    engine = args.engine.resolve()
    python = args.python.resolve()
    if bool(args.node) != bool(args.web_dist):
        parser.error("--node and --web-dist must be provided together.")
    if os.name != "nt":
        parser.error("This packaging entry point currently builds Windows x64.")
    required = (
        engine / "CaesuraAmeKAG.exe", engine / "SDL3.dll",
        engine / "scripts/caesura.py", engine / "external/lua/lua.exe",
        engine / "tools/project_templates/manifest.json", python / "python.exe",
        python / "LICENSE.txt",
    )
    for member in required:
        if not member.is_file():
            parser.error("Missing packaging input " + str(member))

    npm = "npm.cmd"
    command = [npm, "exec", "--no", "--", "electron-builder", "--win", "--x64",
               "--config", str(editor / "electron-builder.cjs"),
               "--config.directories.output=" + str(args.out.resolve())]
    if args.unpacked:
        command.append("--dir")
    if args.electron_dist:
        command.append("--config.electronDist=" + str(args.electron_dist.resolve()))
    if args.unsigned:
        command.append("--config.win.signAndEditExecutable=false")
    (ROOT / "build").mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="studio-payload-", dir=ROOT / "build") as temporary:
        payload = Path(temporary)
        staged = payload / "engine"
        shutil.copytree(engine, staged)
        shutil.copy2(ROOT / "docs/guides/studio-getting-started.md", staged / "Studio-Guide.txt")
        toolchain = {
            "python": tool_info(python / "python.exe"),
            "engineSha256": sha256(staged / "CaesuraAmeKAG.exe"),
            "platform": "windows-x64",
        }
        env = os.environ.copy()
        env.pop("CAESURA_STUDIO_NODE_ROOT", None)
        if args.node:
            node_root = args.node.resolve()
            node_stage = payload / "node"
            node_stage.mkdir()
            for name in ("node.exe", "LICENSE"):
                shutil.copy2(node_root / name, node_stage / name)
            toolchain["node"] = tool_info(node_stage / "node.exe")
            toolchain["webProfileSha256"] = add_web_player(args.web_dist.resolve(), staged)
            env["CAESURA_STUDIO_NODE_ROOT"] = os.path.relpath(node_stage, editor)
        (staged / "STUDIO-TOOLCHAIN.json").write_text(
            json.dumps(toolchain, indent=2) + "\n", encoding="utf-8",
        )
        env["CAESURA_STUDIO_ENGINE_ROOT"] = os.path.relpath(staged, editor)
        env["CAESURA_STUDIO_PYTHON_ROOT"] = os.path.relpath(python, editor)
        if args.unsigned:
            env["CSC_IDENTITY_AUTO_DISCOVERY"] = "false"
        subprocess.run([npm, "run", "build"], cwd=editor, check=True)
        subprocess.run(command, cwd=editor, env=env, check=True)
    output = args.out.resolve() / "win-unpacked" / "resources"
    expected = [output / "app.asar", output / "engine/CaesuraAmeKAG.exe",
                output / "toolchain/python/python.exe", output / "engine/STUDIO-TOOLCHAIN.json"]
    if args.node:
        expected += [output / "toolchain/node/node.exe", output / "engine/web/dist/capabilities-build.json"]
    for member in expected:
        if not member.is_file():
            raise SystemExit("Missing Studio payload " + str(member))


if __name__ == "__main__":
    main()
