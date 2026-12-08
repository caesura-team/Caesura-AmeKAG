"""Studio translation CSV preview and atomic apply through the real creator CLI."""

import csv
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
from caesura_build import find_lua


class StudioLocalization(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="caesura-studio-locale-")
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.project = self.base / "译者 作品"
        (self.project / "scenes").mkdir(parents=True)
        self.scene = self.project / "scenes" / "开场.ks"
        self.scene.write_text('*start\n[ch text="Hi {greeting}"]\n[sel target=*end text="Branch A"]\n'
                              '*end\n[end]\n', encoding="utf-8")
        self.locale = self.project / "assets/lang/ja.lua"
        self.locale.parent.mkdir(parents=True)
        self.original = ('-- Preserve scalar/plural values and old line keys.\n'
                         'return {greeting = "友達", items = {one = "{n}個", other = "{n}個"}, '
                         'lines = {["old.ks:00000000"] = "以前"}}\n')
        self.locale.write_text(self.original, encoding="utf-8")
        self.csv = self.base / "work.csv"

    def invoke(self, *flags):
        res = subprocess.run([sys.executable, "-B", str(ROOT / "scripts/caesura.py"), "localize",
                              str(self.project), "--language", "ja", *flags],
                             cwd=self.base, capture_output=True, text=True, encoding="utf-8", timeout=45)
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        report = json.loads(res.stdout)
        self.assertEqual(report["schema"], 1)
        self.assertEqual(report["targetPath"], "assets/lang/ja.lua")
        return report

    def translated_csv(self, greeting):
        _ = self.invoke("--export-csv", str(self.csv))
        with self.csv.open(encoding="utf-8-sig", newline="") as source:
            reader = csv.DictReader(source)
            fields = reader.fieldnames
            rows = list(reader)
        for row in rows:
            row["Translation"] = greeting if row["Source"].startswith("Hi ") else "選択肢 A"
        with self.csv.open("w", encoding="utf-8", newline="") as target:
            writer = csv.DictWriter(target, fields)
            writer.writeheader()
            writer.writerows(rows)

    def test_preview_apply_preserves_data_and_actual_runtime_aliases(self):
        self.translated_csv("ようこそ {greeting}")
        preview = self.invoke("--import-csv", str(self.csv))
        self.assertTrue(preview["passed"])
        self.assertFalse(preview["applied"])
        self.assertEqual(self.locale.read_text(encoding="utf-8"), self.original)
        self.assertEqual({row["status"] for row in preview["entries"]}, {"translated"})
        applied = self.invoke("--import-csv", str(self.csv), "--apply",
                              "--expected-revision", preview["revision"])
        self.assertTrue(applied["applied"])
        self.assertEqual(list(self.locale.parent.iterdir()), [self.locale])
        lua = find_lua()
        code = """local i = require('i18n')
i.commit(i.prepare('ja'))
assert(i.strings.greeting == '友達')
assert(i.strings.items.one == '{n}個' and i.strings.items.other == '{n}個')
assert(i.lines['old.ks:00000000'] == '以前')
assert(i.localize('Hi {greeting}', 'projects/译者 作品/scenes/开场.ks') == 'ようこそ 友達')
assert(i.localize('Hi {greeting}', 'projects/交接后的新目录/scenes/开场.ks') == 'ようこそ 友達')
assert(i.localize('Hi {greeting}', '开场.ks') == 'ようこそ 友達')
assert(i.localize('Branch A', '开场.ks') == '選択肢 A')
"""
        runtime = subprocess.run([lua, "-e", code], cwd=self.project,
                                 env={**os.environ, "LUA_PATH": str(ROOT / "scripts/?.lua") + ";;"},
                                 capture_output=True, text=True, encoding="utf-8", timeout=30)
        self.assertEqual(runtime.returncode, 0, runtime.stdout + runtime.stderr)

    def test_placeholder_and_stale_preview_keep_locale_bytes(self):
        self.translated_csv("wrong")
        bad = self.invoke("--import-csv", str(self.csv))
        self.assertFalse(bad["passed"])
        self.assertIn("PLACEHOLDER_MISMATCH", [row["code"] for row in bad["issues"]])
        apply = self.invoke("--import-csv", str(self.csv), "--apply", "--expected-revision", bad["revision"])
        self.assertFalse(apply["applied"])
        self.assertEqual(self.locale.read_text(encoding="utf-8"), self.original)
        self.csv.unlink()
        self.translated_csv("正しい {greeting}")
        good = self.invoke("--import-csv", str(self.csv))
        self.locale.write_text(self.original + "-- external edit\n", encoding="utf-8")
        stale = self.invoke("--import-csv", str(self.csv), "--apply", "--expected-revision", good["revision"])
        self.assertFalse(stale["applied"])
        self.assertIn("STALE_TRANSLATION_PREVIEW", [row["code"] for row in stale["issues"]])
        self.assertEqual(self.locale.read_text(encoding="utf-8"), self.original + "-- external edit\n")

    def test_nonliteral_dictionary_returns_typed_issue_and_remains_unchanged(self):
        invalid = "return (function() while true do end end)()\n"
        self.locale.write_text(invalid, encoding="utf-8")
        report = self.invoke()
        self.assertFalse(report["passed"])
        self.assertFalse(report["applied"])
        self.assertIn("LANGUAGE_FORMAT_UNSUPPORTED", [row["code"] for row in report["issues"]])
        self.assertEqual(self.locale.read_text(encoding="utf-8"), invalid)


if __name__ == "__main__":
    unittest.main(verbosity=2)
