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
import uuid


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

        def run(name, *options, cwd=caller, env_root=None, expected="LOCAL", error=None):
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
            text = (stdout + stderr).decode("utf-8", errors="replace")
            responses = [json.loads(line) for line in stdout.splitlines() if line.startswith(b"{")]
            ping = any(reply.get("id") == 101 and reply.get("result") == "ok" for reply in responses)
            loaded = {tag for tag in ("LOCAL_CONFIG", "LOCAL_KAG", "DECOY_CONFIG", "DECOY_KAG",
                                      "SELECTED_CONFIG", "SELECTED_KAG") if tag in text}
            if error:
                ok = result.returncode != 0 and not ping and not loaded and error in text.replace("\\", "/")
            else:
                required = {expected + "_CONFIG", expected + "_KAG"} if expected else set()
                ok = result.returncode == 0 and ping and loaded == required
            print("PASS" if ok else "FAIL", name, "exit", result.returncode, sorted(loaded), flush=True)
            record.update(exit_code=result.returncode, loaded=sorted(loaded), ping=ping, passed=ok)
            cases.append(record)

        # CMake's development outputs can include web/dist and projects, but
        # only an installed kit has the separate web-editor/dist frontend.
        (root / "web/dist").mkdir(parents=True)
        (root / "web/dist/index.html").write_text("development", encoding="utf-8")
        (root / "projects").mkdir()
        run("development", expected="DECOY")
        for package, marker in (("kit", "tools/project_templates/manifest.json"),
                                ("kit-without-templates", "web-editor/dist/index.html"),
                                ("game", "BUILD-INFO.json"), ("ledger", ".caesura-output.json"),
                                ("game-without-metadata", "HOW-TO-PLAY.txt")):
            identity = root / marker
            identity.parent.mkdir(parents=True, exist_ok=True)
            identity.write_text("{}", encoding="utf-8")
            run(package + "-empty", cwd=empty)
            run(package + "-decoy")
            for relative in ("scripts/config.lua", "scripts/kag/init.lua"):
                script = root / relative
                content = script.read_bytes()
                script.unlink()
                run(package + "-missing-" + script.stem, error=relative)
                script.write_bytes(content)
            identity.unlink()
            if package == "kit":
                identity.parent.rmdir()
        (root / "BUILD-INFO.json").write_text("{}", encoding="utf-8")
        for case, values in (("absent", []), ("empty", [""]), ("option", ["--headless"])):
            run("invalid-root-" + case, "--resource-root", *values, error="--resource-root requires a value")
        run("environment", env_root=alternate, expected="SELECTED")
        run("explicit", "--resource-root", alternate, env_root=caller, expected="SELECTED")
        (root / "scripts/kag/init.lua").unlink()
        run("explicit-missing", "--resource-root", root, error="scripts/kag/init.lua")
        (root / "scripts/kag/init.lua").write_text("print('LOCAL_KAG')\n", encoding="utf-8")
        minimal = caller / "installed" / "rpc"
        (minimal / "assets").mkdir(parents=True)
        run("minimal-rpc", "--resource-root", minimal, expected=None)
        run("restored")
    report.write_text(json.dumps(cases, indent=2) + "\n", encoding="utf-8")
    passed = sum(case["passed"] for case in cases)
    print(f"{passed}/{len(cases)} passed")
    return int(passed != len(cases))


if __name__ == "__main__":
    raise SystemExit(main())
