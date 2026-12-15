"""Studio translation CSV staging for the runtime's assets/lang dictionaries."""

import csv
from hashlib import sha256
import io
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile

import caesura_build as build
from studio_diagnostics import _linked, _source_files


_FIELDS = ("Key", "Scene", "Source", "Translation")
_STABLE_FIELDS = (*_FIELDS, "Language", "Context", "Review")
_LOCALE = re.compile(r"[A-Za-z][A-Za-z0-9_-]{0,31}\Z")
_RESERVED = re.compile(r"(?:con|prn|aux|nul|com[0-9]|lpt[0-9])\Z", re.I)
_DIGEST = re.compile(r"[0-9a-f]{64}\Z")
_MAX_FILE = 2 * 1024 * 1024
_MAX_CSV = 768 * 1024
_MAX_SOURCE_TOTAL = 24 * 1024 * 1024
_MAX_SCENES = 4096


def _read(path, limit=_MAX_FILE):
    status = path.lstat()
    if _linked(status) or not stat.S_ISREG(status.st_mode):
        raise build.BuildError("Select a regular file for localization.")
    with path.open("rb") as stream:
        data = stream.read(limit + 1)
    if len(data) > limit:
        raise build.BuildError("The localization input exceeds its byte limit.")
    return data


def _asset_lang(project, language):
    root = project
    parts = ("assets", "lang", language + ".lua")
    for index, part in enumerate(parts):
        root = root / part
        try:
            status = root.lstat()
        except FileNotFoundError:
            continue
        if _linked(status) or (index < 2 and not stat.S_ISDIR(status.st_mode)):
            raise build.BuildError("The project localization path must stay inside assets/lang.")
        if index == 2 and not stat.S_ISREG(status.st_mode):
            raise build.BuildError("The language dictionary must be a regular file.")
    return root


def _csv_entries(data):
    reader = csv.DictReader(io.StringIO(data.decode("utf-8-sig"), newline=""), strict=True)
    fields = tuple(reader.fieldnames or ())
    if fields not in (_FIELDS, _STABLE_FIELDS):
        raise ValueError("Use the Key, Scene, Source, Translation columns from Studio's export.")
    result = {}
    for row in reader:
        if None in row or any(row.get(field) is None for field in fields) or not row["Key"]:
            raise ValueError("Each translation row needs a key, scene, source and translation column.")
        key = row["Key"]
        if key in result:
            raise ValueError("The translation CSV contains a duplicate key.")
        text = row["Translation"]
        if any(ord(ch) < 32 and ch not in "\t\r\n" for ch in text):
            raise ValueError("A translation contains an unsupported control character.")
        result[key] = row
    return result


def _lua_string(value):
    fixed = {"\\": "\\\\", '"': '\\"', "\n": "\\n", "\r": "\\r", "\t": "\\t"}
    return '"' + "".join(fixed.get(ch, "\\%03d" % ord(ch) if ord(ch) < 32 else ch)
                         for ch in value) + '"'


def _dictionary_lua(dictionary, depth=0):
    if isinstance(dictionary, str):
        return _lua_string(dictionary)
    if type(dictionary) in (int, float):
        return json.dumps(dictionary, allow_nan=False)
    indent = "  " * depth
    contents = "".join(
        indent + "  [" + _lua_string(key) + "] = " + _dictionary_lua(dictionary[key], depth + 1) + ",\n"
        for key in sorted(dictionary)
    )
    return "{\n" + contents + indent + "}"


def _write_atomic(target, payload, *, replace, guard=lambda: None):
    descriptor, name = tempfile.mkstemp(prefix=".caesura-locale-", dir=target.parent)
    stage = Path(name)
    try:
        with os.fdopen(descriptor, "wb") as output:
            output.write(payload)
            output.flush()
            os.fsync(output.fileno())
        guard()
        if replace:
            os.replace(stage, target)
        elif os.name == "nt":
            os.rename(stage, target)
        else:
            os.link(stage, target)
    finally:
        stage.unlink(missing_ok=True)


def _version(scene_data, dict_path, dict_data, csv_data):
    material = [[name, sha256(data).hexdigest()] for name, data in sorted(scene_data.items())]
    material.extend([str(dict_path), sha256(dict_data or b"").hexdigest(),
                     sha256(csv_data or b"").hexdigest()])
    return sha256(json.dumps(material, ensure_ascii=False).encode("utf-8")).hexdigest()


