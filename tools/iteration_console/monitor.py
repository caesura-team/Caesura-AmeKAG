"""Project-scoped local Codex activity. Only normalized metadata leaves this module."""

from collections import deque
from datetime import datetime
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import sqlite3
import time
from urllib.parse import unquote, urlsplit

import feeds

DAY = 86_400_000
QUIET = 180_000
MAX_LINE = 2 * 1024 * 1024
MAX_TAIL = 48 * 1024 * 1024
MAX_THREADS = 20
EVENT_LIMIT = 2400
TOKEN_LIMIT = 3000
ALLOWED = {"CommandExecution", "FileChange", "McpToolCall", "SubAgentActivity", "ImageView", "WebSearch"}
LIFECYCLE = {
    "task_started": ("running", "开始执行"),
    "task_complete": ("completed", "本轮执行结束"),
    "turn_aborted": ("aborted", "本轮已中断"),
    "task_aborted": ("aborted", "本轮已中断"),
}
PRIVATE = re.compile(
    r"(^|/)(\.git|\.ssh|\.env|\.codex|node_modules|\.aws)(/|\.|$)|secret|password|passwd|credential|token|private.key|\.pem$|\.key$|\.p12$|\.pfx$|[\x00-\x1f\u202a-\u202e]",
    re.I,
)
UUID = re.compile(r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}", re.I)


def normalize(path):
    raw = str(path)
    if raw.startswith("file:"):
        url = urlsplit(raw)
        if url.netloc and url.netloc != "localhost":
            return ""
        raw = unquote(url.path)
        if os.name == "nt" and re.match("^/[A-Za-z]:", raw):
            raw = raw[1:]
    return os.path.normcase(os.path.normpath(raw.removeprefix("\\\\?\\"))).replace("\\", "/")


def relative(path, roots):
    if not path:
        return ""
    value = normalize(path)
    for base in roots:
        if value == base:
            return "."
        if value.startswith(base + "/"):
            # Keep casing in the display path even on case-insensitive volumes.
            actual = unquote(str(path)) if str(path).startswith("file:") else str(path)
            n = len(value[len(base) + 1 :].split("/"))
            result = "/".join(os.path.normpath(actual).replace("\\", "/").split("/")[-n:])
            if len(result) <= 200 and not PRIVATE.search(result) and ".." not in result.split("/"):
                return result
            return ""
    return ""


def project_roots(repo):
    roots = {normalize(repo)}
    try:
        worktrees = feeds._run(
            repo, "git", "-c", "core.quotePath=false", "worktree", "list", "--porcelain", "-z"
        )
        for part in worktrees.decode("utf-8").split("\0"):
            if part.startswith("worktree "):
                roots.add(normalize(part[9:]))
    except feeds.READ_ERRORS:
        pass
    return sorted(roots, key=len, reverse=True)


def worktree_state(repo):
    """A separate unassigned Git view includes shell writes, never guessed authorship."""
    rows = []
    try:
        status = feeds._run(
            repo, "git", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"
        )
        for raw in status.split(b"\0"):
            if len(raw) < 4:
                continue
            flags = raw[:2]
            path = raw[3:].decode("utf-8", "replace")
            if len(path) > 200 or PRIVATE.search(path) or ".." in path.split("/"):
                continue
            action = "add" if flags == b"??" or b"A" in flags else "delete" if b"D" in flags else "update"
            rows.append(dict(path=path, action=action))
            if len(rows) > 300:
                break
        return dict(files=rows[:300], limited=len(rows) > 300, error="")
    except feeds.READ_ERRORS:
        return dict(files=[], limited=False, error="无法读取当前工作区")


def stamp(value):
    if isinstance(value, str):
        return int(datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp() * 1000)
    if type(value) not in (int, float):
        return 0
    return int(value if value > 10**11 else value * 1000)


def short(value):
    return sha256(str(value).encode()).hexdigest()[:12]


def valid_count(value):
    return value if type(value) is int and 0 <= value < 10**13 else 0


def clean_label(word):
    if isinstance(word, str) and re.fullmatch(r"[\w.-]{1,60}", word) and not PRIVATE.search(word):
        return word
    return ""


