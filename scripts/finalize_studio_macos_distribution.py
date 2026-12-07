#!/usr/bin/env python3
"""Sign a Studio DMG copy, submit it to Apple, and verify the stapled result."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import sys
from uuid import UUID

sys.path.insert(0, str(Path(__file__).resolve().parent))
from package_containers import (_environment, _host_platform, _new_attempt, _record_evidence, _save,
                                prepare_container, verify_container_stable)
from package_verification import _sha256_file
from verify_studio_macos_distribution import (CODESIGN, HDIUTIL, XCRUN, _apple_command,
                                               _developer_id_requirement, _verify_app_signature,
                                               verify_distribution)


def _account_home():
    import pwd
    return pwd.getpwuid(os.geteuid()).pw_dir


def _publish_verified(stage, output, sha256, report):
    final = {**report, "status": "DISTRIBUTION_VERIFIED", "output": str(output), "sha256": sha256}
    pending = stage.parent / "verified-receipt.json"
    _save(pending, final)
    identity = stage.stat()
    if _sha256_file(stage) != sha256:
        raise ValueError("Stapled DMG changed before handoff")
    # Links are atomic and refuse to overwrite any existing handoff file.
    os.link(stage, output)
    try:
        if _sha256_file(output) != sha256:
            raise ValueError("Handoff DMG differs from the verified copy")
        os.link(pending, output.parent / "studio-distribution-finalization.json")
    except BaseException:
        if os.path.samestat(output.lstat(), identity):
            output.unlink()
        raise
    return final


def finalize_distribution(image, attempt_dir, expected_sha256, team_id, identity, profile):
    requirement = _developer_id_requirement(team_id)
    if not re.fullmatch(r"[0-9a-fA-F]{40}", identity):
        raise ValueError("Supply the SHA-1 fingerprint of the Developer ID Application identity")
    if not profile.strip() or profile.startswith("-") or any(ord(char) < 32 for char in profile):
        raise ValueError("Supply a configured notarytool keychain profile name")
    image = Path(image)
    if not image.is_absolute() or image.suffix.lower() != ".dmg":
        raise ValueError("The input must be an absolute DMG path")
    attempt = _new_attempt(attempt_dir)
    report = {"status": "FAIL", "attempt_path": str(attempt), "team_id": team_id,
              "input_sha256": expected_sha256.lower(), "first_launch": "NOT_RUN",
              "commands": [], "tools": {}, "evidence": {}, "errors": []}
    try:
        if _host_platform() != "macos":
            raise ValueError("Actual configured macOS host required")

        def preflight(container, image_path, app, env, timeout):
            _verify_app_signature(_apple_command(container, env, timeout), app, requirement)

        prepared = prepare_container(
            image, attempt / "signed-app-preflight", container_format="dmg", expected_sha256=expected_sha256,
            payload_relative_path="Caesura Studio.app", hdiutil_executable=HDIUTIL, inspect_dmg=preflight,
        )
        if prepared["status"] != "CONTAINER_PREPARED":
            raise ValueError("Signed application preflight failed: " + "; ".join(prepared["errors"]))
        verify_container_stable(prepared)

        env = _environment(attempt)
        env["HOME"] = _account_home()
        (attempt / "commands").mkdir()
        stage = attempt / "work" / image.name
        shutil.copyfile(prepared["execution_input"]["path"], stage)
        if _sha256_file(stage) != report["input_sha256"]:
            raise ValueError("Staged DMG differs from the inspected input")
        apple = _apple_command(report, env, 120)

        def assert_evidence():
            if report["errors"]:
                raise ValueError("Apple command did not retain stable evidence")

        def run(*args, **kwargs):
            result = apple(*args, **kwargs)
            assert_evidence()
            return result

        run("sign-dmg", CODESIGN, "--sign", identity.upper(), "--timestamp", "--force", str(stage))
        run("verify-dmg-signer", CODESIGN, "--verify", "--strict", "-R=" + requirement, str(stage))
        signed_sha256 = _sha256_file(stage)

        # Save the submission ID before waiting so a failure can be followed up
        # with notarytool without submitting the artifact a second time.
        options = ("--keychain-profile", profile)
        submitted = json.loads(apple("notary-submit", XCRUN, "notarytool", "submit", str(stage),
                                     *options, "--output-format", "json", command_timeout=600))
        submission_id = str(UUID(submitted["id"]))
        report["submission_id"] = submission_id
        submission = attempt / "submission.json"
        _save(submission, {"id": submission_id, "signed_sha256": signed_sha256, "staged_dmg": str(stage)})
        _record_evidence(report, [submission])
        assert_evidence()
        result = json.loads(run("notary-wait", XCRUN, "notarytool", "wait", submission_id,
                                *options, "--output-format", "json", command_timeout=3600))
        if str(UUID(result["id"])) != submission_id:
            raise ValueError("Notary status does not identify the submitted DMG")
        report["notary_status"] = result["status"]
        log = attempt / "notary-log.json"
        run("notary-log", XCRUN, "notarytool", "log", submission_id, *options, str(log))
        _record_evidence(report, [log])
        log_data = json.loads(log.read_text(encoding="utf-8"))
        if str(UUID(log_data["jobId"])) != submission_id or log_data["status"] != result["status"]:
            raise ValueError("Notarization log disagrees with the submission status")
        if result["status"] != "Accepted":
            raise ValueError(f"Apple returned {result['status']} for the DMG")
        if _sha256_file(stage) != signed_sha256:
            raise ValueError("Signed DMG changed after submission")
        run("staple-ticket", XCRUN, "stapler", "staple", str(stage))

        final_sha256 = _sha256_file(stage)
        checked = verify_distribution(stage, attempt / "final-verification", final_sha256, team_id)
        if (checked["status"] != "CONTAINER_PREPARED" or
                checked["studio_distribution"]["status"] != "APPLE_CHECKS_PASSED"):
            raise ValueError("Stapled DMG failed final verification")
        verify_container_stable(checked)
        verify_container_stable(prepared)
        for name, digest in report["tools"].items():
            if _sha256_file(Path(name)) != digest:
                raise ValueError(f"Apple tool changed during finalization: {name}")
        for name, digest in report["evidence"].items():
            if _sha256_file(attempt / name) != digest:
                raise ValueError(f"Finalization evidence changed: {name}")
        assert_evidence()
        return _publish_verified(stage, attempt / image.name, final_sha256, report)
    except (Exception, KeyboardInterrupt) as error:
        report["errors"].append(f"{type(error).__name__}: {error}")
    _save(attempt / "studio-distribution-finalization.json", report)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dmg", type=Path, required=True, help="Absolute DMG containing the Developer ID signed app")
    parser.add_argument("--sha256", required=True, help="Expected SHA-256 of the input DMG")
    parser.add_argument("--team-id", required=True)
    parser.add_argument("--identity", required=True, help="SHA-1 of the Developer ID Application identity")
    parser.add_argument("--keychain-profile", required=True, help="Configured notarytool keychain profile name")
    parser.add_argument("--attempt", type=Path, required=True, help="Fresh evidence directory outside any checkout")
    args = parser.parse_args()
    try:
        report = finalize_distribution(args.dmg, args.attempt, args.sha256, args.team_id,
                                       args.identity, args.keychain_profile)
    except (OSError, ValueError) as error:
        parser.error(str(error))
    print(json.dumps({key: report[key] for key in
                      ("status", "attempt_path", "errors", "submission_id", "output", "sha256") if key in report}))
    return 0 if report["status"] == "DISTRIBUTION_VERIFIED" else 1


if __name__ == "__main__":
    raise SystemExit(main())