def _lua_report(project, scenes, dictionary, translations):
    env = {key: value for key, value in os.environ.items()
           if not key.startswith(("LUA_INIT", "LUA_PATH", "LUA_CPATH"))}
    with tempfile.TemporaryDirectory(prefix="caesura-localization-") as scratch_name:
        scratch = Path(scratch_name)
        request = {"project": project.name, "scenes": [], "translations": translations}
        for index, (name, data) in enumerate(scenes.items()):
            path = scratch / str(index)
            path.write_bytes(data)
            request["scenes"].append({"name": name, "file": str(path)})
        if dictionary is not None:
            path = scratch / "dictionary.lua"
            path.write_bytes(dictionary)
            request["dictionary"] = str(path)
        path = scratch / "request.json"
        output = scratch / "result.json"
        path.write_text(json.dumps(request, ensure_ascii=False), encoding="utf-8")
        try:
            result = subprocess.run([build.find_lua(), str(build.ROOT / "scripts/studio_localization.lua"), str(path), str(output)],
                                    cwd=build.ROOT, env=env, capture_output=True, text=True,
                                    encoding="utf-8", timeout=45)
        except subprocess.TimeoutExpired as error:
            raise build.BuildError("Localization analysis exceeded its deadline.") from error
        if result.returncode != 0:
            raise build.BuildError("The runtime localization analyzer failed:\n" + result.stderr[-2000:])
        return json.loads(output.read_text(encoding="utf-8"))


def _sources(project):
    state = {}
    total = 0
    for source in sorted(_source_files(project)):
        if source.suffix.lower() != ".ks":
            continue
        data = _read(source)
        total += len(data)
        if total > _MAX_SOURCE_TOTAL or len(state) >= _MAX_SCENES:
            raise build.BuildError("The project exceeds the Studio localization scan limit.")
        state[source.relative_to(project).as_posix()] = data
    return state


def _read_existing(project, language):
    selected = _asset_lang(project, language)
    if selected.exists():
        return selected, _read(selected)
    fallback = build.ROOT / "assets/lang" / selected.name
    if fallback.exists():
        return fallback, _read(fallback)
    return selected, None


