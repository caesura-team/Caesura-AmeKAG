"""Run the real extractor against caller-controlled output paths and valid CARCs."""

import hashlib
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest


class CarcExtractCli(unittest.TestCase):
    payload = b"archived bytes"
    sentinel = b"keep the original"
    member = "audio/voice.bin"

    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="caesura_carc_extract_")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.output = self.root / "output"
        self.output.mkdir()
        self.outside = self.root / "outside"
        self.outside.mkdir()
        self.original = self.outside / "voice.bin"
        self.original.write_bytes(self.sentinel)

    def command(self, executable, *args):
        return subprocess.run(
            [str(executable), *map(str, args)], cwd=self.root,
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            timeout=15,
        )

    def create_archive(self, *names):
        encoding = "mbcs" if os.name == "nt" else sys.getfilesystemencoding()
        (self.root / "members.txt").write_bytes("\n".join(names).encode(encoding) + b"\n")
        result = self.command(fixture)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def extract(self, *args, accepted=True):
        result = self.command(packer, "extract", "crafted.carc", self.output, *args)
        details = result.stdout + result.stderr
        if accepted:
            self.assertEqual(result.returncode, 0, details)
        else:
            self.assertEqual(self.original.read_bytes(), self.sentinel, details)
            self.assertGreater(result.returncode, 0, details)
            self.assertIn("Error:", result.stderr)
        return result

    def test_nested_and_hash_extraction_keep_regular_overwrite(self):
        self.create_archive(self.member)
        self.extract("--path", self.member)
        target = self.output / self.member
        self.assertEqual(target.read_bytes(), self.payload)
        target.write_bytes(self.sentinel)
        self.extract("--path", self.member)
        self.assertEqual(target.read_bytes(), self.payload)
        self.extract()
        name = hashlib.sha256(self.member.encode("ascii")).hexdigest()
        self.assertEqual((self.output / name).read_bytes(), self.payload)

    def test_overwrite_preserves_existing_access_permissions(self):
        self.create_archive(self.member)
        target = self.output / self.member
        target.parent.mkdir()
        target.write_bytes(self.sentinel)

        if os.name == "nt":
            result = self.command("icacls.exe", target, "/inheritance:d")
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

            def access():
                saved = self.root / "permissions.acl"
                result = self.command("icacls.exe", target, "/save", saved)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                return saved.read_bytes()
        else:
            target.chmod(0o600)

            def access():
                return stat.S_IMODE(target.stat().st_mode)

        original_access = access()
        self.extract("--path", self.member)
        self.assertEqual(target.read_bytes(), self.payload)
        self.assertEqual(access(), original_access)

    def test_parent_and_absolute_archive_members_cannot_overwrite_outside(self):
        names = ["../outside/voice.bin", str(self.original), "audio/../voice.bin"]
        if os.name == "nt":
            names += ["C:voice.bin", "audio/.. /voice.bin", "audio/voice.bin:stream"]
        for name in names:
            with self.subTest(name=name):
                archive = self.root / "crafted.carc"
                archive.unlink(missing_ok=True)
                self.create_archive(name)
                result = self.extract("--path", name, accepted=False)
                self.assertIn("invalid archive member path", result.stderr)
                self.assertEqual(list(self.output.iterdir()), [])

    def link_directory(self, link):
        if os.name == "nt":
            import _winapi
            _winapi.CreateJunction(str(self.outside), str(link))
        else:
            link.symlink_to(self.outside, target_is_directory=True)

    def test_directory_link_cannot_redirect_named_member(self):
        self.create_archive(self.member)
        self.link_directory(self.output / "audio")
        self.extract("--path", self.member, accepted=False)

    def test_output_root_link_cannot_redirect_hash_extraction(self):
        self.create_archive(self.member)
        self.output.rmdir()
        self.link_directory(self.output)
        self.extract(accepted=False)
        self.assertEqual(list(self.outside.iterdir()), [self.original])

    def test_existing_hash_hardlink_cannot_overwrite_outside(self):
        self.create_archive(self.member)
        name = hashlib.sha256(self.member.encode("ascii")).hexdigest()
        os.link(self.original, self.output / name)
        self.extract(accepted=False)

    @unittest.skipIf(os.name != "nt" and os.geteuid() == 0, "requires ordinary file permissions")
    def test_read_only_destination_keeps_original_and_cleans_staging(self):
        self.create_archive(self.member)
        target = self.output / self.member
        target.parent.mkdir()
        target.write_bytes(self.sentinel)
        target.chmod(stat.S_IREAD if os.name == "nt" else 0o400)
        try:
            self.extract("--path", self.member, accepted=False)
            self.assertEqual(target.read_bytes(), self.sentinel)
            self.assertEqual(list(target.parent.iterdir()), [target])
        finally:
            target.chmod(stat.S_IREAD | stat.S_IWRITE)

    def test_empty_or_missing_path_cannot_select_full_extraction(self):
        self.create_archive(self.member)
        for arguments in (("--path", ""), ("--path",)):
            with self.subTest(arguments=arguments):
                self.extract(*arguments, accepted=False)
                self.assertEqual(list(self.output.iterdir()), [])

    def import_carc(self, archive, member):
        tool = self.root / ("bin/Debug/carc_pack.exe" if os.name == "nt" else "bin/carc_pack")
        tool.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(packer, tool)
        importer = Path(__file__).resolve().parents[2] / "scripts/kag3_import.lua"
        return self.command(lua, importer, "--carc", archive, "--path", member, "-o", self.output)

    def test_failed_import_leaves_stale_scene_untouched(self):
        self.create_archive("different.ks")
        stale = self.root / "kag3_import_carc_tmp" / "legacy.ks"
        stale.parent.mkdir()
        stale.write_bytes(b"[waitse]\n")
        result = self.import_carc("crafted.carc", "legacy.ks")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertEqual(stale.read_bytes(), b"[waitse]\n")
        self.assertEqual(list(self.output.iterdir()), [])

    def test_import_uses_archive_bytes_and_preserves_literal_paths(self):
        member = "audio/legacy scene.ks"
        source = self.root / "source"
        (source / member).parent.mkdir(parents=True)
        (source / member).write_bytes(b"[waitse]\r\n")
        archive = self.root / "scene %TEMP% !.carc"
        result = self.command(packer, "pack", source, archive)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        digest = hashlib.sha256(archive.read_bytes()).digest()
        result = self.import_carc(archive, member)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        chapter = self.output / "legacy scene.Ksn"
        self.assertEqual([p.name for p in self.output.iterdir()], [chapter.name])
        self.assertEqual(chapter.read_text(), "[waitsound]\n")
        chapter.write_bytes(self.sentinel)
        result = self.import_carc(archive, member)
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertEqual(chapter.read_bytes(), self.sentinel)
        self.assertEqual(hashlib.sha256(archive.read_bytes()).digest(), digest)
        self.assertFalse((self.root / "kag3_import_carc_tmp").exists())

    def import_scenes(self, *args):
        importer = Path(__file__).resolve().parents[2] / "scripts/kag3_import.lua"
        return self.command(lua, importer, "-o", self.output, *args)

    def test_ks_import_retains_source_bytes_and_only_rewrites_scene_operands(self):
        original = ('\ufeff; [jump ignored.ks]\r\n*start\n[ch text="next.ks"]\n'
                    '[call storage="next.ks" target=*door]\r\n'
                    '[sel text="继续" target="assets/script/next.ks::*door"]\n')
        first = self.root / "first.ks"
        first.write_bytes(original.encode())
        other = self.root / "next.KS"
        other.write_bytes(b"*door\n[waitse]\r\n[return]\n")
        result = self.import_scenes(first, other)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(first.read_bytes(), original.encode())
        self.assertEqual(other.read_bytes(), b"*door\n[waitse]\r\n[return]\n")
        self.assertEqual(sorted(p.name for p in self.output.iterdir()), ["first.Ksn", "next.Ksn"])
        expected = original.replace('storage="next.ks" target=*door', 'storage="next.Ksn" target=next.Ksn::*door')
        expected = expected.replace("assets/script/next.ks", "assets/script/next.Ksn")
        self.assertEqual((self.output / "first.Ksn").read_bytes(), expected.encode())
        self.assertEqual((self.output / "next.Ksn").read_bytes(), b"*door\n[waitsound]\r\n[return]\n")

    def test_batch_import_preflights_collisions_and_parse_errors_before_writing(self):
        first = self.root / "first.ks"
        first.write_bytes(b"*start\n[end]\n")
        duplicate = self.outside / first.name
        duplicate.write_bytes(b"*other\n[end]\n")
        malformed = self.root / "malformed.ks"
        malformed.write_bytes(b"[jump next.ks]\n[")
        unsupported = self.root / "unsupported.ks"
        unsupported.write_bytes(b"[chara_show]\n")
        for tail, expected in [([duplicate], 1), ([malformed], 1), (["--strict", unsupported], 2)]:
            with self.subTest(tail=tail):
                result = self.import_scenes(first, *tail)
                self.assertEqual(result.returncode, expected, result.stdout + result.stderr)
                self.assertEqual(list(self.output.iterdir()), [])
        self.assertEqual(first.read_bytes(), b"*start\n[end]\n")
        self.assertEqual(duplicate.read_bytes(), b"*other\n[end]\n")

    def test_check_imported_project_resolves_nested_chapters_and_external_labels(self):
        story = self.root / "story.ks"
        story.write_text('[call target="day/letter.ks::*ask"]\n'
                         '[sel text="Go" target="assets/script/day/letter.ks::*door"]\n[end]\n')
        imported = self.import_scenes(story)
        self.assertEqual(imported.returncode, 0, imported.stdout + imported.stderr)
        chapter = self.output / "assets/script/day/letter.Ksn"
        chapter.parent.mkdir(parents=True)
        chapter.write_text('*ask\n[return]\n*door\n[end]\n')
        entry = self.output / "story.Ksn"
        checker = Path(__file__).resolve().parents[2] / "scripts/ks_check.lua"
        for paths in [(entry, chapter), (chapter, entry), (entry,)]:
            with self.subTest(paths=paths):
                result = self.command(lua, checker, *paths)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertNotIn("not found in scene directory", result.stdout)
                self.assertNotIn("never referenced", result.stdout)
        entry.write_text('[jump target="night/letter.Ksn::*ask"]\n')
        result = self.command(lua, checker, entry, chapter)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("night/letter.Ksn", result.stdout)
        self.assertIn("never referenced", result.stdout)
        # Runtime navigation uses assets/script, even for a caller in a
        # subdirectory with a same-named sibling.
        chapter.write_text('*ask\n[call target="sibling.Ksn"]\n[return]\n')
        sibling = chapter.with_name("sibling.Ksn")
        sibling.write_text('*sibling\n[return]\n')
        result = self.command(lua, checker, chapter, sibling)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("target scene 'sibling.Ksn' not found", result.stdout)
        actual = self.output / "assets/script/sibling.Ksn"
        actual.write_text('*right\n[return]\n')
        result = self.command(lua, checker, chapter)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertNotIn("target scene 'sibling.Ksn' not found", result.stdout)

    def test_import_never_writes_through_existing_stage_or_target(self):
        scene = self.root / "scene.ks"
        scene.write_bytes(b"[waitse]\n")
        for name in ["scene.Ksn.importing", "scene.Ksn"]:
            with self.subTest(name=name):
                target = self.output / name
                os.link(self.original, target)
                result = self.import_scenes(scene)
                self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                self.assertEqual(self.original.read_bytes(), self.sentinel)
                self.assertEqual(list(self.output.iterdir()), [target])
                target.unlink()


if __name__ == "__main__":
    packer, fixture, lua = (Path(value).resolve(strict=True) for value in sys.argv[1:4])
    unittest.main(argv=[sys.argv[0]], verbosity=2)
