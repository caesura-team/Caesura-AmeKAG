"""G20-2 upgrade rehearsal. The default suite never uses an installed application.

Use --real only with separately trusted, immutable old and current package
digests. Engines execute only from new private copies. Packaged Studio UI,
platform signing and device checks require separate evidence.
"""
from __future__ import annotations

import argparse
import ctypes
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
from package_verification import (PackageVerificationError, _sha256_file, inspect_inventory, prepare_package,
                                  verify_stable)
from studio_game_identity import GameIdentityError, apply_identity_change, plan_identity_change


class RehearsalError(RuntimeError):
    pass


def check(ok, message):
    if not ok:
        raise RehearsalError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def write(file, data):
    with file.open("xb") as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())


def record(file, data):
    write(file, (json.dumps(data, indent=2, ensure_ascii=False, sort_keys=True) + "\n").encode("utf-8"))


def files(root):
    entries = inspect_inventory(root)["entries"]
    check(all(row["type"] in ("directory", "file") for row in entries), "Refused link in the fixture")
    return {row["path"]: row["sha256"] for row in entries if row["type"] == "file"}


def backup(source, destination):
    before = files(source)
    shutil.copytree(source, destination, symlinks=True)
    check(files(destination) == before == files(source), "Incomplete or unstable rollback copy")
    return before


def prepare(path, expected, target):
    check(path.is_absolute() and len(expected) == 64, "Explicit trusted package and SHA-256 required")
    receipt = prepare_package(path, target, expected_sha256=None if path.is_dir() else expected,
                              expected_inventory_sha256=expected if path.is_dir() else None)
    root = Path(receipt["package_path"])
    candidates = list(root.iterdir())
    if len(candidates) == 1 and candidates[0].is_dir():
        root = candidates[0]
    check(root.is_dir() and not root.is_symlink(), "Missing ordinary package root")
    return receipt, root


def review(project, work):
    before = backup(project, work / "before-upgrade")
    plan = plan_identity_change(project)
    check(plan["before"] is None and plan["action"] == "upgrade", "A genuine pre-identity project is required")
    record(work / "project-difference.json", plan)
    try:
        apply_identity_change(project, plan, confirmed=False)
    except GameIdentityError as error:
        check(error.code == "CONFIRMATION_REQUIRED", "Unexpected preview rejection")
    else:
        raise RehearsalError("Unconfirmed upgrade changed a project")
    check(files(project) == before, "Preview or cancel changed the original")
    result = apply_identity_change(project, plan, confirmed=True)
    check(result["changed"] and result["identity"] == plan["after"], "Missing verified upgraded identity")
    after = files(project)
    manifest = "caesura.project.json"
    check(result["backup"] and after[result["backup"]] == before[manifest], "Manifest backup does not match")
    check({k: v for k, v in after.items() if k not in (manifest, result["backup"])} ==
          {k: v for k, v in before.items() if k != manifest}, "An unrelated project file changed")
    check(not apply_identity_change(project, plan, confirmed=True)["changed"], "A repeated upgrade was not stable")
    check(files(project) == after, "A repeated upgrade changed files")
    restored = work / "restored-project"
    check(backup(work / "before-upgrade", restored) == before, "Project rollback differs from the source")
    return dict(before=before, after=after, identity=result["identity"], backup=result["backup"],
                restored=files(restored), cancellation="unchanged", replay="unchanged")


