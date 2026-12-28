"""Real app trees and native command records. No macOS or GPU acceptance here."""
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
import macos_app_smoke as smoke
import native_package_runtime as native
from package_runtime import RuntimeContractError
from package_verification import inspect_inventory, _sha256_file


class MacAppSmokeTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="mac app 中文 ")
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.app = self.root / "package"
        self.attempt = self.root / "attempt"
        self.contents = self.app / "Contents"
        self.engine = self.contents / "MacOS/CaesuraAmeKAG"
        self.engine.parent.mkdir(parents=True)
        self.engine.write_bytes(b"fixture only")
        self.engine.chmod(0o755)
        framework = self.contents / "Frameworks/libSDL3.dylib"
        framework.parent.mkdir()
        framework.write_bytes(b"fixture library")
        (self.engine.parent / framework.name).symlink_to("../Frameworks/libSDL3.dylib")
        self.content = self.contents / "Resources/CaesuraContent"
        for name in ("scripts/config.lua", "scripts/kag/init.lua", "demo/entry.lua",
                     "demo/galgame_demo.Ksn", "assets/fonts/NotoSansCJKsc-Regular.otf"):
            path = self.content / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(name.encode())
        self.problem = ""
        self.command = None
        host = patch.object(native, "_host_platform", return_value="macos")
        host.start()
        self.addCleanup(host.stop)
        launcher = patch.object(native, "run_runtime_command", side_effect=self.child)
        self.runner = launcher.start()
        self.addCleanup(launcher.stop)

    def child(self, argv, cwd, env, control, out, err, timeout, **kwargs):
        self.command = argv, cwd, env
        exe = Path(argv[0])
        target = exe.parents[2]
        resources = target / "Contents/Resources/CaesuraContent"
        home = Path(env["HOME"])
        profile = home / "Library/Application Support/Caesura/com.caesura.amekag"
        for name in ("saves", "logs", "settings", "cache/ksc", "mods"):
            (profile / name).mkdir(parents=True)
        (profile / "logs/caesura_fixture.log").write_bytes(b"fixture")
        for name in ("scripts", "demo", "assets"):
            parent = self.content if self.problem == "foreign link" else resources
            (profile / name).symlink_to(parent / name, target_is_directory=True)
        shown = cwd if self.problem == "cwd" else profile
        root = self.content if self.problem == "foreign root" else resources
        err.write(f"[main] macOS application resources: {root}\n[main] Working directory: {shown}/\n".encode())
        mode = argv[argv.index("--audio-output") + 1]
        physical = "NOT_RUN" if mode == "software" else "NOT_VERIFIED"
        clock = "fixed; step_ms=16" if mode == "software" else "realtime"
        text = (
            "[Lua] Loading script: scripts/config.lua\n"
            "[Lua] Loading script: scripts/kag/init.lua\n"
            "[Lua] Loading script: scripts/../demo/entry.lua\n"
            "[Demo Entry] Loading: demo/galgame_demo.Ksn\n"
            "[KAG Runner] Started: demo/galgame_demo.Ksn\n"
            "[BgfxRenderDevice] Renderer: Metal (non-homogeneous)\n"
            f"[Engine] Simulation clock: {clock}\n"
            f"[Audio] Output mode: {mode}; physical_device={physical}\n"
            "[Audio] SoLoud initialized: 3 buses (BGM, VOICE, SE) ready.\n"
            "Caesura (AmeKAG) shut down cleanly.\n"
        )
        if mode == "software":
            stats = dict(frames=2, samples=4, nonzero_samples=0 if self.problem == "silent" else 2,
                         nonfinite_samples=0, peak=0.2, absolute_energy=0.4, sample_rate=48000,
                         channels=2, saturated=False, physical_device="NOT_RUN")
            text += "[Audio] Software mix stats: " + json.dumps(stats) + "\n"
        if self.problem == "no scene":
            text = text.replace("[KAG Runner] Started", "skipped")
        if self.problem == "noop":
            text = text.replace("Renderer: Metal", "Renderer: Noop")
        if self.problem == "font":
            text += "[ENGINE] [WARN] Default font not loaded: assets/fonts/NotoSansCJKsc-Regular.otf (using bitmap fallback)\n"
        if self.problem == "script":
            err.write(b"[SCRIPT] [ERROR] [Lua] Error loading scripts/config.lua: cannot open\n")
        if self.problem == "mutable":
            (resources / "scripts/config.lua").write_bytes(b"tampered")
        if self.problem == "launch write":
            (cwd / "save.txt").write_bytes(b"unexpected")
        out.write(text.encode())
        control.mkdir()
        result = dict(status="EXITED", actual_exit_code=7 if self.problem == "exit" else 0,
                      stop_requested=False, forced_kill=False, timed_out=False, launcher_exit_code=0,
                      process=dict(pid=42, executable=str(self.engine if self.problem == "process" else exe),
                                   created="test", source="fixture"),
                      owned_tree_cleanup="INCOMPLETE" if self.problem == "cleanup" else "COMPLETE")
        (control / "run.json").write_text(json.dumps(result), encoding="utf8")
        return result

    def launch(self, mode="software"):
        return smoke.run_app_smoke(self.app, self.attempt, audio_output=mode)

    def test_renamed_app_uses_own_resources_and_private_profile(self):
        before = inspect_inventory(self.app)
        with patch.dict(os.environ, {"CAESURA_RESOURCE_ROOT": str(self.app), "DYLD_LIBRARY_PATH": "/foreign"}):
            result = self.launch()
        argv, cwd, env = self.command
        self.assertEqual(result["status"], "APP_LAUNCH_PASS")
        self.assertEqual(result["app_inventory_sha256"], before["sha256"])
        self.assertEqual(result["engine_sha256"], _sha256_file(self.engine))
        self.assertEqual(result["command"]["run"]["actual_exit_code"], 0)
        self.assertIn("receipt", result["command"])
        self.assertEqual(result["audio"]["statistics"]["nonzero_samples"], 2)
        self.assertEqual(result["simulation_clock"]["step_ms"], 16)
        self.assertEqual(inspect_inventory(self.app), before)
        copy = Path(argv[0]).parents[2]
        self.assertEqual(copy.suffix, ".app")
        self.assertEqual(copy.parent, self.attempt / "Applications")
        self.assertEqual(inspect_inventory(copy), before)
        self.assertTrue((cwd / "scripts/config.lua").is_file())
        self.assertNotIn("CAESURA_RESOURCE_ROOT", env)
        self.assertNotIn("DYLD_LIBRARY_PATH", env)
        self.assertEqual(env["HOME"], env["CFFIXED_USER_HOME"])
        self.assertEqual(Path(env["HOME"]).parent, self.attempt)
        self.assertEqual(Path(env["TMPDIR"]).parent, self.attempt)
        self.assertEqual(argv[1:], ["--frames", "60", "--audio-output", "software", "--fixed-step-ms", "16"])
        self.assertEqual(result["launch_services"], "NOT_RUN")

    def test_device_mode_is_not_a_claim_of_physical_playback(self):
        result = self.launch("device")
        self.assertNotIn("--fixed-step-ms", self.command[0])
        self.assertEqual(result["audio"]["physical_device"], "NOT_VERIFIED")

    def test_failures_preserve_original_command_evidence(self):
        for problem in ("cwd", "foreign root", "foreign link", "exit", "process", "cleanup",
                        "font", "script", "noop", "silent", "no scene", "mutable", "launch write"):
            with self.subTest(problem=problem):
                self.problem = problem
                self.attempt = self.root / problem
                with self.assertRaises(RuntimeContractError):
                    self.launch()
                record = json.loads((self.attempt / "app-launch.json").read_text(encoding="utf8"))
                self.assertEqual(record["status"], "APP_LAUNCH_FAIL")
                self.assertTrue(record["errors"])
                self.assertTrue((self.attempt / record["command"]["stderr"]["path"]).is_file())

    def test_refuses_stale_or_nested_attempt_and_missing_entry(self):
        self.attempt.mkdir()
        (self.attempt / "keep").write_text("prior evidence", encoding="utf8")
        with self.assertRaises((RuntimeContractError, ValueError, FileExistsError)):
            self.launch()
        self.assertEqual((self.attempt / "keep").read_text(encoding="utf8"), "prior evidence")
        self.attempt = self.app / "bad"
        with self.assertRaises((RuntimeContractError, ValueError)):
            self.launch()
        self.assertFalse(self.attempt.exists())
        self.attempt = self.root / "broken"
        (self.content / "scripts/config.lua").unlink()
        with self.assertRaises((RuntimeContractError, FileNotFoundError)):
            self.launch()
        self.runner.assert_not_called()

    def launch_services(self, argv, cwd, out, err, timeout, *, env):
        self.assertEqual(argv[1], "swift")
        self.assertEqual(Path(argv[2]).name, "macos_launch_services.swift")
        self.assertEqual(env["HOME"], env["CFFIXED_USER_HOME"])
        self.assertNotIn("CAESURA_RESOURCE_ROOT", env)
        bundle = Path(argv[3])
        profile = Path(env["HOME"]) / smoke.PROFILE
        for name in ("saves", "logs", "cache/ksc"):
            (profile / name).mkdir(parents=True)
        log = "[ERROR] [SCRIPT] Error loading scripts/config.lua" if self.problem == "script" else ""
        (profile / "logs/caesura_fixture.log").write_text(log, encoding="utf8")
        for name in ("scripts", "demo", "assets"):
            (profile / name).symlink_to(bundle / smoke.CONTENT / name, target_is_directory=True)
        # The system helper owns no exit code for the app. Its fresh profile
        # must contain the launched process's own complete engine transcript.
        transcript = self.attempt / 'commands/app'
        text = '\n'.join((transcript / name).read_text(encoding='utf-8') for name in ('stdout.log', 'stderr.log'))
        text = text.replace(str(self.attempt / 'home' / smoke.PROFILE), str(profile))
        if self.problem == "empty":
            text = ""
        elif self.problem == "crash":
            text = text.replace("shut down cleanly.", "stopped")
        elif self.problem == "no entry":
            text = text.replace("[KAG Runner] Started", "[Demo Entry] FATAL")
        elif self.problem == "late fatal":
            text += "\n[Demo Entry] FATAL: Failed to start demo\n"
        (profile / "logs/finder-123.log").write_text(text, encoding="utf-8")
        result = dict(bundle=str(bundle), identifier="com.caesura.amekag",
                      executable=str(bundle / smoke.EXECUTABLE), pid=123, window_id=71,
                      width=1920, height=1080, terminated=True)
        if self.problem == "substitution":
            result["bundle"] = str(self.app)
        if self.problem == "window":
            result["width"] = 0
        if self.problem == "alive":
            result["terminated"] = False
        if self.problem == "tamper":
            (bundle / smoke.EXECUTABLE).write_bytes(b"other executable")
        out.write(("CAESURA_LAUNCH_SERVICES " + json.dumps(result) + "\n").encode())
        return 1 if self.problem == "helper" else 0

    def test_launch_services_requires_prior_direct_launch_and_matching_window(self):
        self.launch()
        app = self.attempt / "Applications/试用 Caesura.app"
        with patch.object(smoke, "XCRUN", Path(sys.executable).resolve()), \
                patch.object(smoke, "run_owned_command", side_effect=self.launch_services):
            result = smoke.run_launch_services(app, self.root / "ls")
            self.assertEqual(result["status"], "LAUNCH_SERVICES_PASS")
            self.assertEqual(result["instance"]["pid"], 123)
            self.assertEqual(result["app_inventory_sha256"], inspect_inventory(app)["sha256"])
            self.assertEqual(result["app_exit_code"], "NOT_EXPOSED_BY_LAUNCH_SERVICES")
            for problem in ("window", "helper", "alive", "substitution", "script",
                            "empty", "crash", "no entry", "late fatal", "tamper"):
                with self.subTest(problem=problem):
                    self.problem = problem
                    attempt = self.root / ("ls-" + problem)
                    with self.assertRaises(RuntimeContractError):
                        smoke.run_launch_services(app, attempt)
                    failure = json.loads((attempt / "launch-services.json").read_text(encoding="utf8"))
                    self.assertEqual(failure["status"], "LAUNCH_SERVICES_FAIL")
                    self.assertTrue(failure["errors"])

    def test_launch_services_refuses_changed_app_before_start(self):
        self.launch()
        app = self.attempt / "Applications/试用 Caesura.app"
        (app / smoke.EXECUTABLE).write_bytes(b"changed")
        with patch.object(smoke, "run_owned_command") as runner:
            with self.assertRaisesRegex(RuntimeContractError, "direct"):
                smoke.run_launch_services(app, self.root / "ls")
            runner.assert_not_called()


if __name__ == "__main__":
    unittest.main()
