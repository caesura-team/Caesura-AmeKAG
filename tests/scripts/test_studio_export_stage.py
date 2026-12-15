"""Exercise Studio output creation and transaction rollback in private directories."""
import errno
import hashlib
import zipfile
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
import caesura_build as build  # noqa: E402
import studio_export as export  # noqa: E402
from studio_preview_build import input_names  # noqa: E402


def exercise(root, fault):
    """Inject one mkdir boundary in a child, without editing ACLs or tempfile globals."""
    output = root / "output"
    attempts = []

    def audit(event, args):
        if event == "subprocess.Popen":
            raise AssertionError("The packager must not start after a failed reservation")
        if event != "os.mkdir":
            return
        path = Path(args[0])
        if path.parent != output or path in attempts:
            return
        if fault.startswith("backup") and not path.name.startswith(".second.previous-"):
            return
        attempts.append(path)
        print("attempt", path.name, file=sys.stderr)
        if len(attempts) > 8:
            raise AssertionError("Unbounded output directory retry")
        if fault == "collision" or fault == "exhausted":
            if fault == "exhausted" or len(attempts) == 1:
                path.mkdir()
                (path / "note").write_bytes(b"belongs to another job")
            return
        if fault == "read-only":
            raise OSError(errno.EROFS, "read-only output", str(path))
        raise PermissionError(errno.EACCES, "access denied", str(path))

    sys.addaudithook(audit)
    if fault in ("stage", "read-only"):
        # Only input hashing is reached. No external interpreter is executed.
        os.environ["CAESURA_LUA"] = os.environ["CAESURA_NODE"] = sys.executable
        sys.argv = ["studio_export.py", "--project", str(root / "project"), "--entry", "story.ks",
                    "--target", "web", "--output", str(output)]
        return export.main()

    items = [(root / name, output / name, build._output_state(output / name))
             for name in ("first", "second")]
    try:
        build._publish_outputs(items)
    except PermissionError:
        if fault != "backup":
            raise
    except FileExistsError:
        if fault != "exhausted":
            raise
    return 0


class StudioExportStageTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="studio-export-")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve(strict=True)
        self.output = self.root / "output"
        self.output.mkdir()
        (self.root / "project").mkdir()
        (self.root / "project/story.ks").write_bytes(b"[end]")
        for name in ("first", "second"):
            (self.root / name).write_bytes(b"new")
            (self.output / name).write_bytes(b"previous")

    def test_debug_input_set_matches_the_native_copy_including_utf16_order_and_new_media(self):
        root = self.root / "project"
        assets = root / "assets"
        assets.mkdir()
        for name in (".DS_Store", "signing.jks", "月.png", "\ue001.png", "🌙.png"):
            (assets / name).write_bytes(b"sample")
        ordered = ["assets/月.png", "assets/🌙.png", "assets/\ue001.png", "story.ks"]
        self.assertEqual(set(ordered), set(build._output_tree(root, player=True)["files"]))
        before = input_names(root)
        encoded = json.dumps(ordered, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.assertEqual(before, hashlib.sha256(encoded).hexdigest())
        (assets / "月.png").rename(assets / "灯.png")
        self.assertNotEqual(input_names(root), before)
        os.link(assets / "灯.png", assets / "影.png")
        with self.assertRaises(build.BuildError):
            input_names(root)

    def probe(self, fault, returncode=0):
        result = subprocess.run(
            [sys.executable, "-I", "-B", "-X", "utf8", str(Path(__file__).resolve()),
             "--probe", str(self.root), fault],
            cwd=self.root, capture_output=True, input="continue\n", text=True, encoding="utf-8", timeout=20)
        self.assertEqual(result.returncode, returncode, result.stdout + result.stderr)
        self.assertNotIn("Traceback", result.stderr, result.stderr)
        return result

    def assert_preserved(self):
        for name in ("first", "second"):
            self.assertEqual((self.root / name).read_bytes(), b"new")
            self.assertEqual((self.output / name).read_bytes(), b"previous")

    def test_unfinished_writes_are_not_hidden_by_generic_backup_exclusions(self):
        for pending in [".caesura-studio-transaction", "scripts/.caesura-studio-tx-hold",
                        "assets/.caesura-identity-fault.bak"]:
            with self.subTest(pending=pending):
                path = self.root / "project" / pending
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b"recover me")
                with self.assertRaisesRegex(build.BuildError, "transaction"):
                    build._output_tree(self.root / "project", ignore_junk=True)
                self.assertEqual(path.read_bytes(), b"recover me")
                path.unlink()

    def test_export_filters_inputs_before_hashing_or_freezing_and_rechecks_disguised_media(self):
        source = self.root / "source"
        source.mkdir()
        (source / "story.ks").write_bytes(b"[end]")
        (source / "assets").mkdir()
        (source / "assets/board.psd").write_bytes(b"8BPS")
        private = [source / "assets/owner.p8", source / "keys.jks", source / "config.local.json",
                   source / "assets/.env", source / "assets/owner.p8.bak"]
        for file in private:
            file.write_bytes(b"private test marker")
        for web in (True, False):
            tree = build._output_tree(source, player=True, web=web)
            assets = build._player_assets(source / "assets", web)
            self.assertEqual(set(tree["files"]), {"assets/board.psd", "story.ks"})
            self.assertEqual(set(assets["files"]), {"board.psd"})
            inputs = {"project": tree, "project_assets": assets, "delivery_web": web}
            frozen = export.freeze_project(source, self.root / str(web), inputs)
            self.assertEqual(set(build._output_tree(frozen)["files"]), set(tree["files"]))
            self.assertTrue(all(file.read_bytes() == b"private test marker" for file in private))
        (source / "assets/credits.txt").write_bytes(b"MZ Studios")
        self.assertIn("assets/credits.txt", build._output_tree(source, player=True)["files"])
        executable = b"MZ" + bytes(58) + (64).to_bytes(4, "little") + b"PE\0\0"
        for payload in (executable, b"\x7fELFbinary", b"\xfe\xed\xfe\xedkey", b"-----BEGIN PRIVATE KEY-----\nfixture"):
            disguised = source / "assets/ordinary.bin"
            disguised.write_bytes(payload)
            with self.assertRaisesRegex(build.BuildError, "Executable or signing data"):
                build._output_tree(source, player=True)
            self.assertEqual(disguised.read_bytes(), payload)

    def test_archive_seal_refuses_foreign_bytes_extra_files_and_duplicate_names(self):
        import warnings
        directory = self.root / "game"
        directory.mkdir()
        (directory / "BUILD-INFO.json").write_bytes(b'{"dev_mode": false}')
        build._seal_output(directory)
        archive = self.root / "game.zip"
        for fault in ("extra", "change", "duplicate", "good"):
            with self.subTest(fault=fault):
                with zipfile.ZipFile(archive, "w") as output:
                    for file in directory.iterdir():
                        output.writestr("game/" + file.name, b"not original" if fault == "change" else file.read_bytes())
                    if fault == "extra":
                        output.writestr("game/private.key", b"must not ship")
                    elif fault == "duplicate":
                        with warnings.catch_warnings():
                            warnings.simplefilter("ignore", UserWarning)
                            output.writestr("game/BUILD-INFO.json", b'{"dev_mode": false}')
                build._zip_receipt(archive).write_text(json.dumps({
                    "kind": "caesura-archive", "schema": 1, "file": archive.name,
                    "sha256": hashlib.sha256(archive.read_bytes()).hexdigest()}), encoding="utf-8")
                if fault == "good":
                    export.validate_candidate(directory, archive, "caesura-native-output")
                else:
                    with self.assertRaises(export.ExportError):
                        export.validate_candidate(directory, archive, "caesura-native-output")

    def test_denied_stage_is_reported_once_before_running_packager(self):
        for fault in ("stage", "read-only"):
            with self.subTest(fault=fault):
                result = self.probe(fault, 1)
                self.assertEqual(result.stderr.count("attempt "), 1)
                reply = json.loads(result.stdout.splitlines()[-1])
                self.assertEqual((reply["event"], reply["code"]), ("error", "OUTPUT_NOT_WRITABLE"))
                self.assert_preserved()
                self.assertEqual(sorted(p.name for p in self.output.iterdir()), ["first", "second"])

    def test_denied_second_backup_rolls_back_first_output(self):
        result = self.probe("backup")
        self.assertEqual(result.stderr.count("attempt "), 1)
        self.assert_preserved()
        self.assertEqual(sorted(p.name for p in self.output.iterdir()), ["first", "second"])

    def test_real_name_collision_retries_without_touching_foreign_data(self):
        result = self.probe("collision")
        self.assertEqual(result.stderr.count("attempt "), 3)
        for name in ("first", "second"):
            self.assertEqual((self.output / name).read_bytes(), b"new")
        foreign, = self.output.glob(".first.previous-*")
        self.assertEqual((foreign / "note").read_bytes(), b"belongs to another job")

    def test_repeated_name_collisions_have_a_small_limit(self):
        result = self.probe("exhausted")
        count = result.stderr.count("attempt ")
        self.assertTrue(1 < count <= 8)
        self.assert_preserved()
        self.assertEqual(len(list(self.output.glob(".first.previous-*/note"))), count)

    def test_reservation_refuses_redirected_parent(self):
        alias = self.root / "redirect"
        if os.name == "nt":
            import _winapi
            _winapi.CreateJunction(str(self.output), str(alias))
            self.addCleanup(alias.rmdir)
        else:
            alias.symlink_to(self.output, target_is_directory=True)
        with self.assertRaises(build.BuildError):
            build._reserve_output_directory(alias, export.STAGE_PREFIX)
        self.assert_preserved()
        self.assertEqual(sorted(p.name for p in self.output.iterdir()), ["first", "second"])


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "--probe":
        sys.exit(exercise(Path(sys.argv[2]), sys.argv[3]))
    unittest.main()
