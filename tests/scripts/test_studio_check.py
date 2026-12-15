"""Exercise the focused launcher with command-boundary fixtures, never a shared build."""
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
import zipfile

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "tools"), str(ROOT / "scripts"), str(ROOT / "tests/scripts")]
import studio_check
import ci_package_lane
from test_packaged_startup_cli import CASES


class StudioCheck(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="studio-check-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.engine = self.root / ("CaesuraAmeKAG.exe" if os.name == "nt" else "CaesuraAmeKAG")
        self.engine.write_bytes(b"executable fixture")
        self.engine.chmod(0o700)
        self.output = self.root / "输出 [A];B"
        self.logs = self.output / "startup"
        self.commands = []
        self.raw = b"private path\xff\r\n"

    def invoke(self, *args, run=None):
        with mock.patch.object(ci_package_lane, "run_owned_command", side_effect=run or self.command), \
                contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            return studio_check.main(["packaged-startup", "--output", str(self.output), *map(str, args)])

    def command(self, argv, cwd, stdout, stderr, timeout):
        self.commands.append(argv)
        stdout.write(b"stdout\n")
        stderr.write(self.raw)
        if "--build" not in argv:
            rows = []
            for name, expected in CASES.items():
                case = self.logs / name
                case.mkdir(parents=True)
                ping = expected.error is None
                loaded = ([expected.marker + "_CONFIG", expected.marker + "_KAG"] if expected.marker else [])
                out = self.raw + (b'{"id":101,"result":"ok"}\n' if ping else b"")
                (case / "stdout.log").write_bytes(out)
                diagnostic = "\n".join(loaded)
                if expected.error:
                    diagnostic = ("[main] ERROR: Missing required startup script: /test/" + expected.error
                                  if expected.error.startswith("scripts/") else "[main] ERROR: " + expected.error + ".")
                (case / "stderr.log").write_text(diagnostic, encoding="utf-8")
                rows.append(dict(name=name, passed=True, timed_out=False, exit_code=0 if ping else 1,
                                 ping=ping, loaded=loaded, cwd=str(self.root)))
            (self.logs / "private.log").write_bytes(self.raw)
            (self.logs / "report.json").write_text(json.dumps(rows), encoding="utf-8")
        return 0

    def report(self):
        data = (self.output / "diagnostic.json").read_bytes()
        with zipfile.ZipFile(self.output / "diagnostics.zip") as archive:
            self.assertEqual(set(archive.namelist()), {"diagnostic.json", "streams.sha256"})
            self.assertEqual(archive.read("diagnostic.json"), data)
            for name in archive.namelist():
                self.assertNotIn(self.raw, archive.read(name))
                self.assertNotIn(self.root.name.encode(), archive.read(name))
            self.streams = archive.read("streams.sha256").decode()
        info = json.loads(data)
        self.assertFalse(info["release_eligible"])
        self.assertNotIn("accepted", info)
        self.assertFalse((self.output / "run.json").exists())
        return info

    def test_existing_engine_runs_only_one_check_and_records_just_its_streams(self):
        self.assertEqual(self.invoke("--engine", self.engine), 0)
        self.assertEqual(len(self.commands), 1)
        self.assertIn(str(ROOT / "tests/scripts/test_packaged_startup_cli.py"), self.commands[0])
        self.assertEqual(self.commands[0][-4:], ["--engine", str(self.engine), "--output", str(self.logs)])
        info = self.report()
        self.assertEqual(info["result"], "ok")
        self.assertEqual(info["engine_sha256"], hashlib.sha256(self.engine.read_bytes()).hexdigest())
        self.assertEqual([case["name"] for case in info["cases"]], list(CASES))
        self.assertNotIn("private.log", self.streams)
        digest = hashlib.sha256((self.logs / "kit-empty/stdout.log").read_bytes()).hexdigest()
        self.assertIn(digest + "  startup/kit-empty/stdout.log", self.streams)

    def alter_report(self, transform):
        def changed(*args):
            self.command(*args)
            report = self.logs / "report.json"
            original = json.loads(report.read_bytes())
            report.write_text(json.dumps(transform(original)), encoding="utf-8")
            return 0
        self.assertNotEqual(self.invoke("--engine", self.engine, run=changed), 0)
        result = self.report()
        self.assertEqual(result["result"], "failed")
        return result

    def test_zero_driver_exit_and_one_passing_case_do_not_cover_the_matrix(self):
        result = self.alter_report(lambda rows: [row for row in rows if row["name"] == "kit-empty"])
        self.assertEqual([case["name"] for case in result["cases"]], ["kit-empty"])

    def test_passing_flag_cannot_override_a_bad_success_exit_code(self):
        def corrupt(rows):
            next(row for row in rows if row["name"] == "kit-empty")["exit_code"] = 23
            return rows
        result = self.alter_report(corrupt)
        case = next(row for row in result["cases"] if row["name"] == "kit-empty")
        self.assertFalse(case["passed"])
        self.assertEqual(case["exit_code"], 23)

    def test_missing_bootstrap_must_fail_even_if_its_message_was_printed(self):
        def corrupt(rows):
            next(row for row in rows if row["name"] == "game-missing-init")["exit_code"] = 0
            return rows
        self.alter_report(corrupt)

    def test_matching_count_cannot_substitute_an_unrelated_case(self):
        def corrupt(rows):
            (self.logs / "kit-empty").rename(self.logs / "unknown-case")
            next(row for row in rows if row["name"] == "kit-empty")["name"] = "unknown-case"
            return rows
        self.alter_report(corrupt)
        self.assertNotIn("unknown-case", self.streams)

    def test_a_crashed_process_is_not_an_expected_refusal(self):
        def corrupt(rows):
            next(row for row in rows if row["name"] == "game-missing-init")["exit_code"] = -11
            return rows
        self.alter_report(corrupt)

    def test_an_unrelated_error_mentioning_the_script_is_not_a_refusal(self):
        def corrupt(rows):
            (self.logs / "kit-missing-init/stderr.log").write_bytes(b"probe: scripts/kag/init.lua\n")
            return rows
        self.alter_report(corrupt)

    def test_recompute_claimed_success_from_raw_engine_streams(self):
        def corrupt(rows):
            (self.logs / "kit-empty/stderr.log").write_bytes(b"DECOY_CONFIG\nDECOY_KAG")
            return rows
        result = self.alter_report(corrupt)
        self.assertFalse(next(row["passed"] for row in result["cases"] if row["name"] == "kit-empty"))
        self.assertEqual((self.logs / "kit-empty/stderr.log").read_bytes(), b"DECOY_CONFIG\nDECOY_KAG")

    def test_reported_failure_remains_a_failure_when_the_raw_streams_look_correct(self):
        def corrupt(rows):
            next(row for row in rows if row["name"] == "explicit")["passed"] = False
            return rows
        self.alter_report(corrupt)

    def build(self, multi):
        build = self.root / "build"
        build.mkdir()
        (build / "CMakeCache.txt").write_text(
            f"CMAKE_HOME_DIRECTORY:INTERNAL={ROOT.as_posix()}\nCMAKE_PROJECT_NAME:STATIC=CaesuraAmeKAG\n"
            "CMAKE_GENERATOR:INTERNAL=Ninja\n" +
            ("CMAKE_CONFIGURATION_TYPES:STRING=Debug;Release\n" if multi else "CMAKE_BUILD_TYPE:STRING=Release\n"),
            encoding="utf-8")
        return build

    def test_only_selected_target_and_exact_multiconfig_binary_are_used(self):
        build = self.build(True)
        (build / "Debug").mkdir()
        product = build / "Debug" / self.engine.name
        self.engine.rename(product)
        self.assertEqual(self.invoke("--build-dir", build, "--config", "Debug"), 0)
        self.assertEqual(len(self.commands), 2)
        self.assertEqual(self.commands[0][1:], ["--build", str(build), "--config", "Debug",
                                                "--target", "CaesuraAmeKAG"])
        self.assertEqual(self.commands[1][-3], str(product))
        self.assertEqual(self.report()["configuration"], "Debug")

    def test_rejects_other_configuration_instead_of_finding_stale_executable(self):
        self.assertNotEqual(self.invoke("--build-dir", self.build(False), "--config", "Debug"), 0)
        self.assertFalse(self.commands)

    def test_failed_build_preserves_raw_bytes_and_never_falls_back(self):
        def fail(*args):
            self.command(*args)
            return 23
        self.assertNotEqual(self.invoke("--build-dir", self.build(False), "--config", "Release", run=fail), 0)
        self.assertEqual(len(self.commands), 1)
        self.assertEqual((self.output / "commands/build.stderr.log").read_bytes(), self.raw)
        self.assertEqual(self.report()["commands"][0]["exit_code"], 23)

    def test_outer_timeout_keeps_partial_output_without_requiring_a_case_report(self):
        def timeout(argv, cwd, stdout, stderr, timeout):
            stdout.write(b"partial")
            stderr.write(self.raw)
            raise subprocess.TimeoutExpired(argv, timeout)
        self.assertNotEqual(self.invoke("--engine", self.engine, run=timeout), 0)
        self.assertEqual(self.report()["result"], "timed_out")
        self.assertEqual((self.output / "commands/startup.stdout.log").read_bytes(), b"partial")
        self.assertEqual((self.output / "commands/startup.stderr.log").read_bytes(), self.raw)

    def test_real_child_exits_before_a_report_and_points_to_the_original_log(self):
        driver = self.root / "early-exit.py"
        driver.write_text(f"import sys\nsys.stderr.buffer.write({self.raw!r})\nsys.exit(23)\n", encoding="utf-8")
        errors = io.StringIO()
        with mock.patch.object(studio_check, "DRIVER", driver), contextlib.redirect_stderr(errors), \
                contextlib.redirect_stdout(io.StringIO()):
            result = studio_check.main(["packaged-startup", "--engine", str(self.engine),
                                        "--output", str(self.output)])
        self.assertNotEqual(result, 0)
        self.assertIn("commands/startup.stderr.log", errors.getvalue())
        self.assertEqual((self.output / "commands/startup.stderr.log").read_bytes(), self.raw)
        self.assertEqual(self.report()["commands"][0]["exit_code"], 23)

    def test_a_different_binary_after_the_check_invalidates_the_result(self):
        def changed(*args):
            self.command(*args)
            self.engine.write_bytes(b"another build")
            return 0
        self.assertNotEqual(self.invoke("--engine", self.engine, run=changed), 0)
        self.assertNotEqual(self.report()["result"], "ok")

    def test_case_timeout_is_distinct_from_the_driver_exit(self):
        def timeout(*args):
            self.command(*args)
            (self.logs / "report.json").write_text(json.dumps([
                {"name": "kit-empty", "passed": False, "timed_out": True, "exit_code": None}
            ]), encoding="utf-8")
            return 1
        self.assertNotEqual(self.invoke("--engine", self.engine, run=timeout), 0)
        info = self.report()
        self.assertEqual(info["result"], "timed_out")
        self.assertEqual(info["commands"][0]["exit_code"], 1)
        self.assertIn("startup/kit-empty/stdout.log", self.streams)

    def test_existing_attempt_is_never_reused(self):
        self.output.mkdir()
        self.assertNotEqual(self.invoke("--engine", self.engine), 0)
        self.assertFalse(self.commands)
        self.assertEqual(list(self.output.iterdir()), [])

    def test_report_cannot_select_additional_files_outside_its_own_case(self):
        def invalid(*args):
            self.command(*args)
            path = self.logs / "report.json"
            path.write_text(path.read_text(encoding="utf-8").replace("kit-empty", "../commands"), encoding="utf-8")
            return 0
        self.assertNotEqual(self.invoke("--engine", self.engine, run=invalid), 0)
        self.assertNotEqual(self.report()["result"], "ok")
        self.assertNotIn("..", self.streams)

    def test_hardlinked_case_output_is_excluded(self):
        private = self.root / "separate.log"
        private.write_bytes(b"unrelated")

        def replace(*args):
            self.command(*args)
            path = self.logs / "kit-empty/stdout.log"
            path.unlink()
            os.link(private, path)
            return 0
        self.assertNotEqual(self.invoke("--engine", self.engine, run=replace), 0)
        self.assertNotEqual(self.report()["result"], "ok")
        self.assertNotIn(hashlib.sha256(b"unrelated").hexdigest(), self.streams)

    def test_redirected_case_excludes_outside_data_and_invalidates_the_diagnostic(self):
        host = self.root / "outside"
        host.mkdir()
        (host / "stdout.log").write_bytes(b"outside-secret")
        (host / "stderr.log").write_bytes(b"")
        link = self.logs / "kit-empty"

        def redirected(*args):
            self.command(*args)
            link.rename(self.logs / "original")
            if os.name == "nt":
                import _winapi
                _winapi.CreateJunction(str(host), str(link))
                self.addCleanup(link.rmdir)
            else:
                link.symlink_to(host, target_is_directory=True)
            return 0

        self.assertNotEqual(self.invoke("--engine", self.engine, run=redirected), 0)
        self.assertNotEqual(self.report()["result"], "ok")
        self.assertNotIn(hashlib.sha256(b"outside-secret").hexdigest(), self.streams)
        self.assertEqual((host / "stdout.log").read_bytes(), b"outside-secret")


if __name__ == "__main__":
    unittest.main(verbosity=2)
