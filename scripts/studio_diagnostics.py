"""Project diagnostics for the saved workspace, without executing author Lua."""

import hashlib
import os
from pathlib import Path
import stat

import caesura_build as build


_MAX_SCENE_BYTES = 2 * 1024 * 1024
_MAX_PROJECT_SOURCE_BYTES = 32 * 1024 * 1024
_MAX_SCENES = 4096


def _linked(status):
    return stat.S_ISLNK(status.st_mode) or bool(getattr(status, "st_file_attributes", 0) & 0x400)


def _source_files(project, *, visible=False):
    """Follow the package inventory's dev exclusions while refusing linked paths."""
    for directory, folders, names in os.walk(project):
        ignored = build._ignore_junk(directory, folders + names)
        folders[:] = [folder for folder in folders if folder not in ignored and not (visible and folder.startswith("."))
                      and not _linked((Path(directory) / folder).lstat())]
        for name in sorted(names):
            if visible and name.startswith("."):
                continue
            path = Path(directory) / name
            if name not in ignored and (path.suffix.lower() in (".ksn", ".ks", ".lua") or
                                        path == project / "caesura.project.json"):
                yield path


def _plain_media(root, path):
    current = root
    for part in path.parts:
        current /= part
        try:
            status = current.lstat()
        except FileNotFoundError:
            return False
        if _linked(status):
            return False
    return stat.S_ISREG(status.st_mode)


def _asset_path(value):
    if not isinstance(value, str):
        return None
    parts = value.split("/")
    if any(not part or part in (".", "..") or ":" in part or "\\" in part
           or any(ord(ch) < 32 for ch in part) for part in parts):
        return None
    return Path(*parts)


def _scene_bytes(path, limit=_MAX_SCENE_BYTES):
    with path.open("rb") as source:
        return source.read(limit + 1)