def files_changed(changes, roots):
    records = []
    if not isinstance(changes, dict):
        return records
    for path, info in changes.items():
        if not isinstance(info, dict):
            continue
        name = relative(info.get("move_path") or path, roots)
        if name in ("", "."):
            continue
        action = info.get("type", "update")
        if action not in ("add", "update", "delete"):
            continue
        plus = minus = None
        if info.get("move_path"):
            action = "move"
        if action == "update" and isinstance(info.get("unified_diff"), str):
            diff = info["unified_diff"].splitlines()
            plus = sum(s.startswith("+") and not s.startswith("+++ ") for s in diff)
            minus = sum(s.startswith("-") and not s.startswith("--- ") for s in diff)
        elif action in ("add", "delete") and isinstance(info.get("content"), str):
            lines = len(info["content"].splitlines())
            plus, minus = (lines, 0) if action == "add" else (0, lines)
        records.append(dict(path=name, action=action, added=plus, removed=minus))
        if len(records) >= 60:
            break
    return records


# Match executables, never expose command text, tool arguments or terminal output.
COMMANDS = [
    (
        r"(?:python[\d.]*|py)\b[^\n;]*(?:-m\s+(?:unittest|pytest)\b|test_[\w-]+\.py)|pytest\b",
        "verify",
        "运行 Python 测试",
    ),
    (r"ctest\b|(?:.*[/\\])?caesuratests(?:\.exe)?\b", "verify", "运行引擎测试"),
    (
        r"(?:npm|pnpm|yarn)(?:\.cmd)?\s+(?:run\s+)?(?:test|vitest)\b|(?:npx\s+)?vitest\b",
        "verify",
        "运行自动化测试",
    ),
    (r"(?:npm|pnpm|yarn)(?:\.cmd)?\s+(?:run\s+)?build\b|(?:npx\s+)?vite\s+build\b", "verify", "构建前端"),
    (r"cmake\s+--build\b|msbuild\b|ninja\b", "verify", "编译引擎"),
    (r"cmake\b", "verify", "配置 CMake"),
    (
        r"(?:python[\d.]*|node|npx)\b[^\n;]*(?:playwright|render\.py|interactions\.py)",
        "verify",
        "验证浏览器界面",
    ),
    (r"python[\d.]*\b[^\n;]*(?:--check\b|validat\w+\.py)", "verify", "校验项目配置"),
    (r"git\b[^;\n]*?\bcommit\s+-", "terminal", "创建 Git 提交"),
    (r"git\b[^;\n]*?\bdiff\b", "terminal", "核对代码差异"),
    (r"git\b[^;\n]*?\bstatus\b", "terminal", "检查 Git 状态"),
    (r"git\b", "terminal", "读取 Git 记录"),
    (r"gh\b", "terminal", "调用 GitHub CLI"),
    (r"(?:npm|pnpm|yarn)\s+(?:ci|install|add)\b", "terminal", "安装项目依赖"),
    (r"black\b|(?:npx\s+)?prettier\b", "terminal", "格式化代码"),
    (r"set-content\b|add-content\b|(?:\[.*?file\]::)(?:write|append)", "terminal", "执行文件写入"),
    (r"get-content\b|(?:cat|type|head|tail)\s", "terminal", "读取项目文件"),
    (r"(?:rg|grep|select-string|findstr)\b", "terminal", "检索项目文件"),
    (r"(?:get-childitem|ls|dir)\b", "terminal", "检查目录结构"),
    (r"(?:invoke-restmethod|curl|invoke-webrequest)\b", "terminal", "调用服务接口"),
    (r"(?:python[\d.]*|py)\b", "terminal", "执行 Python 脚本"),
    (r"node\b", "terminal", "执行 Node.js 脚本"),
]
COMMANDS = [
    (re.compile(r"(?im)(?:^|[;|&]\s*)[ \t]*(?:" + pat + ")"), kind, title) for pat, kind, title in COMMANDS
]


