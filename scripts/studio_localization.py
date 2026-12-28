"""Studio translation CSV staging for the runtime's assets/lang dictionaries."""

import csv
from contextlib import contextmanager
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
_MAX_CSV = 2 * 1024 * 1024
_MAX_ROWS = 65536
_MAX_CELL_BYTES = 256 * 1024  # capability_json.MAX_STRING_BYTES
# Leave room for final status flags and the CLI's line ending in the
# localization channel. The ordinary Studio command budget is independent.
_MAX_REPORT = 8 * 1024 * 1024 - 1024
_MAX_SOURCE_TOTAL = 24 * 1024 * 1024
_MAX_SCENES = 4096


class _InputLimit(build.BuildError):
    pass


class _ReportLimit(Exception):
    pass


class _StaleReview(build.BuildError):
    pass


def _read(path, limit=_MAX_FILE):
    status = path.lstat()
    if _linked(status) or not stat.S_ISREG(status.st_mode):
        raise build.BuildError("Select a regular file for localization.")
    with path.open("rb") as stream:
        data = stream.read(limit + 1)
    if len(data) > limit:
        raise _InputLimit("The localization input exceeds its byte limit.")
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
    # csv's default 131072-character field cap is smaller than valid
    # exported source cells. Restore the process setting after this parse.
    previous = csv.field_size_limit(_MAX_CELL_BYTES)
    try:
        return _parse_rows(data)
    finally:
        csv.field_size_limit(previous)


def _parse_rows(data):
    reader = csv.DictReader(io.StringIO(data.decode("utf-8-sig"), newline=""), strict=True)
    fields = tuple(reader.fieldnames or ())
    if fields not in (_FIELDS, _STABLE_FIELDS):
        raise ValueError("Use the Key, Scene, Source, Translation columns from Studio's export.")
    result = {}
    for row in reader:
        if len(result) >= _MAX_ROWS:
            raise ValueError("翻译表行数超过限制，请分表后再预览。")
        if None in row or any(row.get(field) is None for field in fields) or not row["Key"]:
            raise ValueError("Each translation row needs a key, scene, source and translation column.")
        key = row["Key"]
        if key in result:
            raise ValueError("The translation CSV contains a duplicate key.")
        text = row["Translation"]
        if any(len(value.encode("utf-8")) > _MAX_CELL_BYTES for value in row.values()):
            raise ValueError("单个翻译单元格超过 256 KiB，请核对对应行。")
        if any(ord(ch) < 32 for ch in key):
            raise ValueError("A translation key contains an unsupported control character.")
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


@contextmanager
def _publication_lock(folder):
    """Serialize the last revision check and replacement between Studio processes.

    A process exit releases the lock, including a crash during staging. Never
    delete or reuse an existing marker left by another writer.
    """
    if os.name == "nt":
        fd = os.open(folder / ".caesura-locale-publish",
                     os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_TEMPORARY, 0o600)
    else:
        import fcntl
        fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        if os.name != "nt":
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)


def _version(scene_data, target, dict_path, dict_data, csv_data):
    material = [[name, sha256(data).hexdigest()] for name, data in sorted(scene_data.items())]
    # New projects can share the same inherited dictionary. Bind the
    # reviewed destination even when the selected language does not exist.
    material.extend([str(target), str(dict_path), sha256(dict_data).hexdigest() if dict_data is not None else None,
                     sha256(csv_data).hexdigest() if csv_data is not None else None])
    return sha256(json.dumps(material, ensure_ascii=False).encode("utf-8")).hexdigest()


def _lua_report(project, scenes, dictionary, translations):
    env = {key: value for key, value in os.environ.items()
           if not key.startswith(("LUA_INIT", "LUA_PATH", "LUA_CPATH"))}
    with tempfile.TemporaryDirectory(prefix="caesura-localization-") as scratch_name:
        scratch = Path(scratch_name)
        request = {"project": project.name, "sceneCount": len(scenes), "translationCount": len(translations)}
        if dictionary is not None:
            path = scratch / "dictionary.lua"
            path.write_bytes(dictionary)
            request["dictionary"] = str(path)
        path = scratch / "request.jsonl"
        output = scratch / "result.json"
        # Each JSON record fits the strict Lua codec. Analyze them together
        # so a later chapter can still invalidate an earlier ID or alias.
        with path.open("w", encoding="utf-8", newline="\n") as stream:
            stream.write(json.dumps(request, ensure_ascii=False) + "\n")
            for index, (name, data) in enumerate(scenes.items()):
                scene = scratch / str(index)
                scene.write_bytes(data)
                stream.write(json.dumps({"name": name, "file": str(scene)}, ensure_ascii=False) + "\n")
            for entry in translations.items():
                stream.write(json.dumps(entry, ensure_ascii=False) + "\n")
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
        if source.suffix.lower() not in (".ksn", ".ks"):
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
    try:
        return _analyze(project, language, report, export, import_csv, apply, expected)
    except _ReportLimit:
        code = "LOCALIZATION_REPORT_LIMIT"
        message = "翻译报告超过容量，请拆分过长的台词或减少本次翻译条目。"
    except _StaleReview:
        code = "STALE_TRANSLATION_PREVIEW"
        message = "工程、原译文或 CSV 在检查期间发生变化，请重新预览。"
    report.pop("terms", None)
    report.update(passed=False, entries=[], issues=[{"severity": "error", "code": code, "message": message}])
    return report


