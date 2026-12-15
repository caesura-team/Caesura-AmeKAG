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