class FixtureTests(unittest.TestCase):
    """Synthetic data only. Passing these tests is not a real release rehearsal."""

    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="caesura-upgrade-")
        self.addCleanup(temp.cleanup)
        self.work = Path(temp.name).resolve()
        self.project = self.work / "原始工程"
        self.project.mkdir()
        write(self.project / "caesura.project.json", '{"name":"我的作品","version":"1.0","entry":"story.ks"}\n'.encode())
        write(self.project / "story.ks", "\ufeff*start\r\n未修改的对白 🌙\r\n".encode())

    def test_generated_legacy_project_can_cancel_upgrade_and_restore_exact_bytes(self):
        result = review(self.project, self.work)
        self.assertEqual(result["before"], result["restored"])

    def test_stale_review_and_occupied_backup_cannot_replace_a_manifest(self):
        proposal = plan_identity_change(self.project)
        path = self.project / "caesura.project.json"
        original = path.read_bytes()
        path.write_bytes(original + b"\n")
        with self.assertRaises(GameIdentityError):
            apply_identity_change(self.project, proposal, confirmed=True)
        self.assertEqual(path.read_bytes(), original + b"\n")
        path.write_bytes(original)
        backup_path = self.project / (".caesura-project-" + digest(original) + ".bak")
        write(backup_path, b"unknown contents")
        with self.assertRaises(GameIdentityError):
            apply_identity_change(self.project, proposal, confirmed=True)
        self.assertEqual(path.read_bytes(), original)
        self.assertEqual(backup_path.read_bytes(), b"unknown contents")

    def test_real_mode_requires_an_independent_sha_and_clean_destination(self):
        archive = self.work / "old.zip"
        with zipfile.ZipFile(archive, "x") as package:
            package.writestr("old/story.ks", b"fixture")
        with self.assertRaises(PackageVerificationError):
            prepare(archive, "0" * 64, self.work / "mismatch")
        with self.assertRaises(PackageVerificationError):
            prepare(archive, _sha256_file(archive), self.project)
        self.assertTrue((self.project / "story.ks").exists())

    def test_linked_backup_input_is_not_followed(self):
        target = self.work / "unrelated"
        target.mkdir()
        link = self.project / "redirect"
        if os.name == "nt":
            import _winapi
            _winapi.CreateJunction(str(target), str(link))
        else:
            link.symlink_to(target, target_is_directory=True)
        try:
            with self.assertRaises((PackageVerificationError, RehearsalError)):
                backup(self.project, self.work / "forbidden")
            self.assertFalse((self.work / "forbidden").exists())
        finally:
            link.rmdir() if os.name == "nt" else link.unlink()


SLOTS = ("save_2.json", "save_quick.json", "save_auto.json", "save_88.json")
OLD_WRITE = """
for _,slot in ipairs({2,-1,-2}) do
    assert(KAG.save_game(slot,{route='旧档',unlockedCG={night=true},seen_endings={rain=true}},
        'story.ks',12))
end
assert(KAG.save_game(88,{pressure=string.rep('Z',2097152)},'story.ks',88))
return 'legacy-written'
"""
READ_ALL = """
for _,slot in ipairs({2,-1,-2}) do
    local state, meta=KAG.load_game(slot)
    assert(state and state.route=='旧档' and state.unlockedCG.night and state.seen_endings.rain)
end
local large=assert(KAG.load_game(88))
assert(#large.pressure==2097152 and large.pressure:sub(-1)=='Z')
"""
READ_OLD = READ_ALL + """
assert(config.window_width==1120 and config.window_title=='升级前' and math.abs(config.bgm_volume-0.42)<0.01)
return 'legacy-readable'
"""
READ_NEW = READ_ALL + """
assert(config.window_title=='独立新版' and math.abs(config.bgm_volume-0.67)<0.01)
return 'new-readable'
"""


def memory(process):
    """Observe only this child's peak working set or kernel RSS high water mark."""
    try:
        if os.name == "nt":
            class Counters(ctypes.Structure):
                _fields_ = [("size", ctypes.c_uint32), ("faults", ctypes.c_uint32),
                            ("peak", ctypes.c_size_t), ("rest", ctypes.c_size_t * 7)]
            info = Counters()
            info.size = ctypes.sizeof(info)
            handle = ctypes.c_void_p(int(process._handle))
            if ctypes.windll.kernel32.K32GetProcessMemoryInfo(handle, ctypes.byref(info), info.size):
                return info.peak
        elif sys.platform == "linux":
            for line in Path(f"/proc/{process.pid}/status").read_text(encoding="utf-8").splitlines():
                if line.startswith("VmHWM:"):
                    return int(line.split()[1]) * 1024
    except (OSError, ValueError, AttributeError):
        pass
    return 0


