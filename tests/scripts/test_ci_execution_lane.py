"""Actual small-process U1 orchestration and reusable producer wiring contracts."""
from __future__ import annotations

import hashlib
import io
import json
from pathlib import Path
import platform
import subprocess
import sys
import tempfile
import tarfile
import unittest
import zipfile
from unittest.mock import patch

import yaml

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import ci_execution_lane as lane
from package_verification import PackageVerificationError, prepare_package
from execution_transport import TRANSPORT_NAME, create_execution_transport, prepare_execution_transport
from verify_execution_bundle import verify_execution_bundle, verify_execution_bundle_stable


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


class ExecutionLaneTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="caesura-execution-lane-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.repo = self.root / "repo"
        self.repo.mkdir()
        self.git("init", "-q")
        self.git("config", "user.name", "Execution fixture")
        self.git("config", "user.email", "fixture@example.invalid")
        (self.repo / ".gitignore").write_text("build/\n__pycache__/\n", encoding="utf-8")
        (self.repo / "CMakeLists.txt").write_text("project(CaesuraAmeKAG VERSION 1.2.3 LANGUAGES CXX)\n")
        (self.repo / "probe.py").write_text(
            "from pathlib import Path\nimport sys\n"
            "p=Path(sys.argv[1]); p.write_text(str(int(p.read_text())+1) if p.exists() else '1')\n"
            "print('real miniature command completed')\n"
            "raise SystemExit(int(sys.argv[2]))\n", encoding="utf-8")
        host = {"Windows":"windows", "Linux":"linux", "Darwin":"macos"}[platform.system()]
        self.name = host + "-debug"
        self.profile = self.repo / "profiles.json"
        self.data = {"schema_version":1, "fixture_paths":["probe.py"], "profiles":{self.name:{
            "platform":host, "configuration":"Debug", "repository":"test/fixture",
            "checks":[{"id":"probe", "parser":"exit-code", "required":True,
                "command":["{python}", "{repo}/probe.py", "{run_dir}/count.txt", "0"],
                "cwd":"{repo}", "binary":"{python}", "timeout_seconds":15}]}}}
        self.commit_profile()
        self.args = dict(repo=self.repo, profile_file=self.profile, profile_sha256=sha(self.profile),
            profile_name=self.name, source_sha=self.head, build_dir=self.repo / "build",
            configuration="Debug", work_dir=self.root / "attempt")

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo, stderr=subprocess.PIPE, text=True).strip()

    def commit_profile(self):
        self.profile.write_text(json.dumps(self.data), encoding="utf-8")
        self.git("add", ".")
        self.git("commit", "-qm", "fixture source")
        self.head = self.git("rev-parse", "HEAD")

    def run_lane(self, **changes):
        return lane.run_execution_lane(**(self.args | changes))

    def test_real_command_runs_once_and_strict_u1_exports_original_receipt(self):
        result = self.run_lane()
        self.assertEqual(result["status"], "EXECUTION_UPLOAD_READY")
        self.assertFalse(result["release_ready"])
        raw = self.root / "attempt/raw/run.json"
        self.assertEqual((raw.parent / "count.txt").read_text(), "1")
        self.assertEqual(result["receipt_sha256"], sha(raw))
        self.assertEqual(result["run_uuid"], json.loads(raw.read_text())["run_id"])
        bundle = Path(result["bundle_dir"])
        self.assertFalse(raw.is_relative_to(bundle))
        self.assertEqual((bundle / "execution-receipt.json").read_bytes(), raw.read_bytes())
        lane.verify_lane(result["lane_receipt"], sha(Path(result["lane_receipt"])))

    def downloaded_payload(self, result):
        archive = self.root / "actions.zip"
        # The real Actions transport stores file leaves, not empty directories.
        workflow = yaml.safe_load((ROOT / ".github/workflows/validate-engine.yml").read_text(encoding="utf-8"))
        upload = next(s for s in workflow["jobs"]["build-windows-debug"]["steps"]
                      if s.get("id") == "execution_upload")
        key = upload["with"]["path"].removeprefix("${{ steps.execution.outputs.").removesuffix(" }}")
        selected = Path(result[key])
        with zipfile.ZipFile(archive, "w") as stream:
            stream.write(selected, selected.name)
        prepared = prepare_package(archive, self.root / "download", expected_sha256=sha(archive))
        contents = prepare_execution_transport(prepared["package_path"], self.root / "contents")
        return Path(contents["package_path"])

    def verify_download(self, result, payload):
        raw = json.loads(Path(result["raw_receipt"]).read_bytes())
        return verify_execution_bundle(payload,
            manifest_sha256=result["manifest_sha256"], receipt_sha256=result["receipt_sha256"],
            profile_path=self.profile, profile_sha256=sha(self.profile), profile_name=self.name,
            source_sha=self.head, expected_context={key:raw[key] for key in
                ("run_id", "run_attempt", "repository", "workflow", "platform", "configuration")},
            trusted_dir=self.root / "trusted")

    def rewrite_transport(self, result, transform):
        archive = Path(result["transport_file"])
        with tarfile.open(archive, "r") as stream:
            records = [(item, stream.extractfile(item).read() if item.isfile() else None)
                       for item in stream.getmembers()]
        with tarfile.open(archive, "w") as stream:
            for item, data in transform(records):
                if data is not None:
                    item.size = len(data)
                stream.addfile(item, io.BytesIO(data) if data is not None else None)

    def test_empty_capture_survives_file_only_artifact_roundtrip(self):
        result = self.run_lane()
        capture = Path(result["bundle_dir"]) / "inputs/probe/sanitizer"
        self.assertTrue(capture.is_dir())
        self.assertEqual(list(capture.iterdir()), [])
        payload = self.downloaded_payload(result)
        self.assertTrue((payload / "inputs/probe/sanitizer").is_dir())
        self.assertEqual(list((payload / "inputs/probe/sanitizer").iterdir()), [])
        verified = self.verify_download(result, payload)
        self.assertEqual(verified["status"], "EXECUTION_BUNDLE_VERIFIED")
        verify_execution_bundle_stable(verified)
        (payload / "inputs/probe/sanitizer").rmdir()
        with self.assertRaisesRegex(ValueError, "changed"):
            verify_execution_bundle_stable(verified)

    def test_missing_capture_directory_in_tar_is_still_rejected(self):
        result = self.run_lane()
        self.rewrite_transport(result, lambda rows: [(i,d) for i,d in rows
            if i.name.rstrip("/") != "inputs/probe/sanitizer"])
        with self.assertRaisesRegex(ValueError, "sanitizer"):
            self.verify_download(result, self.downloaded_payload(result))

    def test_extra_capture_record_in_tar_is_still_rejected(self):
        result = self.run_lane()
        extra = tarfile.TarInfo("inputs/probe/sanitizer/sanitizer.123")
        self.rewrite_transport(result, lambda rows: rows + [(extra, b"unbound diagnostic")])
        with self.assertRaisesRegex(ValueError, "inventory differs"):
            self.verify_download(result, self.downloaded_payload(result))

    def test_tampered_bound_report_in_tar_is_still_rejected(self):
        result = self.run_lane()
        self.rewrite_transport(result, lambda rows: [(i, b"replacement" if i.name == "inputs/probe/stdout" else d)
            for i,d in rows])
        with self.assertRaisesRegex(ValueError, "hash mismatch|digest|bytes|mismatch"):
            self.verify_download(result, self.downloaded_payload(result))

    def test_real_child_diagnostic_remains_failure_after_transport(self):
        # This child emits transport-fixture diagnostic bytes. It does not claim
        # that a compiler sanitizer found a defect in the engine.
        probe = self.repo / "probe.py"
        probe.write_text(probe.read_text().replace("raise SystemExit(int(sys.argv[2]))", "") +
            "import json, os\n"
            "scope=json.loads(os.environ['CAESURA_VALIDATION_SANITIZER_CAPTURE'])\n"
            "(Path(scope['directory']) / ('sanitizer.'+str(os.getpid()))).write_text('ERROR: AddressSanitizer: transport-fixture diagnostic\\n')\n",
            encoding="utf-8")
        self.commit_profile()
        with self.assertRaisesRegex(ValueError, "sanitizer|Sanitizer"):
            self.run_lane(source_sha=self.head, profile_sha256=sha(self.profile))
        result = json.loads((self.root / "attempt/lane.json").read_bytes())
        payload = self.downloaded_payload(result)
        logs = list((payload / "inputs/probe/sanitizer").iterdir())
        self.assertEqual(len(logs), 1)
        self.assertIn(b"transport-fixture diagnostic", logs[0].read_bytes())
        with self.assertRaisesRegex(ValueError, "sanitizer|Sanitizer"):
            self.verify_download(result, payload)

    def test_transport_change_is_rejected_before_upload(self):
        result = self.run_lane()
        Path(result["transport_file"]).write_bytes(b"changed archive")
        with self.assertRaisesRegex(ValueError, "transport changed"):
            lane.verify_lane(result["lane_receipt"], sha(Path(result["lane_receipt"])))

    def test_outer_transport_requires_exact_single_archive(self):
        root = self.root / "outer"; root.mkdir()
        with self.assertRaisesRegex(ValueError, "exactly"):
            prepare_execution_transport(root, self.root / "absent")
        (root / TRANSPORT_NAME).write_bytes(b"placeholder")
        (root / "extra.txt").write_text("not accepted")
        with self.assertRaisesRegex(ValueError, "exactly"):
            prepare_execution_transport(root, self.root / "extra")

    def test_nested_tar_traversal_is_rejected_by_safe_extractor(self):
        result = self.run_lane()
        outside = tarfile.TarInfo("../outside")
        self.rewrite_transport(result, lambda rows: rows + [(outside, b"escape")])
        with self.assertRaises(PackageVerificationError):
            self.downloaded_payload(result)
        self.assertFalse((self.root / "outside").exists())

    def test_packing_change_is_rejected_and_original_archive_is_not_overwritten(self):
        source = self.root / "packing"; source.mkdir()
        data = source / "data"; data.write_bytes(b"original")
        target = self.root / TRANSPORT_NAME
        addfile = tarfile.TarFile.addfile
        def change(stream, info, fileobj=None):
            result = addfile(stream, info, fileobj)
            data.write_bytes(b"changed")
            return result
        with patch.object(tarfile.TarFile, "addfile", change), self.assertRaisesRegex(ValueError, "changed"):
            create_execution_transport(source, target)
        preserved = target.read_bytes()
        with self.assertRaises(FileExistsError):
            create_execution_transport(source, target)
        self.assertEqual(target.read_bytes(), preserved)

    def test_nonzero_command_retains_first_raw_failure_and_never_exports_ready(self):
        self.data["profiles"][self.name]["checks"][0]["command"][-1] = "23"
        self.commit_profile()
        with self.assertRaisesRegex(ValueError, "Required check|FAIL"):
            self.run_lane(source_sha=self.head, profile_sha256=sha(self.profile))
        raw = self.root / "attempt/raw/run.json"
        self.assertEqual(json.loads(raw.read_text())["checks"][0]["exit_code"], 23)
        first = raw.read_bytes()
        with self.assertRaises(FileExistsError):
            self.run_lane()
        self.assertEqual(raw.read_bytes(), first)
        self.assertEqual(json.loads((raw.parent.parent / "lane.json").read_text())["status"], "FAIL")

    def test_wrong_source_profile_or_dirty_checkout_rejected_before_execution(self):
        for index, changes in enumerate(({"source_sha":"a"*40}, {"profile_sha256":"0"*64}, {})):
            with self.subTest(changes=changes):
                if not changes:
                    (self.repo / "dirty").write_text("untracked")
                target = self.root / ("attempt-" + str(index))
                with self.assertRaises(ValueError):
                    self.run_lane(work_dir=target, **changes)
                self.assertFalse((target / "raw").exists())

    def test_work_inside_source_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "outside"):
            self.run_lane(work_dir=self.repo / "attempt")

    def test_profile_or_bundle_mutation_is_rejected_before_upload(self):
        result = self.run_lane()
        receipt = Path(result["lane_receipt"])
        lock = sha(receipt)
        (Path(result["bundle_dir"]) / "inputs/probe/stdout").write_text("changed")
        with self.assertRaisesRegex(ValueError, "changed|digest|mismatch"):
            lane.verify_lane(receipt, lock)

    def test_original_receipt_and_lane_digest_mutations_are_rejected(self):
        result = self.run_lane()
        receipt = Path(result["lane_receipt"])
        with self.assertRaisesRegex(ValueError, "digest"):
            lane.verify_lane(receipt, "0"*64)
        digest = sha(receipt)
        Path(result["raw_receipt"]).write_text("{}")
        with self.assertRaisesRegex(ValueError, "Original receipt changed"):
            lane.verify_lane(receipt, digest)

    def test_source_change_after_execution_rejected_before_upload(self):
        result = self.run_lane()
        receipt = Path(result["lane_receipt"])
        (self.repo / "probe.py").write_text("changed")
        with self.assertRaisesRegex(ValueError, "Source changed"):
            lane.verify_lane(receipt, sha(receipt))

    def test_debug_gate_parses_zero_exit_results_without_producing_release_inputs(self):
        check = self.data["profiles"][self.name]["checks"][0]
        check.update(parser="doctest", min_discovered=2)
        for case, passed, skipped, accepted in (("missing", 1, 0, False), ("skip", 2, 1, False),
                                                ("complete", 2, 0, True)):
            with self.subTest(case=case):
                (self.repo / "probe.py").write_text(
                    f"print('[doctest] test cases: {passed} | {passed} passed | 0 failed | {skipped} skipped')\n")
                self.commit_profile()
                work = self.root / case
                receipt = lane.run_profile(repo=self.repo, profile_file=self.profile, profile_name=self.name,
                                           build_dir=self.repo / "build", configuration="Debug", run_dir=work / "raw")
                self.assertEqual(receipt["checks"][0]["exit_code"], 0)
                args = dict(profile_file=self.profile, profile_name=self.name, receipt=work / "raw/run.json",
                            source_sha=self.head, profile_sha256=sha(self.profile))
                if accepted:
                    lane.check_debug_receipt(**args)
                    for key in ("source_sha", "profile_sha256"):
                        with self.assertRaises(ValueError):
                            lane.check_debug_receipt(**{**args, key: "0" * len(args[key])})
                else:
                    with self.assertRaisesRegex(ValueError, "discovery|skipped"):
                        lane.check_debug_receipt(**args)
                self.assertEqual({p.name for p in work.iterdir()}, {"raw"})

    def test_identity_and_work_path_commands_write_real_output_lines(self):
        workflow = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8"))
        identity = next(s["run"] for s in workflow["jobs"]["prepare"]["steps"] if s.get("id") == "identity")
        self.assertEqual(identity, "python -I -B .github/scripts/prepare-source.py ci.yml")
        script = ROOT / ".github/scripts/prepare-source.py"
        target = self.root / "github-output"
        env = dict(lane.os.environ, SOURCE_SHA=self.head, GITHUB_OUTPUT=str(target),
                   GITHUB_REPOSITORY="test/fixture", GITHUB_REPOSITORY_ID="123",
                   GITHUB_RUN_ID="456", GITHUB_RUN_ATTEMPT="1", GITHUB_WORKFLOW_SHA="b"*40,
                   GITHUB_WORKFLOW_REF="test/fixture/.github/workflows/ci.yml@refs/heads/main")
        env["GITHUB_EVENT_NAME"] = "push"
        subprocess.run([sys.executable, "-I", "-B", str(script), "ci.yml"], cwd=self.repo, env=env, check=True)
        lines = target.read_text().splitlines()
        self.assertEqual(lines[0], "source_sha=" + self.head)
        self.assertEqual(len(lines), 2)
        expected = json.loads(lines[1].removeprefix("expected_json="))
        self.assertEqual(expected["source_sha"], self.head)
        self.assertEqual(expected["workflow_sha"], "b"*40)
        self.assertEqual(expected["workflow_path"], ".github/workflows/ci.yml")
        self.assertEqual(expected["called_workflow_path"], ".github/workflows/validate-engine.yml")
        workflow = yaml.safe_load((ROOT / ".github/workflows/validate-engine.yml").read_text(encoding="utf-8"))
        work_code = next(s["run"] for s in workflow["jobs"]["release"]["steps"] if s.get("shell") == "python")
        env.update(RUNNER_TEMP=str(self.root), GITHUB_ENV=str(self.root / "github-env"),
                   GITHUB_JOB="release", GITHUB_RUN_ID="123", GITHUB_RUN_ATTEMPT="2")
        subprocess.run([sys.executable, "-c", work_code], env=env, check=True)
        lines = (self.root / "github-env").read_text().splitlines()
        self.assertEqual(len(lines), 2)
        self.assertEqual(lines[0], "EXECUTION_WORK=" + str(self.root / "u23-execution-release-123-2"))

    def test_caller_selection_rejects_wrong_checkout_tag_and_workflow(self):
        script = ROOT / ".github/scripts/prepare-source.py"
        target = self.root / "identity"
        def call(workflow, *, tag="", event="workflow_dispatch", head=None, claimed=None):
            env = dict(lane.os.environ, SOURCE_SHA=head or self.head, GITHUB_OUTPUT=str(target),
                       GITHUB_EVENT_NAME=event, GITHUB_REPOSITORY="test/fixture", GITHUB_REPOSITORY_ID="123",
                       GITHUB_RUN_ID="456", GITHUB_RUN_ATTEMPT="1", GITHUB_WORKFLOW_SHA="b"*40,
                       GITHUB_WORKFLOW_REF=f"test/fixture/.github/workflows/{claimed or workflow}@refs/heads/main",
                       RELEASE_TAG=tag)
            return subprocess.run([sys.executable, "-I", "-B", str(script), workflow],
                                  cwd=self.repo, env=env, capture_output=True)

        subprocess.run(["git", "tag", "v1.0.0"], cwd=self.repo, check=True)
        for args in (dict(head="f"*40), dict(tag="bad"), dict(tag="v1.0.1"), dict(claimed="ci.yml")):
            with self.subTest(args=args):
                result = call("release.yml", **{"tag": "v1.0.0", **args})
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse(target.exists())
        self.assertEqual(call("release.yml", tag="v1.0.0").returncode, 0)
        self.assertIn("tag=v1.0.0", target.read_text().splitlines())
        target.unlink()
        self.assertEqual(call("deploy-web.yml").returncode, 0)
        self.assertIn('"workflow_path":".github/workflows/deploy-web.yml"', target.read_text())
        target.unlink()
        (self.repo / "scripts").mkdir(exist_ok=True)
        files = {"profile_sha256": "validation_profiles.json", "policy_sha256": "release_input_policy.json"}
        for filename in files.values():
            (self.repo / "scripts" / filename).write_bytes(b"{}\n")
        self.assertEqual(call("ci.yml", event="pull_request").returncode, 0)
        locked = dict(line.split("=", 1) for line in target.read_text().splitlines())
        self.assertEqual(locked, {"source_sha": self.head, **{
            key: sha(self.repo / "scripts" / filename) for key, filename in files.items()}})

    def test_context_guard_rejects_unrelated_source_and_workflow(self):
        env = {"GITHUB_ACTIONS":"true", "GITHUB_SHA":self.head, "GITHUB_REPOSITORY":"owner/repo",
            "GITHUB_WORKFLOW_REF":"owner/repo/.github/workflows/ci.yml@refs/heads/main",
            "GITHUB_WORKFLOW_SHA":"b"*40, "SOURCE_SHA":self.head, "TRIGGER_HEAD_SHA":self.head,
            "SOURCE_MODE":"head", "CALLER_WORKFLOW_PATH":".github/workflows/ci.yml",
            "CALLER_WORKFLOW_REF":"owner/repo/.github/workflows/ci.yml@refs/heads/main",
            "CALLER_WORKFLOW_SHA":"b"*40, "CALLED_WORKFLOW_SHA":"b"*40,
            "CALLED_WORKFLOW_PATH":".github/workflows/validate-engine.yml", "POLICY_SHA256":"c"*64,
            "PROFILE_SHA256":sha(self.profile)}
        env.update({key:lane.os.environ[key] for key in ("PATH", "SystemRoot") if key in lane.os.environ})
        with patch.object(lane.os, "environ", dict(env)):
            lane.guard_context(self.repo, self.profile)
            for key, wrong in (("SOURCE_SHA", "c"*40), ("CALLER_WORKFLOW_SHA", "d"*40),
                               ("CALLED_WORKFLOW_SHA", "d"*40), ("PROFILE_SHA256", "e"*64),
                               ("TRIGGER_HEAD_SHA", "f"*40)):
                with self.subTest(key=key), patch.dict(lane.os.environ, {key:wrong}), self.assertRaises(ValueError):
                    lane.guard_context(self.repo, self.profile)
            with patch.dict(lane.os.environ, {"ENGINE_VERSION":"9.9.9"}), self.assertRaisesRegex(ValueError, "version"):
                lane.guard_context(self.repo, self.profile)
            with patch.dict(lane.os.environ, {"EXPECTED_RUNNER_ARCH":"ARM64", "RUNNER_ARCH":"X64"}), self.assertRaisesRegex(ValueError, "architecture"):
                lane.guard_context(self.repo, self.profile)
            event = self.root / "event.json"
            event.write_text(json.dumps({"number":25, "pull_request":{"head":{"sha":self.head}}}))
            with patch.dict(lane.os.environ, {"GITHUB_SHA":"e"*40, "GITHUB_EVENT_NAME":"pull_request",
                                            "GITHUB_EVENT_PATH":str(event), "PULL_REQUEST_NUMBER":"25"}):
                lane.guard_context(self.repo, self.profile)
                with patch.dict(lane.os.environ, {"PULL_REQUEST_NUMBER":"26"}), self.assertRaisesRegex(ValueError, "PR"):
                    lane.guard_context(self.repo, self.profile)


class WorkflowContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ci = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8-sig"))
        cls.workflow = yaml.safe_load((ROOT / ".github/workflows/validate-engine.yml").read_text(encoding="utf-8-sig"))
        cls.jobs = cls.workflow["jobs"]

    def test_pull_requests_only_use_development_producers(self):
        full, pr = "github.event_name != 'pull_request'", "github.event_name == 'pull_request'"
        debug = {"build-windows-debug": "windows-debug", "build-linux": "linux-debug", "build-macos": "macos-debug"}
        self.assertEqual({k for k, job in self.jobs.items() if "if" not in job}, set(debug) | {"android-static"})
        for k in self.jobs.keys() - debug.keys() - {"android-static"}:
            self.assertEqual(self.jobs[k].get("if"), full, k)
        commands = []
        for k, profile in debug.items():
            steps = self.jobs[k]["steps"]
            self.assertEqual(self.jobs[k]["env"]["DEBUG_PROFILE"], profile)
            direct = [s for s in steps if s.get("id") == "development"]
            self.assertEqual(len(direct), 1)
            self.assertEqual(direct[0]["if"], pr)
            self.assertEqual(direct[0]["shell"], "python")
            self.assertNotIn("--diagnostic", direct[0]["run"])
            self.assertFalse(any(s.get("continue-on-error") for s in steps))
            for step in steps:
                run = step.get("run", "")
                condition = step.get("if", "")
                if (step.get("id") in {"execution", "execution_upload", "crossfs"}
                        or "ci_execution_lane.py verify" in run or "scripts/package_game.sh" in run
                        or "test_package_web_unicode.py" in run):
                    self.assertEqual(condition, full, step.get("name"))
                if step.get("uses", "").startswith("actions/upload-artifact@"):
                    self.assertTrue(full in condition or "failure()" in condition, step["name"])
                if full not in condition:
                    commands.append(run)
        self.assertTrue(any("editor" in c and "npm test" in c for c in commands))
        self.assertIn("npm --prefix web test", commands)

    def test_web_suites_build_the_ignored_inputs_before_vitest(self):
        # With a clean checkout Vitest can exit zero even when the bundle
        # sweep, disk loader and offline resource assertions all skip.
        for key in ("build-windows-debug", "release", "build-linux"):
            with self.subTest(job=key):
                commands = [step["run"] for step in self.jobs[key]["steps"]
                            if "run" in step and "if" not in step]
                builds = [cmd for cmd in commands if "ks_bake.lua" in cmd]
                self.assertEqual(len(builds), 1)
                build = builds[0]
                self.assertIn("build/lua/$WINDOWS_CONFIG/lua.exe", build)
                self.assertIn("scripts/ks_bake.lua --dir demo --web cache/story", build)
                self.assertLess(build.index("ks_bake.lua"), build.index("test -s cache/story/story.lua"))
                self.assertLess(build.index("test -s cache/story/story.lua"), build.index("npm run build"))
                self.assertLess(build.index("npm run build"), build.index("test -s dist/index.html"))
                self.assertLess(commands.index(build), commands.index("npm --prefix web test"))

    def test_pr_profile_uses_runner_python_and_only_linux_needs_xvfb(self):
        # Git Bash puts its private, hard-linked git.exe ahead of the Windows launcher.
        raw = Path("runner workspace") / "raw"
        for job, runner in (("build-windows-debug", "Windows"), ("build-linux", "Linux"), ("build-macos", "macOS")):
            config = self.jobs[job]
            step = next(s for s in config["steps"] if s.get("id") == "development")
            env = dict(config["env"], RUNNER_OS=runner, EXECUTION_WORK=str(raw.parent))
            profile = ["--profile-name", env["DEBUG_PROFILE"]]
            wrapper = ["xvfb-run", "-a", "-s", "-screen 0 1280x720x24"] if runner == "Linux" else []
            with self.subTest(runner=runner), patch.dict(lane.os.environ, env), patch.object(subprocess, "run") as run:
                self.assertEqual(step["shell"], "python")
                exec(step["run"], {})
                self.assertEqual(run.call_count, 2)
                self.assertEqual(run.call_args_list[0].args[0], wrapper + [sys.executable, "scripts/run_validation.py",
                    *profile, "--configuration", "Debug", "--build-dir", "build", "--run-dir", str(raw)])
                run.assert_called_with([sys.executable, "scripts/ci_execution_lane.py", "check-debug",
                                        *profile, "--receipt", str(raw / "run.json")], check=True)
                self.assertTrue(run.call_args_list[0].kwargs["check"])
                run.reset_mock()
                run.side_effect = subprocess.CalledProcessError(1, "profile")
                with self.assertRaises(subprocess.CalledProcessError):
                    exec(step["run"], {})
                self.assertEqual(run.call_count, 1)

    def test_required_pr_gate_fails_closed_without_release_downloads(self):
        gate = yaml.safe_load((ROOT / ".github/workflows/verify-release-inputs.yml").read_bytes())
        call = self.ci["jobs"]["aggregate"]
        job = gate["jobs"]["verify"]
        self.assertEqual(call["name"] + " / " + job["name"], "Verify release inputs / Verify exact release inputs")
        self.assertEqual(set(call["needs"]), {"prepare", "validate"})
        self.assertIn("always()", call["if"])
        self.assertEqual(call["with"]["development_passed"],
                         "${{ needs.prepare.result == 'success' && needs.validate.result == 'success' }}")
        self.assertNotIn("if", job)
        pr, *full = job["steps"]
        self.assertEqual(pr["if"], "github.event_name == 'pull_request'")
        self.assertEqual(pr["env"]["PASSED"], "${{ inputs.development_passed }}")
        self.assertNotIn("GITHUB_TOKEN", pr.get("env", {}))
        self.assertEqual(pr["shell"], "python")
        with tempfile.TemporaryDirectory() as path:
            summary = Path(path) / "summary.md"
            for passed, head, success in (("true","a"*40,True),("false","a"*40,False),
                                           ("","a"*40,False),("true","b"*40,False)):
                with self.subTest(passed=passed, head=head):
                    env = dict(lane.os.environ, PASSED=passed, SOURCE_SHA="a"*40,
                               PR_HEAD=head, GITHUB_STEP_SUMMARY=str(summary))
                    r = subprocess.run([sys.executable, "-c", pr["run"]], env=env, cwd=path, capture_output=True)
                    self.assertEqual(r.returncode == 0, success, r.stderr)
            self.assertIn("development", summary.read_text(encoding="utf8").lower())
        self.assertTrue(any("ci_release_gate.py" in s.get("run","") for s in full))
        self.assertTrue(all("github.event_name != 'pull_request'" in s["if"] for s in full))
        self.assertIn("always()", full[-1]["if"])
        self.assertIn("github.token", json.dumps(full))

    def test_pr_concurrency_and_full_entry_points(self):
        events = self.ci["on"]
        self.assertEqual(set(events), {"pull_request", "push", "workflow_dispatch"})
        self.assertEqual(set(events["push"]["branches"]), {"main", "master"})
        self.assertEqual(set(events["pull_request"]["branches"]), {"main", "master"})
        concurrency = self.ci["concurrency"]
        self.assertIn("github.event.pull_request.number", concurrency["group"])
        self.assertIn("github.run_id", concurrency["group"])
        self.assertEqual(concurrency["cancel-in-progress"], "${{ github.event_name == 'pull_request' }}")
        for name in ("ci", "deploy-web", "release"):
            caller = yaml.safe_load((ROOT / f".github/workflows/{name}.yml").read_bytes())
            for key, filename in (("validate", "validate-engine"), ("aggregate", "verify-release-inputs")):
                self.assertEqual(caller["jobs"][key]["uses"], f"./.github/workflows/{filename}.yml")
            self.assertIn("workflow_dispatch", caller["on"])
            if name != "ci":
                self.assertNotIn("pull_request", caller["on"])
                self.assertNotIn("concurrency", caller)
        self.assertIn("tags", yaml.safe_load((ROOT / ".github/workflows/release.yml").read_bytes())["on"]["push"])

    def test_windows_release_installs_editor_dependencies_once(self):
        commands = [s.get("run", "") for s in self.jobs["release"]["steps"]]
        self.assertEqual(len([c for c in commands if "editor" in c and "npm ci" in c]), 1)
        self.assertTrue(any("npm run build" in c and "editor" in c for c in commands))

    def test_android_static_always_checks_the_demo_on_linux(self):
        steps = self.jobs["android-static"]["steps"]
        commands = "\n".join(s["run"] for s in steps if "run" in s and "if" not in s)
        for script in ("build_android.sh", "build_android_release.sh", "setup_android_local.sh"):
            self.assertIn("bash -n scripts/" + script, commands)
        self.assertIn("env -u LOCALAPPDATA -u ANDROID_NDK_HOME -u ANDROID_NDK", commands)
        self.assertIn("sudo apt-get install -y lua5.4", commands)
        self.assertIn("lua5.4 scripts/ks_check.lua tests/projects/first_vn/story.ks", commands.splitlines())
        self.assertNotIn("lua.exe", commands)

    def test_pr_preparation_only_checks_out_the_source_guard_and_locks(self):
        steps = self.ci["jobs"]["prepare"]["steps"]
        checkouts = {s.get("if"): s["with"] for s in steps if s.get("uses", "").startswith("actions/checkout@")}
        self.assertEqual(len(checkouts), 2)
        pr = checkouts["github.event_name == 'pull_request'"]
        full = checkouts["github.event_name != 'pull_request'"]
        self.assertEqual(pr["fetch-depth"], 1)
        self.assertEqual(pr["ref"], "${{ github.event.pull_request.head.sha }}")
        self.assertFalse(pr["sparse-checkout-cone-mode"])
        self.assertEqual(set(pr["sparse-checkout"].splitlines()), {
            ".github/scripts/prepare-source.py", "scripts/validation_profiles.json",
            "scripts/release_input_policy.json"})
        self.assertEqual(full["fetch-depth"], 0)
        self.assertEqual(full["submodules"], "recursive")
        self.assertTrue(all(not s["persist-credentials"] for s in (pr, full)))

    def test_cached_downloads_use_tracked_lockfiles_and_windows_stages_both_dlls(self):
        for name in ("build-windows-debug", "build-linux", "release", "release-linux", "release-macos", "release-web"):
            steps = self.jobs[name]["steps"]
            node = next(s for s in steps if s.get("uses", "").startswith("actions/setup-node@"))
            self.assertEqual(node["with"]["cache"], "npm")
            for lock in node["with"]["cache-dependency-path"].splitlines():
                self.assertIn(lock, ("editor/package-lock.json", "web/package-lock.json"))
                self.assertTrue((ROOT / lock).is_file())
        for key, flavor in (("build-windows-debug","Debug"), ("release","Release")):
            job = self.jobs[key]
            self.assertEqual(job["env"]["WINDOWS_CONFIG"], flavor)
            copies = [s["run"] for s in job["steps"] if "SDL3.dll" in s.get("run","")]
            self.assertEqual(len(copies), 1)
            self.assertIn("build/$env:WINDOWS_CONFIG", copies[0])
            self.assertIn("build/tests/$env:WINDOWS_CONFIG", copies[0])

    def test_studio_host_tests_use_the_installed_release_engine_on_all_desktops(self):
        for job_name in ("release", "release-linux", "release-macos"):
            with self.subTest(job=job_name):
                steps = self.jobs[job_name]["steps"]
                hosts = [step for step in steps if "npm --prefix editor run test:electron" in step.get("run", "")]
                self.assertEqual(len(hosts), 1)
                host = hosts[0]
                self.assertNotIn("continue-on-error", host)
                self.assertIn("cmake --install build --config Release --prefix", host["run"])
                self.assertIn("CAESURA_TEST_ENGINE", host["run"])
                self.assertIn("RUNNER_TEMP", host["run"])
                self.assertLess(steps.index(host), next(i for i, step in enumerate(steps) if step.get("id") == "package"))


    def test_ci_is_a_direct_readonly_wrapper_with_prelocked_policy(self):
        self.assertEqual(self.ci["jobs"]["validate"]["uses"], "./.github/workflows/validate-engine.yml")
        self.assertEqual(self.ci["jobs"]["validate"]["name"], "Validate engine")
        self.assertIn("prepare", self.ci["jobs"]["validate"]["needs"])
        self.assertTrue(all(value == "read" for value in self.ci["permissions"].values()))
        text = json.dumps(self.ci["jobs"]["prepare"])
        self.assertIn("prepare_release_policy.py", text)
        self.assertIn("policy_sha256", json.dumps(self.ci["jobs"]["validate"]["with"]))
        self.assertEqual(next(s for s in self.ci["jobs"]["prepare"]["steps"] if s.get("id") == "policy")["if"],
                         "github.event_name != 'pull_request'")

    def test_six_profiles_have_distinct_outputs_and_four_package_uploads(self):
        pairs = {"build-windows-debug":"windows-debug", "release":"windows-release",
                 "build-linux":"linux-debug", "release-linux":"linux-release",
                 "build-macos":"macos-debug", "release-macos":"macos-release"}
        for key, profile in pairs.items():
            with self.subTest(profile=profile):
                job = self.jobs[key]
                self.assertNotIn("strategy", job)
                execution = [s for s in job["steps"] if s.get("id") == "execution"]
                self.assertEqual(len(execution), 1)
                self.assertIn("--profile-name " + profile, execution[0]["run"])
                self.assertNotIn("--diagnostic", execution[0]["run"])
                for field in ("execution_artifact_id", "execution_artifact_digest", "execution_manifest_sha256",
                              "execution_receipt_sha256", "execution_run_uuid"):
                    self.assertIn(field, job["outputs"])
                accepted = [s for s in job["steps"] if s.get("id") == "execution_upload"]
                self.assertEqual(accepted[0]["with"]["if-no-files-found"], "error")
                self.assertEqual(accepted[0]["with"]["path"], "${{ steps.execution.outputs.transport_file }}")
        for key in ("release", "release-linux", "release-macos", "release-web"):
            self.assertIn("package_artifact_id", self.jobs[key]["outputs"])
            self.assertTrue(any(s.get("id") == "package_upload" for s in self.jobs[key]["steps"]))

    def test_policy_role_outputs_and_declared_names_match_without_claiming_hosted_observation(self):
        policy = json.loads((ROOT / "scripts/release_input_policy.json").read_text(encoding="utf-8"))
        outputs = self.workflow["on"]["workflow_call"]["outputs"]
        for role, prefix in policy["output_prefixes"].items():
            fields = ["artifact_id", "artifact_digest", "manifest_sha256"]
            if role in policy["execution_inputs"]:
                fields += ["receipt_sha256", "run_uuid"]
            for field in fields:
                self.assertIn(prefix + "_" + field, outputs)
        for spec in policy["package_inputs"].values():
            self.assertIn(spec["job_key"], self.jobs)
        declared = {"Validate engine / " + j["name"] for j in self.jobs.values()}
        self.assertTrue(set(policy["required_jobs"].values()).issubset(declared))

    def test_profile_runs_replace_duplicate_engine_build_ctest_and_lua_suites(self):
        for key in ("build-windows-debug", "release", "build-linux", "release-linux", "build-macos", "release-macos"):
            job = self.jobs[key]
            commands = [s.get("run", "") for s in job["steps"]]
            self.assertFalse(any("ctest --test-dir build" in c for c in commands), key)
            self.assertFalse(any("cmake --build build --config" in c for c in commands), key)
            configure = [c for c in commands if "cmake -B build -S ." in c]
            self.assertEqual(len(configure), 1)
            self.assertIn("CAESURA_REQUIRE_TEST_PREREQUISITES=ON", configure[0])

    def test_all_producer_checkouts_bind_source_and_guard_before_build(self):
        for key, job in self.jobs.items():
            with self.subTest(job=key):
                steps = job["steps"]
                checkout = next(s for s in steps if s.get("uses", "").startswith("actions/checkout@"))
                self.assertEqual(checkout["with"]["ref"], "${{ inputs.source_sha }}")
                guard = next(i for i, s in enumerate(steps) if s.get("id") == "source_guard")
                first_run = next(i for i, s in enumerate(steps) if "run" in s)
                self.assertEqual(guard, first_run)

    def test_early_source_failure_cannot_expand_diagnostic_upload_to_root(self):
        selected = 0
        for job in self.jobs.values():
            for step in job["steps"]:
                if not step.get("uses", "").startswith("actions/upload-artifact@"):
                    continue
                path = step.get("with", {}).get("path", "")
                for variable in ("EXECUTION_WORK", "PACKAGE_WORK"):
                    if "${{ env." + variable + " }}" in path:
                        selected += 1
                        self.assertIn("env." + variable + " != ''", step.get("if", ""),
                                      "Unset work path after a guard failure must never resolve to runner root")
        self.assertEqual(selected, 12)

    def test_android_jdk_receipt_binds_mirror_and_explicit_cacerts_without_global_java_change(self):
        steps=self.jobs['android-compile']['steps']
        ca=next(s for s in steps if s.get('id')=='jdk_cacerts')
        prepared=next(s for s in steps if s.get('id')=='jdk_inputs')
        self.assertIn('ci_jdk_inputs.py select-cacerts',ca['run'])
        self.assertIn('--path /etc/ssl/certs/adoptium/cacerts',ca['run'])
        self.assertNotIn('sha256sum',ca['run'])
        self.assertIn('--external-receipt-sha256 "$CA_RECEIPT_SHA256"',prepared['run'])
        self.assertNotIn('JAVA_HOME=',prepared['run'])
        for step in [s for s in steps if 'ci_android_package.py preflight' in s.get('run','') or s.get('id')=='android_package']:
            self.assertIn('--jdk-root "$JDK_INPUT_ROOT"',step['run'])
            self.assertIn('--jdk-input-receipt "$JDK_INPUT_RECEIPT"',step['run'])
            self.assertIn('--jdk-input-sha256 "$JDK_INPUT_SHA256"',step['run'])
            self.assertEqual(step['env']['JDK_INPUT_ROOT'],'${{ steps.jdk_inputs.outputs.jdk_root }}')
            self.assertNotIn('continue-on-error',step)

    def test_android_tool_preflight_precedes_compilation_without_replacing_package_gate(self):
        job=self.jobs['android-compile'];steps=job['steps']
        pre=[i for i,s in enumerate(steps) if 'ci_android_package.py preflight' in s.get('run','')]
        self.assertEqual(len(pre),1)
        index=pre[0]
        self.assertNotIn('continue-on-error',steps[index])
        self.assertEqual(steps[index]['timeout-minutes'],2)
        selected=next(i for i,s in enumerate(steps) if s.get('name')=='Select fixed Android package tools')
        native=next(i for i,s in enumerate(steps) if s.get('name')=='Build SDL3 Android slice (arm64-v8a)')
        package=next(i for i,s in enumerate(steps) if s.get('id')=='android_package')
        self.assertLess(selected,index);self.assertLess(index,native);self.assertLess(native,package)
        self.assertNotIn('--sdl-root',steps[index]['run'])
        self.assertIn('--sdl-root',steps[package]['run'])
        self.assertNotIn('continue-on-error',job)

    def test_android_release_uses_strict_package_adapter_and_exact_final_outputs(self):
        steps = self.jobs["android-compile"]["steps"]
        commands = [s.get("run", "") for s in steps]
        self.assertTrue(any("ci_android_package.py run" in c for c in commands))
        self.assertTrue(any("ci_android_package.py verify" in c for c in commands))
        self.assertFalse(any("generate_android_keystore.sh" in c or "unzip -l" in c for c in commands))
        self.assertFalse(any("cp -r scripts" in c for c in commands))
        uploads = [s for s in steps if s.get("uses", "").startswith("actions/upload-artifact@")]
        proof = next(s for s in uploads if s["with"]["name"] == "android-package-contract-evidence")
        self.assertEqual(proof["with"]["if-no-files-found"], "error")
        final = next(s for s in uploads if s["with"]["name"] == "android-release-artifacts")
        self.assertEqual(final["with"]["path"], "${{ steps.android_package.outputs.upload_files }}")
        self.assertEqual(final["with"]["if-no-files-found"], "error")

    def test_linux_appimage_runtime_uses_dated_source_and_consistent_lock(self):
        steps = self.jobs["release-linux"]["steps"]
        download = next(s for s in steps if s.get("name") ==
                        "Download and verify pinned AppImage builder and runtime")
        runtime_line = next(line for line in download["run"].splitlines()
                            if "AppImage/type2-runtime/releases/download/" in line)
        runtime_url = runtime_line.split()[-1]
        self.assertRegex(runtime_url,
            r"^https://github\.com/AppImage/type2-runtime/releases/download/[0-9]{8}/runtime-x86_64$")
        locked = download["env"]["APPIMAGE_RUNTIME_SHA256"]
        self.assertRegex(locked, r"^[0-9a-f]{64}$")
        package = next(s for s in steps if s.get("id") == "package")
        self.assertIn("--runtime-sha256 " + locked, package["run"])
        self.assertIn("set -euo pipefail", download["run"])
        self.assertIn("sha256sum --check --strict", download["run"])
        self.assertNotIn("continue-on-error", download)
        self.assertNotIn("|| true", download["run"])

    def test_macos_diagnostics_upload_only_the_link_free_copy(self):
        steps = self.jobs["release-macos"]["steps"]
        collect = next(i for i, step in enumerate(steps) if "copy_package_diagnostics" in step.get("run", ""))
        upload = next(i for i, step in enumerate(steps)
                      if step.get("with", {}).get("name") == "u22-macos-package-evidence")
        self.assertLess(collect, upload)
        self.assertIn("always()", steps[collect]["if"])
        paths = steps[upload]["with"]["path"].splitlines()
        self.assertIn("${{ env.PACKAGE_WORK }}-evidence/", paths)
        self.assertFalse(any(p.startswith("${{ env.PACKAGE_WORK }}/") for p in paths))

    def test_ios_uses_a_separate_host_pool_and_checks_the_device_binary(self):
        ios = self.jobs["ios-compile"]
        self.assertEqual(ios["runs-on"], "macos-15-intel")
        self.assertEqual(ios["env"]["EXPECTED_RUNNER_ARCH"], "X64")
        for desktop in ("build-macos", "release-macos"):
            self.assertEqual(self.jobs[desktop]["env"]["EXPECTED_RUNNER_ARCH"], "ARM64")
        commands = "\n".join(step.get("run", "") for step in ios["steps"])
        self.assertEqual(commands.count("-DCMAKE_OSX_ARCHITECTURES=arm64"), 2)
        self.assertEqual(commands.count("-DCMAKE_OSX_SYSROOT=iphoneos"), 2)
        self.assertIn("Configure ios64-xcrun", commands)
        self.assertIn("scripts/verify_apple_player.py --platform ios", commands)
        self.assertIn('test "$(xcrun lipo -archs "$app/$executable")" = arm64', commands)
        for step in ios["steps"]:
            self.assertNotIn("continue-on-error", step)
            if step.get("uses", "").startswith("actions/cache@"):
                self.assertIn("runner.arch", step["with"]["key"])

    def test_ios_checks_the_selected_xcode_before_resolving_the_sdk_and_caches(self):
        ios = self.jobs["ios-compile"]
        self.assertEqual(ios["env"]["DEVELOPER_DIR"], "/Applications/Xcode_26.3.app/Contents/Developer")
        for desktop in ("build-macos", "release-macos"):
            self.assertNotIn("DEVELOPER_DIR", self.jobs[desktop]["env"])
        steps = ios["steps"]
        target, = [step for step in steps if step.get("id") == "ios-target"]
        check = target["run"]
        self.assertIn("set -euo pipefail", check)
        self.assertLess(check.index("xcodebuild -version"), check.index('grep -Fxq "Xcode 26.3"'))
        self.assertLess(check.index('grep -Fxq "Xcode 26.3"'), check.index("scripts/apple_ios_target.py iphoneos"))
        self.assertIn('echo "xcode_build=$build" >> "$GITHUB_OUTPUT"', check)
        read_sdk = 'sdk="$(xcrun --sdk iphoneos --show-sdk-version)"'
        self.assertLess(check.index(read_sdk), check.index('echo "sdk=$sdk" >> "$GITHUB_OUTPUT"'))
        self.assertIn('[[ "$sdk" =~ ^[0-9]+([.][0-9]+)*$ ]]', check)
        self.assertNotIn('echo "sdk=$(xcrun', check)
        caches = [step for step in steps if step.get("uses", "").startswith("actions/cache@")]
        self.assertEqual({step["id"] for step in caches}, {"cache-sdl3-ios", "cache-openssl-ios"})
        for cache in caches:
            self.assertLess(steps.index(target), steps.index(cache))
            for field in ("xcode_build", "sdk", "minimum"):
                self.assertIn("steps.ios-target.outputs." + field, cache["with"]["key"])

    def test_ios_static_dependency_uses_ninja_without_changing_player_checks(self):
        ios = self.jobs["ios-compile"]
        self.assertEqual(ios["timeout-minutes"], 30)
        steps = {s["name"]: s for s in ios["steps"] if "name" in s}
        sdl = steps["Build static SDL3 for iOS"]["run"]
        self.assertIn("-G Ninja", sdl)
        self.assertIn("-DCMAKE_BUILD_TYPE=Release", sdl)
        self.assertIn("-DSDL_STATIC=ON -DSDL_SHARED=OFF", sdl)
        self.assertNotIn("CODE_SIGNING", sdl)
        self.assertIn('test "$(xcrun lipo -archs "$SDL_INSTALL/lib/libSDL3.a")" = arm64',
                      steps["Set SDL3 environment"]["run"])
        self.assertIn("-G Xcode", steps["Configure iOS player and tests"]["run"])
        self.assertIn("CODE_SIGNING_ALLOWED=NO", steps["Build module graph"]["run"])

    def test_existing_hard_gates_include_android_compile(self):
        policy = json.loads((ROOT / "scripts/release_input_policy.json").read_text(encoding="utf-8"))
        self.assertEqual(policy["required_jobs"].get("android-compile"),
                         "Validate engine / " + self.jobs["android-compile"]["name"])
        for step in self.jobs["android-compile"]["steps"]:
            self.assertNotIn("continue-on-error", step)
        for key in ("android-compile", "ios-compile", "android-static", "build-linux", "build-windows-debug"):
            self.assertNotIn("continue-on-error", self.jobs[key])
        text = json.dumps(self.workflow)
        for command in ("web_audio_smoke.mjs", "test_replay_cli.py", "verify_android_regression.py",
                        "test_package_output_transactions.py", "test_package_asset_dependencies.py",
                        "generate_platform_status.py", "generate_plan_status.py", "capability_closure.py",
                        "ks_check.lua", "sample_game_headless.lua", "test_run_apple_validation.py"):
            self.assertIn(command, text)
        self.assertIn("Preserve first package attempt evidence", text)


if __name__ == "__main__":
    unittest.main(verbosity=2)