def _analyze(project, language, report, export, import_csv, apply, expected):
    # A single line may generate many glossary diagnostics. Bound them as
    # they accumulate, before building or publishing a potentially huge report.
    issue_budget = _MAX_REPORT

    def issue(severity, code, message, *, key=None, scene=None):
        nonlocal issue_budget
        item = {"severity": severity, "code": code, "message": message}
        if key:
            item["key"] = key
        if scene:
            item["scene"] = scene
        issue_budget -= len(json.dumps(item, ensure_ascii=False).encode("utf-8")) + 2
        if issue_budget < 0:
            raise _ReportLimit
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
    try:
        raw_csv = _read(csv_file, _MAX_CSV) if csv_file else None
    except _InputLimit:
        issue("error", "TRANSLATION_CSV_LIMIT", "翻译表超过 2 MiB，请保留表头，按章节分表后再预览。")
        return report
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
    revision = _version(source, selected, original_path, existing, raw_csv)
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
                issue("error", "PLACEHOLDER_MISMATCH", "请在译文中保留原文的占位符，数量和名称须一致。",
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
        entry = {"key": key, "scene": scene, "source": text, "previous": previous,
                 "translation": translation, "status": status, "context": row["context"],
                 "token": row["token"], "review": review, "migration": bool(row.get("migrate"))}
        if incoming and incoming["Translation"] and incoming["Translation"] != translation:
            # Show the exact rejected CSV cell without treating it as playable text.
            entry["rejected"] = incoming["Translation"]
        report["entries"].append(entry)
    for key in sorted(set(pending) - known):
        issue("error", "STALE_TRANSLATION_ROW", "This CSV row no longer exists in the saved project.", key=key)

    def validate_revision():
        try:
            current_source = _sources(project)
            current_csv = _read(csv_file, _MAX_CSV) if csv_file else None
            current_path, current = _read_existing(project, language)
        except (FileNotFoundError, _InputLimit) as error:
            raise _StaleReview from error
        if _version(current_source, selected, current_path, current, current_csv) != revision:
            raise _StaleReview

    if len(json.dumps(report, ensure_ascii=False).encode("utf-8")) > _MAX_REPORT:
        raise _ReportLimit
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
    elif raw_csv is not None and not changed:
        validate_revision()
        report["unchanged"] = True
    elif raw_csv is not None:
        payload = ("-- Caesura Studio line translations\nreturn " + _dictionary_lua(dictionary) + "\n").encode("utf-8")
        if len(payload) > _MAX_FILE:
            issue("error", "LANGUAGE_SIZE_LIMIT", "应用后的语言文件将超过 2 MiB，请缩短译文并核对旧字典。")
            report["passed"] = False
            return report
        if not apply:
            return report
        validate_revision()
        _asset_lang(project, language)
        if selected.exists() and not selected.lstat().st_mode & 0o222:
            issue("error", "LANGUAGE_READ_ONLY", "The selected language file is read-only.")
            report["passed"] = False
            return report
        selected.parent.mkdir(parents=True, exist_ok=True)
        try:
            with _publication_lock(selected.parent):
                # An absent locale (possibly inheriting the engine's default)
                # must never replace another writer's newly created dictionary.
                replace = original_path == selected and existing is not None
                _write_atomic(selected, payload, replace=replace, guard=validate_revision)
        except (FileExistsError, BlockingIOError):
            issue("error", "TRANSLATION_BUSY", "其他窗口正在写入译文，请稍后重新预览。")
            report["passed"] = False
            return report
        report["applied"] = True
    return report
