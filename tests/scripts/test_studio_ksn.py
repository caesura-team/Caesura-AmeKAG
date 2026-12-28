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


def identity(folder):
    info = folder.stat()
    dev = info.st_dev & 0xffffffff if os.name == "nt" else info.st_dev
    ino = info.st_ino & 0xffffffffffffffff if os.name == "nt" else info.st_ino
    return hashlib.sha256(f"{dev}:{ino}".encode()).hexdigest()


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

    def invoke(self, source=None, *, error=None, folder=None, parent=None, destination=None, fresh=False):
        source = source or self.old
        saved = tree(self.old)
        target = destination or self.target
        proc = subprocess.run([
            sys.executable, "-I", "-B", "-X", "utf8", str(ROOT / "scripts/caesura.py"),
            "import-ks", str(source), "--out", str(target), "--expected-parent", parent or identity(target.parent),
            "--expected-source", folder or identity(source.parent if source.is_file() else source), *(["--fresh"] if fresh else [])],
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
        self.invoke(error="PROJECT_EXISTS")
        self.assertEqual(before, tree(self.target))

    def test_unsafe_and_interrupted_sources(self):
        self.invoke(parent="0"*64, error="LOCATION_CHANGED")
        self.invoke(folder="0"*64, error="LOCATION_CHANGED")
        self.invoke(destination=self.old / "nested", error="KSN_INVALID")
        (self.old / ".caesura-studio-transaction").write_text("pending", encoding="utf8")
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
        self.invoke(error="KSN_INVALID")
        self.assertFalse(self.target.exists())


if __name__ == "__main__":
    unittest.main()
