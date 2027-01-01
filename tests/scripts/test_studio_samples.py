"""Rebuild the S01 Studio inputs and drive the real Lua authoring contracts."""

import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import wave


ROOT = Path(__file__).resolve().parents[2]
FIXTURES = ROOT / "tests/fixtures/studio"
sys.path.insert(0, str(ROOT / "scripts"))
from caesura_build import collect_scenes, find_lua, run_capability_check, scan_asset_dependencies


class HeadlessSample(unittest.TestCase):
    def test_full_story_reaches_end_without_an_ending_jump(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith("SAMPLE_")}
        story = "demo/example_game/story.Ksn"
        result = subprocess.run([find_lua(), "tests/scripts/sample_game_headless.lua"], cwd=ROOT,
                                env={**env, "SAMPLE_STORY": story}, capture_output=True,
                                encoding="utf-8", errors="replace", timeout=60)
        log = result.stdout + result.stderr
        self.assertEqual(result.returncode, 0, log[-3000:])
        self.assertNotIn("ENDING_JUMP:", log)
        self.assertRegex(result.stdout,
                         r"(?m)^RESULT DONE:\d+ token=\d+ clicks=[1-9]\d* scene=demo/example_game/story\.Ksn$")

    def test_symbolic_scene_blur_is_bound_to_the_rendered_frame(self):
        source = """
            package.loaded.config = {window_width = 800, window_height = 600}
            package.loaded.layers = {render = function() end}
            local hw = dofile('tests/scripts/headless_render_fixture.lua').install()
            local render = _CAESURA_BACKEND.render
            local runner = {render = function() return true end, get_ctx = function() end}
            assert(not render('is_postfx_active'))
            assert(render('set_scene_blur', 0.25) and render('is_postfx_active'))
            for _, radius in ipairs({-1, 256, 0/0, math.huge, '4'}) do
                assert(render('set_scene_blur', radius) == false)
            end
            hw.pump(runner)
            local first = hw.completed
            assert(first[1][1] == 'set_scene_blur' and first[1][2] == 0.25)
            hw.pump(runner)
            assert(hw.completed[1][2] == 0.25)
            assert(render('set_scene_blur', 0) and not render('is_postfx_active'))
            hw.pump(runner)
            assert(#hw.completed == 0 and first[1][2] == 0.25)
            assert(render('set_scene_blur', 255) and render('clear_postfx'))
            hw.pump(runner)
            assert(#hw.completed == 0 and not render('is_postfx_active'))
            local ok, err = pcall(render, 'unsupported_effect')
            assert(not ok and err:find('unsupported headless render boundary', 1, true))
        """
        result = subprocess.run([find_lua(), "-"], cwd=ROOT, input=source,
                                capture_output=True, encoding="utf-8", timeout=15)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