def diagnose(project, target, *, engine=None, visible=False, source_hash=None):
    project = project.resolve()
    rows = []
    scenes = []
    source_digests = {}
    names = {}
    source_bytes = 0
    scene_count = 0

    def emit(severity, code, message, scene=None, line=None, column=None):
        relative = names.get(scene)
        row = {"severity": severity, "code": code, "message": message, "target": target}
        if relative is not None:
            row["path"] = relative
        if type(line) is int and line > 0:
            row["line"] = line
            row["column"] = column if type(column) is int and column > 0 else 1
        rows.append(row)

    metadata = project / "caesura.project.json"
    if metadata.is_dir():
        names[str(metadata)] = metadata.name
        emit("error", "PROJECT_FILE_UNSUPPORTED", "The project manifest must be a regular JSON file.", str(metadata))
        return _result(rows, target)
    inventory = sorted(_source_files(project, visible=visible))
    for file in inventory:
        kind = file.suffix.lower()
        key = str(file)
        names[key] = file.relative_to(project).as_posix()
        status = file.lstat()
        if _linked(status) or not stat.S_ISREG(status.st_mode) or (visible and status.st_nlink != 1):
            emit("error", "PROJECT_FILE_UNSUPPORTED", "Use a regular file inside the project.", key)
            if file == metadata:
                # The shared capability checker may never open a linked manifest.
                return _result(rows, target)
            continue
        if kind == ".lua":
            emit("info", "AUTHOR_LUA_UNANALYSED", "Verify the behavior of author Lua in preview.", key)
            continue
        # Charge reads before decoding and hashing. A broken scene still
        # consumes the project's file and byte budgets on every check.
        if kind in (".ksn", ".ks"):
            scene_count += 1
        remaining = _MAX_PROJECT_SOURCE_BYTES - source_bytes
        raw = _scene_bytes(file, min(remaining, _MAX_SCENE_BYTES))
        if scene_count > _MAX_SCENES or len(raw) > remaining:
            emit("error", "PROJECT_TOO_LARGE", "Studio diagnostics exceeded the project source limit.")
            return _result(rows, target)
        source_bytes += len(raw)
        if len(raw) > _MAX_SCENE_BYTES:
            emit("error", "PROJECT_FILE_TOO_LARGE", "Project scripts and metadata are limited to 2 MiB.", key)
            if file == metadata:
                return _result(rows, target)
            continue
        digest = None
        if source_hash is not None:
            digest = hashlib.sha256(raw).digest()
            # Bind a continuation to the same checked scripts and manifest
            # without reading author Lua, linked files or hidden paths.
            source_hash.update(names[key].encode() + b"\0" + digest)
        try:
            raw.decode("utf-8")
        except UnicodeDecodeError:
            emit("error", "PROJECT_FILE_ENCODING", "Save the source as valid UTF-8.", key)
            if file == metadata:
                return _result(rows, target)
            continue
        source_digests[file] = digest or hashlib.sha256(raw).digest()
        if kind in (".ksn", ".ks"):
            scenes.append(file)
    if not scenes:
        emit("error", "NO_SCENES", "Create a .Ksn scene to check this project.")
        return _result(rows, target)

    checked = build.run_capability_check(project, scenes, target, engine=engine, studio_diagnostics=True)
    if sorted(_source_files(project, visible=visible)) != inventory or any(
        hashlib.sha256(_scene_bytes(path)).digest() != digest for path, digest in source_digests.items()
    ):
        raise build.BuildError("Project source changed during diagnostics. Run the check again.")
    if metadata.exists() and metadata not in source_digests:
        raise build.BuildError("Project metadata changed during diagnostics. Run the check again.")

    for item in checked["studio"]["diagnostics"]:
        scene = item["scene"]
        message = item["message"].replace(scene, names.get(scene, "project"))
        emit(item["severity"], item["code"], message, scene, item.get("line"), item.get("column"))

    for group, severity in (("errors", "error"), ("warnings", "warning"), ("not_proven", "info")):
        for item in checked[group]:
            reason = item.get("reason") or item.get("capability", {}).get("reason") or "unknown"
            if reason == "scene_contract_violations":
                continue  # Already emitted as individual KAG diagnostics above.
            feature = item.get("feature") or item.get("capability", {}).get("feature")
            if item.get("decision") == "skip":
                code, message = "TARGET_OPTIONAL_SKIPPED", f"Optional feature {feature} is skipped for {target} ({reason})."
            elif severity == "error" and feature:
                code, message = "TARGET_UNSUPPORTED", f"{target} cannot use {feature} ({reason})."
            elif severity == "error":
                code, message = "TARGET_POLICY_INVALID", f"Check the project capability declaration ({reason})."
            elif severity == "warning":
                code, message = "TARGET_APPROXIMATION", f"{target} uses an approximation for {feature} ({reason})."
            else:
                code, message = "TARGET_UNPROVEN", f"Verify this capability at runtime ({reason})."
            location = item.get("location") or item
            scene = location.get("scene")
            if scene in (None, "project") and metadata in source_digests:
                scene = str(metadata)
            emit(severity, code, message, scene, location.get("line"))

    skipped = {item["feature"] for item in checked["requirements"] if item.get("decision") == "skip"}
    for item in checked["studio"]["media"]:
        if skipped.intersection(item.get("features", [])):
            continue
        reference = item.get("path")
        path = _asset_path(reference)
        scene, line = item["scene"], item.get("line")
        if item["group"] == "dynamic":
            emit("info", "MEDIA_UNPROVEN", "Verify the computed media path in preview.", scene, line)
        elif item["group"] == "invalid" or path is None:
            emit("error", "MEDIA_INVALID_PATH", "Use a regular relative path for this media reference.", scene, line)
        elif not _plain_media(project, path) and not _plain_media(build.ROOT, path):
            emit("error", "MEDIA_NOT_FOUND", f"Media file {reference} could not be found.", scene, line)

    return _result(rows, target)


def _result(rows, target):
    order = {"error": 0, "warning": 1, "info": 2}
    rows.sort(key=lambda row: (order[row["severity"]], row.get("path", ""), row.get("line", 0),
                               row.get("column", 0), row["code"], row["message"]))
    return {
        "schema": 1,
        "target": target,
        "passed": not any(row["severity"] == "error" for row in rows),
        "diagnostics": rows,
    }
