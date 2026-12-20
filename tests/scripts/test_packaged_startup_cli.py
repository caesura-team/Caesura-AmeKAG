"""A portable desktop engine must use its own bootstrap, never the launcher's scripts.

Run the real binary over headless stdio in disposable desktop package layouts.
The real renderer and the complete release payload are checked separately.
"""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from typing import NamedTuple
import uuid


PACKAGES = {
    "kit": "tools/project_templates/manifest.json",
    "kit-without-templates": "web-editor/dist/index.html",
    "game": "BUILD-INFO.json",
    "ledger": ".caesura-output.json",
    "game-without-metadata": "HOW-TO-PLAY.txt",
}
SCRIPTS = ("scripts/config.lua", "scripts/kag/init.lua")
INVALID_ROOTS = {"absent": (), "empty": ("",), "option": ("--headless",)}


class Expected(NamedTuple):
    """Successful startup requires exit zero. A controlled refusal exits one."""
    marker: str | None
    error: str | None = None


def expectations():
    cases = {"development": Expected("DECOY")}
    for package in PACKAGES:
        cases[package + "-empty"] = Expected("LOCAL")
        cases[package + "-decoy"] = Expected("LOCAL")
        for relative in SCRIPTS:
            cases[package + "-missing-" + Path(relative).stem] = Expected(None, relative)
    for case in INVALID_ROOTS:
        cases["invalid-root-" + case] = Expected(None, "--resource-root requires a value")
    cases["environment"] = cases["explicit"] = Expected("SELECTED")
    cases["explicit-missing"] = Expected(None, "scripts/kag/init.lua")
    cases["minimal-rpc"] = Expected(None)
    cases["restored"] = Expected("LOCAL")
    return cases


CASES = expectations()


def observe(name, code, stdout, stderr):
    """The driver and the focused checker use the same contract on the raw streams."""
    expected = CASES[name]
    text = (stdout + stderr).decode("utf-8", errors="replace")
    loaded = {tag for tag in ("LOCAL_CONFIG", "LOCAL_KAG", "DECOY_CONFIG", "DECOY_KAG",
                              "SELECTED_CONFIG", "SELECTED_KAG") if tag in text}
    ping = False
    try:
        for line in stdout.splitlines():
            if line.startswith(b"{"):
                reply = json.loads(line)
                if reply.get("id") == 101 and reply.get("result") == "ok":
                    ping = True
    except (ValueError, AttributeError):
        ok = False
    else:
        if expected.error:
            diagnostics = stderr.decode("utf-8", errors="replace").replace("\\", "/").splitlines()
            if expected.error.startswith("scripts/"):
                matched = any(line.startswith("[main] ERROR: Missing required startup script: ")
                              and line.endswith("/" + expected.error) for line in diagnostics)
            else:
                matched = "[main] ERROR: " + expected.error + "." in diagnostics
            ok = code == 1 and not ping and not loaded and matched
        else:
            marker = expected.marker
            required = {marker + "_CONFIG", marker + "_KAG"} if marker else set()
            ok = code == 0 and ping and loaded == required
    return dict(exit_code=code, loaded=sorted(loaded), ping=ping, passed=ok)


