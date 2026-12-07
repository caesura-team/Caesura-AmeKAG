"""Verify the release transaction at the Apple tooling boundary."""
from contextlib import ExitStack
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
import finalize_studio_macos_distribution as finalizer
from package_verification import _sha256_file


SUBMISSION = "b96873a1-c107-4b0c-93c6-8878d9694456"


class FinalizeStudioDmgTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="caesura-finalize-studio-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.input = self.root / "Caesura Studio.dmg"
        self.input.write_bytes(b"preflight input")
        self.attempt = self.root / "acceptance"
        self.calls = []
        self.behavior = "accepted"
        self.sha = _sha256_file(self.input)

    def prepare(self, image, attempt, **options):
        self.assertEqual(image, self.input)
        self.assertEqual(options["expected_sha256"], self.sha)
        self.assertEqual(options["payload_relative_path"], "Caesura Studio.app")
        if self.behavior == "bad-app":
            return {"status": "CONTAINER_FAIL", "errors": ["app Developer ID rejected"]}
        attempt.mkdir()
        locked = attempt / "locked-input.dmg"
        locked.write_bytes(image.read_bytes())
        return {"status": "CONTAINER_PREPARED", "execution_input": {"path": str(locked)}}

    def verify(self, image, attempt, expected_sha256, team_id):
        self.assertEqual(image.read_bytes(), b"preflight input signed stapled")
        self.assertEqual(expected_sha256, _sha256_file(image))
        self.assertEqual(team_id, "ABCDEFGHIJ")
        passed = self.behavior != "verification-failed"
        return {"status": "CONTAINER_PREPARED" if passed else "CONTAINER_FAIL",
                "studio_distribution": {"status": "APPLE_CHECKS_PASSED" if passed else "APPLE_CHECKS_FAILED"}}

    def apple_commands(self, report, env, timeout):
        def run(label, executable, *args, **options):
            self.calls.append(label)
            staged = self.attempt / "work" / self.input.name
            if label == "sign-dmg":
                self.assertEqual(Path(args[-1]), staged)
                staged.write_bytes(staged.read_bytes() + b" signed")
                if self.behavior == "sign-evidence-failed":
                    report["errors"].append("Command evidence sign-dmg could not be recorded")
            elif label == "notary-submit":
                self.assertEqual(Path(args[2]), staged)
                self.assertEqual(staged.read_bytes(), b"preflight input signed")
                return json.dumps({"id": SUBMISSION}).encode()
            elif label == "notary-wait":
                submission = json.loads((self.attempt / "submission.json").read_text(encoding="utf-8"))
                self.assertEqual(submission["id"], SUBMISSION)
                self.assertEqual(submission["signed_sha256"], _sha256_file(staged))
                if self.behavior == "mutated":
                    staged.write_bytes(b"mutation")
                return json.dumps({"id": SUBMISSION,
                                   "status": "Invalid" if self.behavior == "rejected" else "Accepted"}).encode()
            elif label == "notary-log":
                status = "Invalid" if self.behavior == "rejected" else "Accepted"
                Path(args[-1]).write_text(json.dumps({"jobId": SUBMISSION, "status": status}), encoding="utf-8")
            elif label == "staple-ticket":
                staged.write_bytes(staged.read_bytes() + b" stapled")
            return b""
        return run

    def finalize(self):
        with ExitStack() as stack:
            for name, value in (
                ("_host_platform", lambda: "macos"),
                ("prepare_container", self.prepare),
                ("verify_distribution", self.verify),
                ("verify_container_stable", lambda report: {"status": "STABLE"}),
                ("_apple_command", self.apple_commands),
                ("_account_home", lambda: str(self.root)),
            ):
                stack.enter_context(patch.object(finalizer, name, side_effect=value))
            return finalizer.finalize_distribution(self.input, self.attempt, self.sha, "ABCDEFGHIJ", "A" * 40, "notary-profile")

    def test_publishes_the_stapled_and_verified_copy(self):
        report = self.finalize()
        self.assertEqual(report["status"], "DISTRIBUTION_VERIFIED", report)
        self.assertEqual(self.calls, ["sign-dmg", "verify-dmg-signer", "notary-submit", "notary-wait", "notary-log", "staple-ticket"])
        self.assertEqual(self.input.read_bytes(), b"preflight input")
        self.assertEqual((self.attempt / self.input.name).read_bytes(), b"preflight input signed stapled")
        self.assertEqual(report["sha256"], _sha256_file(self.attempt / self.input.name))
        self.assertEqual(report["first_launch"], "NOT_RUN")

    def test_bad_app_is_not_submitted(self):
        self.behavior = "bad-app"
        self.assertEqual(self.finalize()["status"], "FAIL")
        self.assertEqual(self.calls, [])
        self.assertFalse((self.attempt / self.input.name).exists())

    def test_missing_signing_evidence_blocks_submission(self):
        self.behavior = "sign-evidence-failed"
        self.assertEqual(self.finalize()["status"], "FAIL")
        self.assertNotIn("notary-submit", self.calls)
        self.assertFalse((self.attempt / self.input.name).exists())

    def test_rejection_or_mutation_stops_before_stapling(self):
        for behavior in ("rejected", "mutated"):
            with self.subTest(behavior=behavior):
                self.behavior = behavior
                self.attempt = self.root / behavior
                self.calls.clear()
                self.assertEqual(self.finalize()["status"], "FAIL")
                self.assertNotIn("staple-ticket", self.calls)
                self.assertTrue((self.attempt / "submission.json").is_file())
                self.assertFalse((self.attempt / self.input.name).exists())
                self.assertEqual(self.input.read_bytes(), b"preflight input")

    def test_failed_final_verification_keeps_copy_out_of_published_location(self):
        self.behavior = "verification-failed"
        self.assertEqual(self.finalize()["status"], "FAIL")
        self.assertIn("staple-ticket", self.calls)
        self.assertFalse((self.attempt / self.input.name).exists())

    def test_failed_success_receipt_write_keeps_copy_out_of_published_location(self):
        save = finalizer._save

        def failed_write(path, report):
            if report.get("status") == "DISTRIBUTION_VERIFIED":
                raise OSError("evidence volume write failed")
            return save(path, report)

        with patch.object(finalizer, "_save", side_effect=failed_write):
            self.assertEqual(self.finalize()["status"], "FAIL")
        self.assertFalse((self.attempt / self.input.name).exists())


if __name__ == "__main__":
    unittest.main()