def classify_command(item):
    cmd = item.get("command", [])
    if isinstance(cmd, list):
        cmd = (
            " ".join(str(x) for x in cmd[2:] if x is not None)
            if len(cmd) > 2 and str(cmd[1]).lower() in ("-command", "-c", "-lc")
            else " ".join(str(x) for x in cmd)
        )
    if not isinstance(cmd, str):
        return "terminal", "执行终端命令"
    cmd = re.sub(r"(?ms)@['\"]\r?\n.*?^['\"]@", "", cmd[:65536])
    kinds = [(k, n) for rx, k, n in COMMANDS if rx.search(cmd)]
    if not kinds:
        return "terminal", "执行终端命令"
    k, title = kinds[0]
    if title == "执行文件写入":
        name = re.search(r"(?im)(?:^|;)\s*\$target\s*=\s*Join-Path\s+\$pwd\s+'([\w./-]{1,150})'", cmd)
        if name and re.fullmatch(
            r"[\w./-]+\.(?:tsx?|jsx?|py|css|md|html|cpp|h|lua|rs|svg|ks|cmake)", name[1], re.I
        ):
            if (
                not PRIVATE.search(name[1])
                and not name[1].startswith(("/", "."))
                and ".." not in name[1].split("/")
            ):
                title += " · " + name[1]
    if k == "verify":
        more = [n for kind, n in kinds[1:] if kind == "verify"]
        if more:
            title += " · " + more[0]
        result = item.get("aggregated_output")
        if isinstance(result, str):
            count = re.search(r"(?m)^Ran (\d{1,7}) tests? in [\d.]+s", result[-8192:])
            if count:
                title += f" · {count[1]} 项"
                result = result[-8192:][count.end() :]
                if re.match(r"\s*FAILED\b", result):
                    title += "未通过"
                elif re.match(r"\s*OK\b", result):
                    title += "通过"
    return k, title


def describe(item, roots):
    typ = item["type"]
    files = []
    if typ == "CommandExecution":
        kind, title = classify_command(item)
    elif typ == "FileChange":
        kind = "write"
        files = files_changed(item.get("changes"), roots)
        title = files[0]["path"] if files else "提交文件补丁"
        if len(files) > 1:
            title += f" 等 {len(files)} 个文件"
    elif typ == "McpToolCall":
        kind, title = {
            "cua_repl": ("verify", "检查浏览器界面"),
            "codex_app": ("terminal", "查询开发环境"),
            "github": ("terminal", "调用 GitHub 工具"),
        }.get(item.get("server"), ("terminal", "调用外部工具"))
    elif typ == "SubAgentActivity":
        kind = "agent"
        name = clean_label(str(item.get("agent_path") or "").split("/")[-1])
        title = {
            "started": "启动子 Agent",
            "spawned": "启动子 Agent",
            "completed": "子 Agent 执行结束",
            "interacted": "Agent 协作",
            "waiting": "等待子 Agent",
        }.get(item.get("kind"), "Agent 协作")
        if name and name != "root":
            title += " · " + name
    elif typ == "ImageView":
        kind, title = "verify", "检查图像"
    else:
        kind, title = "terminal", "检索外部资料"
    return kind, title, files


