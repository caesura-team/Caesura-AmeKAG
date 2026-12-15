#!/usr/bin/env python3
"""Cooperate with Studio across safe gates, then promote verified game outputs."""

import argparse
import errno
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
from caesura_build import (  # noqa: E402
    ROOT, BuildError, _file_sha256, _no_output_links, _output_state, _output_tree,
    _prepare_out, _prepare_zip, _publish_outputs, _reserve_output_directory, _zip_receipt, find_engine,
    find_lua, find_node, resolve_project, runtime_libs,
)


STAGE_PREFIX = ".caesura-studio-export-"


class ExportError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def output_error(error, fallback="EXPORT_FAILED"):
    if isinstance(error, PermissionError) or getattr(error, "errno", None) == errno.EROFS:
        return ExportError("OUTPUT_NOT_WRITABLE", str(error))
    return ExportError(fallback, str(error))


def send(event, **fields):
    print(json.dumps({"event": event, **fields}, ensure_ascii=False), flush=True)


def checkpoint(phase):
    send("gate", phase=phase)
    if sys.stdin.readline(32).strip() != "continue":
        raise ExportError("CANCELLED", "Export cancelled.")


def prepare_output(selected, project):
    selected = Path(os.path.abspath(selected))
    # These stock Darwin spellings are system aliases. Resolve only that
    # first component before checking the author-selected directory chain.
    if sys.platform == "darwin":
        for prefix in (Path("/var"), Path("/tmp")):
            private = Path("/private") / prefix.name
            if selected.is_relative_to(prefix) and prefix.resolve() == private:
                selected = private / selected.relative_to(prefix)
                break
    _no_output_links(selected)
    output = selected.resolve()
    if output.is_relative_to(project) or output.is_relative_to(ROOT):
        raise ExportError("INVALID_OUTPUT", "Choose an export folder outside the project and Studio installation.")
    output.mkdir(parents=True, exist_ok=True)
    _no_output_links(output)
    return output


def snapshot_inputs(project, engine, target):
    result = {
        "project": _output_tree(project, ignore_junk=True),
        "project_assets": _output_state(project / "assets"),
        "shared_assets": _output_state(ROOT / "assets"),
        "runtime": _output_tree(ROOT / "scripts", ignore_junk=True),
        "lua": _file_sha256(Path(find_lua(offline=True))),
    }
    if target == "web":
        result["node"] = _file_sha256(Path(find_node(offline=True)))
        result["player"] = _output_state(ROOT / "web" / "dist")
    else:
        result["engine"] = _file_sha256(engine)
        result["engine_libs"] = {str(file): _file_sha256(file) for file in runtime_libs(engine)}
    return result


def freeze_project(project, stage, inputs):
    # Packagers consume an isolated copy. Copy only inventoried files, with
    # writable scratch permissions even if the user's input is read-only.
    frozen = stage / "source" / project.name
    frozen.mkdir(parents=True)
    tree = inputs["project"]
    directories, files = set(tree["directories"]), set(tree["files"])
    assets = inputs["project_assets"]
    if isinstance(assets, dict):
        # Web copies the complete asset pool. Include asset files that the
        # native development-file filter would otherwise skip.
        directories.update("assets/" + name for name in assets["directories"])
        files.update("assets/" + name for name in assets["files"])

    for name in sorted(directories):
        (frozen / name).mkdir(parents=True, exist_ok=True)
    for name in sorted(files):
        source = project / name
        _no_output_links(source)
        shutil.copyfile(source, frozen / name, follow_symlinks=False)

    if (_output_tree(frozen, ignore_junk=True) != tree or
            _output_state(frozen / "assets") != assets):
        raise ExportError("INPUT_CHANGED", "The project changed while it was being copied. Export again.")
    return frozen


def validate_candidate(directory, archive, kind):
    native = kind == "caesura-native-output"
    required = ("BUILD-INFO.json", ".caesura-output.json") if native else (
        "index.html", "capabilities-build.json", ".caesura-output.json",
    )
    if not all((directory / file).is_file() for file in required):
        raise ExportError("VERIFY_FAILED", "The completed package is missing required files.")
    candidate = _prepare_out(directory, kind=kind)
    digest, receipt = _prepare_zip(archive)
    if not isinstance(digest, str) or not isinstance(receipt, str):
        raise ExportError("VERIFY_FAILED", "The completed package is missing an archive or its receipt.")
    try:
        with zipfile.ZipFile(archive) as package:
            if package.testzip() is not None:
                raise ExportError("VERIFY_FAILED", "An archive member did not pass verification.")
    except zipfile.BadZipFile as error:
        raise ExportError("VERIFY_FAILED", "The export did not produce a readable archive.") from error
    return candidate, digest, receipt


def remove_stage(stage, output, identity):
    try:
        _no_output_links(stage)
        observed = stage.stat()
        if not stage.name.startswith(STAGE_PREFIX) or stage.resolve().parent != output or (
            observed.st_dev, observed.st_ino
        ) != identity:
            raise OSError("The temporary export location changed.")
        shutil.rmtree(stage)
    except (OSError, BuildError) as error:
        print("[studio] Export scratch retained at %s: %s" % (stage, error), file=sys.stderr)


