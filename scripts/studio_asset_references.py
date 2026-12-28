"""Reviewed project-local media changes based on saved KAG source positions."""

from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

import caesura_build as build
from studio_diagnostics import _source_files
from studio_localization import _read


_KINDS = {
    "bg": {".png", ".jpg", ".jpeg"},
    "fg": {".png", ".jpg", ".jpeg"},
    "bgm": {".wav", ".ogg", ".mp3", ".flac"},
    "se": {".wav", ".ogg", ".mp3", ".flac"},
    "voice": {".wav", ".ogg", ".mp3", ".flac"},
}
_DISALLOWED = re.compile(r"[\\/:*?\"'<>|$%\x00-\x1f]")
_RESERVED = re.compile(r"(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])\Z", re.I)
_DIGEST = re.compile(r"[0-9a-f]{64}\Z")
_MAX_BYTES = 64 * 1024 * 1024
_MAX_SOURCE = 32 * 1024 * 1024
_MAX_REPORT = 4 * 1024 * 1024


def _portable_name(name):
    return (bool(name) and len(name.encode("utf-8")) <= 255 and not name.endswith((".", " "))
            and not _DISALLOWED.search(name) and not _RESERVED.fullmatch(name.split(".")[0]))


def _relative_asset(path):
    parts = path.split("/")
    if (len(parts) < 3 or parts[0] != "assets" or parts[1] not in _KINDS
        or not all(_portable_name(part) for part in parts)
        or Path(parts[-1]).suffix.lower() not in _KINDS[parts[1]]):
        return None
    return Path(*parts)


def _state(project, old, new):
    build._no_output_links(old)
    if new is not None:
        build._no_output_links(new)
    asset = _read(old, _MAX_BYTES)
    files = {}
    total = 0
    for path in sorted(_source_files(project)):
        if path.suffix.lower() not in (".lua", ".ksn", ".ks"):
            continue
        data = _read(path)
        total += len(data)
        if total > _MAX_SOURCE or len(files) >= 4096:
            raise build.BuildError("The project exceeds the Studio asset review source limit.")
        files[path.relative_to(project).as_posix()] = data
    return asset, files


def _starter_entry(path, content):
    # Only the fixed launch shims shipped with Studio start the author-selected
    # scene without touching media. A single edited byte restores the Lua warning.
    if path != "entry.lua":
        return False
    for template in ("basic", "blank", "showcase"):
        source = build.ROOT / "tools/project_templates" / template / "entry.lua"
        try:
            if source.is_file() and not source.is_symlink() and content == source.read_bytes():
                return True
        except OSError:
            continue
    return False


def _review(project, asset, files, *, allow_starter=False):
    unproven = [{"path": path, "reason": "author_lua_may_reference_asset"}
                for path, data in files.items() if not path.lower().endswith((".ksn", ".ks"))
                and not (allow_starter and _starter_entry(path, data))]
    env = {key: value for key, value in os.environ.items()
           if not key.startswith(("LUA_INIT", "LUA_PATH", "LUA_CPATH"))}
    with tempfile.TemporaryDirectory(prefix="caesura-asset-review-") as scratch_name:
        scratch = Path(scratch_name)
        input_file, output_file = scratch / "request.json", scratch / "report.json"
        scenes = []
        for index, (name, data) in enumerate(files.items()):
            if not name.lower().endswith((".ksn", ".ks")):
                continue
            try:
                data.decode("utf-8")
            except UnicodeDecodeError:
                unproven.append({"path": name, "reason": "invalid_scene_encoding"})
                continue
            path = scratch / str(index)
            path.write_bytes(data)
            scenes.append({"name": name, "file": str(path)})
        input_file.write_text(json.dumps({"asset": asset, "scenes": scenes}, ensure_ascii=False), encoding="utf-8")
        try:
            result = subprocess.run([build.find_lua(), str(build.ROOT / "scripts/studio_asset_references.lua"),
                                     str(input_file), str(output_file)],
                                    cwd=build.ROOT, env=env, capture_output=True, text=True,
                                    encoding="utf-8", timeout=45)
        except subprocess.TimeoutExpired as error:
            raise build.BuildError("Asset reference review exceeded its deadline.") from error
        if result.returncode != 0 or not output_file.is_file():
            raise build.BuildError("The KAG asset reference analyzer failed:\n" + result.stderr[-2000:])
        if output_file.stat().st_size > _MAX_REPORT:
            raise build.BuildError("Asset reference review exceeds the desktop report limit.")
        references, warnings, complete = [], [], False
        with output_file.open("rb") as stream:
            for line in stream:
                if complete:
                    raise build.BuildError("Unexpected extra asset review data.")
                batch = json.loads(line)
                references.extend(batch["references"])
                warnings.extend(batch["unproven"])
                complete = batch.get("final") is True
        if not complete:
            raise build.BuildError("Incomplete asset reference review.")
        return references, [*warnings, *unproven]


def _revision(asset, files, old, new):
    source = [(path, sha256(data).hexdigest()) for path, data in files.items()]
    return sha256(json.dumps([source, sha256(asset).hexdigest(), old, new], ensure_ascii=False).encode()).hexdigest()