class Trace:
    def __init__(self, key, path, agent, born, roots):
        self.key = key
        self.agent = short(key)
        self.path = path
        self.roots = roots
        self.name = clean_label((agent or "").rsplit("/", 1)[-1]) or "主 Agent"
        self.born = born
        self.pos = 0
        self.events = deque(maxlen=EVENT_LIMIT)
        self.usage = deque(maxlen=TOKEN_LIMIT)
        self.seen = set()
        self.turn = ""
        self.since = self.last = 0
        self.state = "quiet"
        self.limited = False
        self.valid = False
        self.modified = 0

    def read(self, now):
        stat = self.path.stat()
        if self.pos and (
            self.pos > stat.st_size or (stat.st_size == self.pos and stat.st_mtime_ns != self.modified)
        ):
            self.__init__(self.key, self.path, self.name, self.born, self.roots)
        if self.pos and stat.st_size == self.pos:
            return
        with self.path.open("rb") as f:
            if self.pos == 0:
                try:
                    first = json.loads(f.readline(MAX_LINE))
                    meta = first["payload"]
                    self.valid = (
                        first["type"] == "session_meta"
                        and meta["id"] == self.key
                        and normalize(meta["cwd"]) in self.roots
                    )
                except (KeyError, TypeError, ValueError):
                    self.valid = False
                if not self.valid:
                    return
                self.pos = f.tell()
            if stat.st_size - self.pos > MAX_TAIL:
                f.seek(stat.st_size - MAX_TAIL)
                while (piece := f.readline(MAX_LINE)) and not piece.endswith(b"\n"):
                    pass
                self.pos = f.tell()
                self.limited = True
            f.seek(self.pos)
            while f.tell() < stat.st_size:
                line = f.readline(MAX_LINE)
                if not line:
                    break
                if not line.endswith(b"\n"):
                    if len(line) < MAX_LINE:
                        break  # A writer may append the rest later.
                    while (piece := f.readline(MAX_LINE)) and not piece.endswith(b"\n"):
                        pass
                    self.pos = f.tell()
                    self.limited = True
                    continue
                self.pos = f.tell()
                head = line[:510]
                # Skip chat, prompts, response items and reasoning without decoding their contents.
                if b'"event_msg"' not in head[:110] and b'"token_usage_record"' not in head[:110]:
                    continue
                if b'"item_completed"' in head and not any(typ in head for typ in TOOL_MARKERS):
                    continue
                if not any(marker in head for marker in RECORD_MARKERS):
                    continue
                try:
                    self.ingest(json.loads(line), now)
                except (ValueError, TypeError, KeyError, OverflowError, AttributeError, RecursionError):
                    continue
            self.modified = stat.st_mtime_ns
        if len(self.seen) > 2 * (EVENT_LIMIT + TOKEN_LIMIT):
            self.seen = {v["id"] for v in (*self.events, *self.usage)}

    def ingest(self, record, now):
        data = record["payload"]
        if data.get("thread_id", self.key) != self.key:
            return
        stamp_ms = stamp(record["timestamp"])
        typ = data.get("type")
        turn = short(data.get("turn_id") or self.key)
        event_id = None
        state = "ok"
        start = 0
        code = None
        files = []
        cwd = ""
        if record["type"] == "token_usage_record":
            if data.get("thread_id") != self.key:
                return
            event_id = short(("tokens", self.key, data.get("response_id") or stamp_ms))
            if event_id in self.seen:
                return
            value = data["usage"]
            token = dict(
                id=event_id,
                agent=self.agent,
                turn=turn,
                at=stamp_ms,
                input=valid_count(value.get("input_tokens")),
                output=valid_count(value.get("output_tokens")),
                cached=valid_count(value.get("cached_input_tokens")),
            )
            kind = "usage"
        elif record["type"] != "event_msg":
            return
        elif typ in LIFECYCLE:
            kind = "lifecycle"
            status, title = LIFECYCLE[typ]
            stamp_ms = stamp(data.get("started_at" if status == "running" else "completed_at")) or stamp_ms
            start = stamp(data.get("started_at"))
            if start and start < self.born - 1100:
                return
            event_id = short((self.key, turn, typ))
            if status == "aborted":
                state = "aborted"
        elif typ == "item_completed":
            item = data["item"]
            if data.get("thread_id") != self.key or item.get("type") not in ALLOWED:
                return
            event_id = short((self.key, turn, item.get("id") or stamp_ms, item["type"]))
            if event_id in self.seen:
                return
            stamp_ms = stamp(data.get("completed_at_ms")) or stamp_ms
            start = stamp(data.get("started_at_ms"))
            code = item.get("exit_code") if type(item.get("exit_code")) is int else None
            state = (
                "failed"
                if code not in (None, 0)
                or item.get("status") in ("failed", "error", "declined", "cancelled")
                else "ok"
            )
            kind, title, files = describe(item, self.roots)
            if kind == "verify" and title.endswith("未通过"):
                state = "failed"
            cwd = relative(item.get("cwd"), self.roots)
        else:
            return
        if stamp_ms < max(now - DAY, self.born - 1100) or stamp_ms > now + 5000 or event_id in self.seen:
            return
        self.seen.add(event_id)
        if kind == "usage":
            self.usage.append(token)
        else:
            ms = stamp_ms - start if start and 0 <= stamp_ms - start <= DAY else None
            self.events.append(
                dict(
                    id=event_id,
                    agent=self.agent,
                    turn=turn,
                    at=stamp_ms,
                    ms=ms,
                    state=state,
                    code=code,
                    kind=kind,
                    title=title,
                    cwd=cwd,
                    files=files,
                )
            )
        if kind == "lifecycle" and status != "running" and self.turn and turn != self.turn:
            return
        if turn != self.turn:
            self.turn, self.since, self.state = turn, start or stamp_ms, "running"
        if kind == "lifecycle":
            self.state = status
            if start:
                self.since = start
        self.last = max(self.last, stamp_ms)

    def summary(self, now):
        state = "quiet" if self.state == "running" and now - self.last > QUIET else self.state
        return dict(
            id=self.agent, name=self.name, turn=self.turn, since=self.since, last=self.last, state=state
        )


TOOL_MARKERS = [f'"{typ}"'.encode() for typ in ALLOWED]
RECORD_MARKERS = [f'"{typ}"'.encode() for typ in (*LIFECYCLE, "item_completed", "token_usage_record")]


