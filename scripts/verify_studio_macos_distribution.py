#!/usr/bin/env python3
"""Check a final Studio DMG and its mounted app with Apple's host tools."""
import argparse
from functools import partial
import json
from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from package_containers import _run, prepare_container
from package_verification import _plain_root, _sha256_file


HDIUTIL = Path("/usr/bin/hdiutil")
CODESIGN = "/usr/bin/codesign"
SPCTL = "/usr/sbin/spctl"
XCRUN = "/usr/bin/xcrun"


def _lock_apple_tool(report, executable):
    tool = str(_plain_root(Path(executable).resolve(strict=True)))
    digest = _sha256_file(Path(tool))
    if report["tools"].setdefault(tool, digest) != digest:
        raise ValueError(f"Apple verification tool changed: {tool}")
    return tool


def _apple_command(report, environment, timeout):
    def run(label, executable, *argv, include_stderr=False, command_timeout=None):
        tool = _lock_apple_tool(report, executable)
        _, stdout = _run(report, label, [tool, *argv], environment,
                         timeout if command_timeout is None else command_timeout)
        if include_stderr:
            return stdout + b"\n" + Path(report["commands"][-1]["stderr_path"]).read_bytes()
        return stdout
    return run


def _developer_id_requirement(team_id):
    if not re.fullmatch(r"[A-Z0-9]{10}", team_id):
        raise ValueError("Use the expected 10-character Apple Developer Team ID")
    return (
        "anchor apple generic"
        " and certificate 1[field.1.2.840.113635.100.6.2.6] exists"
        " and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
        f' and certificate leaf[subject.OU] = "{team_id}"'
    )


def _verify_app_signature(run, app, developer_id):
    run("app-developer-id", CODESIGN, "--verify", "--strict",
        '-R=' + developer_id + ' and identifier "dev.caesura.studio"', str(app))
    run("app-nested-code", CODESIGN, "--verify", "--deep", "--strict", str(app))
    details = run("app-hardened-runtime", CODESIGN, "--display", "--verbose=4", str(app), include_stderr=True)
    flags = re.search(rb"^CodeDirectory .*\bflags=0x[0-9a-fA-F]+\(([^)]*)\)", details, re.MULTILINE)
    if not flags or b"runtime" not in flags[1].split(b","):
        raise ValueError("Studio app does not declare hardened runtime")


def inspect_distribution(report, image, app, environment, timeout, *, team_id):
    distribution = {"status": "APPLE_CHECKS_FAILED", "team_id": team_id,
                    "bundle_id": "dev.caesura.studio", "scope": "signed_dmg_and_mounted_app",
                    "first_launch": "NOT_RUN"}
    report["studio_distribution"] = distribution
    run = _apple_command(report, environment, timeout)
    developer_id = _developer_id_requirement(team_id)

    def assess(label, *argv):
        output = run(label, SPCTL, "--assess", "--verbose=4", *argv, include_stderr=True)
        if b"source=Notarized Developer ID" not in output.splitlines():
            raise ValueError(f"{label} did not establish Notarized Developer ID")

    run("dmg-developer-id", CODESIGN, "--verify", "--strict", "-R=" + developer_id, str(image))
    run("dmg-stapled-ticket", XCRUN, "stapler", "validate", str(image))
    assess("dmg-gatekeeper", "--type", "open", "--context", "context:primary-signature", str(image))
    _verify_app_signature(run, app, developer_id)
    assess("app-gatekeeper", "--type", "exec", str(app))
    distribution["status"] = "APPLE_CHECKS_PASSED"


def verify_distribution(image, attempt, expected_sha256, team_id):
    _developer_id_requirement(team_id)
    return prepare_container(
        image, attempt, container_format="dmg", expected_sha256=expected_sha256,
        payload_relative_path="Caesura Studio.app", hdiutil_executable=HDIUTIL,
        inspect_dmg=partial(inspect_distribution, team_id=team_id),
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dmg", required=True, type=Path, help="Absolute path to the final stapled DMG")
    parser.add_argument("--sha256", required=True, help="Externally recorded SHA-256 of the final DMG")
    parser.add_argument("--team-id", required=True, help="Expected Apple Developer Team ID")
    parser.add_argument("--attempt", required=True, type=Path, help="New evidence directory outside all checkouts")
    args = parser.parse_args()
    try:
        report = verify_distribution(args.dmg, args.attempt, args.sha256, args.team_id)
    except (OSError, ValueError) as error:
        parser.error(str(error))
    verified = (report["status"] == "CONTAINER_PREPARED"
                and report.get("studio_distribution", {}).get("status") == "APPLE_CHECKS_PASSED")
    print(json.dumps({"status": "APPLE_CHECKS_PASSED" if verified else "FAIL",
                      "receipt": str(Path(report["attempt_path"]) / "container-preparation.json"),
                      "errors": report["errors"]}))
    return 0 if verified else 1


if __name__ == "__main__":
    raise SystemExit(main())