class StudioSamples(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="caesura-studio-samples-")
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.output = self.base / "projects/短篇 A 和兼容 B"
        self.output.parent.mkdir()
        self.invoke("--output", self.output)
        self.report = json.loads((self.output / "samples.json").read_bytes())

    def invoke(self, action, path, *, expected=0):
        result = subprocess.run([sys.executable, "-I", "-B", FIXTURES / "studio_samples.py", action, path],
                                cwd=self.base, capture_output=True, text=True, encoding="utf-8", timeout=30)
        text = result.stdout + result.stderr
        self.assertEqual(result.returncode, expected, text)
        return text

    def test_rebuild_is_byte_identical_and_bound_to_source(self):
        duplicate = self.base / "交接"
        self.invoke("--output", duplicate)
        self.invoke("--verify", duplicate)
        expected = (FIXTURES / "samples.sha256").read_text(encoding="ascii").strip()
        ledger = (duplicate / "samples.json").read_bytes()
        self.assertEqual(hashlib.sha256(ledger).hexdigest(), expected)
        self.assertEqual(ledger, (self.output / "samples.json").read_bytes())
        files = {path.relative_to(duplicate).as_posix() for path in duplicate.rglob("*") if path.is_file()}
        self.assertEqual(files, set(self.report["files"]) | {"samples.json"})
        for name, record in self.report["files"].items():
            content = (duplicate / name).read_bytes()
            self.assertTrue(record["source"], name)
            self.assertEqual(record["bytes"], len(content))
            self.assertEqual(record["sha256"], hashlib.sha256(content).hexdigest())
            self.assertEqual((self.output / name).read_bytes(), content)

    def test_refuse_overwrite_or_reseal_after_author_edit(self):
        story = self.output / "A/story.ks"
        story.write_bytes(b"author edit")
        self.assertIn("A/story.ks", self.invoke("--verify", self.output, expected=1))
        record = self.report["files"]["A/story.ks"]
        record.update(bytes=11, sha256=hashlib.sha256(story.read_bytes()).hexdigest())
        (self.output / "samples.json").write_text(json.dumps(self.report), encoding="utf-8")
        self.invoke("--verify", self.output, expected=1)
        self.invoke("--output", self.output, expected=1)
        self.assertEqual(story.read_bytes(), b"author edit")
        empty = self.base / "empty"
        empty.mkdir()
        self.invoke("--output", empty, expected=1)
        self.assertEqual(list(empty.iterdir()), [])

    def test_missing_and_untracked_files_are_not_accepted(self):
        (self.output / "B/extra.ks").write_bytes(b"[end]")
        self.assertIn("B/extra.ks", self.invoke("--verify", self.output, expected=1))
        (self.output / "A/assets/fg/conductor.png").unlink()
        self.assertIn("A/assets/fg/conductor.png", self.invoke("--verify", self.output, expected=1))

    def test_redirected_destination_is_not_traversed(self):
        link = self.base / "alias"
        if os.name == "nt":
            import _winapi
            _winapi.CreateJunction(str(self.output), str(link))
            self.addCleanup(link.rmdir)
        else:
            link.symlink_to(self.output, target_is_directory=True)
            self.addCleanup(link.unlink)
        self.assertIn("linked output", self.invoke("--output", link / "copy", expected=1))
        self.assertIn("linked output", self.invoke("--verify", link, expected=1))
        self.assertFalse((self.output / "copy").exists())
        self.invoke("--verify", self.output)

    def test_targets_and_media_use_project_files_only(self):
        project = self.output / "A"
        scenes = collect_scenes(project)
        report = run_capability_check(project, scenes, "web")
        self.assertTrue(report["passed"])
        self.assertEqual(report["not_proven"], [])
        refs = scan_asset_dependencies(scenes, project=project, capabilities=report)
        self.assertEqual(refs["dynamic"] + refs["invalid"] + refs["skipped"], [])
        media = {path.relative_to(project).as_posix() for path in (project / "assets").rglob("*") if path.is_file()}
        self.assertEqual(set(refs["static"]), media)
        self.assertEqual({name.split("/")[1] for name in media}, {"bg", "fg", "bgm", "se", "voice"})
        for name in media:
            path = project / name
            if path.suffix == ".wav":
                with wave.open(str(path), "rb") as audio:
                    self.assertEqual(audio.getsampwidth(), 2)
                    self.assertTrue(any(audio.readframes(audio.getnframes())))
            else:
                self.assertTrue(path.read_bytes().startswith(b"\x89PNG\r\n\x1a\n"))

    def test_two_lua_processes_restore_the_choice_and_hit_both_endings(self):
        entry = (self.output / "A/story.ks").relative_to(self.base).as_posix()
        routes = self.report["cases"]["A"]["routes"]
        self.assertEqual(len(routes), 2)
        for index, expected in enumerate(routes, 1):
            result = subprocess.run([find_lua(), FIXTURES / "read_routes.lua", ROOT / "scripts", entry, str(index)],
                                    cwd=self.base, capture_output=True, text=True, encoding="utf-8", timeout=30)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertIn("CHOICE " + expected["choice"], result.stdout.splitlines())
            self.assertIn("ENDING " + expected["ending"], result.stdout.splitlines())
        self.invoke("--verify", self.output)

    def test_legacy_and_corrupt_copy_are_distinct_and_rejected_by_lint_or_utf8(self):
        original = (ROOT / "tests/projects/u11_legacy_release/story.ks").read_bytes()
        self.assertEqual((self.output / "B/archive/story.ks").read_bytes(), original)
        scene = self.output / "B/story.ks"
        data = scene.read_bytes()
        self.assertTrue(data.startswith(b"\xef\xbb\xbf"))
        self.assertNotIn(b"\n", data.replace(b"\r\n", b""))
        text = data.decode("utf-8")
        for marker in ("; 旧稿", "🌧", "[macro ", "[iscript]", 'target="$f.route"', "[old_plugin_command "):
            self.assertIn(marker, text)
        self.assertEqual(text.count("\r\n*duplicate\r\n"), 2)
        rejected = subprocess.run([find_lua(), "scripts/ks_check.lua", scene],
                                  cwd=ROOT, capture_output=True, text=True, encoding="utf-8", timeout=30)
        self.assertEqual(rejected.returncode, 1, rejected.stdout + rejected.stderr)
        self.assertIn("old_plugin_command", rejected.stdout + rejected.stderr)
        self.assertIn("[label *duplicate] defined more than once", rejected.stdout + rejected.stderr)
        damaged = (self.output / "B-damaged/story.ks").read_bytes()
        with self.assertRaises(UnicodeDecodeError):
            damaged.decode("utf-8")
        self.assertEqual(damaged.replace(b"\xff", b"", 1), data)


if __name__ == "__main__":
    unittest.main(verbosity=2)
