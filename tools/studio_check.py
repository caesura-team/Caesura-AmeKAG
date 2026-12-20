#!/usr/bin/env python3
"""Run one local desktop startup diagnostic. Never produces a release receipt."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "scripts"), str(ROOT / "tests/scripts")]
from ci_package_lane import _execute, _new_work
from package_verification import _sha256_file
from run_validation import _git, _validate_environment, _variables
from validation_sanitizer import plain_path
from test_packaged_startup_cli import CASES, observe

DRIVER = ROOT / "tests/scripts/test_packaged_startup_cli.py"
TARGET = "CaesuraAmeKAG"
PLATFORM = {"win32": "windows", "linux": "linux"}.get(sys.platform)
ERRORS = (OSError, ValueError, RuntimeError, subprocess.SubprocessError)


def _plain_log(path):
    plain_path(path, directory=False)
    if path.lstat().st_nlink != 1 or path.parent.is_mount():
        raise ValueError(f"Refusing linked diagnostic file: {path}")
    return path


def _read_log(path):
    with _plain_log(path).open("rb") as source:
        raw = source.read(1024 * 1024 + 1)
    if len(raw) > 1024 * 1024:
        raise ValueError(f"Startup diagnostic exceeds 1 MiB: {path}")
    return raw


def _cases(work, streams):
    # Read only the selected driver's bounded report and its named raw streams.
    # Never glob through unrelated logs or use a path supplied by the report.
    rows = json.loads(_read_log(work / "startup/report.json"))
    if not isinstance(rows, list) or not 1 <= len(rows) <= len(CASES):
        raise ValueError("Expected named startup cases")
    cases = {}
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("Invalid startup case")
        name = row.get("name")
        passed, timed = row.get("passed"), row.get("timed_out")
        if (not isinstance(name, str) or name not in CASES
                or name in cases or type(passed) is not bool or type(timed) is not bool
                or (timed and (passed or row.get("exit_code") is not None))
                or (not timed and type(row.get("exit_code")) is not int)):
            raise ValueError("Invalid startup case name or outcome")
        raw = {}
        for channel in ("stdout", "stderr"):
            relative = f"startup/{name}/{channel}.log"
            streams[relative] = _sha256_file(_plain_log(work / relative))
            if passed:
                raw[channel] = _read_log(work / relative)
                if hashlib.sha256(raw[channel]).hexdigest() != streams[relative]:
                    raise ValueError(f"Startup stream changed: {relative}")
        if passed:
            # Never promote a reported failure. Verify a success against the
            # required exit, boot markers, ping and diagnostic from this case.
            observed = observe(name, row["exit_code"], **raw)
            passed = observed["passed"] and row.get("ping") is observed["ping"] and row.get("loaded") == observed["loaded"]
            if not passed:
                print(f"Startup report disagrees with the required outcome: {name}", file=sys.stderr)
        cases[name] = dict(name=name, passed=passed, timed_out=timed, exit_code=row.get("exit_code"))
    return list(cases.values())


def _run(args, work, summary, commands, streams):
    if (ROOT / ".git").exists():
        summary["checkout_sha"] = _git(ROOT, "rev-parse", "HEAD").decode("ascii").strip()
        summary["dirty"] = bool(_git(ROOT, "status", "--porcelain", "-z"))
    summary["driver_sha256"] = _sha256_file(plain_path(DRIVER, directory=False))
    if args.build_dir:
        build = plain_path(args.build_dir, directory=True)
        profile = dict(platform=PLATFORM, configuration=args.config,
                       require_cmake_cache=True, expected_cache={"CMAKE_PROJECT_NAME": TARGET})
        cache = _validate_environment(profile, ROOT, build, args.config)
        engine = Path(_variables(ROOT, build, args.config, work, cache)["engine_binary"])
        cmd = ["cmake", "--build", build, "--config", args.config, "--target", TARGET]
        if _execute(commands, "build", cmd, ROOT):
            raise ValueError("Selected target failed to build, see commands/build.stderr.log")
    else:
        engine = args.engine
    engine = plain_path(engine, directory=False)
    if (os.name == "nt" and engine.suffix.lower() != ".exe") or not os.access(engine, os.X_OK):
        raise ValueError("Select an executable desktop engine")
    summary["engine_sha256"] = _sha256_file(engine)
    argv = [sys.executable, "-I", "-B", "-X", "utf8", "-u", DRIVER,
            "--engine", engine, "--output", work / "startup"]
    scratch = work / "temp"
    scratch.mkdir()
    code = _execute(commands, "startup", argv, ROOT, timeout=120,
                    env_delta={key: str(scratch) for key in ("TEMP", "TMP", "TMPDIR")})
    try:
        summary["cases"] = cases = _cases(work, streams)
    except FileNotFoundError as error:
        raise ValueError(f"Startup exited with {code} without complete evidence, see commands/startup.stderr.log") from error
    if any(case["timed_out"] for case in cases):
        summary["result"] = "timed_out"
    elif missing := CASES.keys() - {case["name"] for case in cases}:
        raise ValueError("Missing startup cases: " + ", ".join(sorted(missing)))
    elif code == 0 and all(case["passed"] for case in cases):
        if summary["engine_sha256"] != _sha256_file(engine) or summary["driver_sha256"] != _sha256_file(DRIVER):
            raise ValueError("Engine or test driver changed during the check")
        summary["result"] = "ok"


def _finish(work, summary, commands, streams):
    # Exact argv (including paths) and stdout/stderr stay in this private directory.
    # The portable index contains just outcomes, durations and content hashes.
    for command in commands["commands"]:
        name = command["name"]
        summary["commands"].append({key: command.get(key) for key in (
            "name", "seconds", "timeout_seconds", "exit_code")})
        for channel in ("stdout", "stderr"):
            relative = f"commands/{name}.{channel}.log"
            try:
                streams[relative] = _sha256_file(_plain_log(work / relative))
            except ERRORS as error:
                summary["result"] = "failed"
                print(error, file=sys.stderr)
    data = (json.dumps(summary, indent=2) + "\n").encode("utf-8")
    plain_path(work, directory=True)
    with (work / "diagnostic.json").open("xb") as out:
        out.write(data)
    with zipfile.ZipFile(work / "diagnostics.zip", "x", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("diagnostic.json", data)
        archive.writestr("streams.sha256", "".join(f"{sha}  {key}\n" for key, sha in sorted(streams.items())))
    cases = summary["cases"]
    print(f"Local diagnostic only: {summary['result']} "
          f"({sum(r['passed'] for r in cases)}/{len(cases)} reported, {len(CASES)} required)")
    for row in cases:
        if not row["passed"]:
            print(f"First failing case: startup/{row['name']}/stderr.log", file=sys.stderr)
            break
    return int(summary["result"] != "ok")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("check", choices=["packaged-startup"])
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--engine", type=Path, help="Use this trusted executable without building")
    source.add_argument("--build-dir", type=Path, help="Configured native build of this checkout")
    parser.add_argument("--config", choices=["Debug", "Release"], help="Required with --build-dir only")
    parser.add_argument("--output", type=Path, required=True, help="New folder outside all checkouts")
    args = parser.parse_args(argv)
    if bool(args.config) != bool(args.build_dir):
        parser.error("Supply --config with --build-dir only")
    if not PLATFORM:
        parser.error("This headless packaging check targets Windows or Linux")
    try:
        plain_path(args.output.absolute().parent, directory=True)
        work = _new_work(args.output)
        if os.name != "nt":
            work.chmod(0o700)
        print(f"Local evidence: {work}", flush=True)
        (work / "commands").mkdir()
        commands = {"work": str(work), "commands": []}
        streams = {}
        summary = dict(scope=args.check, release_eligible=False, platform=PLATFORM,
                       target=TARGET, input="build" if args.build_dir else "existing",
                       configuration=args.config, commands=[], expected_cases=len(CASES), cases=[], result="failed")
        try:
            _run(args, work, summary, commands, streams)
        except subprocess.TimeoutExpired as error:
            summary["result"] = "timed_out"
            print(error, file=sys.stderr)
        except ERRORS as error:
            print(error, file=sys.stderr)
        return _finish(work, summary, commands, streams)
    except ERRORS as error:
        print(error, file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
