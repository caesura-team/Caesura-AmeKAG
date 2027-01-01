"""Legacy KAG import must never write into the selected source."""
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


def native_key(folder):
    info = folder.stat()
    dev = info.st_dev & 0xffffffff if os.name == "nt" else info.st_dev
    ino = info.st_ino & 0xffffffffffffffff if os.name == "nt" else info.st_ino
    return f"{dev}:{ino}"


def identity(folder):
    return hashlib.sha256(native_key(folder).encode()).hexdigest()


def tree(root):
    return {f.relative_to(root).as_posix(): f.read_bytes() if f.is_file() else None
            for f in root.rglob("*")}


class LegacyImport(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.old = self.root / "去年的夏天"
        self.target = self.root / "去年的夏天-Ksn"
        self.old.mkdir()
        self.script = self.old / "story.ks"
        self.script.write_bytes(b"*start\n[end]\n")

    def invoke(self, source=None, *, error=None, folder=None, parent=None, destination=None, fresh=False, plan=None):
        source = source or self.old
        saved = tree(self.old)
        target = destination or self.target
        proc = subprocess.run([
            sys.executable, "-I", "-B", "-X", "utf8", str(ROOT / "scripts/caesura.py"),
            "import-ks", str(source), "--out", str(target), "--expected-parent", parent or identity(target.parent),
            "--expected-source", folder or identity(source.parent if source.is_file() else source),
            *(["--fresh"] if fresh else []), *(["--expect-plan", plan] if plan is not None else [])],
            input=b"", capture_output=True, timeout=20, cwd=self.root)
        self.assertEqual(saved, tree(self.old))
        self.assertEqual(proc.returncode, 1 if error else 0, (proc.stderr, proc.stdout))
        self.assertFalse(any(p.name.startswith(".caesura-studio-create-") for p in self.root.iterdir()))
        report = json.loads(proc.stdout)
        if error:
            self.assertEqual(report["code"], error)
            self.assertIs(report["ok"], False)
        else:
            self.assertEqual(report, {"ok": True, "folderId": identity(target)})

    def read_only_import(self, *options, source=None, guard=True):
        before = tree(self.root)
        cmd = [sys.executable, "-I", "-B", "-X", "utf8"]
        if guard:
            # Reject attempts to write, including stages that would later
            # disappear. The actual CLI and all its project code still run.
            cmd.extend(["-c", """
import os, runpy, sys
from pathlib import Path
copy = Path(sys.argv.pop(1))
def prevent_writes(event, args):
    if event in {'open', 'os.listdir', 'os.scandir'} and isinstance(args[0], (str, bytes)):
        path = Path(os.fsdecode(args[0])).absolute()
        if path.is_relative_to(copy) and path != copy / '.caesura-ksn-import.json':
            raise AssertionError('Unexpected read of the edited copy: ' + str(path))
    if event == 'open' and args[2] & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND):
        raise AssertionError('Unexpected file write')
    if event in {'os.mkdir', 'os.rename', 'os.remove', 'os.rmdir', 'os.chmod', 'os.utime',
                 'os.symlink', 'os.link', 'os.truncate', 'subprocess.Popen'}:
        raise AssertionError('Unexpected operation: ' + event)
sys.addaudithook(prevent_writes)
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name='__main__')
""", str(self.target)])
        cmd.extend([str(ROOT / "scripts/caesura.py"), "import-ks", str(source or self.old), *options])
        proc = subprocess.run(cmd, cwd=self.root, input=b"", capture_output=True, timeout=20)
        self.assertEqual(tree(self.root), before)
        self.assertFalse(proc.stderr, proc.stderr)
        return proc

    def preview(self, *options, source=None, action="create", error=None, guard=False):
        proc = self.read_only_import("--dry-run", *options, source=source, guard=guard)
        self.assertEqual(proc.returncode, 1 if error else 0, (proc.stderr, proc.stdout))
        result = json.loads(proc.stdout)
        self.assertIs(result["dryRun"], True)
        self.assertIs(result["writeAccessChecked"], False)
        self.assertIs(result["ok"], not error)
        self.assertEqual(result["action"], "blocked" if error else action)
        if error:
            self.assertEqual(result["code"], error)
            self.assertTrue(result["message"])
        if error or action == "reuse":
            self.assertEqual(result["scenes"], [])
            self.assertEqual(result["rewrites"], [])
        return result

    def reviewed(self, *options, source=None, action="create"):
        result = self.preview("--with-plan-id", *options, source=source, action=action, guard=True)
        self.assertRegex(result["planId"], r"\A[0-9a-f]{64}\Z")
        return result["planId"]

    def rejected(self, *options, source=None, code="KSN_PLAN_CHANGED"):
        result = self.read_only_import(*options, source=source)
        self.assertEqual(result.returncode, 1, result.stdout)
        report = json.loads(result.stdout)
        self.assertIs(report["ok"], False)
        self.assertEqual(report["code"], code)
        self.assertTrue(report["message"])
        self.assertNotIn("planId", report)

    def test_checked_import_optional_plan_and_reviewed_rendering(self):
        self.script.write_bytes(b'[call target="other.ks::*door"]\n')
        (self.old / "other.ks").write_bytes(b"*door\n[return]\n")
        (self.old / "entry.lua").write_bytes(b'local scene = "story.ks"\n')
        options = ["--out", self.target.name, "--fresh"]
        plain = self.preview(*options)
        self.assertNotIn("planId", plain)
        plan = self.reviewed(*options, source=self.old.name)
        self.assertEqual(self.preview("--with-plan-id", "--fresh"), {**plain, "planId": plan})
        self.rejected("--expect-plan", plan)
        self.invoke(plan=plan, fresh=True)
        self.assertEqual((self.target / "story.Ksn").read_bytes(), b'[call target="other.Ksn::*door"]\n')
        self.assertEqual((self.target / "entry.lua").read_bytes(), b'local scene = "story.Ksn"\n')
        self.assertNotIn("planId", json.loads((self.target / ".caesura-ksn-import.json").read_bytes()))

    def test_checked_import_binds_contents_even_if_size_and_mtime_are_unchanged(self):
        media = self.old / "sound.bin"
        media.write_bytes(b"\x00\xff")
        other = self.old / "other.ks"
        other.write_bytes(b"*door\n")
        manifest = self.old / "caesura.project.json"
        manifest.write_bytes(b'{"entry":"story.ks"}')
        plan = self.reviewed()
        for path, replacement in [(self.script, b"*other\n[end]\n"), (media, b"\xff\x00"),
                                  (manifest, b'{"entry":"other.ks"}')]:
            with self.subTest(name=path.name):
                before = path.read_bytes()
                info = path.stat()
                path.write_bytes(replacement)
                os.utime(path, ns=(info.st_atime_ns, info.st_mtime_ns))
                self.assertEqual(path.stat().st_size, info.st_size)
                self.assertEqual(path.stat().st_mtime_ns, info.st_mtime_ns)
                self.rejected("--expect-plan", plan)
                self.assertNotEqual(self.reviewed(), plan)
                path.write_bytes(before)
        self.assertEqual(self.reviewed(), plan)
        self.invoke(plan=plan)

    def test_checked_import_binds_paths_and_directory_identities(self):
        output = self.root / "published"
        output.mkdir()
        target = output / "copy"
        opts = ["--out", str(target)]
        plan = self.reviewed(*opts)
        self.rejected("--out", str(output / "other"), "--expect-plan", plan)
        self.rejected("--out", str(self.root / "copy"), "--expect-plan", plan)
        original = self.old.rename(self.root / "moved")
        self.rejected(*opts, "--expect-plan", plan, source=original)
        self.old.mkdir()
        self.script.write_bytes((original / self.script.name).read_bytes())
        self.rejected(*opts, "--expect-plan", plan)
        current = self.reviewed(*opts)
        output.rename(self.root / "retired")
        output.mkdir()
        self.rejected(*opts, "--expect-plan", current)
        self.invoke(destination=target, plan=self.reviewed(*opts))

    def test_checked_import_does_not_switch_actions_or_touch_edited_copies(self):
        create = self.reviewed()
        self.rejected("--expect-plan", create, "--fresh")
        self.invoke(plan=create)
        self.rejected("--expect-plan", create)
        story = self.target / "story.Ksn"
        story.write_bytes(b"draft 1")
        reuse = self.reviewed(action="reuse")
        result = self.read_only_import("--expect-plan", reuse)
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertEqual(Path(result.stdout.decode("utf8").strip()), self.target)
        story.write_bytes(b"draft 2")
        self.assertEqual(self.reviewed(action="reuse"), reuse)
        self.invoke(plan=reuse)
        self.assertEqual(story.read_bytes(), b"draft 2")
        marker = self.target / ".caesura-ksn-import.json"
        marker.write_bytes(marker.read_bytes() + b"\n")
        self.rejected("--expect-plan", reuse)
        next_plan = self.reviewed(action="reuse")
        self.assertNotEqual(reuse, next_plan)
        self.target.rename(self.root / "edited")
        self.rejected("--expect-plan", next_plan)
        self.assertFalse(self.target.exists())

    def test_checked_import_rejects_another_valid_copy_at_the_same_path(self):
        self.invoke()
        plan = self.reviewed(action="reuse")
        other = self.root / "other-copy"
        self.invoke(destination=other)
        self.target.rename(self.root / "first-copy")
        other.rename(self.target)
        self.rejected("--expect-plan", plan)
        self.invoke(plan=self.reviewed(action="reuse"))

    def test_checked_import_preserves_the_native_folder_handshake(self):
        keys = ["--native-folder-keys", "--expected-parent", native_key(self.root),
                "--expected-source", native_key(self.old)]
        plan = self.reviewed()
        self.assertEqual(self.reviewed(*keys), plan)
        self.rejected(*keys[:-1], "0:0", "--expect-plan", plan, code="LOCATION_CHANGED")
        result = subprocess.run([sys.executable, "-I", "-B", "-X", "utf8", str(ROOT / "scripts/caesura.py"),
                                 "import-ks", self.old, *keys, "--expect-plan", plan],
                                cwd=self.root, capture_output=True, timeout=20)
        self.assertEqual(result.returncode, 0, (result.stderr, result.stdout))
        self.assertEqual(json.loads(result.stdout), {"ok": True, "folderId": native_key(self.target)})

    def test_checked_import_invalid_ids_flags_and_conflicts_have_no_writes(self):
        for value in ("", "0" * 63, "a" * 65, "G" * 64, "A" * 64, "a" * 64 + "\n"):
            with self.subTest(value=value):
                self.rejected("--expect-plan", value, code="KSN_PLAN_INVALID")
        self.rejected("--expect-plan", "0" * 64)
        self.rejected("--with-plan-id", code="KSN_PLAN_INVALID")
        self.rejected("--dry-run", "--expect-plan", "0" * 64, code="KSN_PLAN_INVALID")
        plan = self.reviewed()
        self.rejected("--expect-plan", "0" * 64, "--expect-plan", plan, code="KSN_PLAN_INVALID")
        (self.old / "story.Ksn").write_bytes(b"other draft")
        conflict = self.preview("--with-plan-id", error="KSN_CONFLICT", guard=True)
        self.assertNotIn("planId", conflict)
        self.rejected("--expect-plan", plan, code="KSN_CONFLICT")

    def test_checked_import_single_script_ignores_unselected_siblings(self):
        plan = self.reviewed("--out", str(self.target), source=self.script)
        (self.old / "unrelated.bin").write_bytes(b"\xff")
        self.assertEqual(self.reviewed("--out", str(self.target), source=self.script), plan)
        self.invoke(self.script, plan=plan)
        self.assertEqual((self.target / "story.Ksn").read_bytes(), self.script.read_bytes())
        self.assertFalse((self.target / "unrelated.bin").exists())

    def test_checked_import_binds_generated_manifest_name(self):
        source = self.old.rename(self.root / "original")
        opts = ["--out", str(self.target)]
        plan = self.reviewed(*opts, source=source)
        if os.name == "nt":
            alternate = self.root / "ORIGINAL"
            self.assertTrue(alternate.samefile(source))
            self.rejected(*opts, "--expect-plan", plan, source=alternate)
        moved = source.rename(self.root / "renamed")
        self.rejected(*opts, "--expect-plan", plan, source=moved)

    def test_dry_run_matches_writes_for_scenes_loaders_and_untouched_text(self):
        chapter = self.old / "assets/script/夏日.KS"
        chapter.parent.mkdir(parents=True)
        chapter.write_bytes(b"*door\r\n[return]\r\n")
        self.script.write_bytes(('\ufeff*home ; [call 夏日.KS]\r\n[ch text="私密原文 story.ks"]\n'
                                 '[call target="夏日.KS::*door"]\r\n[end]\n').encode())
        (self.old / "already.Ksn").write_bytes(b"*next\n[jump target=&f.name]\n")
        (self.old / "entry.lua").write_bytes(b'local path = dir .. "/story.ks"\r\n')
        (self.old / "notes.lua").write_bytes(b'local path = "story.ks" .. suffix\n')
        (self.old / "caesura.project.json").write_bytes(b'{"entry":"story.ks","title":"story.ks"}')
        (self.old / "assets/other.bin").write_bytes(b"\x00\xff")
        plan = self.preview()
        self.assertEqual(Path(plan["destination"]), self.target)
        self.assertEqual(plan["entry"], "story.Ksn")
        self.assertEqual(plan["scenes"], [
            {"source": "already.Ksn", "target": "already.Ksn"},
            {"source": "assets/script/夏日.KS", "target": "assets/script/夏日.Ksn"},
            {"source": "story.ks", "target": "story.Ksn"},
        ])
        self.assertEqual(plan["rewrites"], ["entry.lua", "story.Ksn"])
        self.assertNotIn("私密原文", json.dumps(plan, ensure_ascii=False))
        self.assertEqual(plan, self.preview("--fresh", guard=True))
        self.invoke()
        actual = tree(self.target)
        self.assertEqual({k for k in actual if k.endswith(".Ksn")}, {r["target"] for r in plan["scenes"]})
        expected = {r["target"]: (self.old / r["source"]).read_bytes() for r in plan["scenes"]}
        expected.update({p.name: p.read_bytes() for p in self.old.glob("*.lua")})
        self.assertEqual(sorted(k for k, raw in expected.items() if raw != actual[k]), plan["rewrites"])
        self.assertEqual(actual["story.Ksn"], self.script.read_bytes().replace(b".KS::", b".Ksn::"))
        self.assertEqual(json.loads(actual["caesura.project.json"])["entry"], plan["entry"])

    def test_dry_run_single_script_is_isolated_and_custom_destination_is_honoured(self):
        standalone = self.old / "夏天.KS"
        standalone.write_bytes('\ufeff; story.ks\r\n[jump target="story.ks::*missing"]\n'.encode())
        plan = self.preview(source=standalone)
        self.assertEqual(Path(plan["destination"]), self.old / "夏天-Ksn")
        self.assertEqual(plan["scenes"], [{"source": "夏天.KS", "target": "夏天.Ksn"}])
        self.assertEqual(plan["rewrites"], [])
        other = self.root / "供预览"
        plan = self.preview("--out", str(other), source=standalone, guard=True)
        self.assertEqual(Path(plan["destination"]), other)
        self.assertEqual(plan["entry"], "夏天.Ksn")
        self.invoke(standalone, destination=other)
        self.assertEqual((other / "夏天.Ksn").read_bytes(), standalone.read_bytes())
        self.assertFalse((other / "story.Ksn").exists())

    def test_dry_run_reuse_keeps_the_edited_copy_and_reports_conflicts(self):
        (self.old / "entry.lua").write_bytes(b'local path = "story.ks"\n')
        self.invoke()
        (self.target / "story.Ksn").write_bytes(b"edited\n")
        cached = self.preview(action="reuse", guard=True)
        self.assertEqual(Path(cached["destination"]), self.target)
        self.preview("--fresh", error="PROJECT_EXISTS", guard=True)
        self.invoke(error="PROJECT_EXISTS", fresh=True)
        self.script.write_bytes(b"*another\n")
        self.preview(error="PROJECT_CHANGED", guard=True)
        self.invoke(error="PROJECT_CHANGED")
        self.assertEqual((self.target / "story.Ksn").read_bytes(), b"edited\n")

    def test_dry_run_refuses_the_same_invalid_sources_and_paths_as_import(self):
        collision = self.old / "Story.Ksn"
        collision.write_bytes(b"do not replace")
        plan = self.preview(error="KSN_CONFLICT", guard=True)
        self.assertEqual(set(plan["conflicts"]), {"story.ks", "Story.Ksn"})
        self.invoke(error="KSN_CONFLICT")
        collision.unlink()
        for key in ("--expected-source", "--expected-parent"):
            self.preview(key, "0" * 64, error="LOCATION_CHANGED", guard=True)
        self.preview("--out", str(self.old / "nested"), error="KSN_INVALID", guard=True)
        self.preview("--out", str(self.root / "missing/child"), error="KSN_INVALID")
        owner = self.root / "not-a-directory"
        owner.write_bytes(b"keep")
        self.preview("--out", str(owner / "child"), error="KSN_INVALID")
        self.invoke(destination=owner / "child", error="KSN_INVALID")
        self.preview("--out", str(self.root / "AUX"), error="INVALID_PROJECT_NAME")
        (self.old / "caesura.project.json").write_bytes(b'{"entry":"absent.ks"}')
        self.preview(error="KSN_INVALID", guard=True)
        self.invoke(error="KSN_INVALID")
        (self.old / "caesura.project.json").write_bytes(b'{"entry":"story.ks"}')
        self.script.write_bytes(b"\xff\xfe")
        self.preview(error="KSN_INVALID", guard=True)
        self.invoke(error="KSN_INVALID")

    def test_nested_destinations_are_rejected_before_staging_even_through_aliases(self):
        subfolder = self.old / "assets"
        subfolder.mkdir()
        variants = [(self.old, subfolder / "copy")]
        if os.name == "nt":
            prefix = str(self.old)
            alias = Path("\\\\?\\UNC\\" + prefix[2:] if prefix.startswith("\\\\") else "\\\\?\\" + prefix)
            self.assertTrue(alias.samefile(self.old))
            variants.extend([(alias, self.old / "copy"), (self.old, alias / "assets/copy"),
                             (alias, self.old), (self.old, alias.parent)])
        for source, target in variants:
            with self.subTest(source=source, target=target, dry_run=True):
                self.preview("--out", str(target), source=source, error="KSN_INVALID", guard=True)
            with self.subTest(source=source, target=target, dry_run=False):
                result = self.read_only_import("--out", str(target), source=source)
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertEqual(json.loads(result.stdout)["code"], "KSN_INVALID")

    def test_parent_directory_spelling_uses_the_same_default_sibling(self):
        child = self.old / "assets"
        child.mkdir()
        source = child / ".."
        plan = self.preview(source=source, guard=True)
        self.assertEqual(plan, self.preview(guard=True))
        self.assertEqual(Path(plan["destination"]), self.target)
        saved = tree(self.old)
        result = subprocess.run([sys.executable, "-I", "-B", "-X", "utf8", str(ROOT / "scripts/caesura.py"),
                                 "import-ks", ".."], cwd=child, capture_output=True, timeout=20)
        self.assertEqual(result.returncode, 0, (result.stderr, result.stdout))
        self.assertEqual(Path(result.stdout.decode("utf8").strip()), self.target)
        self.assertEqual((self.target / plan["entry"]).read_bytes(), self.script.read_bytes())
        self.assertEqual(tree(self.old), saved)

    def test_removing_dry_run_prints_only_the_requested_relative_path(self):
        options = ["--out", "MyGame-review", "--fresh"]
        plan = self.preview(*options, source=self.old.name, guard=True)
        target = self.root / "MyGame-review"
        self.assertEqual(Path(plan["destination"]), target)
        saved = tree(self.old)
        result = subprocess.run([sys.executable, "-I", "-B", "-X", "utf8", str(ROOT / "scripts/caesura.py"),
                                 "import-ks", self.old.name, *options], cwd=self.root, capture_output=True, timeout=20)
        self.assertEqual(result.returncode, 0, (result.stderr, result.stdout))
        self.assertEqual(result.stdout.splitlines(), [b"MyGame-review"])
        self.assertEqual((target / plan["entry"]).read_bytes(), self.script.read_bytes())
        self.assertEqual(tree(self.old), saved)

    def test_dry_run_reports_an_undecodable_destination_as_valid_utf8_json(self):
        # A non-UTF-8 filename byte on POSIX arrives through surrogateescape.
        destination = self.root / "bad\udcff"
        result = self.preview("--out", str(destination), error="INVALID_PROJECT_NAME", guard=True)
        self.assertEqual(result["destination"], str(destination))

    def test_dry_run_checks_the_result_size_after_rewriting(self):
        prefix = b'[jump target="story.ks"]\r\n;'
        self.script.write_bytes(prefix.ljust(2 * 1024 * 1024, b"x"))
        self.preview(error="KSN_INVALID", guard=True)
        self.invoke(error="KSN_INVALID")
        self.assertFalse(self.target.exists())

    def test_dry_run_rejects_a_directory_occupying_the_manifest(self):
        manifest = self.old / "caesura.project.json"
        manifest.mkdir()
        (manifest / "author.txt").write_bytes(b"keep")
        self.preview(error="KSN_INVALID", guard=True)
        self.invoke(error="KSN_INVALID")

    def test_dry_run_rejects_a_case_alias_of_the_generated_manifest(self):
        alias = self.old / "Caesura.Project.json"
        alias.write_bytes(b'{"entry":"story.ks"}')
        self.preview(error="KSN_INVALID", guard=True)
        self.invoke(error="KSN_INVALID")

    def test_dry_run_agrees_at_the_destination_component_limit(self):
        limit = 255 if os.name == "nt" else os.pathconf(self.root, "PC_NAME_MAX")
        self.assertGreaterEqual(limit, 8)
        self.assertLessEqual(limit, 4096)
        # NTFS counts UTF-16 code units, including two for each emoji.
        trailer = "🌊🌊" if os.name == "nt" else ""
        width = 4 if trailer else 0
        too_long = self.old / ("x" * (limit - width - 3) + trailer + ".ks")
        too_long.write_bytes(b"[end]")
        self.preview(error="KSN_INVALID", guard=True)
        self.invoke(error="KSN_INVALID")
        too_long.unlink()
        legal = self.old / ("x" * (limit - width - 4) + trailer + ".ks")
        legal.write_bytes(b"[end]")
        self.assertIn({"source": legal.name, "target": legal.stem + ".Ksn"}, self.preview()["scenes"])
        self.invoke()
        self.assertEqual((self.target / (legal.stem + ".Ksn")).read_bytes(), legal.read_bytes())

    def test_dry_run_preserves_incomplete_references_and_requires_no_writes(self):
        self.script.write_bytes(b'*start\r\n[jump target=unknown.ks]\n[call target="story.ks')
        (self.old / "entry.lua").write_bytes(b'-- path = "story.ks"\nprint("story.ks")\n')
        original = self.script.stat().st_mode
        try:
            self.script.chmod(0o444)
            plan = self.preview(guard=True)
            self.assertEqual(plan["rewrites"], [])
        finally:
            self.script.chmod(original)
        self.invoke()
        self.assertEqual((self.target / "story.Ksn").read_bytes(), self.script.read_bytes())

    def test_convert_paths_not_dialogue_and_reopen_edited_copy(self):
        text = ('\ufeff*start\r\n; [jump target="ending.ks::*last"]\n'
                '[ch text="ending.ks 和 story.ks"] [call target="ending.ks::*last"]\r\n'
                '[sel target=assets/script/ending.ks::*last text="story.ks"]\n'
                '@jump storage="assets/script/ending.ks" target=*last\r\n')
        self.script.write_bytes(text.encode())
        other = self.old / "assets/script/ending.ks"
        other.parent.mkdir(parents=True)
        other.write_bytes(b'*last\n[jump target="story.ks::*start"]\n')
        meta = {"entry": "story.ks", "name": "不改名", "description": "story.ks", "future": [1, True]}
        (self.old / "caesura.project.json").write_text(json.dumps(meta), encoding="utf8")
        (self.old / "entry.lua").write_bytes(b'-- story.ks\nlocal path = "story.ks"\n')
        (self.old / "assets/art.bin").write_bytes(b"\x00\xffstory.ks")
        (self.old / ".git").mkdir()
        self.invoke()
        expected = text.replace('[call target="ending.ks', '[call target="ending.Ksn').replace("assets/script/ending.ks", "assets/script/ending.Ksn")
        self.assertEqual((self.target / "story.Ksn").read_bytes(), expected.encode())
        self.assertEqual((self.target / "entry.lua").read_bytes(), b'-- story.ks\nlocal path = "story.Ksn"\n')
        self.assertEqual((self.target / "assets/script/ending.Ksn").read_bytes(),
                         b'*last\n[jump target="story.Ksn::*start"]\n')
        self.assertEqual((self.target / "assets/art.bin").read_bytes(), b"\x00\xffstory.ks")
        self.assertEqual(json.loads((self.target / "caesura.project.json").read_bytes()), {**meta, "entry": "story.Ksn"})
        self.assertNotIn("story.ks", tree(self.target))
        self.assertNotIn(".git", tree(self.target))
        (self.target / "story.Ksn").write_text("edited", encoding="utf8")
        current = tree(self.target)
        self.invoke(error="PROJECT_EXISTS", fresh=True)
        self.invoke()
        self.assertEqual(current, tree(self.target))
        self.script.write_bytes(b"newer")
        self.invoke(error="PROJECT_CHANGED")
        self.assertEqual(current, tree(self.target))

    def test_migration_rewrites_command_operands_without_touching_author_text(self):
        folder = self.old / "assets/script"
        folder.mkdir(parents=True)
        (folder / "Chapter.ks").write_bytes(b"*last\n[return]\n")
        (folder / "Chapter 02.ks").write_text("*chapter", encoding="utf-8")
        converted = [
            ("Hello; [jump Chapter.ks]", "Hello; [jump Chapter.Ksn]"),
            ('[preload type=scene path="  assets/script/Chapter 02.ks ,story.ks"]',
             '[preload type=scene path="  assets/script/Chapter 02.Ksn ,story.Ksn"]'),
            ("[jump Chapter.ks]", "[jump Chapter.Ksn]"),
            ('[call "chapter.ks::*last"]', '[call "Chapter.Ksn::*last"]'),
            ("[goto label=Chapter.ks]", "[goto label=Chapter.Ksn]"),
            ("[link cond=checked Chapter.ks]", "[link cond=checked Chapter.Ksn]"),
            ("[button assets/script/Chapter.ks text=go]", "[button assets/script/Chapter.Ksn text=go]"),
            ('[jump\n target = \n "Chapter.ks::*last"\n]', '[jump\n target = \n "Chapter.Ksn::*last"\n]'),
            ("[call target=[==[Chapter.ks::*last]==]]", "[call target=[==[Chapter.Ksn::*last]==]]"),
            ('[preload type=scene path="assets/script/Chapter.ks, story.ks"]',
             '[preload type=scene path="assets/script/Chapter.Ksn, story.Ksn"]'),
        ]
        preserved = [
            "; [jump target=Chapter.ks]", "[p] ; [jump Chapter.ks]",
            "[ch text=[=[a [jump target=Chapter.ks] b]=]]",
            '[ch text="a\n[jump target=Chapter.ks]\nb"]',
            '"""a\n[jump target=Chapter.ks]\nb"""',
            "[iscript]\nlocal s=[[jump target=Chapter.ks]]\n[endscript]",
            '[set f.path="Chapter.ks"]', "[image storage=Chapter.ks]",
            "[jump target=other/Chapter.ks]", '[call target="https://example.invalid/Chapter.ks"]',
            "[jump target=../Chapter.ks]", "[jump target=&f.destination]",
        ]
        prefix = "\ufeff*start\r\n" + "\r\n".join(preserved) + "\r\n"
        self.script.write_bytes((prefix + "\n".join(x for x, _ in converted)).encode())
        (self.old / "entry.lua").write_bytes(b'print("story.ks")\n-- path = "story.ks"\nlocal story_path = dir .. "/story.ks"\n')
        self.invoke()
        self.assertEqual((self.target / "story.Ksn").read_bytes(),
                         (prefix + "\n".join(y for _, y in converted)).encode())
        self.assertEqual((self.target / "entry.lua").read_bytes(),
                         b'print("story.ks")\n-- path = "story.ks"\nlocal story_path = dir .. "/story.Ksn"\n')

    def test_lua_path_values_and_concatenated_dialogue_are_distinct(self):
        boot = (b'print("please edit " .. "story.ks")\nlocal story_path = [=[story.ks]=]\n'
                b'kag_runner.start([[story.ks]])\nfile_exists(script_dir .. "/story.ks")\n'
                b'--[=[kag_runner.start("story.ks")]=]\n')
        (self.old / "entry.lua").write_bytes(boot)
        self.invoke()
        self.assertEqual((self.target / "entry.lua").read_bytes(),
                         boot.replace(b"[=[story.ks]=]", b"[=[story.Ksn]=]")
                         .replace(b"[[story.ks]]", b"[[story.Ksn]]")
                         .replace(b'"/story.ks"', b'"/story.Ksn"'))

    def test_label_comments_and_quotes_are_classified_at_token_boundaries(self):
        chapter = self.old / "assets/script/Chapter.KS"
        chapter.parent.mkdir(parents=True)
        chapter.write_bytes(b"*door\n[return]\n")
        body = ('\ufeff*start ; [jump Chapter.KS] is a comment\r\n'
                '甲*another; [call Chapter.KS] is another comment\n'
                '[p] ; [link Chapter.KS] is also a comment\r'
                '*label """\n[jump Chapter.KS]\n"""\r\n'
                '分隔符 """ 是三个连续引号。[call chapter.ks::*door]\r\n'
                '对白里的三引号 """ 不会跨行。\n'
                '[jump target=chapter.ks::*door]\n')
        self.script.write_bytes(body.encode())
        self.invoke()
        expected = body.replace('chapter.ks::*door', 'Chapter.Ksn::*door')
        self.assertEqual((self.target / "story.Ksn").read_bytes(), expected.encode())

    def test_prose_triple_quotes_do_not_hide_a_later_transfer(self):
        chapter = self.old / "assets/script/Chapter.ks"
        chapter.parent.mkdir(parents=True)
        chapter.write_bytes(b"*door\n[return]\n")
        source = '*start\r\n用三个引号 """ 书写多行对话。\n[call Chapter.ks::*door]\n[end]\n'
        self.script.write_bytes(source.encode())
        self.invoke()
        self.assertEqual((self.target / "story.Ksn").read_bytes(),
                         source.replace('Chapter.ks', 'Chapter.Ksn').encode())

    def test_lua_comments_cannot_turn_dialogue_into_loader_paths(self):
        boot = (b'say( -- path =\r\n "story.ks")\n'
                b'local path = "story.ks" .. ".backup"\r\n'
                b'local scene = [=[story.ks]=] -- continued below\n .. suffix\n'
                b'local other = load_scene("story.ks" --[=[note]=] .. ".txt")\n'
                b'--[=[local path = "story.ks"]=]\n'
                b'local story_path = dir .. "/story.ks"\r\n'
                b'file_exists( -- check the entry\n "story.ks")\n'
                b'local entry = --[[selected]] "story.ks"\n')
        (self.old / "entry.lua").write_bytes(boot)
        self.invoke()
        expected = (boot.replace(b'"/story.ks"', b'"/story.Ksn"')
                    .replace(b'check the entry\n "story.ks"', b'check the entry\n "story.Ksn"')
                    .replace(b'--[[selected]] "story.ks"', b'--[[selected]] "story.Ksn"'))
        self.assertEqual((self.target / "entry.lua").read_bytes(), expected)

    def test_legacy_line_commands_start_after_bom_or_cr_and_stop_at_the_line_end(self):
        chapter = self.old / "assets/script/Chapter.ks"
        chapter.parent.mkdir(parents=True)
        chapter.write_bytes(b"*door\n[return]\n")
        source = ('\ufeff@call Chapter.ks::*door\r@jump target=Chapter.ks\r\n'
                  '保留对白 @jump target=Chapter.ks\n'
                  '@jump target=\r\n[call Chapter.ks]\n')
        self.script.write_bytes(source.encode())
        self.invoke()
        expected = (source.replace('@call Chapter.ks', '@call Chapter.Ksn')
                    .replace('\r@jump target=Chapter.ks', '\r@jump target=Chapter.Ksn')
                    .replace('[call Chapter.ks]', '[call Chapter.Ksn]'))
        self.assertEqual((self.target / "story.Ksn").read_bytes(), expected.encode())

    def test_line_text_does_not_consume_following_bracket_transfers(self):
        chapter = self.old / "assets/script/Chapter.ks"
        chapter.parent.mkdir(parents=True)
        chapter.write_bytes(b"*door\n[return]\n")
        source = ('@Alice 你好 [jump target=chapter.ks::*door]\r\n'
                  '@Bob 现在[call chapter.ks]\r\n'
                  '@ch text="[jump chapter.ks]"\r\n'
                  '@call chapter.ks [jump chapter.ks]\r\n')
        self.script.write_bytes(source.encode())
        self.invoke()
        expected = ('@Alice 你好 [jump target=Chapter.Ksn::*door]\r\n'
                    '@Bob 现在[call Chapter.Ksn]\r\n'
                    '@ch text="[jump chapter.ks]"\r\n'
                    '@call Chapter.Ksn [jump Chapter.Ksn]\r\n')
        self.assertEqual((self.target / "story.Ksn").read_bytes(), expected.encode())

    def test_lua_loader_uses_code_outside_comments_and_multiline_strings(self):
        dialogue = (b'say("dialogue\\z\r\n  path = \'story.ks\'")\r\n'
                    b'say("text\\\r\n  path = \'story.ks\'")\r\n'
                    b'say("open")\r\n'
                    b'not_a_loader("story.ks")\r\n'
                    b'local start, sep = "Hint", ":"\n'
                    b'print(start..sep.."story.ks")\n')
        loaders = (b'kag_runner.start( --' + b'X' * 200 + b'\n "story.ks")\n'
                   b'kag_runner.start "story.ks"\n'
                   b'kag_runner.start[[story.ks]]\n')
        (self.old / "entry.lua").write_bytes(dialogue + loaders)
        self.invoke()
        self.assertEqual((self.target / "entry.lua").read_bytes(), dialogue + loaders.replace(b'story.ks', b'story.Ksn'))

    def test_standalone_import_with_exact_case_and_no_siblings(self):
        source = self.old / "第 一幕.KS"
        source.write_bytes(b"\xef\xbb\xbf*start\r\n[end]\n")
        self.invoke(source)
        self.assertEqual((self.target / "第 一幕.Ksn").read_bytes(), source.read_bytes())
        self.assertEqual(json.loads((self.target / "caesura.project.json").read_bytes())["entry"], "第 一幕.Ksn")
        self.assertNotIn("story.Ksn", tree(self.target))
        self.invoke(self.script, error="PROJECT_EXISTS")

    def test_canonicalize_variants_and_keep_already_canonical_files(self):
        (self.old / "Next.KSN").write_bytes(b'[jump target="story.ks::*start"]')
        (self.old / "Other.Ksn").write_bytes(b"*x")
        self.invoke()
        self.assertIn("Next.Ksn", tree(self.target))
        self.assertEqual((self.target / "Next.Ksn").read_bytes(), b'[jump target="story.Ksn::*start"]')
        self.assertIn("Other.Ksn", tree(self.target))
        self.assertEqual(json.loads((self.target / "caesura.project.json").read_bytes())["entry"], "story.Ksn")

    def test_collision_or_invalid_input_never_publishes(self):
        collision = self.old / "Story.Ksn"
        collision.write_bytes(b"keep")
        self.invoke(error="KSN_CONFLICT")
        self.assertFalse(self.target.exists())
        collision.unlink()
        self.script.write_bytes(b"\xff\xfe")
        self.invoke(error="KSN_INVALID")
        self.assertFalse(self.target.exists())

    def test_existing_project_not_adopted(self):
        self.target.mkdir()
        (self.target / "story.Ksn").write_bytes(b"someone's draft")
        before = tree(self.target)
        self.preview(error="PROJECT_EXISTS", guard=True)
        self.invoke(error="PROJECT_EXISTS")
        self.assertEqual(before, tree(self.target))

    def test_unsafe_and_interrupted_sources(self):
        self.invoke(parent="0"*64, error="LOCATION_CHANGED")
        self.invoke(folder="0"*64, error="LOCATION_CHANGED")
        self.invoke(destination=self.old / "nested", error="KSN_INVALID")
        (self.old / ".caesura-studio-transaction").write_text("pending", encoding="utf8")
        self.preview(error="KSN_INVALID", guard=True)
        self.invoke(error="KSN_INVALID")
        self.assertFalse(self.target.exists())

    def test_folder_links_never_followed(self):
        other = self.root / "outside"
        other.mkdir()
        (other / "unrelated.ks").write_bytes(b"secret")
        link = self.old / "linked"
        if os.name == "nt":
            import _winapi
            _winapi.CreateJunction(str(other), str(link))
        else:
            link.symlink_to(other, target_is_directory=True)
        self.preview(error="KSN_INVALID", guard=True)
        self.invoke(error="KSN_INVALID")
        self.assertFalse(self.target.exists())


if __name__ == "__main__":
    unittest.main()
