#!/usr/bin/env python3
"""Cooperate with Studio across safe gates, then promote verified game outputs."""

import argparse
from datetime import datetime, timezone
import errno
import hashlib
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
    ROOT, BuildError, _file_sha256, _no_output_links, _output_state, _output_tree, _player_assets,
    _prepare_out, _prepare_zip, _publish_outputs, _reserve_output_directory, _zip_receipt, find_engine,
    find_lua, find_node, resolve_project, runtime_libs,
)


STAGE_PREFIX = ".caesura-studio-export-"
CREATE_PREFIX = ".caesura-studio-create-"
MAX_STORY = 2 * 1024 * 1024  # StudioWorkspace's document limit in UTF-8 bytes.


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


def _output_directory(selected):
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
    return selected.resolve()


def prepare_output(selected, project):
    output = _output_directory(selected)
    if output.is_relative_to(project) or output.is_relative_to(ROOT):
        raise ExportError("INVALID_OUTPUT", "Choose an export folder outside the project and Studio installation.")
    output.mkdir(parents=True, exist_ok=True)
    _no_output_links(output)
    return output


def snapshot_inputs(project, engine, target, *, warn_media=False):
    web = target == "web"
    result = {
        "delivery_web": web,
        "project": _output_tree(project, player=True, web=web),
        "project_assets": _player_assets(project / "assets", web, warn_media=warn_media),
        "shared_assets": _player_assets(ROOT / "assets", web),
        "runtime": _output_tree(ROOT / "scripts", ignore_junk=True),
        "license": _output_state(ROOT / "LICENSE"),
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
    return _copy_project(project, frozen, inputs)


def _copy_project(project, frozen, inputs):
    tree = inputs["project"]
    directories, files = set(tree["directories"]), set(tree["files"])
    assets = inputs["project_assets"]
    if isinstance(assets, dict):
        # Creation and duplication retain their original authoring contract.
        # Export snapshots already exclude local/private inputs.
        directories.update("assets/" + name for name in assets["directories"])
        files.update("assets/" + name for name in assets["files"])

    # Parents are already inventoried and sorted before their children.
    # Never merge an unexpected directory or truncate an existing hard link.
    for name in sorted(directories):
        directory = frozen / name
        _no_output_links(directory.parent)
        directory.mkdir()
    for name in sorted(files):
        source = project / name
        destination = frozen / name
        _no_output_links(source)
        _no_output_links(destination.parent)
        with source.open("rb") as reader:
            if not os.path.samestat(source.lstat(), os.fstat(reader.fileno())):
                raise ExportError("INPUT_CHANGED", "The source changed while copying the project.")
            with destination.open("xb") as writer:
                shutil.copyfileobj(reader, writer)

    if "delivery_web" in inputs:
        web = inputs["delivery_web"]
        observed = _output_tree(frozen, player=True, web=web, require_approved=True)
        media = _player_assets(frozen / "assets", web)
    else:
        observed = _output_tree(frozen, ignore_junk=True)
        media = _output_state(frozen / "assets")
    if observed != tree or media != assets:
        raise ExportError("INPUT_CHANGED", "The project changed while it was being copied. Export again.")
    return frozen


def validate_candidate(directory, archive, kind):
    native = kind == "caesura-native-output"
    if kind not in ("caesura-native-output", "caesura-web-output") or archive.suffix.lower() != ".zip":
        raise ExportError("VERIFY_FAILED", "Unknown Studio ZIP format.")
    required = ("BUILD-INFO.json", ".caesura-output.json") if native else (
        "index.html", "capabilities-build.json", ".caesura-output.json",
    )
    if not all((directory / file).is_file() for file in required):
        raise ExportError("VERIFY_FAILED", "The completed package is missing required files.")
    candidate = _prepare_out(directory, kind=kind)
    if (directory / "assets").is_dir():
        _output_tree(directory / "assets", assets=True, web=not native, require_approved=True)
    if native and (directory / "projects").is_dir():
        for game in (directory / "projects").iterdir():
            if not game.is_dir():
                raise ExportError("VERIFY_FAILED", "Unexpected item in the project payload.")
            _output_tree(game, player=True, require_approved=True)
    digest, receipt = _prepare_zip(archive)
    if not isinstance(digest, str) or not isinstance(receipt, str):
        raise ExportError("VERIFY_FAILED", "The completed package is missing an archive or its receipt.")
    try:
        with zipfile.ZipFile(archive) as package:
            prefix = archive.stem + "/" if native else ""
            expected = {prefix + name: (directory / name, sha) for name, sha in candidate["files"].items()}
            names = package.namelist()
            if len(names) != len(expected) or set(names) != set(expected):
                raise ExportError("VERIFY_FAILED", "ZIP files differ from the complete staged inventory.")
            for member in package.infolist():
                source, digest_expected = expected[member.filename]
                if (member.is_dir() or member.flag_bits & 1 or member.file_size != source.stat().st_size
                        or (member.external_attr >> 16) & 0o170000 not in (0, 0o100000)):
                    raise ExportError("VERIFY_FAILED", "Unexpected member type or size in ZIP.")
                with package.open(member) as stream:
                    digest_actual = hashlib.file_digest(stream, "sha256").hexdigest()
                if digest_actual != digest_expected:
                    raise ExportError("VERIFY_FAILED", "ZIP content differs from the staged files.")
            if native:
                info = json.loads((directory / "BUILD-INFO.json").read_bytes())
                if not isinstance(info, dict) or info.get("dev_mode") is not False:
                    raise ExportError("VERIFY_FAILED", "Player builds must disable developer mode.")
                identity = info.get("identity")
                profile = directory / "caesura.game.json"
                if identity is not None or profile.exists():
                    from studio_game_identity import validate_identity
                    if (not profile.is_file() or validate_identity(identity, required=True) != identity
                            or json.loads(profile.read_bytes()) != {"schema": 1, **identity}):
                        raise ExportError("VERIFY_FAILED", "Player identity differs from the build record.")
    except (zipfile.BadZipFile, ValueError, RuntimeError, OSError) as error:
        raise ExportError("VERIFY_FAILED", "The export did not produce a readable archive.") from error
    return candidate, digest, receipt


def remove_stage(stage, output, identity, prefix=STAGE_PREFIX):
    try:
        _no_output_links(stage)
        observed = stage.stat()
        if not stage.name.startswith(prefix) or stage.resolve().parent != output or (
            observed.st_dev, observed.st_ino
        ) != identity:
            raise OSError("The temporary export location changed.")
        shutil.rmtree(stage)
    except (OSError, BuildError) as error:
        if prefix == STAGE_PREFIX:
            print("[studio] Export scratch retained at %s: %s" % (stage, error), file=sys.stderr)


class ProjectError(Exception):
    messages = {
        "PROJECT_EXISTS": "该位置已有同名文件或文件夹，请更换工程名称。",
        "LOCATION_CHANGED": "文件夹已发生变化，请重新选择工程位置。",
        "KSN_CONFLICT": "转换后有同名剧本或文件。请先处理重名，再重新导入。原件未改动。",
        "KSN_INVALID": "请检查原工程入口、UTF-8 剧本和导入位置。链接、未完成的写入和不安全路径无法导入。",
        "PROJECT_CHANGED": "原工程已变化，未覆盖先前导入的副本。请核对两份工程，再另选目录导入。",
        "INVALID_PROJECT_NAME": "请使用有效的工程名称和与之同名的绝对目标路径。",
        "INVALID_TEMPLATE": "工程模板不完整或不可用，请检查 Studio 安装。",
        "INVALID_STORY": "请检查首幕剧本。只有基础模板支持自定义非空剧本，大小不能超过 2 MiB。",
        "CREATE_FAILED": "无法安全创建工程，请选择可写且支持无覆盖发布的本地目录。",
    }

    def __init__(self, code):
        super().__init__(self.messages[code])
        self.code = code


def _project_name(name, requested):
    try:
        size = len(name.encode("utf-8"))
    except UnicodeError as error:
        raise ProjectError("INVALID_PROJECT_NAME") from error
    stem = name.split(".", 1)[0].rstrip(" ").upper()
    reserved = stem in ("CON", "NUL", "AUX", "PRN", "CLOCK$", "CONIN$", "CONOUT$") or (
        len(stem) == 4 and stem[:3] in ("COM", "LPT") and stem[3] in "0123456789¹²³")
    if (not name or name != name.strip() or name.strip("\ufeff") != name or name.endswith(".") or reserved
            or any(ch in '<>:"/\\|?*' or ord(ch) < 32 or 127 <= ord(ch) <= 159 for ch in name)
            or size > 120 or requested.name != name
            or not requested.is_absolute() or ".." in requested.parts):
        raise ProjectError("INVALID_PROJECT_NAME")


def _studio_story(stream, template):
    def unique(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ValueError
        return result

    try:
        # A single ASCII character may be represented by a six-byte JSON escape.
        limit = MAX_STORY * 6 + 4096
        wire = stream.read(limit + 1)
        if len(wire) > limit:
            raise ValueError
        data = json.loads(wire.decode("utf-8"), object_pairs_hook=unique)
        if (not isinstance(data, dict) or set(data) - {"schema", "story"}
                or type(data.get("schema")) is not int or data["schema"] != 1):
            raise ValueError
        if "story" not in data:
            return None
        story = data["story"]
        if (template != "basic" or not isinstance(story, str) or "\0" in story
                or not story.strip().lstrip("\ufeff").strip()):
            raise ValueError
        encoded = story.encode("utf-8")
        if len(encoded) > MAX_STORY:
            raise ValueError
        return encoded
    except (ValueError, RecursionError) as error:
        raise ProjectError("INVALID_STORY") from error


def _template_inputs(template):
    catalog = ROOT / "tools/project_templates"
    source = catalog / template
    try:
        _no_output_links(catalog / "manifest.json")
        _no_output_links(source)
        registry = json.loads((catalog / "manifest.json").read_text(encoding="utf-8-sig"))
        if not isinstance(registry, dict) or not isinstance(registry.get("templates"), list):
            raise ValueError
        choices = [item.get("dir") for item in registry["templates"]
                   if isinstance(item, dict) and item.get("id") == template]
        if choices != [template]:
            raise ValueError
        inputs = {"project": _output_tree(source, ignore_junk=True), "project_assets": _output_state(source / "assets")}
        def text_file(name):
            if name not in inputs["project"]["files"] or (source / name).stat().st_size > MAX_STORY:
                raise ValueError
            text = (source / name).read_text(encoding="utf-8-sig")
            if not text.strip() or "\0" in text:
                raise ValueError
            return text

        text_file("entry.lua")
        text_file("story.Ksn")
        manifest = json.loads(text_file("caesura.project.json"))
        if (not isinstance(manifest, dict) or manifest.get("template") != template
                or not isinstance(manifest.get("name"), str) or not manifest["name"].strip()
                or manifest.get("entry", "story.Ksn") != "story.Ksn"):
            raise ValueError
        return source, inputs, manifest
    except (OSError, ValueError, RecursionError, BuildError) as error:
        raise ProjectError("INVALID_TEMPLATE") from error


def _publish_project(stage, destination):
    """Publish siblings in one no-replace rename. POSIX rename can replace empty directories."""
    _no_output_links(stage)
    if stage.parent != destination.parent:
        raise ProjectError("CREATE_FAILED")
    if os.name == "nt":
        stage.rename(destination)  # On Windows os.rename refuses existing names.
        return
    import ctypes
    primitives = {"linux": ("renameat2", 1), "darwin": ("renameatx_np", 4)}  # NOREPLACE / EXCL
    if sys.platform not in primitives:
        raise ProjectError("CREATE_FAILED")
    name, flags = primitives[sys.platform]
    rename = getattr(ctypes.CDLL(None, use_errno=True), name, None)
    if rename is None:
        raise ProjectError("CREATE_FAILED")
    rename.argtypes = (ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint)
    rename.restype = ctypes.c_int
    parent = os.open(destination.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        if rename(parent, os.fsencode(stage.name), parent, os.fsencode(destination.name), flags):
            number = ctypes.get_errno()
            raise OSError(number, os.strerror(number))
    finally:
        os.close(parent)


def _studio_folder_key(info):
    # On Windows Python exposes the long volume ID and file ID. The Node
    # desktop host uses the 32-bit volume serial and 64-bit file index.
    dev, ino = info.st_dev, info.st_ino
    if os.name == "nt":
        dev &= 0xffffffff
        ino &= 0xffffffffffffffff
    return f"{dev}:{ino}"


def _studio_folder_id(info):
    return hashlib.sha256(_studio_folder_key(info).encode("ascii")).hexdigest()


def _expect_folder(info, expected):
    if expected is not None and (not info.st_ino or _studio_folder_id(info) != expected):
        raise ProjectError("LOCATION_CHANGED")


def create_project(name, template, requested, stream, expected_parent=None):
    _project_name(name, requested)
    if template not in ("basic", "blank", "showcase"):
        raise ProjectError("INVALID_TEMPLATE")
    story = _studio_story(stream, template)
    parent = _output_directory(requested.parent)
    destination = parent / name
    if os.path.lexists(destination):
        raise ProjectError("PROJECT_EXISTS")
    original_parent = parent.stat()
    _expect_folder(original_parent, expected_parent)
    source, inputs, manifest = _template_inputs(template)
    if parent.is_relative_to(ROOT / "tools/project_templates"):
        raise ProjectError("CREATE_FAILED")
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    manifest.update(name=name, entry="story.Ksn", created=now, modified=now)
    from studio_game_identity import GameIdentityError, new_identity
    try:
        manifest.update(new_identity(name, manifest.get("version", "1.0")))
    except GameIdentityError as error:
        raise ProjectError("INVALID_TEMPLATE") from error
    edits = {"caesura.project.json": (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8")}
    if story is not None:
        edits["story.Ksn"] = story

    _expect_folder(parent.stat(), expected_parent)
    stage = _reserve_output_directory(parent, CREATE_PREFIX)
    identity = stage.stat()
    try:
        try:
            _copy_project(source, stage, inputs)
        except ExportError as error:
            raise ProjectError("CREATE_FAILED") from error
        expected = inputs["project"]
        for relative, content in edits.items():
            _no_output_links(stage)
            replacement = stage / (".new-" + relative)
            with replacement.open("xb") as file:
                file.write(content)
            replacement.replace(stage / relative)
            expected["files"][relative] = hashlib.sha256(content).hexdigest()
        _no_output_links(stage)
        if (not os.path.samestat(parent.stat(), original_parent) or not os.path.samestat(stage.stat(), identity)
                or _output_tree(stage) != expected):
            raise ProjectError("CREATE_FAILED")
        try:
            _publish_project(stage, destination)
        except OSError as error:
            if error.errno in (errno.EEXIST, errno.ENOTEMPTY) or os.path.lexists(destination):
                raise ProjectError("PROJECT_EXISTS") from error
            raise
        return _studio_folder_id(identity)
    except BaseException:
        remove_stage(stage, parent, (identity.st_dev, identity.st_ino), CREATE_PREFIX)
        raise


def duplicate_project(source, requested, *, expected_parent=None, expected_source=None):
    project = resolve_project(str(source))
    requested = Path(os.path.abspath(requested))
    _expect_folder(project.stat(), expected_source)
    if expected_parent is not None:
        _expect_folder(_output_directory(requested.parent).stat(), expected_parent)
        _project_name(requested.name, requested)
    destination = prepare_output(requested.parent, project) / requested.name
    _no_output_links(destination)
    if os.path.lexists(destination):
        raise FileExistsError(errno.EEXIST, "The destination already exists.", str(destination))
    _expect_folder(destination.parent.stat(), expected_parent)
    stage = _reserve_output_directory(destination.parent, CREATE_PREFIX)
    reservation = stage.stat()
    try:
        inputs = {"project": _output_tree(project, ignore_junk=True),
                  "project_assets": _output_state(project / "assets")}
        _copy_project(project, stage, inputs)
        if (_output_tree(project, ignore_junk=True) != inputs["project"]
                or _output_state(project / "assets") != inputs["project_assets"]):
            raise BuildError("The source project changed while making its copy.")
        _expect_folder(project.stat(), expected_source)
        _expect_folder(destination.parent.stat(), expected_parent)
        _no_output_links(destination)
        if not os.path.samestat(stage.stat(), reservation):
            raise BuildError("The new project folder changed while preparing the copy.")
        _publish_project(stage, destination)
    except BaseException:
        remove_stage(stage, destination.parent, (reservation.st_dev, reservation.st_ino), CREATE_PREFIX)
        raise
    return destination if expected_parent is None else _studio_folder_id(reservation)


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
    inputs = snapshot_inputs(project, engine, args.target, warn_media=True)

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