def localize(project, language, *, export=None, import_csv=None, apply=False, expected=None):
    report = {"schema": 1, "language": language, "targetPath": "", "revision": "",
              "passed": False, "applied": False, "entries": [], "issues": []}

    def issue(severity, code, message, *, key=None, scene=None):
        item = {"severity": severity, "code": code, "message": message}
        if key:
            item["key"] = key
        if scene:
            item["scene"] = scene
        report["issues"].append(item)

    if not _LOCALE.fullmatch(language) or _RESERVED.fullmatch(language):
        issue("error", "INVALID_LANGUAGE", "Choose a language code such as ja or fr-CA.")
        return report
    project = project.resolve()
    report["targetPath"] = f"assets/lang/{language}.lua"
    selected = _asset_lang(project, language)
    original_path, existing = _read_existing(project, language)
    source = _sources(project)
    csv_file = Path(import_csv).absolute() if import_csv else None
    raw_csv = _read(csv_file, _MAX_CSV) if csv_file else None
    if raw_csv is None:
        pending = {}
    else:
        try:
            pending = _csv_entries(raw_csv)
        except (UnicodeError, ValueError, csv.Error) as error:
            issue("error", "INVALID_TRANSLATION_CSV", str(error))
            return report
    if apply and (raw_csv is None or not _DIGEST.fullmatch(expected or "")):
        issue("error", "PREVIEW_REQUIRED", "Preview this translation CSV before applying it.")
        return report
    revision = _version(source, original_path, existing, raw_csv)
    report["revision"] = revision
    if apply and expected != revision:
        issue("error", "STALE_TRANSLATION_PREVIEW", "Project or translation data changed. Preview it again.")
        return report

    raw = _lua_report(project, source, existing, {key: row["Translation"] for key, row in pending.items()})
    if raw.get("problem"):
        message = ("单条台词或工程翻译报告超过容量，请拆分后重试。"
                   if raw["problem"] == "LOCALIZATION_REPORT_LIMIT"
                   else "Save the language dictionary as a literal Lua data table.")
        issue("error", raw["problem"], message)
        return report
    for problem in raw["issues"]:
        code = problem["code"]
        message = {
            "SCENE_PARSE_FAILED": "Fix the KAG syntax before translating this scene.",
            "TRANSLATION_KEY_COLLISION": "Two lines share the same runtime translation key.",
            "TRANSLATION_ALIAS_CONFLICT": "An earlier locale gives native and Web different translations.",
            "INVALID_LINE_ID": "台词标识无效、重复声明或位于宏中，请回到源码检查。",
            "DUPLICATE_LINE_ID": "多条台词使用相同标识，请为副本分配新标识。",
            "TRANSLATION_SOURCE_CHANGED": "原文已经修改。旧译文保留供对照，重新确认前不用于播放。",
            "TRANSLATION_AMBIGUOUS_LEGACY": "有多句共用旧译文，请按章节和上下文逐句确认。",
            "TRANSLATION_MIGRATION_AVAILABLE": "该旧译文唯一匹配原文及来源，导入确认后保存到新标识。",
            "TRANSLATION_LEGACY_REPEAT": "同章的重句共用旧翻译键。请先分配独立台词标识。",
        }[code]
        warnings = {"TRANSLATION_ALIAS_CONFLICT", "TRANSLATION_SOURCE_CHANGED",
                    "TRANSLATION_AMBIGUOUS_LEGACY", "TRANSLATION_LEGACY_REPEAT"}
        severity = "info" if code == "TRANSLATION_MIGRATION_AVAILABLE" else ("warning" if code in warnings else "error")
        issue(severity,
              code, message, key=problem.get("key"), scene=problem.get("scene"))

    if not source:
        issue("warning", "NO_SCENES", "Create a scene before exporting a translation CSV.")
    dictionary = raw["dictionary"]
    lines = dictionary["lines"]
    known = set()
    changed = False
    terms = dictionary.get("__studio_terms", {})
    if not isinstance(terms, dict) or any(not isinstance(v, str) for v in terms.values()):
        issue("error", "LANGUAGE_FORMAT_UNSUPPORTED", "术语表必须只包含原文和译文。")
        return report
    incoming_terms = {}
    for key, row in pending.items():
        if (key.startswith("@line:") or row.get("Language")) and row.get("Language") != language:
            issue("error", "TRANSLATION_LOCALE_MISMATCH", "CSV 的语种与当前目标不一致。", key=key)
        if not key.startswith("@term:"):
            continue
        known.add(key)
        term, value = row["Source"].strip(), row["Translation"].strip()
        if (row["Scene"] != language or not term or not value or len(term) > 128 or len(value) > 256
                or any(ord(c) < 32 for c in term + value) or term in incoming_terms):
            issue("error", "TRANSLATION_TERM_CONFLICT", "请核对术语的语种、原词、译法和重复项。", key=key)
        else:
            incoming_terms[term] = value
    if len(set(terms) | set(incoming_terms)) > 512:
        issue("error", "TRANSLATION_TERM_LIMIT", "单个语种的术语表最多包含 512 项。")
        return report
    for term, value in incoming_terms.items():
        if terms.get(term) != value:
            changed = True
            terms[term] = value
    if terms:
        dictionary["__studio_terms"] = terms
        report["terms"] = [{"source": term, "translation": value} for term, value in sorted(terms.items())]
    for row in raw["entries"]:
        key, scene, text = row["key"], row["scene"], row["source"]
        known.add(key)
        previous = row["previous"]
        translation = "" if row.get("review") else previous
        incoming = pending.get(key)
        if incoming:
            proposed = incoming["Translation"]
            if (incoming["Source"] != text or (not row.get("id") and incoming["Scene"] != scene)
                    or (incoming.get("Context") and incoming["Context"] != row["context"])):
                issue("error", "STALE_TRANSLATION_ROW", "The CSV line no longer matches the saved scene.",
                      key=key, scene=scene)
            elif proposed and row["dynamic"]:
                issue("error", "DYNAMIC_TRANSLATION", "Translate computed dialogue in its source expression.",
                      key=key, scene=scene)
            elif proposed and row.get("review") and incoming.get("Review") != "confirmed":
                issue("error", "TRANSLATION_REVIEW_REQUIRED",
                      "原文已修改或旧译文对应多条台词，逐句核对后请将 Review 填为 confirmed。",
                      key=key, scene=scene)
            elif proposed and (row["proposed_dynamic"] or row["proposed_placeholders"] != row["placeholders"]):
                issue("error", "PLACEHOLDER_MISMATCH", "Keep the original named placeholders in the translation.",
                      key=key, scene=scene)
            elif proposed:
                translation = proposed
                expansion = dictionary.setdefault("__studio_expand_lines", {})
                portable = dictionary.setdefault("__studio_portable_lines", {})
                if not isinstance(expansion, dict) or not isinstance(portable, dict):
                    issue("error", "LANGUAGE_FORMAT_UNSUPPORTED", "The Studio placeholder metadata must be a table.")
                    continue
                if row.get("id"):
                    originals = dictionary.setdefault("__studio_line_source", {})
                    if originals.get(key) != text:
                        originals[key] = text
                        changed = True
                elif portable.get(key) != 1:
                    portable[key] = 1
                    changed = True
                for alias in row["aliases"]:
                    if lines.get(alias) != proposed:
                        lines[alias] = proposed
                        changed = True
                    if row["placeholders"] and expansion.get(alias) != 1:
                        expansion[alias] = 1
                        changed = True
        for term, value in terms.items():
            if term in text and translation and value not in translation:
                issue("error" if incoming else "warning", "TRANSLATION_TERM_MISMATCH",
                      f"请核对术语“{term}”的译法“{value}”。", key=key, scene=scene)
        if row.get("overflow"):
            issue("warning", "TRANSLATION_OVERFLOW", "按 1280×720、字号 24 估算超过四行，请预览实际换行。",
                  key=key, scene=scene)
        review = bool(row.get("review") and not translation)
        status = "unproven" if row["dynamic"] or review else ("translated" if translation else "missing")
        if status == "missing":
            issue("warning", "TRANSLATION_MISSING", "This line has no selected-language translation.",
                  key=key, scene=scene)
        if row["dynamic"]:
            issue("info", "DYNAMIC_TRANSLATION", "Preview the computed dialogue in the game.", key=key, scene=scene)
        report["entries"].append({"key": key, "scene": scene, "source": text, "previous": previous,
                                  "translation": translation, "status": status, "context": row["context"],
                                  "token": row["token"], "review": review, "migration": bool(row.get("migrate"))})
    for key in sorted(set(pending) - known):
        issue("error", "STALE_TRANSLATION_ROW", "This CSV row no longer exists in the saved project.", key=key)

    def validate_revision():
        current_path, current = _read_existing(project, language)
        current_csv = _read(csv_file, _MAX_CSV) if csv_file else None
        if _version(_sources(project), current_path, current, current_csv) != revision:
            raise build.BuildError("Project or translation data changed before publication.")

    report["passed"] = not any(item["severity"] == "error" for item in report["issues"])
    if not report["passed"]:
        return report
    if export:
        output = io.StringIO(newline="")
        writer = csv.writer(output)
        extended = bool(terms) or any(entry["key"].startswith("@line:") for entry in report["entries"])
        writer.writerow(_STABLE_FIELDS if extended else _FIELDS)
        for entry in report["entries"]:
            columns = [entry[field] for field in ("key", "scene", "source", "translation")]
            if extended:
                columns.extend([language, entry["context"],
                                "review" if entry["review"] else ("migrate" if entry["migration"] else "")])
            writer.writerow(columns)
        for term, value in sorted(terms.items()):
            writer.writerow(["@term:" + sha256(term.encode()).hexdigest()[:24], language, term, value, language, "", ""])
        payload = output.getvalue().encode("utf-8-sig")
        if len(payload) > _MAX_CSV:
            issue("error", "TRANSLATION_CSV_LIMIT", "译文表超过导入容量，未写入文件。")
            report["passed"] = False
            return report
        try:
            _write_atomic(Path(export).absolute(), payload,
                          replace=False, guard=validate_revision)
        except FileExistsError:
            issue("error", "CSV_ALREADY_EXISTS", "Choose a new CSV file name.")
            report["passed"] = False
        else:
            report["exported"] = True
    elif apply and changed:
        validate_revision()
        selected = _asset_lang(project, language)
        if selected.exists() and not selected.lstat().st_mode & 0o222:
            issue("error", "LANGUAGE_READ_ONLY", "The selected language file is read-only.")
            report["passed"] = False
            return report
        selected.parent.mkdir(parents=True, exist_ok=True)
        payload = ("-- Caesura Studio line translations\nreturn " + _dictionary_lua(dictionary) + "\n").encode("utf-8")
        if len(payload) > _MAX_FILE:
            issue("error", "LANGUAGE_SIZE_LIMIT", "译文超过语言文件的大小上限。")
            report["passed"] = False
            return report
        _write_atomic(selected, payload, replace=True, guard=validate_revision)
        report["applied"] = True
    return report