def _patched(source, updates):
    # Preflight the exact replacement bytes before presenting the review.
    # Preserve all unselected text and the author's original line endings.
    pieces, cursor, cast_growth = [], 0, 0
    for row in sorted(updates, key=lambda item: item["start"]):
        start, end = row["start"], row["end"]
        original = row["expected"].encode("utf-8")
        if not cursor <= start < end <= len(source) or source[start:end] != original:
            raise build.BuildError("The reviewed reference range no longer matches the scene.")
        value = row["after"]
        if row["command"] in ("ui_theme", "unlock") and len(value.encode("utf-8")) > 1024:
            raise build.BuildError("A title or gallery path exceeds the 1024-byte player limit.")
        if row["command"] == "preload" and "," in value:
            raise build.BuildError("A preload path cannot contain a comma.")
        if row["format"] == "json":
            raw = json.dumps(value, ensure_ascii=False)[1:-1]
            if row["command"] == "ui_theme":
                # Do not terminate the enclosing KAG long string, e.g. ]=].
                raw = raw.replace("]", "\\u005d")
            replacement = raw.encode("utf-8")
            growth = len(replacement) - len(original)
            if row["command"] == "cast":
                cast_growth += growth
                if row["dataBytes"] + cast_growth > 65536:
                    raise build.BuildError("The renamed asset would exceed the cast directory limit.")
            elif row["dataBytes"] + growth > 32768:
                raise build.BuildError("The renamed asset would exceed the UI theme limit.")
        elif row["format"] in ("list", "bare_list"):
            if "]" in value or (row["format"] == "bare_list" and any(c.isspace() for c in value)):
                raise build.BuildError("Choose a name that preserves the preload list delimiters.")
            replacement = value.encode("utf-8")
        else:
            quote = "'" if original.startswith(b"'") else '"'
            replacement = (quote + value + quote).encode("utf-8")
        pieces.extend((source[cursor:start], replacement))
        cursor = end
    pieces.append(source[cursor:])
    if sum(map(len, pieces)) > 2 * 1024 * 1024:
        raise build.BuildError("The renamed scene would exceed the Studio document limit.")
    return b"".join(pieces)


def asset_references(project, asset, *, rename=None, apply=False, expected=None):
    result = {"schema": 1, "oldPath": asset, "newPath": None, "revision": "", "passed": False,
              "applied": False, "retainsOriginal": False, "references": [], "unproven": [], "issues": []}

    def error(code, message):
        result["issues"].append({"severity": "error", "code": code, "message": message})
        result["passed"] = False
        return result

    relative = _relative_asset(asset)
    if relative is None:
        return error("INVALID_ASSET_PATH", "Select a project background, sprite, or audio file.")
    project = project.resolve()
    old_path = project / relative
    new_path = None
    if rename is not None:
        if (not _portable_name(rename) or ".." in rename or Path(rename).suffix.lower() != relative.suffix.lower()
            or rename.casefold() == relative.name.casefold()):
            return error("INVALID_ASSET_NAME", "Use a different filename with the same extension.")
        new_path = old_path.with_name(rename)
        result["newPath"] = new_path.relative_to(project).as_posix()
        if os.path.lexists(new_path):
            return error("ASSET_NAME_CONFLICT", "A project file already uses the requested name.")
    if not os.path.lexists(old_path):
        return error("ASSET_NOT_FOUND", "The selected project asset no longer exists.")
    if apply and (new_path is None or not _DIGEST.fullmatch(expected or "")):
        return error("ASSET_REVIEW_REQUIRED", "Review the rename and its references before applying.")
    payload, files = _state(project, old_path, new_path)
    revision = _revision(payload, files, asset, result["newPath"])
    result["revision"] = revision
    if apply and revision != expected:
        return error("STALE_ASSET_REVIEW", "The project changed. Review the rename again.")
    found, unproven = _review(project, asset, files, allow_starter=rename is None)
    if rename is not None and any(row["command"] == "unlock" for row in found):
        # Existing player saves store the media path itself as the unlock ID.
        # Their bytes are outside this authoring transaction.
        row = next(item for item in found if item["command"] == "unlock")
        unproven.append({"path": row["path"], "line": row["line"], "command": "unlock",
                         "reason": "saved_gallery_path"})
    result["unproven"] = unproven
    result["retainsOriginal"] = bool(unproven)
    updates = {}
    public_fields = ("path", "line", "column", "command", "kind", "before")
    for row in found:
        public = {key: row[key] for key in public_fields}
        if row["kind"] == "rewrite" and new_path is not None:
            row["after"] = public["after"] = result["newPath"]
            updates.setdefault(row["path"], []).append(row)
        result["references"].append(public)
    # The final IPC response adds the new path to every amended location.
    # Refuse before writes if it would be truncated by Studio's output limit.
    if len(json.dumps(result, ensure_ascii=False).encode("utf-8")) + 2 > _MAX_REPORT:
        result["references"], result["unproven"] = [], []
        return error("ASSET_REVIEW_LIMIT", "The asset review is too large. Split the project or use a shorter path.")
    try:
        staged = {name: _patched(files[name], edits) for name, edits in updates.items()}
    except build.BuildError as exc:
        return error("INVALID_REFERENCE_EDIT", str(exc))
    result["passed"] = True
    if not apply:
        return result

    with tempfile.TemporaryDirectory(prefix=".caesura-asset-rename-", dir=project) as temporary:
        stage = Path(temporary)
        staged_asset = stage / "media"
        staged_asset.write_bytes(payload)
        shutil.copymode(old_path, staged_asset)
        writes = [(staged_asset, new_path, None)]
        for index, (name, content) in enumerate(staged.items()):
            file = project / name
            copy = stage / str(index)
            copy.write_bytes(content)
            shutil.copymode(file, copy)
            writes.append((copy, file, sha256(files[name]).hexdigest()))
        if not unproven:
            writes.append((None, old_path, sha256(payload).hexdigest()))
        current, sources = _state(project, old_path, new_path)
        if os.path.lexists(new_path) or _revision(current, sources, asset, result["newPath"]) != revision:
            return error("STALE_ASSET_REVIEW", "The project changed. Review the rename again.")
        build._publish_outputs(writes, no_clobber_files=True)
    result["applied"] = True
    return result
