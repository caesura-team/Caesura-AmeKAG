"""Convert a legacy KAG project into a separate, no-clobber Studio project."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import unicodedata

from caesura_build import (BuildError, _file_sha256, _no_output_links, _output_tree,
                           _reserve_output_directory)
from studio_export import (CREATE_PREFIX, MAX_STORY, ProjectError, _expect_folder, _output_directory,
                           _project_name, _publish_project, _studio_folder_id, remove_stage)

SCENE = ".Ksn"
RECEIPT = ".caesura-ksn-import.json"
MANIFEST = "caesura.project.json"
# Consume complete quoted fields, so a target= inside a line of dialogue
# cannot be mistaken for a link. Only literal file references are migrated.
_QUOTED = r'''(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*')'''
_TOKEN = re.compile(r'"""|\[iscript\]|\[|;|(?m:^@)')
_TEXT_END = re.compile(r"[\r\n\[]")
_NEWLINE = re.compile(r"[\r\n]")
_SCRIPT_END = re.compile(r"\[/?endscript\]")
_SPACE = re.compile(r"[ \t\r\n]*")
_LINE_SPACE = re.compile(r"[ \t]*")
_TAG = re.compile(r"[ \t\r\n]*([a-zA-Z_][a-zA-Z_0-9]*)")
_KEY = re.compile(r"([a-zA-Z_][a-zA-Z_0-9.]*)[ \t\r\n]*=[ \t\r\n]*")
_BARE = re.compile(r"[^ \t\r\n\]]+")
_LONG = re.compile(r"\[(=+)\[")
_LUA = re.compile(r'--\[(=*)\[.*?\]\1\]|--[^\r\n]*|\[(=*)\[.*?\]\2\]|' + _QUOTED, re.DOTALL)
_LUA_PATH = re.compile(r"(?:\b(?:start|load_scene|load_tokens|jump|call|file_exists|open)\s*\("
                       r"|\b(?:\w+_)?(?:entry|path|scene|story|filename|script)\s*=)\s*"
                       r"(?:[\w.]+\s*\.\.\s*)?$")


def _rewrite_piece(chunk, rewrite):
    literal = chunk.strip()
    if not literal:
        return chunk
    return chunk.replace(literal, rewrite(literal), 1)


def _fold(path):
    return unicodedata.normalize("NFC", path).casefold()


def _name(path):
    stem, dot, suffix = path.rpartition(".")
    return stem + SCENE if dot and suffix.lower() in ("ks", "ksn") else path


def _digest(data):
    return hashlib.sha256(data).hexdigest()


def _encode(value):
    return (json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode("utf-8")


def _json(data):
    def unique(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ValueError("Repeated key")
        return result
    value = json.loads(data.decode("utf-8-sig"), object_pairs_hook=unique)
    if not isinstance(value, dict):
        raise ProjectError("KSN_INVALID")
    return value


class _References:
    """Resolve literal scene operands only, leaving all other source bytes in place."""

    def __init__(self, mapping):
        self.paths = {_fold(path): dest for path, dest in mapping.items()}

    def path(self, value, *, chapter=False, lua=False):
        name, sep, label = value.partition("::")
        prefix = "./" if name.startswith("./") else "/" if lua and name.startswith("/") else ""
        key = name[len(prefix):]
        if not key or ":" in key or "\\" in key or any(part in ("", ".", "..") for part in key.split("/")):
            return value
        # jump/call/link are relative to assets/script, not to the current file.
        if chapter:
            found = self.paths.get(_fold("assets/script/" + key))
            if found:
                return prefix + found[len("assets/script/"):] + sep + label
        found = self.paths.get(_fold(key))
        return prefix + found + sep + label if found else value

    def _operands(self, text, command, fields):
        if command == "preload" and "type" in fields and text[slice(*fields["type"])] == "scene":
            key = "path" if "path" in fields else "storage"
            if key in fields:
                first, last = fields[key]
                value = re.sub(r"[^,]+", lambda m: _rewrite_piece(m[0], self.path), text[first:last])
                yield first, last, value
            return
        if command not in ("jump", "goto", "call", "link", "sel", "button"):
            return
        priority = ("target", "label", "storage", "1") if command in ("jump", "goto") else ("target", "storage", "1")
        for key in priority:
            if key not in fields:
                continue
            first, last = fields[key]
            reference = text[first:last]
            if reference.startswith("*") and "storage" in fields and key != "storage":
                # Older KAG3 syntax separates a file name from its local label.
                first, last = fields["storage"]
                reference = text[first:last]
            yield first, last, self.path(reference, chapter=command not in ("sel", "button"))
            return

    def _scenes(self, text):
        # KAG has nested literal text (including multiline and long quotes)
        # and raw iscript blocks. Never search their interiors for commands.
        index = 0
        while match := _TOKEN.search(text, index):
            if match[0] == ";":
                # KAG only skips comments between tokens. A semicolon inside
                # ordinary prose is text, including when a command follows.
                between = text[index:match.start()].replace("\r", "\n").rsplit("\n", 1)[-1]
                if not between.lstrip("\ufeff").strip() or re.fullmatch(r"\s*\*[A-Za-z_]\w*\s*", between):
                    newline = _NEWLINE.search(text, match.end())
                    if newline is None:
                        return
                    index = newline.end()
                else:
                    # Consume the remainder of the same text token.
                    boundary = _TEXT_END.search(text, match.end())
                    if not boundary:
                        return
                    index = boundary.start()
                continue
            index = match.end()
            if match[0] == '"""':
                end = text.find('"""', index)
                if end < 0:
                    return
                index = end + 3
                continue
            if match[0] == "[iscript]":
                end = _SCRIPT_END.search(text, index)
                if not end:
                    return
                index = end.end()
                continue
            line = match[0] == "@"
            start = _TAG.match(text, index)
            if not start:
                continue
            command = start[1].lower()
            index = start.end()
            fields = {}
            bare = 0
            while index < len(text):
                space = _LINE_SPACE if line else _SPACE
                index = space.match(text, index).end()
                if index >= len(text) or (line and text[index] in "\r\n") or (not line and text[index] == "]"):
                    if line or index < len(text):
                        yield from self._operands(text, command, fields)
                    index += 1
                    break
                key = _KEY.match(text, index)
                if key:
                    index = key.end()
                    field = key[1]
                else:
                    bare += 1
                    field = str(bare)
                if index >= len(text):
                    return
                if text[index] in "\"'":
                    first = index + 1
                    last = text.find(text[index], first)
                    while last >= 0 and text[last-1] == "\\":
                        last = text.find(text[index], last + 1)
                    if last < 0:
                        return
                    index = last + 1
                elif key and (opening := _LONG.match(text, index)):
                    delim = "]" + opening[1] + "]"
                    first = opening.end()
                    last = text.find(delim, first)
                    if last < 0:
                        return
                    index = last + len(delim)
                else:
                    token = _BARE.match(text, index)
                    if not token:
                        break
                    first, last = token.span()
                    index = last
                fields[field] = (first, last)
                if line and index == len(text):
                    yield from self._operands(text, command, fields)

    def _lua(self, text):
        for token in _LUA.finditer(text):
            if token[0].startswith("--"):
                continue
            # A file name can also be dialogue. Only touch actual loader and
            # path arguments, retaining short quotes and Lua long delimiters.
            if _LUA_PATH.search(text[max(0, token.start()-160):token.start()]):
                edge = token[0].index("[", 1) + 1 if token[0].startswith("[") else 1
                yield token.start()+edge, token.end()-edge, self.path(token[0][edge:-edge], lua=True)

    def rewrite(self, path, data):
        text = data.decode("utf-8")
        if "\0" in text:
            raise ProjectError("KSN_INVALID")
        parts = []
        cursor = 0
        changes = self._lua(text) if path.lower().endswith(".lua") else self._scenes(text)
        for start, end, replacement in changes:
            parts.extend((text[cursor:start], replacement))
            cursor = end
        parts.append(text[cursor:])
        result = "".join(parts).encode("utf-8")
        if len(result) > MAX_STORY:
            raise ProjectError("KSN_INVALID")
        return result


def _snapshot(source, single):
    _no_output_links(source)
    if single:
        if not source.is_file() or source.suffix.lower() not in (".ks", ".ksn"):
            raise ProjectError("KSN_INVALID")
        return {"files": {source.name: _file_sha256(source)}, "directories": []}
    return _output_tree(source, ignore_junk=True, strict_walk=True)


def _mapping(tree):
    mapping = {}
    occupied = {_fold(RECEIPT)}
    for path in tree["directories"] + sorted(tree["files"]):
        target = path
        if path in tree["files"] and path.lower().endswith((".ks", ".ksn")):
            target = mapping[path] = _name(path)
        key = _fold(target)
        if key in occupied:
            raise ProjectError("KSN_CONFLICT")
        occupied.add(key)
    if not mapping:
        raise ProjectError("KSN_INVALID")
    return mapping


def _entry(meta, files, mapping):
    if "entry" in meta:
        key = meta["entry"]
        if not isinstance(key, str) or not key:
            raise ProjectError("KSN_INVALID")
        key = key.replace("\\", "/").removeprefix("./")
        if key in files and key.lower().endswith(".lua"):
            return key
        for path, target in mapping.items():
            if _fold(key) in (_fold(path), _fold(target)):
                return target
        raise ProjectError("KSN_INVALID")
    return min(mapping.values(), key=lambda item: (item != "story.Ksn", item.count("/"), item))


def _reuse(target, origin, fingerprint):
    _no_output_links(target / RECEIPT)
    identity = _studio_folder_id(target.stat())
    marker = target / RECEIPT
    if not marker.is_file() or marker.stat().st_size > 4096:
        raise ProjectError("PROJECT_EXISTS")
    try:
        info = _json(marker.read_bytes())
    except (ProjectError, ValueError, OSError, RecursionError) as error:
        raise ProjectError("PROJECT_EXISTS") from error
    if info.get("origin") != origin or info.get("folderId") != identity or info.get("schema") != 1:
        raise ProjectError("PROJECT_EXISTS")
    if info.get("snapshot") != fingerprint:
        raise ProjectError("PROJECT_CHANGED")
    return identity


def _populate(stage, folder, tree, mapping, default_name, receipt):
    refs = _References(mapping)
    expected = {"files": {}, "directories": tree["directories"]}

    def write(name, data):
        with (stage / name).open("xb") as writer:
            writer.write(data)
        expected["files"][name] = _digest(data)

    for name in tree["directories"]:
        _no_output_links((stage / name).parent)
        (stage / name).mkdir()
    manifest = {"name": default_name}
    for name, digest in tree["files"].items():
        src = folder / name
        dst = mapping.get(name, name)
        _no_output_links(src)
        _no_output_links((stage / dst).parent)
        with src.open("rb") as reader:
            if not os.path.samestat(src.lstat(), os.fstat(reader.fileno())):
                raise ProjectError("PROJECT_CHANGED")
            if name != MANIFEST and name not in mapping and not name.lower().endswith(".lua"):
                with (stage / dst).open("xb") as writer:
                    shutil.copyfileobj(reader, writer)
                expected["files"][dst] = digest
                continue
            data = reader.read(MAX_STORY + 1)
        if len(data) > MAX_STORY:
            raise ProjectError("KSN_INVALID")
        if _digest(data) != digest:
            raise ProjectError("PROJECT_CHANGED")
        if name == MANIFEST:
            manifest = _json(data)
        else:
            write(dst, refs.rewrite(name, data))
    manifest["entry"] = _entry(manifest, tree["files"], mapping)
    write(MANIFEST, _encode(manifest))
    write(RECEIPT, _encode(receipt))
    if _output_tree(stage) != expected:
        raise ProjectError("PROJECT_CHANGED")


def import_ks(source, requested, *, expected_source=None, expected_parent=None, fresh=False):
    """Pin both directories. Publish once, or reuse an edited copy of the same snapshot."""
    source = Path(os.path.abspath(source))
    requested = Path(os.path.abspath(requested))
    _project_name(requested.name, requested)
    _no_output_links(source)
    single = not source.is_dir()
    folder = source.parent if single else source
    owner = folder.stat()
    _expect_folder(owner, expected_source)
    parent = _output_directory(requested.parent)
    parent_state = parent.stat()
    _expect_folder(parent_state, expected_parent)
    target = parent / requested.name
    _no_output_links(target)
    if (not single and target.is_relative_to(folder)) or source.is_relative_to(target):
        raise ProjectError("KSN_INVALID")
    tree = _snapshot(source, single)
    mapping = _mapping(tree)
    origin = _digest(_encode([_studio_folder_id(owner), source.name if single else None]))
    fingerprint = _digest(_encode([sorted(tree["directories"]), sorted(tree["files"].items())]))
    if os.path.lexists(target):
        if fresh:
            raise ProjectError("PROJECT_EXISTS")
        return _reuse(target, origin, fingerprint)
    stage = _reserve_output_directory(parent, CREATE_PREFIX)
    reservation = stage.stat()
    identity = _studio_folder_id(reservation)
    try:
        _populate(stage, folder, tree, mapping, source.stem if single else source.name,
                  {"schema": 1, "origin": origin, "snapshot": fingerprint, "folderId": identity})
        if (_snapshot(source, single) != tree or not os.path.samestat(folder.stat(), owner)
                or not os.path.samestat(parent.stat(), parent_state)
                or not os.path.samestat(stage.stat(), reservation)):
            raise ProjectError("PROJECT_CHANGED")
        _no_output_links(target)
        try:
            _publish_project(stage, target)
        except FileExistsError as error:
            raise ProjectError("PROJECT_EXISTS") from error
        return identity
    except BaseException:
        remove_stage(stage, parent, (reservation.st_dev, reservation.st_ino), CREATE_PREFIX)
        raise
