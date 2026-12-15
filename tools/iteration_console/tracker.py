"""Persistent iteration ledger shared by the browser and the local agent CLI."""

from contextlib import closing
from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3
import feeds

from catalog import PlanError, ROOT, read_plan  # re-exported for the CLI and tests

TASKS = ("todo", "doing", "review", "waiting", "blocked", "deferred", "done")
CHECKS = ("pending", "testing", "blocked", "fail", "pass")
TEXT = {"owner": 64, "reviewer": 64, "note": 1400, "next": 600, "evidence": 1200}


class Conflict(ValueError):
    pass


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def initial(item):
    return {
        "status": "todo" if item["kind"] == "task" else "pending",
        "percent": 0,
        "version": 0,
        "head": "",
        "updatedAt": "",
        **dict.fromkeys(TEXT, ""),
    }


def clean_update(item, before, patch):
    if not isinstance(patch, dict) or not patch or set(patch) - {*TEXT, "status", "percent"}:
        raise ValueError("请选择要修改的字段")
    for key, limit in TEXT.items():
        if key in patch:
            v = patch[key]
            if (
                not isinstance(v, str)
                or len(v) > limit
                or any(ord(c) < 32 and c not in "\n\t\r" for c in v)
            ):
                raise ValueError(f"{key} 格式无效，最多 {limit} 字")
            try:
                v.encode("utf-8")
            except UnicodeError as exc:
                raise ValueError(f"{key} 存在无效字符") from exc
            patch[key] = v.strip()
    state = {**before, **patch}
    task = item["kind"] == "task"
    status = state["status"]
    if status not in (TASKS if task else CHECKS):
        raise ValueError("状态无效")
    if not task and "percent" in patch:
        raise ValueError("验收项不接受进度百分比")
    if type(state["percent"]) is not int or not 0 <= state["percent"] <= 100:
        raise ValueError("进度应为 0 至 100 的整数")
    if status in ("done", "pass"):
        if item["unmet"]:
            raise ValueError("前置任务未完成：" + "、".join(item["unmet"]))
        if not state["evidence"]:
            raise ValueError("请填写可核对的验收证据")
        state["percent"] = 100
    elif not task or status == "todo":
        state["percent"] = 0
    elif state["percent"] >= 100:
        if "percent" not in patch:
            state["percent"] = 99
        else:
            raise ValueError("只有已完成任务可设为 100%")
    if status in ("blocked", "waiting", "fail", "deferred") and not state["note"]:
        raise ValueError("请记录阻塞、延期或未通过的原因")
    return state


class Tracker:
    def __init__(self, path: Path):
        self.path = path
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with closing(self.connect()) as db:
            db.executescript(
                """
                CREATE TABLE IF NOT EXISTS events (
                    seq INTEGER PRIMARY KEY, item TEXT NOT NULL, source TEXT NOT NULL,
                    at TEXT NOT NULL, digest TEXT NOT NULL, previous TEXT NOT NULL, body TEXT NOT NULL);
                CREATE INDEX IF NOT EXISTS by_item ON events(item,seq);
                CREATE TABLE IF NOT EXISTS cache (name TEXT PRIMARY KEY, data TEXT NOT NULL);
            """
            )

    def connect(self):
        db = sqlite3.connect(self.path, timeout=5)
        db.row_factory = sqlite3.Row
        return db

    def revision(self):
        with closing(self.connect()) as db:
            return db.execute("SELECT coalesce(max(seq),0) FROM events").fetchone()[0]

    def cached_remote(self):
        with closing(self.connect()) as db:
            row = db.execute("SELECT data FROM cache WHERE name='github'").fetchone()
            return json.loads(row[0]) if row else None

    def cache_remote(self, result):
        with closing(self.connect()) as db, db:
            db.execute("INSERT OR REPLACE INTO cache VALUES('github',?)", (json.dumps(result),))

    def _items(self, db, plan):
        saved = {
            r["item"]: r
            for r in db.execute(
                "SELECT * FROM events WHERE seq IN (SELECT max(seq) FROM events GROUP BY item)"
            )
        }
        records = {}
        for definition in plan["items"]:
            entry = saved.get(definition["id"])
            state = initial(definition)
            stale = False
            if entry:
                state.update(json.loads(entry["body"]), version=entry["seq"], updatedAt=entry["at"])
                stale = definition["digest"] != entry["digest"]
            records[definition["id"]] = {**definition, **state, "stale": stale}
        for key in plan["order"]:
            item = records[key]
            deps = [records[d] for d in item["deps"]]
            # Event sequence numbers increase across all tasks. Any upstream edit
            # advances this watermark, even if the dependency ends up done again.
            item["basis"] = max((max(d["version"], d["basis"]) for d in deps), default=0)
            item["unmet"] = [v["id"] for v in deps if v["status"] != "done" or v["stale"]]
            item["ready"] = item["status"] == "todo" and not item["unmet"] and not item["stale"]
            if item["status"] == "done" and (
                item["unmet"] or any(v["version"] > item["version"] for v in deps)
            ):
                item["stale"] = True
        return records

    @staticmethod
    def _history(db, key=None):
        result = db.execute(
            "SELECT * FROM events " + ("WHERE item=? " if key else "") + "ORDER BY seq DESC LIMIT 100",
            (key,) if key else (),
        )
        return [
            {
                "id": v["item"],
                "at": v["at"],
                "seq": v["seq"],
                "source": v["source"],
                "before": json.loads(v["previous"]),
                "after": json.loads(v["body"]),
            }
            for v in result
        ]

    def history(self, key):
        with closing(self.connect()) as db:
            return self._history(db, key)

    def snapshot(self, plan):
        with closing(self.connect()) as db, db:
            db.execute("BEGIN")
            activity = self._history(db)
            return dict(
                groups=plan["groups"],
                planHash=plan["hash"],
                items=list(self._items(db, plan).values()),
                activity=activity,
                revision=activity[0]["seq"] if activity else 0,
            )

    def update(self, plan, key, version, fields, source, basis=None):
        head = feeds.current_head(ROOT)
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            item = self._items(db, plan).get(key)
            if not item:
                raise ValueError("未找到该编号")
            if type(version) is not int or item["version"] != version:
                raise Conflict("记录已被其他人更新，请先核对最新内容")
            if source == "browser" and (type(basis) is not int or basis != item["basis"]):
                raise Conflict("前置任务已更新，请核对前置后再保存")
            old = {k: item[k] for k in ("status", "percent", *TEXT)}
            if item["stale"] and "status" not in fields:
                raise Conflict("计划或依赖已变更，请重新核对状态")
            new = clean_update(item, old, fields)
            if old == new and not item["stale"]:
                return db.execute("SELECT coalesce(max(seq),0) FROM events").fetchone()[0]
            old["head"] = item["head"]
            new["head"] = head
            row = db.execute(
                "INSERT INTO events(item,source,at,digest,previous,body) VALUES(?,?,?,?,?,?)",
                (key, source, now(), item["digest"], json.dumps(old), json.dumps(new)),
            )
            return row.lastrowid