def empty(error=""):
    return dict(agents=[], events=[], tokens=[], error=error, limited=False)


class Monitor:
    """Observe only published local execution metadata for this Git repository."""

    def __init__(self, root, home=None, roots=None):
        self.root = root
        self.home = Path(home or os.getenv("CODEX_HOME") or Path.home() / ".codex")
        self.sessions = (self.home / "sessions").resolve()
        self.roots = [normalize(x) for x in roots] if roots else project_roots(root)
        self.traces = {}
        self.discovery = 0
        self.fixed_roots = roots is not None
        self.roots_checked = 0
        self.trimmed = False

    def discover(self, now):
        options = [p for p in self.home.glob("state_*.sqlite") if re.fullmatch(r"state_\d+", p.stem)]
        if not options:
            raise FileNotFoundError()
        index = max(options, key=lambda p: int(p.stem.split("_")[-1]))
        if index.resolve().parent != self.home.resolve():
            raise OSError()
        db = sqlite3.connect(index.as_uri() + "?mode=ro", uri=True, timeout=0.2)
        try:
            db.execute("PRAGMA query_only=ON")
            cols = {row[1] for row in db.execute("PRAGMA table_info(threads)")}
            if not {"id", "rollout_path", "cwd", "updated_at", "archived"} <= cols:
                raise sqlite3.OperationalError()
            name = "agent_path" if "agent_path" in cols else "NULL"
            born = "created_at_ms" if "created_at_ms" in cols else "created_at*1000"
            db.create_function("project", 1, lambda cwd: int(bool(cwd) and normalize(cwd) in self.roots))
            rows = db.execute(
                f"SELECT id,rollout_path,{name},{born} FROM threads WHERE archived=0 "
                "AND updated_at>=? AND project(cwd)=1 ORDER BY updated_at DESC LIMIT ?",
                ((now - DAY) // 1000, MAX_THREADS + 1),
            ).fetchall()
        finally:
            db.close()
        keep = {}
        self.trimmed = len(rows) > MAX_THREADS
        for key, raw, agent, born_ms in rows[:MAX_THREADS]:
            if not isinstance(key, str) or not UUID.fullmatch(key) or not raw:
                continue
            path = Path(str(raw).removeprefix("\\\\?\\"))
            if (
                not path.is_absolute()
                or not path.name.startswith("rollout-")
                or not path.name.endswith(key + ".jsonl")
            ):
                continue
            if not normalize(path).startswith(normalize(self.sessions) + "/"):
                continue
            path = path.resolve()
            if not path.is_relative_to(self.sessions) or not path.is_file():
                continue
            prev = self.traces.get(key)
            keep[key] = (
                prev if prev and prev.path == path else Trace(key, path, agent, born_ms or 0, self.roots)
            )
        self.traces = keep

    def scan(self, now=None):
        now = now if now is not None else int(time.time() * 1000)
        try:
            if not self.fixed_roots and now - self.roots_checked >= 60000:
                if self.roots_checked:
                    roots = project_roots(self.root)
                    if roots != self.roots:
                        self.roots = roots
                        self.traces = {}
                        self.discovery = 0
                self.roots_checked = now
            if now - self.discovery >= 3000:
                self.discover(now)
                self.discovery = now
        except (OSError, sqlite3.Error, ValueError):
            return empty("未接入本机 Codex 会话索引，无法判断 Agent 状态")
        rows = empty()
        rows["limited"] = self.trimmed
        for trace in self.traces.values():
            try:
                if trace.path.resolve() != trace.path:
                    continue
                trace.read(now)
            except (OSError, ValueError):
                rows["error"] = "有会话暂时无法读取，以下仅显示可见记录"
                continue
            if not trace.valid or trace.last < now - DAY:
                continue
            rows["agents"].append(trace.summary(now))
            rows["events"].extend(e for e in trace.events if e["at"] >= now - DAY)
            rows["tokens"].extend(e for e in trace.usage if e["at"] >= now - DAY)
            if trace.limited or len(trace.events) == EVENT_LIMIT or len(trace.usage) == TOKEN_LIMIT:
                rows["limited"] = True
        rows["agents"].sort(key=lambda r: (r["state"] != "running", -r["last"]))
        for name, n in [("events", EVENT_LIMIT), ("tokens", TOKEN_LIMIT)]:
            rows[name].sort(key=lambda e: e["at"], reverse=True)
            if len(rows[name]) > n:
                rows["limited"] = True
                del rows[name][n:]
        return rows