def duplicate_project(source, requested):
    project = resolve_project(str(source))
    requested = Path(os.path.abspath(requested))
    destination = prepare_output(requested.parent, project) / requested.name
    _no_output_links(destination)
    destination.mkdir()  # Claim a new directory. Existing files and folders are protected.
    reservation = destination.stat()
    try:
        with tempfile.TemporaryDirectory(prefix=".caesura-studio-copy-", dir=destination.parent) as scratch:
            inputs = {"project": _output_tree(project, ignore_junk=True),
                      "project_assets": _output_state(project / "assets")}
            candidate = freeze_project(project, Path(scratch), inputs)
            if (_output_tree(project, ignore_junk=True) != inputs["project"]
                    or _output_state(project / "assets") != inputs["project_assets"]):
                raise BuildError("The source project changed while making its copy.")
            _no_output_links(destination)
            observed = destination.stat()
            if (observed.st_dev, observed.st_ino) != (reservation.st_dev, reservation.st_ino):
                raise BuildError("The new project folder changed while preparing the copy.")
            _publish_outputs([(candidate, destination, {"files": {}, "directories": []})])
    except BaseException:
        try:
            _no_output_links(destination)
            observed = destination.stat()
            if (observed.st_dev, observed.st_ino) == (reservation.st_dev, reservation.st_ino):
                destination.rmdir()
        except (OSError, BuildError):
            pass
        raise
    return destination


def destination_state(directory, archive, kind):
    folder = _prepare_out(directory, kind=kind)
    digest, receipt = _prepare_zip(archive)
    return folder, digest, receipt


def run_export(args):
    if args.target == "windows" and os.name != "nt":
        raise ExportError("TARGET_UNSUPPORTED", "Windows export requires the Windows author package.")
    project = resolve_project(str(args.project))
    engine = find_engine(str(args.engine) if args.engine else None) if args.target != "web" else None
    try:
        output = prepare_output(args.output, project)
    except OSError as error:
        raise output_error(error) from error
    stem = project.name
    is_web = args.target == "web"
    folder_name = stem + ("-web" if is_web else "-game")
    native_tag = "win64" if os.name == "nt" else platform.system().lower()
    archive_name = stem + ("-web.zip" if is_web else f"-{native_tag}.zip")
    kind = "caesura-web-output" if is_web else "caesura-native-output"
    delivery, archive = output / folder_name, output / archive_name
    for leftover in output.glob(STAGE_PREFIX + "*"):
        print("[studio] Previous unfinished export scratch: %s" % leftover, file=sys.stderr)
    previous = destination_state(delivery, archive, kind)
    inputs = snapshot_inputs(project, engine, args.target)

    checkpoint("building")
    try:
        stage = _reserve_output_directory(output, STAGE_PREFIX)
        stat = stage.stat()
    except OSError as error:
        raise output_error(error) from error
    stage_identity = stat.st_dev, stat.st_ino

    try:
        frozen = freeze_project(project, stage, inputs)
        command = [
            sys.executable, "-I", "-B", "-u", str(ROOT / "scripts" / "caesura.py"),
            "package", str(frozen), "--target", args.target, "--entry", args.entry, "--out", str(stage),
            "--offline", "--output-root", str(stage),
        ]
        if engine is not None:
            command += ["--engine", str(engine)]
        child = subprocess.run(command, stdout=sys.stderr, stderr=sys.stderr, cwd=ROOT, check=False)
        if child.returncode:
            raise ExportError("BUILD_FAILED", "The game package could not be assembled. See the export log.")

        checkpoint("verifying")
        staged_dir = stage / folder_name
        staged_archive = stage / archive_name
        candidate = validate_candidate(staged_dir, staged_archive, kind)
        output_paths = [archive, _zip_receipt(archive), delivery]
        staged_paths = [staged_archive, _zip_receipt(staged_archive), staged_dir]
        result = {
            "output": str(output),
            "artifacts": [{"name": archive_name, "sha256": candidate[1], "size": staged_archive.stat().st_size}],
        }

        checkpoint("publishing")
        if snapshot_inputs(project, engine, args.target) != inputs:
            raise ExportError("INPUT_CHANGED", "The project or toolchain changed during the export. Export again.")
        try:
            if destination_state(staged_dir, staged_archive, kind) != candidate:
                raise BuildError("A staged output changed after validation.")
            _publish_outputs([
                (staged, published, expected)
                for staged, published, expected in zip(
                    staged_paths, output_paths, [previous[1], previous[2], previous[0]], strict=True
                )
            ])
        except (BuildError, OSError) as error:
            raise output_error(error, "PUBLISH_FAILED") from error
        return result
    finally:
        remove_stage(stage, output, stage_identity)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", type=Path, required=True)
    parser.add_argument("--target", choices=("native", "windows", "web"), required=True)
    parser.add_argument("--entry", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--engine", type=Path)
    args = parser.parse_args()

    try:
        result = run_export(args)
    except ExportError as error:
        send("error", code=error.code, message=str(error))
        return 1
    except (BuildError, OSError) as error:
        send("error", code="EXPORT_FAILED", message=str(error))
        return 1
    send("complete", **result)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