class Probe:
    def __init__(self, work):
        self.work = work
        self.home = work / "isolated-home"
        self.home.mkdir(mode=0o700)
        self.steps = []

    def launch(self, label, engine, root, arguments, messages=(), expected_code=0):
        check(engine.resolve(strict=True).is_relative_to(self.work), "Execution must use private copies")
        check(root.resolve(strict=True).is_relative_to(self.work), "Launch CWD must be isolated")
        env = {key: os.environ[key] for key in ("SystemRoot", "WINDIR") if key in os.environ}
        env.update({key: str(self.home) for key in (
            "USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA", "XDG_DATA_HOME", "XDG_CONFIG_HOME",
            "XDG_CACHE_HOME", "TMP", "TMPDIR", "TEMP")})
        env["LANG"] = "C.UTF-8"
        env["PATH"] = str(Path(env["SystemRoot"]) / "System32") if os.name == "nt" else "/usr/bin:/bin"
        if sys.platform == "linux":
            env["LD_LIBRARY_PATH"] = str(engine.parent)
        process = subprocess.Popen([engine, *arguments], cwd=root, env=env, stdin=subprocess.PIPE,
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                   creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        done = threading.Event()
        peak = 0

        def sample():
            nonlocal peak
            while not done.is_set():
                peak = max(peak, memory(process))
                done.wait(0.02)

        monitor = threading.Thread(target=sample, daemon=True)
        monitor.start()
        timeout = False
        try:
            stdin = b"".join((json.dumps(row, ensure_ascii=False) + "\n").encode("utf-8") for row in messages)
            out, err = process.communicate(input=stdin, timeout=60)
        except subprocess.TimeoutExpired:
            timeout = True
            process.kill()
            out, err = process.communicate(timeout=10)
        finally:
            done.set()
            monitor.join(timeout=2)
        write(self.work / (label + ".stdout"), out)
        write(self.work / (label + ".stderr"), err)
        self.steps.append(dict(name=label, pid=process.pid, exit=process.returncode, timeout=timeout,
                               stdout=digest(out), stderr=digest(err), peakWorkingSetBytes=peak or None))
        check(not timeout and process.returncode == expected_code,
              f"{label} exited {process.returncode}, see the preserved stdout and stderr")
        if not messages:
            return out + err
        responses = {}
        for line in out.splitlines():
            if line.startswith(b"{"):
                value = json.loads(line)
                if "id" in value:
                    check(value["id"] not in responses, "Duplicate RPC reply")
                    responses[value["id"]] = value
        check(set(responses) == {row["id"] for row in messages}, f"Missing replies in {label}")
        return responses

    def script(self, label, engine, game, code, expected, profile=None):
        options = ["--headless", "--resource-root", game]
        if profile is not None:
            options.extend(["--player-data-root", profile])
        rows = self.launch(label, engine, game, options, [
            {"id": 1, "method": "ping"}, {"id": 2, "method": "eval", "code": code},
            {"id": 3, "method": "stop"},
        ])
        check(rows[1].get("result") == rows[3].get("result") == "ok", f"{label} handshake failed")
        check(rows[2].get("status") == "ok" and rows[2].get("result") == expected, f"{label} failed its state checks")
        self.steps[-1]["observation"] = expected

    def workspace(self, label, engine, project):
        before = files(project)
        manifest = json.loads((project / "caesura.project.json").read_bytes())
        entry = manifest["entry"]
        rows = self.launch(label, engine, self.work, ["--studio-workspace", project], [
            dict(id=1, method="workspace.info", params={}),
            dict(id=2, method="document.read", params={"path": entry}),
        ])
        info, data = rows[1]["result"], rows[2]["result"]
        check(entry == info["entry"] == data["path"] and entry in info["documents"], "Wrong project entry")
        check(digest(data["text"].encode("utf-8")) == data["revision"] == before[entry], "Script bytes changed")
        check(before == files(project), "Read-only project inspection changed content")
        self.steps[-1]["entrySha256"] = before[entry]

    def import_slot(self, name, engine, game, profile, slot, expected):
        before = _sha256_file(slot)
        result = self.launch(name, engine, game,
                             ["--resource-root", game, "--player-data-root", profile, "--import-legacy-save", slot],
                             expected_code=0 if expected in ("IMPORTED", "ALREADY_IMPORTED") else 1)
        check(b"[PlayerProfile] " + expected.encode("ascii") in result and before == _sha256_file(slot),
              f"{name} did not respect the expected import result")
        self.steps[-1].update(observation=expected, sourceSha256=before)


def runtime(package, destination, settings_fixture=False):
    destination.mkdir()
    for name in ("scripts", "assets"):
        source = package / name
        check(source.is_dir() and not source.is_symlink(), "Missing package runtime")
        shutil.copytree(source, destination / name, symlinks=True)
    for name in ("logs", "saves", "settings", "cache/ksc", "config"):
        (destination / name).mkdir(parents=True)
    if settings_fixture:
        # During normal boot config runs before sandbox lockdown. Invoke
        # the unmodified old serializer in that same phase in the fixture
        # only. The pinned package and its private extraction stay intact.
        config = destination / "scripts/config.lua"
        original = destination / "scripts/original-config.lua"
        config.rename(original)
        write(config, ("local cfg = assert(dofile('scripts/original-config.lua'))\n"
                       "cfg.window_title='升级前'\ncfg.window_width=1120\ncfg.bgm_volume=0.42\n"
                       "assert(cfg.save_all())\nreturn cfg\n").encode("utf-8"))
        check(_sha256_file(original) == _sha256_file(package / "scripts/config.lua"), "Wrong configuration code")
    return destination


def actual(options):
    work = options.work
    check(work.is_absolute() and work.parent.is_dir() and work.parent.resolve() == work.parent and
          not os.path.lexists(work), "A fresh, private physical working directory is required")
    work.mkdir(mode=0o700)
    probe = Probe(work)
    report = dict(schema=1, scope="legacy-native-upgrade", synthetic=False, passed=False, host=sys.platform,
                  steps=probe.steps, inputs={}, graphics="not_run", studioDesktop="separate",
                  approval="local trusted fixtures only", configurationMigration="no automatic execution of legacy Lua")
    try:
        receipts = []
        packages = {}
        for key in ("previous", "current", "project"):
            original = getattr(options, key)
            digest_value = getattr(options, key + "_sha256")
            receipt, root = prepare(original, digest_value, work / ("input-" + key))
            receipts.append(receipt)
            packages[key] = root
            report["inputs"][key] = {"sha256": digest_value, "name": original.name,
                                     "inventorySha256": receipt["inventory"]["sha256"]}
        binary = "CaesuraAmeKAG.exe" if os.name == "nt" else "CaesuraAmeKAG"
        old, new = (packages[key] / binary for key in ("previous", "current"))
        for file, key in ((old, "previous"), (new, "current")):
            check(file.is_file() and not file.is_symlink(), "Missing engine executable")
            report["inputs"][key]["binarySha256"] = _sha256_file(file)
        check(_sha256_file(old) != _sha256_file(new), "This mode requires distinct versions")
        project = work / "project"
        backup(packages["project"], project)
        probe.workspace("project-old", old, project)
        probe.workspace("project-current-unmodified", new, project)
        migration = review(project, work)
        report["project"] = migration
        probe.workspace("project-upgraded", new, project)
        probe.workspace("project-old-after-upgrade", old, project)
        probe.workspace("project-restored", old, work / "restored-project")

        writer = runtime(packages["previous"], work / "legacy-writer", settings_fixture=True)
        probe.script("legacy-write", old, writer, OLD_WRITE, "legacy-written")
        check(b"v1.2.1" in (work / "legacy-write.stdout").read_bytes(), "The selected old player is not v1.2.1")
        prior = work / "preserved-data"
        prior.mkdir()
        report["prior"] = {name: backup(writer / name, prior / name) for name in ("settings", "saves")}
        check(set(report["prior"]["saves"]) == set(SLOTS), "Old engine did not materialize every expected slot")
        check("config.lua" in report["prior"]["settings"], "Missing real serialized legacy settings")
        original = files(prior)
        legacy = runtime(packages["previous"], work / "legacy-reopen")
        current = runtime(packages["current"], work / "current-compat")
        for game in (legacy, current):
            for relative in original:
                write(game / relative, (prior / relative).read_bytes())
        probe.script("legacy-read", old, legacy, READ_OLD, "legacy-readable")
        probe.script("current-legacy-mode", new, current, READ_OLD, "legacy-readable")
        differences = {
            "gameId": migration["identity"]["gameId"], "backup": prior.name, "source": original,
            "slots": list(SLOTS), "settings": "Legacy executable preferences remain in the backup only.",
            "rollback": "Use restored-project and preserved-data with the previous player.",
        }
        record(work / "migration-preview.json", differences)
        # Identified games must not inherit loose old files. Keep those
        # files in place to exercise this boundary, including old settings.
        identity = migration["identity"]
        write(current / "caesura.game.json", json.dumps({"schema": 1, **identity}, ensure_ascii=False).encode())
        profile = work / "isolated-profiles"
        profile.mkdir()
        probe.script("new-before-selection", new, current, """
            assert(not KAG.save_exists(2) and not KAG.save_exists(-1) and not KAG.save_exists(-2))
            assert(config.window_title~='升级前')
            return 'clean-namespace'
        """, "clean-namespace", profile)
        check(files(prior) == original and files(profile) == {}, "Review-only startup wrote player data")
        target = profile / identity["gameId"]
        for index, leaf in enumerate(SLOTS):
            source = prior / "saves" / leaf
            probe.import_slot("import-" + str(index), new, current, profile, source, "IMPORTED")
            expected = report["prior"]["saves"][leaf]
            check(_sha256_file(target / "saves" / leaf) == expected and
                  _sha256_file(target / "legacy-backups" / expected / leaf) == expected,
                  "An import lost its original byte identity")
        probe.import_slot("idempotent", new, current, profile, prior / "saves/save_2.json", "ALREADY_IMPORTED")
        probe.script("new-settings", new, current, READ_ALL + """
            config.bgm_volume=0.67
            config.window_title='独立新版'
            assert(config.save_all())
            return 'preferences-written'
        """, "preferences-written", profile)
        probe.script("new-reopen", new, current, READ_NEW, "new-readable", profile)
        before = files(profile)
        invalid = work / "damaged"
        invalid.mkdir()
        forms = (
            ("conflict", b'{"data":{"other":true}}', "SLOT_CONFLICT"),
            ("incomplete", b'{"data":', "INVALID_LEGACY_SAVE"),
            ("duplicate-key", b'{"data":{},"data":{"other":1}}', "INVALID_LEGACY_SAVE"),
            ("depth", b'{"data":' + b"[" * 200 + b"0" + b"]" * 200 + b"}", "INVALID_LEGACY_SAVE"),
            ("large", b'{"data":{}}' + b" " * (10 * 1024 * 1024), "INVALID_LEGACY_SAVE"),
            ("future", b'{"schema_version":99,"data":{}}', "INVALID_LEGACY_SAVE"),
            ("opaque", b"CAESunfinished", "INVALID_LEGACY_SAVE"),
        )
        for name, payload, status in forms:
            slot = invalid / name / "save_2.json"
            slot.parent.mkdir()
            write(slot, payload)
            probe.import_slot(name, new, current, profile, slot, status)
            check(before == files(profile), f"Rejected import {name} changed existing player data")
        sibling = runtime(packages["current"], work / "other-game")
        next_id = "4aeeb322-0ac9-4173-9798-d9e3f65dd990"
        check(identity["gameId"] != next_id, "Identity collision")
        write(sibling / "caesura.game.json", json.dumps({"schema": 1, **identity, "gameId": next_id}).encode())
        probe.script("same-name-second-id", new, sibling, """
            assert(not KAG.save_exists(2) and not KAG.save_exists(-1))
            assert(config.window_title~='独立新版')
            assert(KAG.save_game(2,{route='other'},'story.ks',1))
            return 'isolated'
        """, "isolated", profile)
        probe.script("new-after-conflicts", new, current, READ_NEW, "new-readable", profile)
        probe.script("old-rollback", old, legacy, READ_OLD, "legacy-readable")
        check(files(prior) == original, "Backup changed")
        for root in (writer, legacy, current):
            check(all(_sha256_file(root / key) == value for key, value in original.items()),
                  "Legacy preferences or slots changed")
        check(files(target) == {k.split("/", 1)[1]: v for k, v in before.items()}, "Primary profile changed")
        report["profiles"] = files(profile)
        for receipt in receipts:
            verify_stable(receipt)
        report.update(passed=True, pressurePayloadBytes=2 * 1024 * 1024,
                      inputsStable=True, oldDataStable=True, refusedInputs=len(forms))
        return report
    except Exception as error:
        report["error"] = str(error)
        raise
    finally:
        record(work / "upgrade.json", report)


def main():
    if "--real" not in sys.argv[1:]:
        unittest.main(verbosity=2)
        return 0
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--real", action="store_true", required=True)
    parser.add_argument("--work", type=Path, required=True)
    for name in ("previous", "current", "project"):
        parser.add_argument("--" + name, type=Path, required=True)
        parser.add_argument("--" + name + "-sha256", required=True)
    try:
        report = actual(parser.parse_args())
    except (OSError, RuntimeError, ValueError, KeyError, TypeError) as error:
        print("Upgrade rehearsal failed:", error, file=sys.stderr)
        return 1
    print(json.dumps({"passed": report["passed"], "host": report["host"],
                      "steps": len(report["steps"]), "inputs": report["inputs"],
                      "oldDataStable": report["oldDataStable"],
                      "refusedInputs": report["refusedInputs"]}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
