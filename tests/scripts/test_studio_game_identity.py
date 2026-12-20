"""Identity changes are explicit, revision-bound and recoverable on disk."""

from hashlib import sha256
import errno
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from uuid import UUID


SCRIPTS = Path(__file__).resolve().parents[2] / "scripts"
CLI = SCRIPTS / "studio_game_identity.py"
sys.path.insert(0, str(SCRIPTS))
OLD = b'\xef\xbb\xbf{"name": "Rain", "version":"1.0", "entry":"non-default.ks", "custom":[1,2]}\r\n'


class GameIdentityTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="caesura-game-identity-")
        self.addCleanup(temporary.cleanup)
        self.work = Path(temporary.name).resolve()
        self.game = self.work / "雪夜 🎵"
        self.game.mkdir()
        self.manifest = self.game / "caesura.project.json"
        self.manifest.write_bytes(OLD)
        (self.game / "non-default.ks").write_bytes(b"[end]\n")

    def cli(self, operation, request=None, *, project=None, error=None):
        wire = request if isinstance(request, bytes) else json.dumps(request or {}, ensure_ascii=False).encode()
        result = subprocess.run([sys.executable, "-I", "-B", "-X", "utf8", CLI, operation,
                                 "--project", project or self.game],
                                input=wire, capture_output=True, cwd=self.work, timeout=15)
        self.assertEqual(result.returncode, 2 if error else 0, result.stdout + result.stderr)
        self.assertNotIn(b"Traceback", result.stderr)
        self.assertNotIn(str(self.work).encode(), result.stdout)
        body = json.loads(result.stdout)
        if error:
            self.assertEqual(body, {"ok": False, "error": error})
        else:
            self.assertIs(body["ok"], True)
            return body["result"]

    def test_upgrade_requires_confirmation_backs_up_exact_bytes_and_is_idempotent(self):
        self.assertIsNone(self.cli("read"))
        plan = self.cli("plan")
        self.assertEqual(plan["action"], "upgrade")
        self.assertEqual(plan["baseSha256"], sha256(OLD).hexdigest())
        self.assertIsNone(plan["before"])
        self.assertEqual(plan["after"]["name"], "Rain")
        self.assertEqual(UUID(plan["after"]["gameId"]).version, 4)
        self.cli("apply", {"plan": plan, "confirmed": False}, error="CONFIRMATION_REQUIRED")
        self.cli("apply", {"plan": plan, "confirmed": 1}, error="CONFIRMATION_REQUIRED")
        self.assertEqual(self.manifest.read_bytes(), OLD)
        self.assertEqual(len(list(self.game.iterdir())), 2)
        request = {"plan": plan, "confirmed": True}
        result = self.cli("apply", request)
        self.assertIs(result["changed"], True)
        self.assertEqual(result["identity"], plan["after"])
        self.assertEqual(self.cli("read"), result["identity"])
        self.assertEqual(json.loads(self.manifest.read_bytes()), {**json.loads(OLD), **plan["after"]})
        self.assertEqual((self.game / result["backup"]).read_bytes(), OLD)
        self.assertTrue(result["backup"].endswith(".bak"))
        after = self.manifest.stat()
        self.assertEqual(self.cli("apply", request), {**result, "changed": False})
        self.assertTrue(os.path.samestat(after, self.manifest.stat()))
        self.assertEqual(len(list(self.game.iterdir())), 3)

    def test_no_metadata_keeps_legacy_read_only_and_can_publish_with_an_explicit_name(self):
        self.manifest.unlink()
        self.assertIsNone(self.cli("read"))
        self.cli("plan", error="INVALID_NAME")
        plan = self.cli("plan", {"name": "旅途"})
        self.assertIsNone(plan["baseSha256"])
        self.assertFalse(self.manifest.exists())
        result = self.cli("apply", {"plan": plan, "confirmed": True})
        self.assertIsNone(result["backup"])
        self.assertEqual(result["identity"]["version"], "1.0")
        self.assertEqual(result["identity"]["name"], "旅途")
        self.assertEqual(self.cli("read"), result["identity"])

    def test_name_version_directory_and_backup_copy_do_not_change_game_id_but_an_independent_copy_does(self):
        import studio_game_identity as identity
        old = identity.new_identity("同名作品")
        self.manifest.write_text(json.dumps(old), encoding="utf-8")
        self.assertNotEqual(old["gameId"], identity.new_identity("同名作品")["gameId"])
        renamed = self.work / "renamed"
        self.game.rename(renamed)
        self.assertEqual(identity.read_identity(renamed), old)
        other = self.work / "copy"
        shutil.copytree(renamed, other)
        self.assertEqual(identity.read_identity(other), old)
        next_plan = identity.plan_identity_change(renamed, name="新名字 🍀", version="2.1.0-rc.1")
        self.assertEqual(next_plan["action"], "update")
        update = identity.apply_identity_change(renamed, next_plan, confirmed=True)["identity"]
        self.assertEqual(update, {**old, "name": "新名字 🍀", "version": "2.1.0-rc.1"})
        plan = identity.plan_identity_change(other, independent=True)
        self.assertEqual(plan["action"], "independent")
        copy = identity.apply_identity_change(other, plan, confirmed=True)["identity"]
        self.assertEqual(copy["name"], old["name"])
        self.assertNotEqual(copy["gameId"], old["gameId"])
        self.assertEqual(identity.read_identity(renamed), update)
        self.assertFalse(identity.apply_identity_change(other, plan, confirmed=True)["changed"])

    def test_stale_review_other_folder_tampered_plan_and_backup_conflicts_preserve_both_versions(self):
        plan = self.cli("plan")
        request = {"plan": plan, "confirmed": True}
        other = self.work / "copy"
        shutil.copytree(self.game, other)
        self.cli("apply", request, project=other, error="LOCATION_CHANGED")
        self.assertEqual((other / self.manifest.name).read_bytes(), OLD)
        altered = {**plan, "after": {**plan["after"], "name": "unreviewed"}}
        self.cli("apply", {**request, "plan": altered}, error="INVALID_PLAN")
        self.manifest.write_bytes(OLD + b" ")
        self.cli("apply", request, error="INPUT_CHANGED")
        self.assertEqual(self.manifest.read_bytes(), OLD + b" ")
        self.manifest.write_bytes(OLD)
        conflict = self.game / (".caesura-project-" + plan["baseSha256"] + ".bak")
        conflict.write_bytes(b"another backup")
        self.cli("apply", request, error="BACKUP_CONFLICT")
        self.assertEqual(conflict.read_bytes(), b"another backup")
        self.assertEqual(self.manifest.read_bytes(), OLD)

    def test_invalid_ids_never_fall_back_to_legacy_storage(self):
        import studio_game_identity as identity
        valid = identity.new_identity("作品", "1.2+build.5")
        self.assertEqual(identity.validate_game_id(valid["gameId"]), valid["gameId"])
        self.assertEqual(identity.validate_identity({**valid, "custom": "x"}), valid)
        self.assertIsNone(identity.validate_identity({"entry": "story.ks"}))
        with self.assertRaisesRegex(identity.GameIdentityError, "MISSING_GAME_ID"):
            identity.validate_identity({}, required=True)
        for bad in (None, 12, [valid["gameId"]], valid["gameId"].upper(), "../save", "", valid["gameId"] + "\n",
                    "00000000-0000-0000-0000-000000000000", "aaaaaaaa-bbbb-4ccc-0ddd-eeeeeeeeeeee"):
            with self.subTest(bad=bad), self.assertRaisesRegex(identity.GameIdentityError, "INVALID_GAME_ID"):
                identity.validate_identity({**valid, "gameId": bad})
        for bad in (None, "   ", "\u0000", " hello", "\ud800", "a" * 129):
            with self.subTest(bad=bad), self.assertRaisesRegex(identity.GameIdentityError, "INVALID_NAME"):
                identity.new_identity(bad)
        for bad in (None, "beta /", 1, "0" * 65, "1\n"):
            with self.subTest(bad=bad), self.assertRaisesRegex(identity.GameIdentityError, "INVALID_VERSION"):
                identity.new_identity("Name", bad)

    def test_malformed_manifest_and_untrusted_requests_do_not_write(self):
        import studio_game_identity as identity
        for content in (b'{"gameId":null}', b'{"name":"X","name":"Y"}', b"[]", b"\xff", b"NaN",
                        b'{"description":NaN}', b'{', b'{"name":"\\ud800","version":"1"}'):
            self.manifest.write_bytes(content)
            with self.subTest(content=content), self.assertRaises(identity.GameIdentityError):
                identity.plan_identity_change(self.game)
            self.assertEqual(self.manifest.read_bytes(), content)
        self.manifest.write_bytes(OLD)
        plan = self.cli("plan")
        self.cli("apply", {"plan": list(plan.items()), "confirmed": True}, error="INVALID_PLAN")
        for request in (b'{"name":"X","name":"Y"}', b'{"path":"../bad"}', b'[]', b'{"independent":1}', b'{'):
            self.cli("plan", request, error="INVALID_REQUEST")
        self.assertEqual(self.manifest.read_bytes(), OLD)
        self.assertEqual(len(list(self.game.iterdir())), 2)

    def test_refuses_redirected_project_and_manifest(self):
        import studio_game_identity as identity
        redirected = self.work / "alias"
        if os.name == "nt":
            import _winapi
            _winapi.CreateJunction(str(self.game), str(redirected))
        else:
            redirected.symlink_to(self.game, target_is_directory=True)
        with self.assertRaisesRegex(identity.GameIdentityError, "UNSAFE_PATH"):
            identity.plan_identity_change(redirected)
        os.link(self.manifest, self.work / "sensitive.json")
        with self.assertRaisesRegex(identity.GameIdentityError, "UNSAFE_PATH"):
            identity.plan_identity_change(self.game)
        self.assertEqual((self.work / "sensitive.json").read_bytes(), OLD)

    def test_replacement_failure_leaves_verified_backup_and_the_original_then_retries(self):
        import studio_game_identity as identity
        import studio_text_transaction as tx
        plan = identity.plan_identity_change(self.game)
        with patch.object(tx, "_exchange", side_effect=OSError("replacement blocked")):
            with self.assertRaisesRegex(identity.GameIdentityError, "WRITE_FAILED"):
                identity.apply_identity_change(self.game, plan, confirmed=True)
        self.assertEqual(self.manifest.read_bytes(), OLD)
        self.assertEqual([p.read_bytes() for p in self.game.glob("*.bak")], [OLD])
        self.assertTrue(identity.apply_identity_change(self.game, plan, confirmed=True)["changed"])

    def test_no_unsafe_fallback_on_filesystems_without_atomic_exchange(self):
        import studio_game_identity as identity
        import studio_text_transaction as tx
        plan = identity.plan_identity_change(self.game)
        unsupported = OSError(errno.ENOTSUP, "Atomic exchange not supported")
        with patch.object(tx, "_exchange", side_effect=unsupported):
            with self.assertRaisesRegex(identity.GameIdentityError, "UNSUPPORTED_EXCHANGE"):
                identity.apply_identity_change(self.game, plan, confirmed=True)
        self.assertEqual(self.manifest.read_bytes(), OLD)
        self.assertEqual([p.read_bytes() for p in self.game.glob("*.bak")], [OLD])

    def test_renamed_manifest_and_pending_transactions_are_not_silently_ignored(self):
        import studio_game_identity as identity
        plan = identity.plan_identity_change(self.game)
        nested = self.game / "chapter"
        nested.mkdir()
        for marker in (self.game / ".caesura-studio-transaction",
                       nested / ".caesura-studio-tx-42.previous", self.game / ".caesura-identity-42.bak"):
            marker.write_bytes(b"interrupted")
            with self.subTest(marker=marker.name):
                with self.assertRaisesRegex(identity.GameIdentityError, "TRANSACTION_PENDING"):
                    identity.plan_identity_change(self.game)
                with self.assertRaisesRegex(identity.GameIdentityError, "TRANSACTION_PENDING"):
                    identity.apply_identity_change(self.game, plan, confirmed=True)
                self.assertEqual(marker.read_bytes(), b"interrupted")
                self.assertEqual(self.manifest.read_bytes(), OLD)
            marker.unlink()
        alternate = self.game / "Caesura.Project.Json"
        self.manifest.rename(alternate)
        with self.assertRaisesRegex(identity.GameIdentityError, "UNSAFE_PATH"):
            identity.read_identity(self.game)
        self.assertEqual(alternate.read_bytes(), OLD)

    def test_an_edit_in_the_final_exchange_gap_is_restored_byte_for_byte(self):
        import studio_game_identity as identity
        import studio_text_transaction as tx
        plan = identity.plan_identity_change(self.game)
        original_exchange = tx._exchange
        race = b'{"name":"changed externally", "entry":"non-default.ks"}\n'

        def exchange(*args):
            if self.manifest.read_bytes() == OLD:
                self.manifest.write_bytes(race)
            original_exchange(*args)

        with patch.object(tx, "_exchange", side_effect=exchange):
            with self.assertRaisesRegex(identity.GameIdentityError, "INPUT_CHANGED"):
                identity.apply_identity_change(self.game, plan, confirmed=True)
        self.assertEqual(self.manifest.read_bytes(), race)
        self.assertEqual([p.read_bytes() for p in self.game.glob("*.bak")], [OLD])


if __name__ == "__main__":
    unittest.main()