def runtime(root, marker):
    (root / "assets").mkdir(parents=True)
    (root / "scripts/kag").mkdir(parents=True)
    (root / "scripts/config.lua").write_text(f"config = {{}}\nprint('{marker}_CONFIG')\n", encoding="utf-8")
    (root / "scripts/kag/init.lua").write_text(f"print('{marker}_KAG')\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", type=Path, required=True)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    source = args.engine.resolve(strict=True)
    output = args.output or Path(tempfile.gettempdir()) / ("caesura-desktop-boot-" + uuid.uuid4().hex)
    output.mkdir(parents=True, exist_ok=False)
    print("Evidence directory:", output, flush=True)
    environment = dict(os.environ)
    environment.pop("CAESURA_RESOURCE_ROOT", None)
    # Keep the real binary's existing dependencies available without copying
    # the complete multimedia distribution or modifying the build directory.
    search = "PATH" if os.name == "nt" else "LD_LIBRARY_PATH"
    environment[search] = str(source.parent)
    cases = []
    report = output / "report.json"
    with tempfile.TemporaryDirectory(prefix="caesura-startup-") as temporary:
        base = Path(temporary).resolve(strict=True)
        caller = base / "launch"
        empty = base / "empty"
        empty.mkdir()
        # A missing init.lua previously let ../../scripts/ select this caller
        # even when --resource-root explicitly selected the damaged package.
        root = caller / "installed" / "作品 副本"
        alternate = caller / "installed" / "override 🎵"
        runtime(caller, "DECOY")
        runtime(root, "LOCAL")
        runtime(alternate, "SELECTED")
        engine = Path(shutil.copy2(source, root / source.name))

        def run(name, *options, cwd=caller, env_root=None):
            evidence = output / name
            evidence.mkdir()
            env = environment.copy()
            if env_root:
                env["CAESURA_RESOURCE_ROOT"] = str(env_root)
            command = [str(engine), "--headless", *map(str, options)]
            record = dict(name=name, command=command, cwd=str(cwd), env_root=str(env_root or ""),
                          timed_out=False, passed=False)
            try:
                result = subprocess.run(command, cwd=cwd, env=env, input=b'{"id":101,"method":"ping"}\n',
                                        capture_output=True, timeout=20)
                stdout, stderr = result.stdout, result.stderr
            except subprocess.TimeoutExpired as timeout:
                stdout, stderr = timeout.stdout or b"", timeout.stderr or b""
                record.update(timed_out=True, timeout_seconds=timeout.timeout, exit_code=None)
            (evidence / "stdout.log").write_bytes(stdout)
            (evidence / "stderr.log").write_bytes(stderr)
            if record["timed_out"]:
                # Stop before CTest's outer limit. The last reply may be partial JSON.
                cases.append(record)
                report.write_text(json.dumps(cases, indent=2) + "\n", encoding="utf-8")
                raise SystemExit(f"FAIL {name}: engine timed out, see {evidence}")
            record.update(observe(name, result.returncode, stdout, stderr))
            print("PASS" if record["passed"] else "FAIL", name, "exit", result.returncode, record["loaded"], flush=True)
            cases.append(record)

        # CMake's development outputs can include web/dist and projects, but
        # only an installed kit has the separate web-editor/dist frontend.
        (root / "web/dist").mkdir(parents=True)
        (root / "web/dist/index.html").write_text("development", encoding="utf-8")
        (root / "projects").mkdir()
        run("development")
        for package, marker in PACKAGES.items():
            identity = root / marker
            identity.parent.mkdir(parents=True, exist_ok=True)
            identity.write_text("{}", encoding="utf-8")
            run(package + "-empty", cwd=empty)
            run(package + "-decoy")
            for relative in SCRIPTS:
                script = root / relative
                content = script.read_bytes()
                script.unlink()
                run(package + "-missing-" + script.stem)
                script.write_bytes(content)
            identity.unlink()
            if package == "kit":
                identity.parent.rmdir()
        (root / "BUILD-INFO.json").write_text("{}", encoding="utf-8")
        for case, values in INVALID_ROOTS.items():
            run("invalid-root-" + case, "--resource-root", *values)
        run("environment", env_root=alternate)
        run("explicit", "--resource-root", alternate, env_root=caller)
        (root / "scripts/kag/init.lua").unlink()
        run("explicit-missing", "--resource-root", root)
        (root / "scripts/kag/init.lua").write_text("print('LOCAL_KAG')\n", encoding="utf-8")
        minimal = caller / "installed" / "rpc"
        (minimal / "assets").mkdir(parents=True)
        run("minimal-rpc", "--resource-root", minimal)
        run("restored")
    report.write_text(json.dumps(cases, indent=2) + "\n", encoding="utf-8")
    if [case["name"] for case in cases] != list(CASES):
        raise SystemExit("FAIL startup driver did not execute the declared case matrix")
    passed = sum(case["passed"] for case in cases)
    print(f"{passed}/{len(cases)} passed")
    return int(passed != len(cases))


if __name__ == "__main__":
    raise SystemExit(main())
