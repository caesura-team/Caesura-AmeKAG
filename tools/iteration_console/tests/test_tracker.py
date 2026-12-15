import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest

from tracker import Tracker, PlanError, Conflict, read_plan, ROOT


class Tasks(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.db = Path(d.name) / "isolated.sqlite3"
        self.plan = read_plan(ROOT)
        self.board = Tracker(self.db)

    def data(self):
        return {v["id"]: v for v in self.board.snapshot(self.plan)["items"]}

    def change(self, key, **fields):
        before = self.data()[key]
        return self.board.update(self.plan, key, before["version"], fields, "test")

    def test_plan_counts_and_initial_status(self):
        items = list(self.data().values())
        self.assertEqual(len(self.plan["groups"]), 17)
        self.assertEqual(sum(i["kind"] == "task" for i in items), 78)
        self.assertEqual(sum(i["kind"] == "test" for i in items), 14)
        self.assertEqual(sum(i["kind"] == "gate" for i in items), 5)
        self.assertEqual(sum(len(i["deps"]) for i in items), 135)
        self.assertEqual([i["id"] for i in items if i["ready"]], ["S01-1", "S01-3"])
        self.assertFalse(any(i["percent"] for i in items))
        self.assertIn("导出", self.data()["S01-1"]["description"])
        self.assertEqual(self.data()["G19-1"]["role"], "A")
        self.assertEqual(self.data()["S09-5"]["deps"], ["S09-2", "S09-4"])

    def test_history_and_cross_process_updates(self):
        self.change("S01-1", owner="测试", status="doing", percent=35, note="打开工程")
        self.assertEqual(self.data()["S01-1"]["percent"], 35)
        cli = subprocess.run(
            [
                sys.executable,
                "-B",
                "console.py",
                "--db",
                str(self.db),
                "update",
                "S01-1",
                "--percent",
                "60",
                "--note",
                "测试重开",
            ],
            capture_output=True,
            text=True,
            encoding="utf8",
            timeout=10,
        )
        self.assertEqual(cli.returncode, 0, cli.stderr)
        reloaded = Tracker(self.db).snapshot(self.plan)
        self.assertEqual(reloaded["items"][0]["owner"], "测试")
        self.assertEqual(reloaded["items"][0]["percent"], 60)
        self.assertEqual([e["source"] for e in reloaded["activity"]], ["cli", "test"])
        self.assertEqual(reloaded["activity"][0]["before"]["percent"], 35)

    def test_stale_tabs_and_stale_plan(self):
        self.change("S01-1", status="doing", percent=60)
        with self.assertRaises(Conflict):
            self.board.update(self.plan, "S01-1", 0, {"percent": 7}, "test")
        self.change("S01-1", status="done", evidence="qa/record.log")
        self.plan["items"][0]["digest"] = "another-revision"
        self.assertTrue(self.data()["S01-1"]["stale"])
        self.assertFalse(self.data()["S01-2"]["ready"])
        self.assertEqual(len(self.board.snapshot(self.plan)["activity"]), 2)

    def test_checked_completion_and_reopened_dependency(self):
        with self.assertRaises(ValueError):
            self.change("S01-1", status="done")
        with self.assertRaises(ValueError):
            self.change("S01-2", status="done", evidence="test")
        self.change("S01-1", status="done", evidence="interaction.log")
        self.assertTrue(self.data()["S01-2"]["ready"])
        self.assertEqual(self.data()["S01-5"]["unmet"], ["S01-3"])
        self.change("S01-2", status="done", evidence="ok")
        self.change("S01-1", status="doing", percent=80)
        self.assertTrue(self.data()["S01-2"]["stale"])
        self.assertEqual(self.data()["S01-1"]["percent"], 80)

    def test_malformed_updates_do_not_touch_data(self):
        for key, fields in [
            ("missing", {}),
            ("S01-1", {"percent": 101}),
            ("S01-1", {"status": "bad"}),
            ("S01-1", {"status": "blocked"}),
            ("S01-1", {"percent": True}),
            ("T01", {"status": "done"}),
            ("X1", {"status": "pass"}),
            ("X9", {}),
            ("S01-1", {"version": 100}),
            ("S01-1", {"note": "a" * 5000}),
        ]:
            with self.subTest(key=key, fields=str(fields)[:60]), self.assertRaises(ValueError):
                (
                    self.change(key, **fields)
                    if key in self.data()
                    else self.board.update(self.plan, key, 0, fields, "test")
                )
        self.assertEqual(self.board.snapshot(self.plan)["activity"], [])

    def test_other_record_types_never_complete_tasks(self):
        self.change("X1", status="pending", note="待试用")
        self.change("T04", status="pass", evidence="tests/p95.json")
        self.assertFalse(any(i["status"] == "done" for i in self.data().values()))

    def test_invalid_dependency_rejected(self):
        for before, after in [("S01-1、S01-3", "S01-5、S01-3"), ("S01-1、S01-3", "Z99、S01-3")]:
            root = self.db.parent / before / after
            dest = root / "docs/plans"
            dest.mkdir(parents=True)
            for p in (ROOT / "docs/plans").glob("2026-12-14-00*-studio*.md"):
                (dest / p.name).write_text(
                    p.read_text(encoding="utf8").replace(before, after), encoding="utf8"
                )
            with self.assertRaises(PlanError):
                read_plan(root)

    def test_first_week_and_recorded_revision(self):
        from unittest.mock import patch

        days = self.plan["groups"][0].get("days", [])
        self.assertEqual([row[0] for row in days], ["D1", "D2", "D3", "D4", "D5"])
        self.assertIn("新建走到首句", days[1][1])
        self.assertIn("桌面与浏览器两个入口", days[0][1])
        self.assertIn("三类包对照", days[3][2])
        with patch("feeds.current_head", return_value="a" * 40):
            self.change("S01-1", owner="A", reviewer="Q", status="doing", percent=20)
        item = self.data()["S01-1"]
        self.assertEqual(item["head"], "a" * 40)
        self.assertEqual(self.board.history("S01-1")[0]["after"]["reviewer"], "Q")
