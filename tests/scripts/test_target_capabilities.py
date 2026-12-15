#!/usr/bin/env python3
"""Target capability contracts through selected native and author CLI processes."""
import hashlib
import json
import os
import shutil
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import caesura_build
from cubism_assets import shader_paths


class NativeCapabilityQuery(unittest.TestCase):
    def test_selected_binary_reports_effective_build_without_initializing_backends(self):
        binary = caesura_build.find_engine()
        before = hashlib.sha256(binary.read_bytes()).hexdigest()
        with tempfile.TemporaryDirectory(prefix="caesura-capabilities-") as scratch:
            result = subprocess.run([str(binary), "--capabilities-json"], cwd=scratch,
                                    capture_output=True, text=True, encoding="utf-8",
                                    errors="replace", timeout=15)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            profile = json.loads(result.stdout)
            self.assertEqual(list(Path(scratch).iterdir()), [])
        self.assertEqual(hashlib.sha256(binary.read_bytes()).hexdigest(), before)
        self.assertEqual(profile["schema"], 1)
        self.assertEqual(profile["target"], "native")
        self.assertEqual(profile["scope"], "build")
        self.assertIn(profile["platform"], ("windows", "linux", "macos", "ios", "android"))
        catalog = (ROOT / "config/runtime-capabilities.json").read_text(encoding="utf-8")
        digest = hashlib.sha256(catalog.replace("\r\n", "\n").encode()).hexdigest()
        self.assertEqual(profile["catalog_sha256"], digest)
        self.assertEqual(set(profile["compiled"]), {"ffmpeg", "live2d", "steam"})
        for name, value in profile["compiled"].items():
            self.assertIs(type(value), bool)
            expected = os.environ.get("CAESURA_EXPECT_" + name.upper())
            if expected is not None:
                self.assertIn(expected, ("0", "1"))
                self.assertEqual(value, expected == "1", name)
        self.assertNotIn("[BackendFactory]", result.stdout + result.stderr)
        self.assertNotIn("Entering main loop", result.stdout + result.stderr)


