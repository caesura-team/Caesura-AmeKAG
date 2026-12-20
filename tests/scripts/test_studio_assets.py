"""Exercise the author-facing static asset review and transaction."""

import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[2]


class AssetReferences(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="caesura-asset-review-")
        self.addCleanup(temp.cleanup)
        self.project = Path(temp.name).resolve(strict=True) / "作者 项目"
        self.asset = "assets/bg/原样.png"
        self.old = self.project / self.asset
        self.old.parent.mkdir(parents=True)
        self.old.write_bytes(b"sample media")
        self.scene = self.project / "场景.ks"
        self.text = ('\ufeff; assets/bg/原样.png remains documentation\r\n'
                     '[ch text="别改 assets/bg/原样.png 🪷"] [bg storage="assets/bg/原样.png"]\r\n'
                     "[bg storage='assets/bg/原样.png']\r\n[end]\r\n")
        self.scene.write_bytes(self.text.encode("utf-8"))

    def call(self, *args):
        result = subprocess.run(
            [sys.executable, "-B", str(ROOT / "scripts/caesura.py"), "asset-references",
             str(self.project), self.asset, *args], cwd=self.project,
            capture_output=True, text=True, encoding="utf-8", timeout=45,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["schema"], 1)
        return report

    def test_read_only_review_recognizes_only_an_unchanged_starter_bootstrap(self):
        entry = self.project / "entry.lua"
        for template in ("basic", "blank", "showcase"):
            data = (ROOT / "tools/project_templates" / template / "entry.lua").read_bytes()
            entry.write_bytes(data)
            clean = self.call()
            self.assertTrue(clean["passed"])
            self.assertEqual(clean["unproven"], [])
            self.assertEqual(len(clean["references"]), 2)
            self.assertTrue(self.call("--rename", "新场景.png")["retainsOriginal"])
            entry.write_bytes(data + b"\nlocal art = 'assets/bg/example.png'\n")
            changed = self.call()
            self.assertNotEqual(changed["revision"], clean["revision"])
            self.assertEqual(changed["unproven"][0]["path"], "entry.lua")
        entry.write_bytes(data)
        (self.project / "extra.lua").write_bytes(data)
        self.assertEqual(self.call()["unproven"][0]["path"], "extra.lua")

    def test_reviewed_exact_asset_rename_preserves_offsets_quotes_and_unrelated_source(self):
        preview = self.call("--rename", "新场景.png")
        self.assertTrue(preview["passed"])
        self.assertFalse(preview["retainsOriginal"])
        self.assertEqual([(r["line"], r["kind"]) for r in preview["references"]],
                         [(2, "rewrite"), (3, "rewrite")])
        self.assertEqual(self.scene.read_bytes(), self.text.encode("utf-8"))
        applied = self.call("--rename", "新场景.png", "--apply", "--expected-revision", preview["revision"])
        self.assertTrue(applied["applied"])
        self.assertFalse(self.old.exists())
        self.assertEqual(self.old.with_name("新场景.png").read_bytes(), b"sample media")
        expected = self.text.replace('storage="assets/bg/原样.png"', 'storage="assets/bg/新场景.png"')
        expected = expected.replace("storage='assets/bg/原样.png'", "storage='assets/bg/新场景.png'")
        self.assertEqual(self.scene.read_bytes(), expected.encode("utf-8"))

    def test_copy_to_a_new_author_folder_protects_existing_data(self):
        target = self.project.with_name("第二作者的 工程")
        command = [sys.executable, "-B", str(ROOT / "scripts/caesura.py"), "duplicate",
                   str(self.project), "--out", str(target)]
        copied = subprocess.run(command, capture_output=True, timeout=45)
        self.assertEqual(copied.returncode, 0, copied.stderr)
        self.assertEqual((target / self.scene.name).read_bytes(), self.scene.read_bytes())
        self.assertEqual((target / self.asset).read_bytes(), self.old.read_bytes())
        marker = target / "合作者笔记.txt"
        marker.write_bytes(b"keep")
        rejected = subprocess.run(command, capture_output=True, timeout=45)
        self.assertNotEqual(rejected.returncode, 0)
        self.assertEqual(marker.read_bytes(), b"keep")

    def test_rewrite_theme_gallery_and_presets_by_source_position_without_editing_titles(self):
        self.asset = "assets/fg/原样.png"
        self.old = self.project / self.asset
        self.old.parent.mkdir()
        self.old.write_bytes(b"portrait")
        ident = "4699d34d-fb34-4291-bd59-1610b25adde8"
        profile = {"schema": 1, "roles": [], "assets": [{"id": ident, "path": self.asset, "kind": "fg"}]}
        ui = {"schema": 1, "title": self.asset, "components": [{"id": "image", "asset": self.asset}]}
        encoded = json.dumps(ui, ensure_ascii=False).replace('"asset": "assets/', '"asset": "assets\\/')
        raw = ('\ufeff; @caesura-cast-v1 ' + json.dumps(profile, ensure_ascii=False) +
               '\r\n; 留下 assets/fg/原样.png 和 🚉\n[ch name=雨 text="assets/fg/原样.png" sprite="assets/fg/原样.png"]'
               '\r\n[unlock type=cg id="assets/fg/原样.png"][unlock name="assets/fg/原样.png"]'
               '\n[unlock "assets/fg/原样.png"]\r\n[unlock type=music id="assets/fg/原样.png"]\n[end]'
               '\r\n; @caesura-ui-v1\r\n[ui_theme data=[=[' + encoded + ']=]]\r\n')
        self.scene.write_bytes(raw.encode())
        target = "新 画]=]图.png"
        preview = self.call("--rename", target)
        self.assertEqual(self.scene.read_bytes(), raw.encode())
        self.assertCountEqual([row["command"] for row in preview["references"] if row["kind"] == "rewrite"],
                              ["cast", "ch", "unlock", "unlock", "unlock", "ui_theme"])
        result = self.call("--rename", target, "--apply", "--expected-revision", preview["revision"])
        self.assertTrue(result["applied"])
        self.assertTrue(result["retainsOriginal"])
        self.assertEqual(self.old.read_bytes(), b"portrait")
        self.assertEqual(self.old.with_name(target).read_bytes(), b"portrait")
        changed = self.scene.read_bytes().decode()
        new = "assets/fg/" + target
        self.assertIn('; 留下 assets/fg/原样.png 和 🚉\n[ch name=雨 text="assets/fg/原样.png" sprite="' + new + '"]', changed)
        self.assertIn('[unlock type=cg id="' + new + '"][unlock name="' + new + '"]', changed)
        self.assertIn('[unlock "' + new + '"]\r\n[unlock type=music id="assets/fg/原样.png"]', changed)
        profile["assets"][0]["path"] = new
        self.assertEqual(json.loads(changed.removeprefix('\ufeff; @caesura-cast-v1 ').split('\r\n')[0]), profile)
        ui["components"][0]["asset"] = new
        payload = changed.split('[ui_theme data=[=[')[1].removesuffix(']=]]\r\n')
        self.assertNotIn("]=]", payload)
        self.assertEqual(json.loads(payload), ui)
        self.assertEqual(changed.count("\r\n"), raw.count("\r\n"))
        self.asset = new
        self.assertEqual(len(self.call()["references"]), 6)

    def test_repeated_preloads_keep_neighbours_and_reject_values_that_would_split_the_list(self):
        raw = ('[preload type=texture path="assets/bg/原样.png,  assets/bg/other.png, assets/bg/原样.png"]'
               '[bg storage="assets/bg/原样.png"][end]\n')
        self.scene.write_bytes(raw.encode())
        rejected = self.call("--rename", "a,b.png")
        self.assertFalse(rejected["passed"])
        self.assertEqual(rejected["issues"][0]["code"], "INVALID_REFERENCE_EDIT")
        self.assertEqual(self.scene.read_bytes(), raw.encode())
        self.assertFalse(self.old.with_name("a,b.png").exists())
        preview = self.call("--rename", "两 处.png")
        self.assertEqual(len(preview["references"]), 3)
        applied = self.call("--rename", "两 处.png", "--apply", "--expected-revision", preview["revision"])
        self.assertTrue(applied["applied"])
        self.assertEqual(self.scene.read_bytes(), raw.replace("原样.png", "两 处.png").encode())

    def test_long_story_renames_3901_literal_paths_with_one_revision_and_one_commit(self):
        self.asset = "assets/fg/雨音-春季校服-微笑-通用立绘.png"
        self.old = self.project / self.asset
        self.old.parent.mkdir()
        self.old.write_bytes(b"media")
        chapters = self.project / "assets/script"
        chapters.mkdir()
        original = {}
        for i, size in enumerate((976, 975, 975, 975)):
            member = chapters / f"第一幕-章节{i}.ks"
            body = ('[ch name=雨音 sprite="' + self.asset + '" text="午后的钟"]\n') * size + '[end]\n'
            original[member] = body.encode()
            member.write_bytes(original[member])
        preview = self.call("--rename", "改装.png")
        self.assertEqual(len(preview["references"]), 3901)
        self.assertTrue(preview["passed"])
        for member, before in original.items():
            self.assertEqual(member.read_bytes(), before)
        changed = self.call("--rename", "改装.png", "--apply", "--expected-revision", preview["revision"])
        self.assertTrue(changed["applied"])
        self.assertEqual(changed["references"], preview["references"])
        for member, before in original.items():
            self.assertEqual(member.read_bytes(), before.replace(self.asset.encode(), "assets/fg/改装.png".encode()))

    def test_unknown_dispatch_and_broken_metadata_retain_old_media(self):
        for body in ('[my_plugin "assets/bg/原样.png"]',
                     '[if exp=true][bg storage="assets/bg/原样.png"]',
                     '[ui_theme data=[=[{"schema":1,"schema":2}]=]]'):
            with self.subTest(body=body):
                self.scene.write_bytes(body.encode())
                preview = self.call("--rename", "检查.png")
                self.assertTrue(preview["retainsOriginal"])
                self.assertFalse(any(item["kind"] == "rewrite" for item in preview["references"]))
                self.assertEqual(self.scene.read_bytes(), body.encode())

    def test_opaque_metadata_or_macro_never_loses_the_old_file_or_rewrites_executable_text(self):
        unsolved = ('; @caesura-cast-v2 {"assets":[{"path":"assets/bg/原样.png"}]}\n'
                    '[macro name=paint][bg storage="assets/bg/原样.png"][endmacro]\n'
                    '[unlock type=cg id="${f.art}"]\n'
                    '[ui_theme data=[=[{"schema":2,"components":[{"id":"image","asset":"assets/bg/原样.png"}]}]=]]\n')
        self.scene.write_bytes(unsolved.encode())
        preview = self.call("--rename", "背景.png")
        self.assertTrue(preview["retainsOriginal"])
        self.assertFalse(any(row["kind"] == "rewrite" for row in preview["references"]))
        result = self.call("--rename", "背景.png", "--apply", "--expected-revision", preview["revision"])
        self.assertTrue(result["applied"])
        self.assertEqual(self.old.read_bytes(), self.old.with_name("背景.png").read_bytes())
        self.assertEqual(self.scene.read_bytes(), unsolved.encode())

    def test_unproven_paths_and_author_lua_keep_the_original_alias(self):
        computed = self.text + '[bg storage="${dynamic.path}"]\r\n'
        self.scene.write_bytes(computed.encode("utf-8"))
        (self.project / "entry.lua").write_text("-- author Lua", encoding="utf-8")
        preview = self.call("--rename", "新场景.png")
        self.assertTrue(preview["retainsOriginal"])
        self.assertTrue({"场景.ks", "entry.lua"}.issubset({row["path"] for row in preview["unproven"]}))
        applied = self.call("--rename", "新场景.png", "--apply", "--expected-revision", preview["revision"])
        self.assertTrue(applied["applied"])
        self.assertEqual(self.old.read_bytes(), self.old.with_name("新场景.png").read_bytes())
        self.assertIn(b"${dynamic.path}", self.scene.read_bytes())

    def test_failed_promotion_rolls_back_asset_and_previous_scene_edits(self):
        first = self.project / "a-first.ks"
        first.write_bytes(b'[bg storage="assets/bg/placeholder.png"]'.replace(
            b"placeholder", "原样".encode("utf-8")))
        before = first.read_bytes()
        preview = self.call("--rename", "renamed.png")
        original_rename = Path.rename

        def blocked_write(source, destination):
            if (source.parent.name.startswith(".caesura-asset-rename-")
                and Path(destination) == self.scene):
                raise OSError("injected failure at the second scene publication")
            return original_rename(source, destination)

        sys.path.insert(0, str(ROOT / "scripts"))
        from studio_asset_references import asset_references
        with patch.object(Path, "rename", blocked_write):
            with self.assertRaisesRegex(OSError, "second scene publication"):
                asset_references(self.project, self.asset, rename="renamed.png",
                                 apply=True, expected=preview["revision"])
        self.assertEqual(first.read_bytes(), before)
        self.assertEqual(self.scene.read_bytes(), self.text.encode("utf-8"))
        self.assertEqual(self.old.read_bytes(), b"sample media")
        self.assertFalse(self.old.with_name("renamed.png").exists())
        self.assertFalse(list(self.project.rglob("*.previous-*")))

    def test_collision_stale_review_and_bad_filename_leave_all_paths_unmodified(self):
        contested = self.old.with_name("mine.png")
        contested.write_bytes(b"user file")
        invalid = self.call("--rename", "../escape.png")
        collision = self.call("--rename", contested.name)
        self.assertIn("INVALID_ASSET_NAME", [r["code"] for r in invalid["issues"]])
        self.assertIn("ASSET_NAME_CONFLICT", [r["code"] for r in collision["issues"]])
        reviewed = self.call("--rename", "free.png")
        self.scene.write_bytes((self.text + "; new author edit").encode())
        stale = self.call("--rename", "free.png", "--apply", "--expected-revision", reviewed["revision"])
        self.assertIn("STALE_ASSET_REVIEW", [r["code"] for r in stale["issues"]])
        self.assertEqual(self.old.read_bytes(), b"sample media")
        self.assertEqual(contested.read_bytes(), b"user file")
        self.assertFalse(self.old.with_name("free.png").exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)
