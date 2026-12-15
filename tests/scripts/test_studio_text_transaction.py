"""Exercise S06 through the same isolated CLI used by the desktop.

Only disposable projects are used. Hard-stop probes exit *between* real
filesystem operations, never through a production fault-injection switch.
"""

import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "studio_text_transaction.py"
MARKER = ".caesura-studio-transaction"
PREFIX = ".caesura-studio-tx-"
KEY = "ab" * 32  # local fixture only


def sha(data):
    return hashlib.sha256(data).hexdigest()


def identity(root):
    info = root.stat()
    dev, ino = info.st_dev, info.st_ino
    if os.name == "nt":
        dev &= 0xffffffff
        ino &= 0xffffffffffffffff
    return sha(f"{dev}:{ino}".encode("ascii"))


def redirect(source, link):
    if os.name == "nt":
        import _winapi
        _winapi.CreateJunction(str(source), str(link))
    else:
        link.symlink_to(source, target_is_directory=True)


def snapshot(root):
    return {file.relative_to(root).as_posix(): sha(file.read_bytes())
            for file in root.rglob("*") if file.is_file()}


# Instrument the actual swap and exclusive-create boundaries in a child.
# Real files, ownership checks, flushes, OS locks and recovery all stay active.
FAULT = r"""
import errno, json, os, sys, subprocess
from pathlib import Path
script, event, number, root = sys.argv[1:]
root = Path(root)
sys.path.insert(0, str(Path(script).parent))
import studio_text_transaction as tx

swap = tx._exchange
write = tx._write_private
unlink = tx.Folder.unlink
counter = 0
def interrupt(*args, **kwargs):
    global counter
    counter += 1
    if counter == int(number):
        if event == "before":
            os._exit(86)
        if event == "write":
            raise PermissionError(errno.EACCES, "occupied")
        if event == "unsupported":
            raise OSError(errno.EINVAL, "no atomic exchange")
        if event == "late":
            # This change lands after the last pre-swap digest read.
            (root / "02.ks").write_bytes(b"written by another editor")
        if event == "two":
            request = dict(schema=1, op="recover", root=str(root),
                           folderId=tx._folder_id(root.stat()), key="ab" * 32)
            run = subprocess.run([sys.executable, "-I", "-B", "-X", "utf8", script],
                                 input=json.dumps(request).encode(), capture_output=True, timeout=12)
            assert run.returncode == 1 and json.loads(run.stdout)["code"] == "TEXT_TRANSACTION_BUSY", run
    result = swap(*args, **kwargs)
    if counter == int(number):
        if event == "after":
            os._exit(86)
        if event == "parent":
            folder = root / "章节"
            try:
                folder.rename(root / "moved")
            except PermissionError:
                # A Windows directory handle can prevent the rename itself.
                raise OSError(errno.EACCES, "pinned parent")
            folder.symlink_to(root.parent / "outside", target_is_directory=True)
        if event == "final":
            (root / "01.ks").write_bytes(b"third version")
    return result

def fault_write(parent, name, *args, **kwargs):
    if name == "02.old" and event == "full":
        raise OSError(errno.ENOSPC, "full")
    if name == "02.old" and event == "prepare":
        os._exit(86)
    return write(parent, name, *args, **kwargs)

def fault_unlink(parent, name, *args, **kwargs):
    if event == "cleanup" and name == "02.old":
        raise PermissionError(errno.EACCES, "locked backup")
    if event == "locked_log" and name == "progress.log":
        raise PermissionError(errno.EACCES, "locked progress")
    return unlink(parent, name, *args, **kwargs)

tx._exchange, tx._write_private, tx.Folder.unlink = interrupt, fault_write, fault_unlink
raise SystemExit(tx.main())
"""


class TransactionTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="caesura-text-")
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name).resolve()
        self.root = self.base / "原作 🌧"
        self.root.mkdir()
        self.outside = self.base / "outside"
        self.outside.mkdir()
        (self.outside / "第三章.lua").write_bytes(b"sentinel")
        self.marker = self.root / MARKER
        self.bootstrap(3)

    def bootstrap(self, count):
        self.before, self.after = {}, {}
        self.changes = []
        for i in range(1, count + 1):
            relative = f"{i:02}.ks" if i != 3 else "章节/第三章.lua"
            path = self.root / relative
            path.parent.mkdir(exist_ok=True)
            text = f"\ufeff; 台词 {i} 🚂\r\n*old_label\n; 注释\r保留\r\n"
            if i == 3:
                text = "\ufeff-- 旧稿 🌑\nreturn 'old_label'\r\n"
            new = text.replace("old_label", "new_label")
            self.before[relative] = text.encode()
            self.after[relative] = new.encode()
            path.write_bytes(self.before[relative])
            self.changes.append(dict(path=relative, text=new, expectedRevision=sha(self.before[relative])))
        (self.root / "caesura.project.json").write_bytes(b'{"name":"old project"}')

    def request(self, op="commit", **overrides):
        request = dict(schema=1, op=op, root=str(self.root), folderId=identity(self.root), key=KEY)
        if op == "commit":
            request["changes"] = list(reversed(self.changes))
        request.update(overrides)
        return request

    def run_cli(self, op="commit", *, fault=None, at=2, code=None, payload=None, **overrides):
        prefix = [sys.executable, "-I", "-B", "-X", "utf8"]
        command = prefix + (["-c", FAULT, SCRIPT, fault, str(at), self.root] if fault else [SCRIPT])
        data = payload if payload is not None else json.dumps(self.request(op, **overrides),
                                                            ensure_ascii=False).encode()
        result = subprocess.run(command, input=data, capture_output=True, cwd=self.base, timeout=35)
        streams = (result.stdout + result.stderr).decode("utf-8", errors="replace")
        self.assertNotIn(KEY, streams)
        self.assertNotIn("旧稿", streams)
        self.assertNotIn(str(self.root), streams)
        self.assertEqual((self.outside / "第三章.lua").read_bytes(), b"sentinel")
        if fault in ("before", "after", "prepare"):
            self.assertEqual(result.returncode, 86, streams)
            return
        self.assertEqual(result.returncode, 1 if code else 0, streams)
        self.assertNotIn("Traceback", streams)
        reply = json.loads(result.stdout)
        self.assertIs(reply["ok"], not code)
        if code:
            self.assertEqual(reply["code"], code, reply)
            self.assertRegex(reply["message"], "[一-龥]")
        return reply

    def assert_documents(self, expected, clean=True):
        for name, content in expected.items():
            self.assertEqual((self.root / name).read_bytes(), content, name)
        self.assertEqual((self.root / "caesura.project.json").read_bytes(), b'{"name":"old project"}')
        if clean:
            self.assertFalse(self.marker.exists())
            self.assertFalse(list(self.root.rglob(PREFIX + "*")))

    def test_two_ten_and_fifty_files_raw_utf8_and_revisions(self):
        for count in (2, 10, 50):
            with self.subTest(count=count):
                self.bootstrap(count)
                report = self.run_cli()
                self.assertEqual(report["status"], "committed")
                self.assertEqual({item["path"]: item["revision"] for item in report["files"]},
                                 {name: sha(data) for name, data in self.after.items()})
                self.assert_documents(self.after)
                self.assertEqual(self.run_cli("recover"), {"ok": True, "status": "clean", "files": []})

    def test_invalid_input_does_not_touch_files(self):
        original = snapshot(self.root)
        for name in ("../outside/第三章.lua", "foo\\bar.ks", "chapter.KS/../01.ks",
                     "01.ks/../02.ks", str(self.root / "01.ks"), ".git/hook.lua", "bad.ks:fork",
                     "node_modules/no.ks", "COM1.ks", "NUL.ks", ".hidden/01.ks", "q.txt", "a//b.ks"):
            with self.subTest(name=name):
                self.run_cli(changes=[dict(self.changes[0], path=name)], code="INVALID_PATH")
        for value in ([], self.changes * 17, self.changes * 2,
                      [self.changes[0], dict(self.changes[0], path="01.KS")],
                      [dict(self.changes[1], expectedRevision="bad")],
                      [dict(self.changes[0], text="x\0y")], [dict(self.changes[0], text=123)]):
            self.run_cli(changes=value, code="INVALID_REQUEST")
        self.run_cli(payload=b"{}", code="INVALID_REQUEST")
        self.run_cli(payload=b"\xff", code="INVALID_REQUEST")
        self.run_cli(payload=b'{"op":"commit","op":"recover"}', code="INVALID_REQUEST")
        self.run_cli(changes=[dict(self.changes[0], text="中" * 720000)], code="TOO_LARGE")
        self.run_cli(folderId="0" * 64, code="PROJECT_CHANGED")
        self.assertEqual(snapshot(self.root), original)
        self.assert_documents(self.before)

    def test_preflight_checks_every_original_and_rejects_invalid_bytes(self):
        original = snapshot(self.root)
        tampered = [self.changes[0], dict(self.changes[1], expectedRevision=self.changes[0]["expectedRevision"])]
        self.run_cli(code="REVISION_CONFLICT", changes=tampered)
        self.assertEqual(snapshot(self.root), original)
        path = self.root / "章节/第三章.lua"
        mode = path.stat().st_mode
        path.chmod(stat.S_IREAD)
        try:
            self.run_cli(code="READ_ONLY")
        finally:
            path.chmod(mode)
        self.assert_documents(self.before)
        path.write_bytes(b"\xff\xfe")
        self.run_cli(code="INVALID_UTF8", changes=[*self.changes[:2],
                                                  dict(self.changes[2], expectedRevision=sha(path.read_bytes()))])
        path.unlink()
        self.run_cli(code="NOT_FOUND")
        self.assert_documents(dict(list(self.before.items())[:2]))

    def test_directory_links_and_hard_links_are_not_documents(self):
        original = self.root / "章节"
        old = self.root / "moved"
        original.rename(old)
        redirect(self.outside, original)
        try:
            self.run_cli(code="INVALID_PATH")
        finally:
            original.rmdir() if os.name == "nt" else original.unlink()
        old.rename(original)
        hard = self.base / "alias.ks"
        os.link(self.root / "01.ks", hard)
        self.run_cli(code="INVALID_PATH")
        self.assertEqual(hard.read_bytes(), self.before["01.ks"])
        self.assert_documents(self.before)

    def test_abort_before_and_after_second_exchange_then_recover_in_a_new_process(self):
        for edge in ("before", "after"):
            with self.subTest(edge=edge):
                self.run_cli(fault=edge)
                self.assertTrue((self.marker / "journal.json").is_file())
                self.assertEqual((self.marker / "02.old").read_bytes(), self.before["02.ks"])
                self.assertEqual((self.marker / "02.new").read_bytes(), self.after["02.ks"])
                changed = 1 if edge == "before" else 2
                for i, path in enumerate(self.before):
                    actual = self.after[path] if i < changed else self.before[path]
                    self.assertEqual((self.root / path).read_bytes(), actual)
                failed = snapshot(self.root)
                self.run_cli(code="TEXT_RECOVERY_REQUIRED")
                self.assertEqual(snapshot(self.root), failed)
                reply = self.run_cli("recover")
                self.assertEqual(reply["status"], "rolled_back")
                self.assert_documents(self.before)

    def test_complete_old_complete_new_and_recovery_interruption(self):
        self.run_cli(fault="before", at=1)
        self.assertEqual(self.run_cli("recover")["status"], "rolled_back")
        self.assert_documents(self.before)
        self.run_cli(fault="after")
        self.run_cli("recover", fault="after", at=1)
        self.assertEqual(self.run_cli("recover")["status"], "rolled_back")
        self.assert_documents(self.before)
        self.run_cli(fault="after", at=3)
        self.assertEqual(self.run_cli("recover")["status"], "committed")
        self.assert_documents(self.after)

    def test_external_content_stops_before_any_rollback(self):
        self.run_cli(fault="after")
        path = self.root / "章节/第三章.lua"
        path.write_bytes(b"third party")
        before = snapshot(self.root)
        reply = self.run_cli("recover", code="TEXT_RECOVERY_REQUIRED")
        self.assertIn("第三章.lua", reply["message"])
        self.assertIn("01.old", reply["message"])
        self.assertEqual(snapshot(self.root), before)
        path.write_bytes(self.before["章节/第三章.lua"])
        self.assertEqual(self.run_cli("recover")["status"], "rolled_back")
        self.assert_documents(self.before)

    def test_corrupt_backup_wrong_profile_and_modified_manifest_never_authorize_changes(self):
        self.run_cli(fault="before")
        before = snapshot(self.root)
        self.run_cli("recover", key="cd" * 32, code="TEXT_RECOVERY_REQUIRED")
        self.assertEqual(snapshot(self.root), before)
        original = (self.marker / "01.old").read_bytes()
        (self.marker / "01.old").write_bytes(b"bad backup")
        broken = snapshot(self.root)
        self.run_cli("recover", code="TEXT_RECOVERY_REQUIRED")
        self.assertEqual(snapshot(self.root), broken)
        (self.marker / "01.old").write_bytes(original)
        manifest = self.marker / "journal.json"
        manifest.write_bytes(manifest.read_bytes().replace(b"01.ks", b"xx.ks"))
        broken = snapshot(self.root)
        self.run_cli("recover", code="TEXT_RECOVERY_REQUIRED")
        self.assertEqual(snapshot(self.root), broken)

    def test_disk_full_during_prepare_or_failure_on_second_file_preserves_all_old_bytes(self):
        self.run_cli(fault="full", code="NO_SPACE")
        self.assert_documents(self.before)
        self.run_cli(fault="write", code="WRITE_FAILED")
        self.assert_documents(self.before)

    def test_failed_cleanup_retains_journal_until_a_verified_reopen(self):
        self.run_cli(fault="cleanup", code="TEXT_RECOVERY_REQUIRED")
        self.assertTrue((self.marker / "journal.json").exists())
        self.assert_documents(self.after, clean=False)
        self.assertEqual(self.run_cli("recover")["status"], "committed")
        self.assert_documents(self.after)

    def test_failed_progress_removal_still_has_a_verifiable_recovery_manifest(self):
        self.run_cli(fault="locked_log", code="TEXT_RECOVERY_REQUIRED")
        self.assertTrue((self.marker / "journal.json").is_file())
        self.assert_documents(self.after, clean=False)
        self.assertEqual(self.run_cli("recover")["status"], "committed")
        self.assert_documents(self.after)

    def test_unsupported_exchange_never_falls_back_to_clobbering_a_destination(self):
        self.run_cli(fault="unsupported", at=1, code="UNSUPPORTED_FILESYSTEM")
        self.assert_documents(self.before)

    def test_recover_interrupted_preparation_only_removes_known_entries(self):
        self.run_cli(fault="prepare")
        self.assert_documents(self.before, clean=False)
        other = self.marker / "do-not-delete.ks"
        other.write_bytes(b"foreign file")
        before = snapshot(self.root)
        self.run_cli("recover", code="TEXT_RECOVERY_REQUIRED")
        self.assertEqual(snapshot(self.root), before)
        other.unlink()
        self.assertEqual(self.run_cli("recover")["status"], "rolled_back")
        self.assert_documents(self.before)

    def test_unknown_or_redirected_journal_does_not_touch_either_tree(self):
        redirect(self.outside, self.marker)
        external = snapshot(self.outside)
        try:
            self.run_cli("recover", code="TEXT_RECOVERY_REQUIRED")
            self.run_cli(code="TEXT_RECOVERY_REQUIRED")
            self.assertEqual(snapshot(self.outside), external)
        finally:
            self.marker.rmdir() if os.name == "nt" else self.marker.unlink()
        self.marker.mkdir()
        (self.marker / "progress.log").write_bytes(b"manual")
        (self.marker / "journal.json").write_bytes(b"not a signed journal")
        before = snapshot(self.root)
        self.run_cli("recover", code="TEXT_RECOVERY_REQUIRED")
        self.assertEqual(snapshot(self.root), before)

    def test_recovery_cannot_interfere_with_a_live_commit(self):
        self.assertEqual(self.run_cli(fault="two")["status"], "committed")
        self.assert_documents(self.after)

    def test_parent_swap_at_commit_never_writes_through_a_redirect(self):
        expected = "WRITE_FAILED" if os.name == "nt" else "TEXT_RECOVERY_REQUIRED"
        self.run_cli(fault="parent", at=1, code=expected)
        if os.name == "nt":
            self.assert_documents(self.before)
        else:
            self.assertTrue(self.marker.exists())
            self.assertEqual((self.root / "moved/第三章.lua").read_bytes(), self.before["章节/第三章.lua"])

    def test_external_write_in_last_swap_window_is_preserved_for_resolution(self):
        self.run_cli(fault="late", code="TEXT_RECOVERY_REQUIRED")
        self.assertEqual((self.root / "02.ks").read_bytes(), b"written by another editor")
        self.assertTrue(self.marker.exists())

    def test_final_validation_does_not_accept_a_foreign_first_file(self):
        self.run_cli(fault="final", at=3, code="TEXT_RECOVERY_REQUIRED")
        self.assertEqual((self.root / "01.ks").read_bytes(), b"third version")
        self.assertTrue(self.marker.exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)
