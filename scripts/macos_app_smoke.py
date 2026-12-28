"""Exercise a prepared macOS app independently of the portable CLI package.

Copy the signed, inspected tree to a private Applications directory. A direct
launch proves startup from a foreign working directory, not Finder, Gatekeeper
or notarization. Keep the original logs and owned command receipt on failure.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
import re
import shutil

import native_package_runtime as native
from package_containers import _new_attempt
from package_verification import inspect_inventory, _plain_root, _sha256_file
from package_runtime import RuntimeContractError
from validation_process import run_owned_command


EXECUTABLE = Path("Contents/MacOS/CaesuraAmeKAG")
CONTENT = Path("Contents/Resources/CaesuraContent")
PROFILE = Path("Library/Application Support/Caesura/com.caesura.amekag")
FONT = "assets/fonts/NotoSansCJKsc-Regular.otf"


def _require(condition, message):
    if not condition:
        raise RuntimeContractError(message)


def _launch_environment(home, temp, work):
    # macOS SDL uses Foundation's user-domain Application Support path. HOME
    # alone can resolve to the real account directory in Core Foundation.
    return dict(HOME=str(home), CFFIXED_USER_HOME=str(home), TMPDIR=str(temp),
                TMP=str(temp), TEMP=str(temp), PWD=str(work),
                PATH="/usr/bin:/bin:/usr/sbin:/sbin", LANG="en_US.UTF-8")


def _check_profile(home, resources):
    profile = home / PROFILE
    for folder in (profile, profile / "logs", profile / "saves", profile / "cache/ksc"):
        _require(folder.is_dir() and folder.resolve(strict=True) == folder,
                 f"Missing or redirected Application Support folder: {folder}")
    _require(any(p.is_file() and not p.is_symlink() for p in (profile / "logs").glob("caesura_*.log")),
             "App did not create its private log file")
    for name in ("scripts", "demo", "assets"):
        link = profile / name
        _require(link.is_symlink() and link.resolve(strict=True) == resources / name,
                 f"Unexpected profile resource link: {name}")
    return profile


def _launch_log(text, installed, home, audio_output):
    resources = installed / CONTENT
    profile = _check_profile(home, resources)
    for marker, expected in (("macOS application resources", resources), ("Working directory", profile)):
        values = re.findall(r"^\[main\] " + marker + r": (.+)$", text, re.MULTILINE)
        _require(len(values) == 1 and Path(values[0]) == expected, f"Unexpected {marker}: {values}")
    for name in ("scripts/config.lua", "scripts/kag/init.lua", "scripts/../demo/entry.lua"):
        _require(f"[Lua] Loading script: {name}" in text.splitlines(), f"Missing Lua startup: {name}")
    for marker in ("[BgfxRenderDevice] Renderer: Metal (", "[Demo Entry] Loading: demo/galgame_demo.Ksn",
                   "[KAG Runner] Started: demo/galgame_demo.Ksn", "Caesura (AmeKAG) shut down cleanly."):
        _require(marker in text, f"Missing app boot evidence: {marker}")
    # Loaded-default-font is DEBUG_INFO only. Release still logs the fallback.
    for marker in ("[Lua] Error loading", "Failed to load KAG init", "[Demo Entry] FATAL",
                   "Cannot find scripts directory", "Default font not loaded", "using bitmap fallback",
                   "rendering disabled (BGFX_DEBUG_IFH)", "[RENDER] [ERROR]", "[AUDIO] [ERROR]"):
        _require(marker not in text, f"Application reported: {marker}")
    return {"resources": str(resources), "working_directory": str(profile),
            "font_sha256": _sha256_file(resources / FONT), "renderer": "Metal",
            "audio": native._audio_evidence(text, audio_output, require_signal=True),
            "simulation_clock": native._simulation_clock_evidence(text, audio_output)}


def run_app_smoke(app: Path, attempt: Path, *, audio_output: str) -> dict:
    """Start the real signed bundle executable with no caller resource override."""
    _require(native._host_platform() == "macos", "App launch requires macOS")
    _require(audio_output in ("device", "software"), "Unexpected audio output")
    app = _plain_root(Path(app), directory=True)
    attempt = Path(attempt).absolute()
    _require(not attempt.parent.resolve(strict=True).is_relative_to(app),
             "Attempt cannot be inside the app")
    attempt = _new_attempt(attempt)
    report = {"status": "APP_LAUNCH_FAIL", "scope": "copied_app_direct_launch",
              "launch_services": "NOT_RUN", "errors": []}
    try:
        before = inspect_inventory(app)
        report["app_inventory_sha256"] = before["sha256"]
        installed = attempt / "Applications/试用 Caesura.app"
        shutil.copytree(app, installed, symlinks=True)
        _require(inspect_inventory(installed) == before, "App installation changed the payload")
        engine = installed / EXECUTABLE
        report["engine_sha256"] = _sha256_file(engine)
        for name in ("scripts/config.lua", "scripts/kag/init.lua", "demo/entry.lua",
                     "demo/galgame_demo.Ksn", FONT):
            path = installed / CONTENT / name
            _require(path.is_file() and path.stat().st_size and path.resolve(strict=True) == path,
                     f"Missing, empty or redirected application resource: {name}")

        home, temp, work = (attempt / name for name in ("home", "temp", "foreign"))
        for folder in (home, temp, work):
            folder.mkdir()
        # A permissive fallback that accepts a plausible project in the caller's
        # CWD must also fail. Never use packaged files to populate this decoy.
        (work / "assets").mkdir()
        (work / "scripts/kag").mkdir(parents=True)
        for name in ("scripts/config.lua", "scripts/kag/init.lua"):
            (work / name).write_text("error('unexpected external resource')", encoding="utf-8")
        decoy = inspect_inventory(work)
        env = _launch_environment(home, temp, work)
        argv = [str(engine), "--frames", "60", "--audio-output", audio_output]
        if audio_output == "software":
            argv.extend(["--fixed-step-ms", "16"])
        command = native._execute(attempt, "app", argv, work, env, 120, 45)
        report["command"] = command
        _require(command["passed"], "App launch failed: " + "; ".join(command["errors"]))
        run = command["run"]
        _require((run.get("process") or {}).get("executable") == str(engine)
                 and run.get("launcher_exit_code") == 0 and not run["forced_kill"]
                 and not run["stop_requested"] and not run["timed_out"],
                 "Missing owned application exit and identity")
        report.update(_launch_log(native._log(attempt, command), installed, home, audio_output))
        _require(inspect_inventory(work) == decoy, "App wrote into the launch directory")
        _require(inspect_inventory(installed) == before and inspect_inventory(app) == before,
                 "Signed application changed during launch")
        errors = native._verify_evidence(attempt, [{"commands": [command]}])
        _require(not errors, "; ".join(errors))
        report["status"] = "APP_LAUNCH_PASS"
    except Exception as error:
        report["errors"].append(f"{type(error).__name__}: {error}")
        raise
    finally:
        with (attempt / "app-launch.json").open("x", encoding="utf-8") as stream:
            json.dump(report, stream, indent=2, ensure_ascii=False)
    return report


XCRUN = Path("/usr/bin/xcrun")
LAUNCH_HELPER = Path(__file__).resolve().with_name("macos_launch_services.swift")


def _launch_instance(text, app):
    rows = re.findall(r"^CAESURA_LAUNCH_SERVICES (.+)$", text, re.MULTILINE)
    _require(len(rows) == 1, "Expected one Launch Services observation")
    value = json.loads(rows[0])
    _require(value.get("bundle") == str(app) and value.get("executable") == str(app / EXECUTABLE)
             and value.get("identifier") == "com.caesura.amekag" and value.get("terminated") is True,
             "Unexpected or unterminated Launch Services application")
    for key, minimum in (("pid", 1), ("window_id", 1), ("width", 320), ("height", 180)):
        _require(type(value.get(key)) is int and value[key] >= minimum,
                 "Missing Launch Services window evidence: " + key)
    return value


def run_launch_services(app: Path, attempt: Path) -> dict:
    """Require a new OS-launched instance, its own visible window and retirement."""
    _require(native._host_platform() == "macos", "Launch Services requires macOS")
    app = _plain_root(Path(app), directory=True)
    attempt = Path(attempt).absolute()
    _require(not attempt.parent.resolve(strict=True).is_relative_to(app.parent.parent),
             "Keep Launch Services separate from direct launch evidence")
    attempt = _new_attempt(attempt)
    report = {"status": "LAUNCH_SERVICES_FAIL", "errors": [],
              "app_exit_code": "NOT_EXPOSED_BY_LAUNCH_SERVICES"}
    try:
        direct = app.parent.parent / "app-launch.json"
        report["direct_receipt_sha256"] = _sha256_file(direct)
        record = json.loads(direct.read_text(encoding="utf8"))
        before = inspect_inventory(app)
        executable = app / EXECUTABLE
        _require(record.get("status") == "APP_LAUNCH_PASS"
                 and before["sha256"] == record["app_inventory_sha256"]
                 and record["engine_sha256"] == _sha256_file(executable)
                 and record["command"]["executable"]["resolved_path"] == str(executable),
                 "Application differs from the accepted direct launch")
        report["app_inventory_sha256"] = before["sha256"]
        report["engine_sha256"] = record["engine_sha256"]
        home, temp, work = (attempt / name for name in ("home", "temp", "commands"))
        for folder in (home, temp, work):
            folder.mkdir()
        env = _launch_environment(home, temp, work)
        command = [str(XCRUN), "swift", str(LAUNCH_HELPER), str(app)]
        report["command"] = command
        report["helper_sha256"] = _sha256_file(LAUNCH_HELPER)
        stdout, stderr = work / "stdout.log", work / "stderr.log"
        with stdout.open("xb") as out, stderr.open("xb") as err:
            code = run_owned_command(command, work, out, err, 300, env=env)
        report.update(helper_exit_code=code, stdout_sha256=_sha256_file(stdout),
                      stderr_sha256=_sha256_file(stderr))
        _require(code == 0, f"Launch Services helper exited with {code}, see {stderr}")
        report["instance"] = _launch_instance(stdout.read_text(encoding="utf8"), app)
        # The helper can exit successfully after a window opens and the app
        # crashes. Require the launched PID's own boot and shutdown markers.
        profile = _check_profile(home, app / CONTENT)
        transcript = profile / "logs" / f"finder-{report['instance']['pid']}.log"
        _require(transcript.is_file() and not transcript.is_symlink(), "No launch transcript for the new PID")
        report["transcript_sha256"] = _sha256_file(transcript)
        report.update(_launch_log(transcript.read_text(encoding="utf8", errors="replace"), app, home, "software"))
        _require(_sha256_file(transcript) == report["transcript_sha256"], "Launch transcript changed")
        for log in (profile / "logs").glob("caesura_*.log"):
            _require(not log.is_symlink(), "Unexpected log link")
            text = log.read_text(encoding="utf8", errors="replace")
            _require(not re.search(r"\[(?:ERROR|FATAL)\] \[(?:ENGINE|RENDER|AUDIO|SCRIPT)\]", text)
                     and "Default font not loaded" not in text, f"App reported a launch failure: {log}")
        _require(inspect_inventory(app) == before and _sha256_file(direct) == report["direct_receipt_sha256"]
                 and _sha256_file(LAUNCH_HELPER) == report["helper_sha256"],
                 "App or launch evidence changed during Launch Services check")
        report["status"] = "LAUNCH_SERVICES_PASS"
    except Exception as error:
        report["errors"].append(f"{type(error).__name__}: {error}")
        raise
    finally:
        with (attempt / "launch-services.json").open("x", encoding="utf-8") as stream:
            json.dump(report, stream, indent=2, ensure_ascii=False)
    return report


def main():
    parser = argparse.ArgumentParser(description="Test an already validated private app with Launch Services")
    parser.add_argument("--app", type=Path, required=True)
    parser.add_argument("--attempt", type=Path, required=True)
    args = parser.parse_args()
    try:
        result = run_launch_services(args.app, args.attempt)
    except Exception as error:
        print(f"Launch Services check failed: {error}", file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
