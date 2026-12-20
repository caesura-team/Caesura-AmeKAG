"""Studio translation CSV preview and atomic apply through the real creator CLI."""

import csv
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
from caesura_build import find_lua
import studio_localization as localization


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

    def csv_rows(self):
        with self.csv.open(encoding="utf-8-sig", newline="") as source:
            return list(csv.DictReader(source))

    def write_rows(self, rows):
        with self.csv.open("w", encoding="utf-8", newline="") as target:
            writer = csv.DictWriter(target, list(rows[0]))
            writer.writeheader()
            writer.writerows(rows)

    def apply_rows(self):
        preview = self.invoke("--import-csv", str(self.csv))
        self.assertTrue(preview["passed"], preview["issues"])
        done = self.invoke("--import-csv", str(self.csv), "--apply", "--expected-revision", preview["revision"])
        self.assertTrue(done["applied"], done["issues"])
        return done

    def test_stable_line_ids_split_repeats_move_and_flag_changed_originals(self):
        self.scene.write_text('*a\n[ch name=A text="Hello" line_id=ln_first]\n'
                              '*b\n[ch name=B text="Hello" line_id=ln_second]\n'
                              '[button text="Hello" target=*b line_id=ln_choice][endbutton]',encoding="utf-8")
        self.invoke("--export-csv",str(self.csv))
        rows = self.csv_rows()
        self.assertEqual([r["Key"] for r in rows],["@line:ln_first","@line:ln_second","@line:ln_choice"])
        self.assertIn("A", rows[0]["Context"])
        self.assertIn("B", rows[1]["Context"])
        for row,value in zip(rows,["朝","夕","夜"]):
            row["Translation"] = value
        self.write_rows(rows)
        self.apply_rows()
        moved = self.project / "scenes/別章.ks"
        moved.write_text('[ch name=B text="Hello" line_id=ln_second]', encoding="utf-8")
        self.scene.write_text('[ch name=A text="Hello!" line_id=ln_first]', encoding="utf-8")
        current = self.invoke()
        by_key = {row["key"]:row for row in current["entries"]}
        self.assertEqual(by_key["@line:ln_second"]["translation"],"夕")
        self.assertEqual(by_key["@line:ln_first"]["previous"],"朝")
        self.assertNotEqual(by_key["@line:ln_first"]["status"],"translated")
        self.assertIn("TRANSLATION_SOURCE_CHANGED",[x["code"] for x in current["issues"]])
        runtime = subprocess.run([find_lua(),"-E","-"],cwd=self.project,capture_output=True,
            input=(f'package.path="{ROOT.as_posix()}/scripts/?.lua;"..package.path\n' + """
local i=require('i18n'); i.load('ja')
assert(i.localize('Hello', 'projects/new/renamed.ks','ln_first')=='朝')
assert(i.localize('Hello', '別章.ks','ln_second')=='夕')
assert(i.localize('Hello', '別章.ks','ln_choice')=='夜')
assert(i.localize('Hello!', 'same.ks','ln_first')=='Hello!')
""").encode())
        self.assertEqual(runtime.returncode,0,runtime.stderr)

    def test_duplicate_or_invalid_id_blocks_writes_and_unique_legacy_translation_is_reviewable(self):
        self.translated_csv("ようこそ {greeting}")
        self.apply_rows()
        original = self.locale.read_bytes()
        self.scene.write_text('[ch line_id=ln_old text="Hi {greeting}"]',encoding="utf-8")
        old = self.invoke()
        self.assertEqual(old["entries"][0]["key"],"@line:ln_old")
        self.assertEqual(old["entries"][0]["translation"],"ようこそ {greeting}")
        self.assertIn("TRANSLATION_MIGRATION_AVAILABLE",[x["code"] for x in old["issues"]])
        self.assertEqual(self.locale.read_bytes(),original)
        self.scene.write_text('[ch line_id=ln_old text="Hi {greeting}"]\n'
                              '[ch line_id=ln_new text="Hi {greeting}"]',encoding="utf-8")
        shared = self.invoke()
        self.assertIn("TRANSLATION_AMBIGUOUS_LEGACY",[x["code"] for x in shared["issues"]])
        self.assertTrue(all(not row["translation"] for row in shared["entries"]))
        for other in ("ln_old","../bad","$f.route"):
            self.scene.write_text('[ch line_id=ln_old text=Yes]\n[ch line_id="'+other+'" text=No]',encoding="utf-8")
            result = self.invoke()
            self.assertFalse(result["passed"],result)
            self.assertTrue({"DUPLICATE_LINE_ID","INVALID_LINE_ID"} & {x["code"] for x in result["issues"]})
            self.assertEqual(self.locale.read_bytes(),original)

    def test_glossary_translation_conflicts_and_overflow_are_reported_before_commit(self):
        self.scene.write_text('[ch line_id=ln_phrase text="Welcome to Station"]',encoding="utf-8")
        self.invoke("--export-csv",str(self.csv))
        rows = self.csv_rows()
        rows[0]["Translation"] = "ようこそ。" * 100
        term = dict.fromkeys(rows[0],"")
        term.update(Key="@term:station",Scene="ja",Source="Station",Translation="駅")
        rows.append(term)
        self.write_rows(rows)
        preview = self.invoke("--import-csv",str(self.csv))
        self.assertIn("TRANSLATION_TERM_MISMATCH",[x["code"] for x in preview["issues"]])
        self.assertIn("TRANSLATION_OVERFLOW",[x["code"] for x in preview["issues"]])
        self.assertFalse(preview["passed"])
        rows[0]["Translation"] = "駅へようこそ"
        self.write_rows(rows)
        self.apply_rows()
        self.assertIn("__studio_terms",self.locale.read_text(encoding="utf-8"))
        rows[0]["Language"] = "en"
        self.write_rows(rows)
        mixed = self.invoke("--import-csv",str(self.csv))
        self.assertFalse(mixed["passed"])
        self.assertIn("TRANSLATION_LOCALE_MISMATCH",[x["code"] for x in mixed["issues"]])

    def test_runtime_switch_relocalizes_caption_history_and_active_choice_by_line_id(self):
        script = r"""
package.path="scripts/?.lua;scripts/?/init.lua"
local text=require('kag.commands.text')
local i=require('i18n')
local owner={current_scene='s.ks',cc_text={src='Hello',line_id='ln_a'},
    backlog={{src='Hello',line_id='ln_a'},{src='Hello',line_id='ln_b'}},
    _choiceButtons={{text='Hello',src='Hello',line_id='ln_b'}}}
for _,lang in ipairs({'en','zh','ja'}) do
    i.current=lang
    i.lines={['@line:ln_a']=lang..'A',['@line:ln_b']=lang..'B'}
    text.relocalize_backlog(owner)
    text._relocalizeCC(owner)
    text._relocalizeChoices(owner)
    assert(owner.cc_text.text==lang..'A','stale captions')
    assert(owner.backlog[1].text==lang..'A' and owner.backlog[2].text==lang..'B','stale history')
    assert(owner._choiceButtons[1].text==lang..'B','stale choice')
end
"""
        run=subprocess.run([find_lua(),"-E","-"],input=script.encode(),cwd=ROOT,capture_output=True,timeout=15)
        self.assertEqual(run.returncode,0,run.stderr)

    def test_semantic_model_locates_explicit_ids_and_per_language_voices(self):
        source=('[ch name=小梅 text=Hello line_id=ln_a voice_zh="assets/voice/zh/ln_a.wav" '
                'voice_en="assets/voice/en/ln_a.wav" voice_ja="assets/voice/ja/ln_a.ogg"]\n'
                '[select][sel line_id=ln_ch target=*end text=Hello][endselect]\n*end\n[end]').encode()
        run=subprocess.run([find_lua(),"-E","editor/professional/kag-service.lua","semantics"],
                           input=source,cwd=ROOT,capture_output=True,timeout=15)
        self.assertEqual(run.returncode,0,run.stderr)
        report=json.loads(run.stdout)
        line=report["cast"][0]
        for field in ("lineId","voiceZh","voiceEn","voiceJa"):
            part=line[field]
            self.assertEqual(source[part["start"]:part["end"]].decode(),part["expected"])
        self.assertEqual({item["field"] for item in report["assets"]},{"voice_zh","voice_en","voice_ja"})
        self.assertEqual(report["edges"][0]["lineId"]["expected"],"ln_ch")

    def test_report_can_span_multiple_codec_blocks_without_truncating_the_last_line(self):
        rows = [('ln_%d' % i, ('a' * 110000) + str(i)) for i in range(10)]
        self.scene.write_text('\n'.join(f'[ch line_id={name} text="{text}"]' for name,text in rows),encoding="utf-8")
        report = self.invoke()
        self.assertTrue(report["passed"])
        self.assertEqual([item["key"] for item in report["entries"]], ["@line:"+row[0] for row in rows])
        self.assertEqual(report["entries"][-1]["source"],rows[-1][1])

    def test_large_review_preserves_first_and_last_rows_across_codec_blocks_and_reopen(self):
        # The full authoring fixture has 3,901 entries. A valid translated
        # table can exceed both the old CSV limit and one 1 MiB JSON value.
        rows = []
        for i in range(3901):
            rows.append(dict(Key=f"@line:ln_{i:032x}", Scene="scenes/开场.ks", Source=f"站台 {i}",
                             Translation=f'{i} "駅",\n' + "春の夜に" * 20,
                             Language="ja", Context="", Review=""))
        self.scene.write_text("\n".join(
            f'[ch line_id={row["Key"][6:]} text="{row["Source"]}"]' for row in rows), encoding="utf-8")
        self.write_rows(rows)
        self.assertGreater(sum(len((row["Key"] + row["Translation"]).encode()) for row in rows), 1024**2)
        proposal = self.invoke("--import-csv", str(self.csv))
        self.assertTrue(proposal["passed"], proposal["issues"][:1])
        self.assertEqual(len(proposal["entries"]), len(rows))
        self.assertEqual(self.locale.read_text(encoding="utf-8"), self.original)
        done = self.invoke("--import-csv", str(self.csv), "--apply", "--expected-revision", proposal["revision"])
        self.assertTrue(done["applied"], done["issues"][:1])
        self.assertIn("以前", self.locale.read_text(encoding="utf-8"))
        self.csv = self.base / "reopened.csv"
        reopened = self.invoke("--export-csv", str(self.csv))
        self.assertTrue(reopened.get("exported"), reopened["issues"][:1])
        self.assertEqual([(row["Key"], row["Translation"]) for row in self.csv_rows()],
                         [(row["Key"], row["Translation"]) for row in rows])

    def test_late_invalid_or_duplicate_row_rejects_the_entire_table(self):
        # Keep enough ordinary rows ahead of the final problem to cross
        # batch boundaries; none of them may be published prematurely.
        self.scene.write_text("".join(f'[ch text="line {i}"]\n' for i in range(600))
                              + self.scene.read_text(encoding="utf-8"), encoding="utf-8")
        self.translated_csv("正しい {greeting}")
        rows = self.csv_rows()
        good = self.invoke("--import-csv", str(self.csv))
        self.assertTrue(good["passed"], good["issues"][:1])
        for invalid, code in ((rows + [rows[0]], "INVALID_TRANSLATION_CSV"),
                              (rows[:-1] + [{**rows[-1], "Translation": "{extra}"}], "PLACEHOLDER_MISMATCH")):
            self.write_rows(invalid)
            preview = self.invoke("--import-csv", str(self.csv))
            self.assertFalse(preview["passed"])
            self.assertIn(code, {issue["code"] for issue in preview["issues"]})
            stale = self.invoke("--import-csv", str(self.csv), "--apply", "--expected-revision", good["revision"])
            self.assertFalse(stale["applied"])
            self.assertEqual(self.locale.read_text(encoding="utf-8"), self.original)

    def test_csv_and_cell_limits_reject_before_publication(self):
        self.csv.write_bytes(b"a" * (2 * 1024**2 + 1))
        report = self.invoke("--import-csv", str(self.csv))
        self.assertFalse(report["passed"])
        self.assertEqual(report["issues"][0]["code"], "TRANSLATION_CSV_LIMIT")
        self.write_rows([dict(Key="old", Scene="story.ks", Source="Hello", Translation="字" * 90000)])
        report = self.invoke("--import-csv", str(self.csv))
        self.assertFalse(report["passed"])
        self.assertEqual(report["issues"][0]["code"], "INVALID_TRANSLATION_CSV")
        self.assertEqual(self.locale.read_text(encoding="utf-8"), self.original)

    def test_a_source_larger_than_the_default_csv_field_can_be_exported_and_read_back(self):
        text = "a" * 150000
        self.scene.write_text(f'[ch line_id=ln_long text="{text}"]', encoding="utf-8")
        exported = self.invoke("--export-csv", str(self.csv))
        self.assertTrue(exported["exported"])
        preview = self.invoke("--import-csv", str(self.csv))
        self.assertTrue(preview["passed"], preview["issues"][:1])
        self.assertEqual(preview["entries"][0]["source"], text)

    def test_a_fallback_dictionary_review_cannot_authorize_creation_in_a_different_project(self):
        other = self.base / "副本"
        (other / "scenes").mkdir(parents=True)
        (other / "scenes" / self.scene.name).write_bytes(self.scene.read_bytes())
        self.locale.unlink()
        self.translated_csv("ようこそ {greeting}")
        preview = self.invoke("--import-csv", str(self.csv))
        self.assertTrue(preview["passed"])
        result = localization.localize(other, "ja", import_csv=self.csv, apply=True, expected=preview["revision"])
        self.assertFalse(result["applied"])
        self.assertIn("STALE_TRANSLATION_PREVIEW", {item["code"] for item in result["issues"]})
        self.assertFalse((other / "assets/lang/ja.lua").exists())

    def test_glossary_issue_fanout_is_reported_without_returning_an_unbounded_error_list(self):
        terms = [f"term{i:03}" for i in range(512)]
        phrase = " ".join(terms)
        self.scene.write_text("\n".join(f'[ch text="{phrase}" line_id=ln_{i}]' for i in range(24)),
                              encoding="utf-8")
        self.invoke("--export-csv", str(self.csv))
        rows = self.csv_rows()
        for row in rows:
            row["Translation"] = "訳"
        for term in terms:
            rows.append(dict(Key="@term:" + term, Scene="ja", Source=term, Translation="駅" * 220,
                             Language="ja", Context="", Review=""))
        self.write_rows(rows)
        preview = self.invoke("--import-csv", str(self.csv))
        self.assertFalse(preview["passed"])
        self.assertEqual([issue["code"] for issue in preview["issues"]], ["LOCALIZATION_REPORT_LIMIT"])
        self.assertEqual(self.locale.read_text(encoding="utf-8"), self.original)

    def test_repeat_import_identifies_no_changes_without_rewriting_existing_bytes(self):
        self.translated_csv("ようこそ {greeting}")
        self.apply_rows()
        unchanged = self.locale.read_bytes() + b"-- a manual comment to keep\n"
        self.locale.write_bytes(unchanged)
        preview = self.invoke("--import-csv", str(self.csv))
        self.assertTrue(preview["passed"])
        self.assertTrue(preview.get("unchanged"))
        result = self.invoke("--import-csv", str(self.csv), "--apply", "--expected-revision", preview["revision"])
        self.assertFalse(result["applied"])
        self.assertTrue(result.get("unchanged"))
        self.assertEqual(self.locale.read_bytes(), unchanged)

    def test_dictionary_too_large_is_rejected_at_preview(self):
        self.translated_csv("ようこそ {greeting}")
        # A legal project dictionary can expand past its runtime file budget
        # during an edit. Preserve all previous values and refuse the edit.
        rows = self.csv_rows()
        rows[0]["Translation"] = 'A' * 4096 + ' {greeting}'
        self.write_rows(rows)
        data = "return { greeting='駅', lines = {},\n" + "".join(
            f'item{i} = "' + ("x" * 130500) + '",\n' for i in range(16)) + "}\n"
        self.locale.write_text(data, encoding="utf-8")
        self.assertLess(self.locale.stat().st_size, 2 * 1024**2)
        preview = self.invoke("--import-csv", str(self.csv))
        self.assertFalse(preview["passed"])
        self.assertIn("LANGUAGE_SIZE_LIMIT", {item["code"] for item in preview["issues"]})
        self.assertEqual(self.locale.read_text(encoding="utf-8"), data)

    def test_final_revision_guard_preserves_external_edit_during_staging(self):
        self.translated_csv("ようこそ {greeting}")
        preview = self.invoke("--import-csv", str(self.csv))
        external = self.original + "-- another window\n"
        sync = os.fsync

        def edit_during_stage(fd):
            sync(fd)
            self.locale.write_text(external, encoding="utf-8")

        with patch.object(os, "fsync", edit_during_stage):
            result = localization.localize(self.project, "ja", import_csv=self.csv, apply=True,
                                           expected=preview["revision"])
        self.assertFalse(result["applied"])
        self.assertIn("STALE_TRANSLATION_PREVIEW", {item["code"] for item in result["issues"]})
        self.assertEqual(self.locale.read_text(encoding="utf-8"), external)
        self.assertEqual(list(self.locale.parent.iterdir()), [self.locale])

    def test_overlapping_applies_cannot_both_replace_the_same_reviewed_locale(self):
        self.translated_csv("一番 {greeting}")
        first = self.csv
        initial = self.invoke("--import-csv", str(first))
        self.csv = self.base / "second.csv"
        self.translated_csv("二番 {greeting}")
        second = self.invoke("--import-csv", str(self.csv))
        results = []
        replace = os.replace

        def overlap(staged, target):
            # Freeze the first writer after its final revision check.
            with patch.object(os, "replace", replace):
                results.append(localization.localize(self.project, "ja", import_csv=self.csv, apply=True,
                                                     expected=second["revision"]))
            replace(staged, target)

        with patch.object(os, "replace", overlap):
            result = localization.localize(self.project, "ja", import_csv=first, apply=True,
                                           expected=initial["revision"])
        self.assertTrue(result["applied"])
        self.assertEqual(len(results), 1)
        self.assertFalse(results[0]["applied"])
        self.assertFalse(results[0]["passed"])
        self.assertIn("一番", self.locale.read_text(encoding="utf-8"))
        self.assertEqual(list(self.locale.parent.iterdir()), [self.locale])

    def test_stable_rows_without_a_locale_and_unconfirmed_changed_sources_do_not_apply(self):
        self.scene.write_text('[ch line_id=ln_a text=First]',encoding="utf-8")
        self.invoke("--export-csv",str(self.csv))
        rows = self.csv_rows()
        rows[0]["Language"] = ""
        rows[0]["Translation"] = "最初"
        self.write_rows(rows)
        self.assertFalse(self.invoke("--import-csv", str(self.csv))["passed"])
        rows[0]["Language"] = "ja"
        self.write_rows(rows)
        self.apply_rows()
        original = self.locale.read_bytes()
        self.scene.write_text('[ch line_id=ln_a text=Middle]',encoding="utf-8")
        rows[0].update(Source="Middle",Review="review",Translation="途中")
        self.write_rows(rows)
        self.assertFalse(self.invoke("--import-csv", str(self.csv))["passed"])
        self.assertEqual(self.locale.read_bytes(), original)
        rows[0]["Review"] = "confirmed"
        self.write_rows(rows)
        self.apply_rows()
        self.assertEqual(self.invoke()["entries"][0]["translation"], "途中")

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
        invalid = next(row for row in bad["entries"] if row["source"] == "Hi {greeting}")
        self.assertEqual(invalid.get("rejected"), "wrong")
        self.assertNotEqual(invalid["translation"], "wrong")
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