class CapabilityPreflight(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.lua = caesura_build.find_lua()
        binary = caesura_build.find_engine()
        result = subprocess.run([str(binary), "--capabilities-json"], capture_output=True,
                                text=True, encoding="utf-8", timeout=15)
        if result.returncode:
            raise RuntimeError("selected binary lacks a capability profile: " + result.stderr)
        cls.native = json.loads(result.stdout)
        cls.web = {"schema": 1, "target": "web", "platform": "browser", "scope": "build",
                   "catalog_sha256": cls.native["catalog_sha256"], "compiled": {}}

    def check_project(self, scene, declaration=None, *, profile=None, target="web"):
        with tempfile.TemporaryDirectory(prefix="caesura-preflight-") as scratch:
            directory = Path(scratch) / "项目 空格"
            directory.mkdir()
            story = directory / "story.ks"
            story.write_text(scene, encoding="utf-8")
            project = directory / "caesura.project.json"
            project.write_text(json.dumps({} if declaration is None else declaration), encoding="utf-8")
            facts = directory / "profile.json"
            facts.write_text(json.dumps(profile or self.web), encoding="utf-8")
            report = directory / "report.json"
            result = subprocess.run([self.lua, str(ROOT / "scripts/ks_check.lua"),
                                     "--target", target, "--profile", str(facts),
                                     "--project", str(project), "--json-output", str(report),
                                     "--capabilities-only", str(story)],
                                    cwd=ROOT, capture_output=True, text=True, encoding="utf-8", timeout=30)
            self.assertTrue(report.is_file(), result.stdout + result.stderr)
            return result.returncode, json.loads(report.read_text(encoding="utf-8")), result.stdout + result.stderr

    def test_static_video_is_required_without_a_declaration(self):
        rc, report, output = self.check_project('[video file="opening.mpg"]\n[p]\n')
        self.assertEqual(rc, 1, output)
        self.assertFalse(report["passed"])
        self.assertIn("video.play", json.dumps(report["errors"]))
        self.assertIn("story.ks", json.dumps(report["requirements"]))

    def test_optional_video_is_reported_as_a_skip(self):
        rc, report, output = self.check_project('[video file="opening.mpg"]\n[p]\n',
            {"capabilities": {"optional": ["video.play"]}})
        self.assertEqual(rc, 0, output)
        self.assertTrue(report["passed"])
        self.assertTrue(report["warnings"])
        self.assertIn("unsupported", json.dumps(report["warnings"]))

    def test_declared_required_feature_is_checked_without_an_executed_call(self):
        rc, report, output = self.check_project('[p]\n',
            {"capabilities": {"required": ["video.play"]}})
        self.assertEqual(rc, 1, output)
        self.assertFalse(report["passed"])

    def test_approximation_requires_explicit_acceptance(self):
        scene = '[palette effect="apply" id="night"]\n[p]\n'
        rc, denied, _ = self.check_project(scene)
        self.assertEqual(rc, 1)
        self.assertFalse(denied["passed"])
        rc, accepted, output = self.check_project(scene,
            {"capabilities": {"accept_approximate": ["render.postfx.lut3d"]}})
        self.assertEqual(rc, 0, output)
        self.assertTrue(accepted["passed"])
        self.assertIn("approximate", json.dumps(accepted["requirements"]))

    def test_dynamic_lua_is_unproved_without_rejecting_the_whole_project(self):
        scene = '[iscript]\nif false then require("backend").video_play("opening.mpg") end\n[endscript]\n[p]\n'
        rc, report, output = self.check_project(scene)
        self.assertEqual(rc, 0, output)
        self.assertTrue(report["passed"])
        self.assertTrue(report["not_proven"])

    def test_bad_declaration_and_catalog_identity_fail_before_packaging(self):
        for caps in ({"requred": ["video.play"]}, {"required": "video.play"},
                     {"required": ["video.paly"]}, {"required": ["video.play", "video.play"]},
                     {"required": ["video.play"], "optional": ["video.play"]}, None):
            with self.subTest(caps=caps):
                rc, report, _ = self.check_project('[p]\n', {"capabilities": caps})
                self.assertEqual(rc, 1)
                self.assertFalse(report["passed"])
        wrong = dict(self.web, catalog_sha256="0" * 64)
        rc, report, _ = self.check_project('[p]\n', profile=wrong)
        self.assertEqual(rc, 1)
        self.assertFalse(report["passed"])

    def test_native_sdk_off_does_not_erase_basic_mpeg_eligibility(self):
        profile = json.loads(json.dumps(self.native))
        profile["compiled"]["ffmpeg"] = False
        rc, report, output = self.check_project('[video file="opening.mpg"]\n[p]\n',
            profile=profile, target="native")
        self.assertEqual(rc, 0, output)
        self.assertTrue(report["passed"])
        rc, report, _ = self.check_project('[video file="opening.mp4"]\n[p]\n',
            profile=profile, target="native")
        self.assertEqual(rc, 1)
        self.assertIn("video.ffmpeg", json.dumps(report["errors"]))


class AuthorCapabilityEntrypoints(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.engine = caesura_build.find_engine()
        cls.lua = caesura_build.find_lua()

    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory(prefix="caesura-author-capability-")
        self.addCleanup(self.scratch.cleanup)
        self.directory = Path(self.scratch.name).resolve()
        self.project = self.directory / "作者 项目"
        self.project.mkdir()
        self.story = self.project / "story.ks"
        self.story.write_text('[p]\n[end]\n', encoding="utf-8")

    def creator(self, *args):
        env = dict(os.environ, CAESURA_ENGINE=str(self.engine), CAESURA_LUA=str(self.lua))
        return subprocess.run([sys.executable, str(ROOT / "scripts/caesura.py"), *map(str, args)],
                              cwd=self.directory, env=env, capture_output=True, text=True,
                              encoding="utf-8", errors="replace", timeout=60)

    def test_check_entrypoint_uses_project_declaration_from_an_external_cwd(self):
        self.story.write_text('[video file="opening.mpg"]\n[p]\n', encoding="utf-8")
        (self.project / 'caesura.project.json').write_text(
            '{"capabilities":{"optional":["video.play"]}}', encoding="utf-8")
        report = self.directory / "result.json"
        result = self.creator("check", self.story, "--target", "web", "--json-output", report)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        data = json.loads(report.read_text(encoding="utf-8"))
        self.assertTrue(data["passed"])
        self.assertTrue(data["warnings"])

    def test_build_and_package_cannot_skip_required_capabilities_or_touch_existing_output(self):
        (self.project / "caesura.project.json").write_text(
            '{"capabilities":{"required":["video.play"],"optional":["video.play"]}}', encoding="utf-8")
        output = self.directory / "previous-output"
        output.mkdir()
        sentinel = output / "user-kept.txt"
        sentinel.write_bytes(b"retain existing output")
        for command in ("build", "package"):
            for skip in (False, True):
                with self.subTest(command=command, skip=skip):
                    args = [command, self.project, "--out", output, "--engine", self.engine]
                    if skip: args.append("--skip-check")
                    result = self.creator(*args)
                    self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                    self.assertIn("required_optional_overlap", result.stdout + result.stderr)
                    self.assertEqual(list(output.iterdir()), [sentinel])
                    self.assertEqual(sentinel.read_bytes(), b"retain existing output")

    def test_scene_blur_preflight_accepts_native_and_web_builds(self):
        self.story.write_text('[blur amount=12 time=96]\n[end]\n', encoding="utf-8")
        native = self.creator("check", self.story, "--target", "native", "--engine", self.engine)
        self.assertEqual(native.returncode, 0, native.stdout + native.stderr)
        web = self.creator("check", self.story, "--target", "web")
        self.assertEqual(web.returncode, 0, web.stdout + web.stderr)

    def test_game_only_build_ships_shader_files_for_selected_cubism_engine(self):
        profile = caesura_build.native_capability_profile(self.engine)
        out = self.directory / "assembled-game"
        result = self.creator("build", self.project, "--out", out, "--engine", self.engine)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        if profile["compiled"]["live2d"]:
            for path in shader_paths(profile["platform"]):
                self.assertTrue((out / path).is_file(), path)
                self.assertEqual((out / path).read_bytes(), (self.engine.parent / path).read_bytes())
        else:
            self.assertFalse((out / "FrameworkShaders").exists())
            self.assertFalse((out / "FrameworkMetallibs").exists())

    def test_game_only_build_preserves_flat_linux_cubism_shaders(self):
        engine = self.directory / self.engine.name
        shutil.copy2(self.engine, engine)
        shader_dir = self.directory / "FrameworkShaders"
        shader_dir.mkdir()
        contract = ROOT / "scripts" / "cubism_opengl_shaders.txt"
        shader_files = {name: name.encode("ascii")
                        for name in contract.read_text(encoding="utf-8").splitlines()}
        for name, content in shader_files.items():
            (shader_dir / name).write_bytes(content)
        (shader_dir / "compile.log").write_text("local log", encoding="utf-8")

        profile = caesura_build.native_capability_profile(self.engine)
        profile["platform"] = "linux"
        profile["compiled"]["live2d"] = True
        out = self.directory / "linux-game"
        with mock.patch.object(caesura_build, "native_capability_profile", return_value=profile):
            report = caesura_build.run_capability_check(self.project, [self.story], "native", engine=engine)
        self.assertTrue(report["passed"])
        caesura_build._assemble_clean(self.project, self.story, engine, out, False, False,
                                      quiet=True, capabilities=report)
        exported = out / "FrameworkShaders"
        self.assertEqual({path.name: path.read_bytes() for path in exported.iterdir()}, shader_files)

        (shader_dir / "FragShaderSrcSetupMask.frag").unlink()
        with self.assertRaisesRegex(caesura_build.BuildError, "FragShaderSrcSetupMask.frag"):
            caesura_build._assemble_clean(self.project, self.story, engine, out, False, False,
                                          quiet=True, capabilities=report)
        self.assertEqual({path.name: path.read_bytes() for path in exported.iterdir()}, shader_files)

    def test_changed_checked_inputs_are_rejected_before_assembly_acquires_output(self):
        metadata = self.project / "caesura.project.json"
        metadata.write_text('{}', encoding="utf-8")
        for mutation in ("scene", "new-scene", "declaration"):
            with self.subTest(mutation=mutation):
                report = caesura_build.run_capability_check(self.project, [self.story], "native", engine=self.engine)
                output = self.directory / ("previous-" + mutation)
                output.mkdir()
                (output / "BUILD-INFO.json").write_text('{"kind":"caesura-game-only"}', encoding="utf-8")
                sentinel = output / "retained.txt"
                sentinel.write_bytes(b"prior complete output")
                extra = self.project / "new.ks"
                if mutation == "scene": self.story.write_text('[video file="opening.mp4"]\n', encoding="utf-8")
                elif mutation == "new-scene": extra.write_text('[vfx type="blur"]\n', encoding="utf-8")
                else: metadata.write_text('{"capabilities":{"required":["kag.live2d_motion"]}}', encoding="utf-8")
                try:
                    with self.assertRaisesRegex(caesura_build.BuildError, "inputs changed"):
                        caesura_build._assemble_clean(self.project, self.story, self.engine, output,
                            shared_assets=False, dev_mode=False, capabilities=report)
                    self.assertEqual(sentinel.read_bytes(), b"prior complete output")
                    self.assertTrue((output / "BUILD-INFO.json").is_file())
                finally:
                    self.story.write_text('[p]\n[end]\n', encoding="utf-8")
                    metadata.write_text('{}', encoding="utf-8")
                    extra.unlink(missing_ok=True)

    def test_native_checks_reject_stale_source_catalog_even_when_binary_and_generated_data_match(self):
        engine_root = self.directory / "tool-copy"
        shutil.copytree(ROOT / "scripts", engine_root / "scripts")
        (engine_root / "config").mkdir()
        source = (ROOT / "config/runtime-capabilities.json").read_text(encoding="utf-8")
        (engine_root / "config/runtime-capabilities.json").write_text(source + "\n", encoding="utf-8")
        with mock.patch.object(caesura_build, "ROOT", engine_root):
            with self.assertRaisesRegex(caesura_build.BuildError, "catalog is stale"):
                caesura_build.run_capability_check(self.project, [self.story], "native", engine=self.engine)

    def test_actual_copied_runtime_and_project_cannot_inherit_an_earlier_pass(self):
        (self.project / "caesura.project.json").write_text('{}', encoding="utf-8")
        original_copy = caesura_build._copy_tree
        for mutation in ("runtime", "project"):
            with self.subTest(mutation=mutation):
                report = caesura_build.run_capability_check(self.project, [self.story], "native", engine=self.engine)
                # This private assembly entry receives the physical path pinned
                # by cmd_build/cmd_package (macOS temp roots may use /var).
                output = caesura_build._canonical_output_path(self.directory / ("new-copy-" + mutation))
                changed = []
                def corrupt_owned_copy(source, destination, *, player_project=False):
                    original_copy(source, destination, player_project=player_project)
                    if mutation == "runtime" and source.resolve() == (ROOT / "scripts").resolve():
                        with (destination / "backend.lua").open("a", encoding="utf-8") as file:
                            file.write("\n-- changed after preflight\n")
                        changed.append("runtime")
                    if mutation == "project" and source.resolve() == self.project.resolve():
                        (destination / "caesura.project.json").write_text(
                            '{"capabilities":{"required":["kag.live2d_motion"]}}', encoding="utf-8")
                        changed.append("project")
                with mock.patch.object(caesura_build, "_copy_tree", side_effect=corrupt_owned_copy):
                    with self.assertRaisesRegex(caesura_build.BuildError, "Copied " + mutation + " differs"):
                        caesura_build._assemble_clean(self.project, self.story, self.engine, output,
                            shared_assets=False, dev_mode=False, quiet=True, capabilities=report)
                self.assertEqual(changed, [mutation])
                self.assertFalse(output.exists(), "failed owned assembly must not retain a successful output")

    def test_manifests_and_real_copy_share_the_existing_development_file_filter(self):
        (self.project / "entry.lua").write_text('-- authored dynamic entry\n', encoding="utf-8")
        for directory in ("node_modules", ".git", "__pycache__"):
            ignored = self.project / directory
            ignored.mkdir()
            (ignored / "helper.lua").write_text('-- development dependency\n', encoding="utf-8")
            (ignored / "unshipped.ks").write_text('[live2d_expression model="haru" expression="smile"]\n', encoding="utf-8")
        scenes = caesura_build.collect_scenes(self.project)
        self.assertEqual(scenes, [self.story])
        report = caesura_build.run_capability_check(self.project, scenes, "native", engine=self.engine)
        self.assertTrue(report["passed"])
        self.assertIn("entry.lua", report["inputs"]["project_files"])
        self.assertFalse(any("node_modules" in key for key in report["inputs"]["project_files"]))
        copy = self.directory / "actual-copy"
        caesura_build._copy_tree(self.project, copy)
        self.assertEqual(caesura_build._project_capability_files(copy), report["inputs"]["project_files"])
        self.assertEqual(caesura_build._runtime_capability_files(copy), {"entry.lua": report["inputs"]["project_files"]["entry.lua"]})

    def test_packaged_profile_does_not_copy_optional_host_provenance(self):
        profile = caesura_build.native_capability_profile(self.engine)
        profile["binary"] = r"C:\private-host\bin\CaesuraAmeKAG.exe"
        profile["bundle_files"] = {"/private-host/runtime/path": "0" * 64}
        report = caesura_build._packaged_capability_report({"profile": profile}, self.project)
        self.assertNotIn("private-host", json.dumps(report))
        self.assertNotIn("bundle_files", report["profile"])
        self.assertEqual(report["profile"]["binary"], "CaesuraAmeKAG.exe")
        self.assertEqual(report["profile"]["binary_sha256"], profile["binary_sha256"])


class StudioDiagnostics(unittest.TestCase):
    def diagnose(self, root, *, target="web"):
        result = subprocess.run(
            [sys.executable, "-B", str(ROOT / "scripts/caesura.py"), "diagnose", str(root),
             "--target", target],
            cwd=root, capture_output=True, text=True, encoding="utf-8", timeout=60,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["schema"], 1)
        self.assertEqual(report["target"], target)
        self.assertEqual(report["passed"], not any(row["severity"] == "error" for row in report["diagnostics"]))
        self.assertNotIn(str(root), result.stdout)
        return report

    def test_one_report_contains_runtime_contract_flow_media_and_capability_rows(self):
        with tempfile.TemporaryDirectory(prefix="studio-diagnostics-") as scratch:
            root = Path(scratch) / "作者 空格"
            subdir = root / "章节"
            subdir.mkdir(parents=True)
            (root / "caesura.project.json").write_text("{}", encoding="utf-8")
            (subdir / "第二章.ks").write_bytes(("\ufeff*start\r\n"
                '[mispelled]\r\n[bg storage="assets/bg/missing.png"]\r\n'
                '[video file="assets/video/intro.mp4"]\r\n'
                '[select]\r\n[sel target=*missing text="中文 🪷"]\r\n[endselect]\r\n').encode())
            (root / "entry.lua").write_text("error('author Lua must never execute')", encoding="utf-8")
            report = self.diagnose(root)
        self.assertFalse(report["passed"])
        rows = {(r["code"], r.get("line")): r for r in report["diagnostics"]}
        for code, line, level in (
            ("KAG_UNKNOWN_COMMAND", 2, "error"), ("MEDIA_NOT_FOUND", 3, "error"),
            ("TARGET_UNSUPPORTED", 4, "error"), ("BROKEN_CHOICE_TARGET", 6, "error"),
        ):
            result = rows[code, line]
            self.assertEqual(result["path"], "章节/第二章.ks")
            self.assertEqual(result["severity"], level)
            self.assertEqual(result["column"], 1)
        self.assertIn("entry.lua", [r.get("path") for r in report["diagnostics"] if r["severity"] == "info"])

    def test_optional_unavailable_media_does_not_become_a_missing_error_and_native_profile_matches(self):
        with tempfile.TemporaryDirectory(prefix="studio-optional-media-") as scratch:
            root = Path(scratch)
            (root / "caesura.project.json").write_text(
                json.dumps({"capabilities": {"optional": ["video.play", "video.ffmpeg"]}}),
                encoding="utf-8")
            (root / "story.ks").write_text(
                '[video file="assets/video/unused.mp4"]\n[end]\n', encoding="utf-8")
            result = self.diagnose(root)
            self.assertTrue(result["passed"])
            self.assertIn("TARGET_OPTIONAL_SKIPPED", [r["code"] for r in result["diagnostics"]])
            # Native sees the actual selected binary, independently of the
            # installed build's optional feature inventory.
            (root / "story.ks").write_text('[ch text="中文"]\n[end]\n', encoding="utf-8")
            self.assertTrue(self.diagnose(root, target="native")["passed"])

    def test_unparseable_scene_keeps_sibling_diagnostics_and_empty_workspace_is_actionable(self):
        with tempfile.TemporaryDirectory(prefix="studio-malformed-scene-") as scratch:
            root = Path(scratch)
            self.assertIn("NO_SCENES", [r["code"] for r in self.diagnose(root)["diagnostics"]])
            (root / "bad.ks").write_text('[ch text="unterminated', encoding="utf-8")
            (root / "story.ks").write_text('[bg storage="assets/bg/missing.png"]\n', encoding="utf-8")
            rows = {(r["code"], r.get("path")) for r in self.diagnose(root)["diagnostics"]}
            self.assertIn(("KAG_PARSE_FAILED", "bad.ks"), rows)
            self.assertIn(("MEDIA_NOT_FOUND", "story.ks"), rows)


if __name__ == "__main__":
    unittest.main(verbosity=2)
