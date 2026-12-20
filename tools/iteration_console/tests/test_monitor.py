"""Generated fixtures contain only synthetic metadata, never a copied session."""

from datetime import datetime, timezone
from pathlib import Path
import json
import sqlite3
import tempfile
import unittest
import uuid

from monitor import Monitor, normalize


class MonitorTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base = Path(tmp.name)
        self.root = base / "工作树"
        self.root.mkdir()
        self.home = base / "home"
        self.sessions = self.home / "sessions"
        self.sessions.mkdir(parents=True)
        self.index = self.home / "state_5.sqlite"
        self.now = 1797302900123
        with sqlite3.connect(self.index) as db:
            db.execute(
                "CREATE TABLE threads(id TEXT, rollout_path TEXT, cwd TEXT, agent_path TEXT, created_at_ms INT, updated_at INT, archived INT)"
            )
        db.close()
        self.id, self.file = self.session()
        self.observer = Monitor(self.root, home=self.home, roots=[self.root])
        self.turn = str(uuid.uuid4())
        self.add(
            "event_msg", {"type": "task_started", "turn_id": self.turn, "started_at": self.now // 1000}
        )

    def session(self, cwd=None, meta=None, agent=None, external=False):
        cwd = cwd or self.root
        key = str(uuid.uuid4())
        path = (self.home if external else self.sessions) / f"rollout-2026-12-15-{key}.jsonl"
        path.write_text(
            json.dumps({"type": "session_meta", "payload": {"id": key, "cwd": str(meta or cwd)}}) + "\n",
            encoding="utf-8",
        )
        with sqlite3.connect(self.index) as db:
            db.execute(
                "INSERT INTO threads VALUES(?,?,?,?,?,?,0)",
                (key, str(path), str(cwd), agent, self.now - 30000, self.now // 1000),
            )
        db.close()
        return key, path

    def add(self, kind, payload, path=None):
        stamp = datetime.fromtimestamp(self.now / 1000, timezone.utc).isoformat()
        with (path or self.file).open("a", encoding="utf-8") as f:
            f.write(json.dumps(dict(timestamp=stamp, type=kind, payload=payload)) + "\n")

    def item(self, event_id, kind="CommandExecution", thread=None, path=None, **extra):
        self.add(
            "event_msg",
            {
                "type": "item_completed",
                "thread_id": thread or self.id,
                "turn_id": self.turn,
                "started_at_ms": self.now - 202,
                "completed_at_ms": self.now,
                "item": {"type": kind, "id": event_id, "status": "completed", **extra},
            },
            path,
        )

    def poll(self):
        return self.observer.scan(self.now)

    def test_read_only_scoped_and_scrubbed(self):
        foreign = self.root.parent / "other"
        for options in ({"cwd": foreign}, {"meta": foreign}, {"external": True}):
            key, path = self.session(**options)
            self.item("a", thread=key, path=path, command=["npm test"], exit_code=0)
        self.add("event_msg", {"type": "user_message", "message": "PRIVATE"})
        self.add("response_item", {"type": "function_call", "arguments": "PRIVATE"})
        self.item(
            "b",
            command=["pwsh", "-Command", "npm run build --token PRIVATE"],
            exit_code=0,
            cwd=self.root.as_uri(),
            aggregated_output="PRIVATE",
        )
        self.item("c", "McpToolCall", server="PRIVATE", tool="PRIVATE", result={"text": "PRIVATE"})
        snap = self.poll()
        self.assertEqual(len(snap["agents"]), 1)
        self.assertEqual([e["title"] for e in snap["events"] if e["kind"] == "verify"], ["构建前端"])
        raw = json.dumps(snap, ensure_ascii=False)
        self.assertNotIn(str(self.root), raw)
        self.assertNotIn("PRIVATE", raw)
        self.assertNotIn(self.id, raw)

    def test_child_excludes_parent_and_duplicates(self):
        key, path = self.session(agent="/root/build_agent")
        self.item("p", path=path, command=["npm test"], exit_code=1)
        for _ in range(2):
            self.item("p", command=["npm test"], exit_code=1)
            self.item("child", thread=key, path=path, command=["ctest"], exit_code=0)
            self.add(
                "token_usage_record",
                dict(
                    thread_id=self.id,
                    turn_id=self.turn,
                    response_id="r1",
                    usage=dict(input_tokens=98, cached_input_tokens=75, output_tokens=2, total_tokens=100),
                ),
            )
        a = self.poll()
        self.assertEqual(sorted(r["name"] for r in a["agents"]), sorted(["主 Agent", "build_agent"]))
        self.assertEqual([e["state"] for e in a["events"] if e["kind"] == "verify"].count("failed"), 1)
        self.assertEqual(sum(e["kind"] == "verify" for e in a["events"]), 2)
        self.assertEqual(len(a["tokens"]), 1)
        self.assertEqual(a["tokens"][0]["input"], 98)
        self.assertEqual(a["tokens"][0]["cached"], 75)
        self.assertEqual(self.poll(), a)

    def test_append_only_partial_recovery_lifecycle(self):
        self.assertEqual(self.poll()["agents"][0]["state"], "running")
        data = {
            "type": "event_msg",
            "timestamp": datetime.fromtimestamp(self.now / 1000, timezone.utc).isoformat(),
            "payload": {"type": "task_complete", "turn_id": self.turn, "last_agent_message": "PRIVATE"},
        }
        line = json.dumps(data)
        with self.file.open("ab") as f:
            f.write(b"{bad}\n" + line[:40].encode())
        self.assertEqual(self.poll()["agents"][0]["state"], "running")
        with self.file.open("ab") as f:
            f.write(line[40:].encode() + b"\n")
        self.assertEqual(self.poll()["agents"][0]["state"], "completed")
        self.assertNotIn("PRIVATE", str(self.poll()))
        self.file.write_text("", encoding="utf-8")
        self.assertFalse(self.poll()["agents"])

    def test_write_paths_and_actual_counts(self):
        self.item(
            "edit",
            "FileChange",
            changes={
                str(self.root / "src/Main.cpp"): dict(
                    type="update", unified_diff="@@ -4 +4 @@\n-OLD_PRIVATE\n+PRIVATE\n+new\n"
                ),
                str(self.root / ".env"): dict(type="add", content="PRIVATE"),
                str(self.root / "../other/data.py"): dict(type="add", content="PRIVATE"),
                str(self.root / "config/secret.json"): dict(type="add", content="PRIVATE"),
            },
        )
        row = next(e for e in self.poll()["events"] if e["kind"] == "write")
        self.assertEqual(row["files"], [dict(path="src/Main.cpp", action="update", added=2, removed=1)])
        self.assertNotIn("PRIVATE", str(row))
        self.assertEqual(row["ms"], 202)

    def test_unavailable_is_not_success(self):
        missing = Monitor(self.root, home=self.home / "none", roots=[self.root]).scan(self.now)
        self.assertTrue(missing["error"])
        self.assertEqual(missing["agents"], [])

    def test_quiet_or_aborted_not_running(self):
        self.now += 301000
        self.assertEqual(self.poll()["agents"][0]["state"], "quiet")
        self.add("event_msg", dict(type="turn_aborted", turn_id=self.turn))
        self.assertEqual(self.poll()["agents"][0]["state"], "aborted")

    def test_tool_classification_and_test_result(self):
        self.item(
            "test",
            command=["pwsh", "-Command", "python -B -m unittest discover -s tests"],
            status="failed",
            exit_code=1,
            aggregated_output="Ran 13 tests in 0.12s\nFAILED (failures=2)",
        )
        event = [e for e in self.poll()["events"] if e["kind"] == "verify"][0]
        self.assertEqual(event["code"], 1)
        self.assertEqual(event["state"], "failed")
        self.assertIn("13", event["title"])
        self.assertEqual(normalize(self.root.as_uri()), normalize(self.root))

    def test_no_inherited_abort_and_no_duplicate_after_rediscovery(self):
        key, path = self.session(agent="/root/agent")
        self.add(
            "event_msg",
            dict(type="turn_aborted", turn_id="inherited", started_at=(self.now - 90000) // 1000),
            path,
        )
        self.item("child", thread=key, path=path, command=["ctest"], exit_code=0)
        a = self.poll()
        self.assertFalse(any(e["state"] == "aborted" for e in a["events"]))
        self.now += 4500
        self.assertEqual(len(a["events"]), len(self.poll()["events"]))

    def test_no_private_or_ignored_status_paths(self):
        from monitor import worktree_state
        from unittest.mock import patch

        with patch(
            "feeds._run",
            return_value=b" M src/Worker.cpp\0?? .env\0?? config/token.json\0?? added.py\0 D removed.cpp\0",
        ):
            self.assertEqual(
                worktree_state(self.root)["files"],
                [
                    dict(path="src/Worker.cpp", action="update"),
                    dict(path="added.py", action="add"),
                    dict(path="removed.cpp", action="delete"),
                ],
            )

    def test_failed_suite_not_masked_by_shell_exit_zero(self):
        self.item(
            "mixed",
            command=["python -m unittest discover -s tests; Get-Date"],
            exit_code=0,
            aggregated_output="PRIVATE\nRan 34 tests in 1.121s\n\nFAILED (errors=1)\n",
        )
        ev = self.poll()["events"][0]
        self.assertEqual((ev["state"], ev["code"]), ("failed", 0))
        self.assertIn("未通过", ev["title"])
        self.assertNotIn("PRIVATE", str(ev))

    def test_safe_relative_source_name_when_shell_writes(self):
        self.item(
            "put",
            command=[
                "pwsh",
                "-Command",
                "$target=Join-Path $pwd 'src/Monitor.tsx'; [IO.File]::WriteAllText($target,$private)",
            ],
            cwd=self.root.as_uri(),
            exit_code=0,
        )
        self.item(
            "notpublic",
            command=[
                "pwsh",
                "-Command",
                "$target=Join-Path $pwd '.env'; [IO.File]::WriteAllText($target,$private)",
            ],
            cwd=self.root.as_uri(),
            exit_code=0,
        )
        ev = [e for e in self.poll()["events"] if e["kind"] == "terminal"]
        self.assertIn("src/Monitor.tsx", str(ev))
        self.assertNotIn(".env", str(ev))
        self.assertNotIn("$private", str(ev))
        self.assertFalse(any(e["files"] for e in ev))
