"""Offline update acceptance. QA keys exist only in the short-lived signer."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_studio_player_distribution as fixtures
import studio_player_update as update
import studio_export

NODE = None
SIGN = """
const {generateKeyPairSync, sign} = require("node:crypto")
const {publicKey, privateKey} = generateKeyPairSync("ed25519")
const message = Buffer.concat([Buffer.from("Caesura.Player.Update/1\\0"), Buffer.from(process.argv[1], "hex")])
process.stdout.write(JSON.stringify({
 publicKey:publicKey.export({format:"der",type:"spki"}).subarray(-32).toString("hex"),
 signature:sign(null,message,privateKey).toString("hex")
}))
"""
CRASH = """
import os, sys
from pathlib import Path
sys.path.insert(0,sys.argv[1])
import studio_player_update as update
def stop(stream, data):
    stream.write(data)
    stream.flush()
    os.fsync(stream.fileno())
    os._exit(86)
update._emit_block = stop
raise SystemExit(update.main(sys.argv[2:]))
"""


def sha(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


class UpdateTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="caesura-update-")
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.factory = fixtures.DistributionTests("test_native_ledger_identity_and_non_default_entry")
        self.factory.base, self.factory.count = self.base, 0
        self.old = self.package("1.0")
        self.new = self.package("1.1", change=True)
        self.delta = self.base / "game.patch"
        self.plan = dict(base=self.old, base_sha256=sha(self.old), target=self.new, target_sha256=sha(self.new))
        self.output = self.base / "rebuilt.zip"

    def package(self, version, *, identity=fixtures.GAME, change=False, host="Windows"):
        def mutate(files):
            for leaf in ("caesura.game.json", "projects/night/caesura.project.json", "BUILD-INFO.json"):
                data = json.loads(files[leaf])
                info = data["identity"] if leaf == "BUILD-INFO.json" else data
                info.update(gameId=identity, version=version)
                files[leaf] = fixtures.document(data)
            files["assets/bg/shared.png"] = bytes(range(256)) * 1024
            if change:
                files[fixtures.ENTRY] += "已更新\n".encode()
                files["assets/bg/new.png"] = b"new"
            else:
                files["assets/bg/retired.png"] = b"previous"
        return self.factory.fixture(host, mutate=mutate)[0]

    def build(self):
        result = update.build_delta(**self.plan, output=self.delta, work=self.base / "build")
        self.assertTrue(result["ok"])
        self.assertEqual(result["artifacts"][0]["sha256"], sha(self.delta))
        self.manifest = self.base / "build/manifest.json"
        self.assertEqual(sha(self.manifest), result["manifestSha256"])
        return result

    def sign(self):
        result = self.build()
        env = {k: os.environ[k] for k in ("SystemRoot", "WINDIR") if k in os.environ}
        env.update(HOME=str(self.base), TEMP=str(self.base), TMP=str(self.base))
        signer = subprocess.run([NODE, "--no-addons", "-e", SIGN, result["manifestSha256"]],
                                check=True, cwd=self.base, env=env, capture_output=True, timeout=15)
        signed = json.loads(signer.stdout)
        key_id = hashlib.sha256(bytes.fromhex(signed["publicKey"])).hexdigest()
        self.signature = self.base / "external.signature.json"
        self.policy = self.base / "external.public.json"
        self.public = dict(schema=1, gameId=fixtures.GAME, keys={key_id: signed["publicKey"]},
                           minimumVersion="1.0", revoked=[])
        self.approval = dict(schema=1, keyId=key_id, manifestSha256=result["manifestSha256"],
                             signature=signed["signature"])
        self.policy.write_bytes(fixtures.document(self.public))
        self.signature.write_bytes(fixtures.document(self.approval))
        self.options = dict(authority=self.policy, authority_sha256=sha(self.policy), signature=self.signature,
                            node=NODE, node_sha256=sha(NODE))
        self.apply = dict(**self.options, base=self.old, base_sha256=sha(self.old), patch=self.delta,
                          patch_sha256=sha(self.delta), output=self.output, work=self.base / "apply")

    def assert_refusal(self, code, **overrides):
        options = {**self.apply, **overrides}
        before = {p: sha(p) for p in (self.old, self.new, self.delta) if p.exists()}
        with self.assertRaises(update.UpdateError) as refused:
            update.apply_delta(**options)
        self.assertEqual(refused.exception.code, code, str(refused.exception))
        self.assertEqual({p: sha(p) for p in before}, before)
        self.assertFalse(self.output.exists())

    def test_plan_and_delta_reuse_raw_archive_members_without_a_signing_key(self):
        plan = update.plan_update(**self.plan, work=self.base / "plan")
        built = self.build()
        self.assertEqual(plan["manifestSha256"], built["manifestSha256"])
        self.assertGreater(built["reusedBytes"], 250000)
        self.assertLess(self.delta.stat().st_size, self.new.stat().st_size // 2)
        self.assertIn("assets/bg/new.png", built["changes"]["added"])
        self.assertIn("assets/bg/retired.png", built["changes"]["removed"])
        self.assertIn(fixtures.ENTRY, built["changes"]["modified"])
        with zipfile.ZipFile(self.delta) as package:
            self.assertEqual(package.read("manifest.json"), self.manifest.read_bytes())
            self.assertNotIn(str(self.base).encode(), self.manifest.read_bytes())
            self.assertTrue(all(n == "manifest.json" or n.startswith("blocks/") for n in package.namelist()))

    def test_real_signature_rebuilds_the_exact_zip_and_rollback_uses_only_the_old_full_archive(self):
        self.sign()
        self.assertTrue(update.apply_delta(**self.apply)["ok"])
        self.assertEqual(self.output.read_bytes(), self.new.read_bytes())
        self.delta.write_bytes(b"the patch is no longer available")
        fallback = self.base / "fallback.zip"
        rolled = update.rollback(current=self.output, current_sha256=sha(self.output), previous=self.old,
                                 previous_sha256=sha(self.old), manifest=self.manifest, output=fallback,
                                 work=self.base / "fallback", **self.options)
        self.assertTrue(rolled["ok"])
        self.assertEqual(fallback.read_bytes(), self.old.read_bytes())
        self.assertEqual(self.output.read_bytes(), self.new.read_bytes())

    def test_changed_signature_revoked_key_and_policy_downgrade_retire_before_writing(self):
        self.sign()
        old = self.signature.read_bytes()
        self.signature.write_bytes(fixtures.document(dict(self.approval, signature="00" * 64)))
        self.assert_refusal("SIGNATURE_INVALID")
        self.signature.write_bytes(old)
        self.policy.write_bytes(fixtures.document(dict(self.public, revoked=[self.approval["keyId"]])))
        self.assert_refusal("TRUST_CHANGED", work=self.base / "policy")
        self.assert_refusal("KEY_REVOKED", authority_sha256=sha(self.policy), work=self.base / "revoked")
        self.policy.write_bytes(fixtures.document(dict(self.public, minimumVersion="1.2")))
        self.assert_refusal("VERSION_REJECTED", authority_sha256=sha(self.policy), work=self.base / "old")

    def test_corruption_and_a_different_baseline_leave_old_versions_intact(self):
        self.sign()
        self.assert_refusal("PATCH_CHANGED", patch_sha256="0" * 64)
        self.assert_refusal("BASE_MISMATCH", base=self.new, base_sha256=sha(self.new), work=self.base / "wrong")
        broken = self.base / "corrupt.patch"
        with zipfile.ZipFile(self.delta) as source, zipfile.ZipFile(broken, "x") as target:
            damaged = False
            for record in source.infolist():
                body = source.read(record.filename)
                if not damaged and record.filename.startswith("blocks/"):
                    body = bytes([body[0] ^ 1]) + body[1:]
                    damaged = True
                target.writestr(record.filename, body)
            self.assertTrue(damaged)
        self.assert_refusal("BLOCK_MISMATCH", patch=broken, patch_sha256=sha(broken), work=self.base / "broken")
        self.assertGreater(self.old.stat().st_size, 0)

    def test_untrusted_node_or_modified_verifier_is_never_executed(self):
        self.sign()
        with patch("subprocess.run", side_effect=AssertionError("unexpected verifier execution")):
            self.assert_refusal("TOOL_MISMATCH", node_sha256="0" * 64)
            fake = self.base / "untrusted.mjs"
            fake.write_text("process.exit(0)", encoding="utf-8")
            self.assert_refusal("TOOL_MISMATCH", verifier=fake, work=self.base / "fake")

    def test_recheck_revocation_policy_between_validation_and_atomic_publication(self):
        self.sign()
        original = update._emit_block

        def changed(stream, data):
            original(stream, data)
            self.policy.write_bytes(fixtures.document(dict(self.public, revoked=[self.approval["keyId"]])))

        with patch.object(update, "_emit_block", changed):
            self.assert_refusal("TRUST_CHANGED")

    def test_refuses_automatic_downgrade_same_version_and_different_identity_or_host(self):
        trials = (("0.9", {}, "VERSION_REJECTED"), ("1.0", {}, "VERSION_REJECTED"),
                  ("1.0-beta.1", {}, "VERSION_REJECTED"),
                  ("1.1", dict(identity="853e0922-f4c9-4b37-b156-74c4078da697"), "WRONG_GAME"),
                  ("1.1", dict(host="Linux"), "TARGET_MISMATCH"))
        for i, (version, options, code) in enumerate(trials):
            with self.subTest(test=i):
                target = self.package(version, **options)
                request = dict(self.plan, target=target, target_sha256=sha(target))
                with self.assertRaises(update.UpdateError) as error:
                    update.build_delta(**request, work=self.base / f"blocked-{i}", output=self.delta)
                self.assertEqual(error.exception.code, code)
                self.assertFalse(self.delta.exists())

    def test_hard_interruption_only_leaves_private_bytes_then_a_new_attempt_succeeds(self):
        self.sign()
        current = sha(self.old)
        command = [sys.executable, "-I", "-B", "-c", CRASH, ROOT / "scripts", "apply"]
        for name, value in self.apply.items():
            command.extend(["--" + name.replace("_", "-"), str(value)])
        result = subprocess.run(command, cwd=self.base, capture_output=True, timeout=25)
        self.assertEqual(result.returncode, 86, result.stderr + result.stdout)
        self.assertFalse(self.output.exists())
        self.assertEqual(sha(self.old), current)
        self.assertTrue(update.apply_delta(**dict(self.apply, work=self.base / "restart"))["ok"])
        self.assertEqual(sha(self.output), sha(self.new))
        with self.assertRaises(update.UpdateError) as conflict:
            update.apply_delta(**dict(self.apply, work=self.base / "duplicate"))
        self.assertEqual(conflict.exception.code, "OUTPUT_EXISTS")
        self.assertEqual(sha(self.output), sha(self.new))

    def test_remote_candidate_requires_exact_confirmation_and_never_sends_or_collects_other_files(self):
        secret = self.old.parent / "not-for-upload.key"
        secret.write_bytes(b"private")
        candidate = dict(archive=self.old, sha256=sha(self.old), confirmed_game_id=fixtures.GAME)
        with patch("subprocess.run", side_effect=AssertionError("no network tools")):
            with self.assertRaises(update.UpdateError) as missing:
                update.prepare_snapshot(**candidate, confirmed_sha256="0" * 64, work=self.base / "refused")
            self.assertEqual(missing.exception.code, "CONFIRMATION_REQUIRED")
            result = update.prepare_snapshot(**candidate, confirmed_sha256=sha(self.old), work=self.base / "review")
        self.assertFalse(result["sent"])
        approved = self.base / "review/snapshot"
        self.assertEqual(list(approved.iterdir()), [approved / self.old.name])
        self.assertEqual(sha(approved / self.old.name), sha(self.old))
        self.assertEqual(secret.read_bytes(), b"private")

    def desktop(self, action, folder, **files):
        values = {key: {"path": str(path), "sha256": sha(path)} for key, path in files.items()}
        request = dict(schema=1, action=action, gameId=fixtures.GAME, inputs=values,
                       work=str(self.base / ("work-" + folder)))
        if action != "plan":
            request.update(destination=str(self.base / folder),
                           parentId=studio_export._studio_folder_id(self.base.stat()))
        if action in ("apply", "rollback"):
            request.update(node=str(NODE), nodeSha256=sha(NODE))
            request.update(authoritySha256=values["authority"]["sha256"])
        if action == "snapshot":
            request.update(confirmedSha256=values["target"]["sha256"])
        return request

    def run_desktop(self, request):
        result = subprocess.run([sys.executable, "-I", "-S", "-B", ROOT / "scripts/studio_player_update.py", "studio"],
                                input=fixtures.document(request), capture_output=True, cwd=self.base, timeout=35)
        self.assertIn(result.returncode, (0, 1), result.stderr)
        reply = json.loads(result.stdout)
        self.assertEqual(reply["ok"], not result.returncode)
        self.assertIs(reply["sent"], False)
        self.assertNotIn(str(self.base), json.dumps(reply))
        return reply

    def test_desktop_plan_build_sign_rebuild_and_full_rollback_in_separate_folders(self):
        self.sign()
        pair = dict(base=self.old, target=self.new)
        report = self.run_desktop(self.desktop("plan", "plan", **pair))
        self.assertEqual(report["phase"], "planned")
        self.assertEqual(report["changeCounts"]["added"], 1)
        self.assertEqual(report["manifestSha256"], sha(self.manifest))
        request = self.desktop("build", "新版 补丁", **pair)
        request["planSha256"] = report["manifestSha256"]
        published = self.run_desktop(request)
        self.assertEqual(published["phase"], "awaiting_signature")
        destination = Path(request["destination"])
        self.assertEqual({f.name for f in destination.iterdir()},
                         {"update.patch", "manifest.json", "signing-request.json"})
        self.assertEqual(sha(destination / "update.patch"), sha(self.delta))
        self.assertEqual(sha(destination / "manifest.json"), sha(self.manifest))
        signing = json.loads((destination / "signing-request.json").read_bytes())
        self.assertEqual(signing["manifestSha256"], report["manifestSha256"])
        self.assertEqual(signing["signingMessageHex"], report["signingMessageHex"])
        trust = dict(signature=self.signature, authority=self.policy)
        applied = self.run_desktop(self.desktop("apply", "重建", base=self.old, patch=destination / "update.patch", **trust))
        self.assertEqual(applied["phase"], "rebuilt")
        self.assertEqual(applied["signer"], self.approval["keyId"])
        current = self.base / "重建/player.zip"
        self.assertEqual(sha(current), sha(self.new))
        (destination / "update.patch").write_bytes(b"unavailable")
        reverted = self.run_desktop(self.desktop("rollback", "恢复", base=self.old, target=current,
                                                 manifest=destination / "manifest.json", **trust))
        self.assertEqual(reverted["phase"], "rolled_back")
        self.assertEqual(sha(self.base / "恢复/player.zip"), sha(self.old))
        self.assertEqual(sha(current), sha(self.new))
        original = {self.old: sha(self.old), self.new: sha(self.new)}
        snapshot = self.run_desktop(self.desktop("snapshot", "交接", target=self.new))
        self.assertEqual(snapshot["phase"], "local_snapshot")
        self.assertEqual([p.name for p in (self.base / "交接").iterdir()], ["player.zip"])
        self.assertEqual(sha(self.base / "交接/player.zip"), sha(self.new))
        self.assertEqual(original, {p: sha(p) for p in original})

    def test_desktop_does_not_publish_different_reviews_or_overwrite_an_existing_directory(self):
        self.sign()
        old = sha(self.old)
        pair = dict(base=self.old, target=self.new)
        req = self.desktop("build", "discarded", **pair)
        bad = dict(req, planSha256="f" * 64)
        self.assertEqual(self.run_desktop(bad)["code"], "PLAN_CHANGED")
        self.assertFalse(Path(req["destination"]).exists())
        apply = self.desktop("apply", "wrong", base=self.old, patch=self.delta,
                             authority=self.policy, signature=self.signature)
        apply["gameId"] = "853e0922-f4c9-4b37-b156-74c4078da697"
        self.assertEqual(self.run_desktop(apply)["code"], "WRONG_GAME")
        self.assertFalse(Path(apply["destination"]).exists())
        waiting = self.desktop("apply", "changed", base=self.old, patch=self.delta,
                               authority=self.policy, signature=self.signature)
        self.signature.write_bytes(self.signature.read_bytes()+b" ")
        self.assertEqual(self.run_desktop(waiting)["code"], "SIGNATURE_INVALID")
        self.assertFalse(Path(waiting["destination"]).exists())
        signed = self.desktop("rollback", "wrong-manifest", manifest=self.manifest,
                              authority=self.policy, signature=self.signature, **pair)
        signed["inputs"]["manifest"]["sha256"] = "0" * 64
        self.assertEqual(self.run_desktop(signed)["code"], "INVALID_MANIFEST")
        self.assertFalse(Path(signed["destination"]).exists())
        mismatch = self.desktop("snapshot", "mismatch", target=self.old)
        mismatch["parentId"] = "1" * 64
        self.assertEqual(self.run_desktop(mismatch)["code"], "LOCATION_CHANGED")
        self.assertFalse(Path(mismatch["destination"]).exists())
        reserved = self.desktop("snapshot", "existing", target=self.old)
        occupied = Path(reserved["destination"])
        occupied.mkdir()
        marker = occupied / "保存.txt"
        marker.write_bytes(b"old data")
        self.assertEqual(self.run_desktop(reserved)["code"], "OUTPUT_EXISTS")
        self.assertEqual(marker.read_bytes(), b"old data")
        self.assertFalse(any(path.name.startswith(".caesura-update-") for path in self.base.iterdir()))
        self.assertEqual(sha(self.old), old)

    def test_desktop_refuses_unconfirmed_inputs_and_extra_transport_parameters(self):
        self.sign()
        req = self.desktop("snapshot", "not-confirmed", target=self.new)
        self.assertEqual(self.run_desktop(dict(req, confirmedSha256=sha(self.old)))["code"], "CONFIRMATION_REQUIRED")
        self.assertFalse(Path(req["destination"]).exists())
        req = self.desktop("apply", "unconfirmed-key", base=self.old, patch=self.delta,
                           signature=self.signature, authority=self.policy)
        req["authoritySha256"] = "0" * 64
        self.assertEqual(self.run_desktop(req)["code"], "TRUST_CHANGED")
        self.assertFalse(Path(req["destination"]).exists())
        req = self.desktop("snapshot", "no-transport", target=self.new)
        self.assertEqual(self.run_desktop(dict(req, transport="unsupported"))["code"], "INVALID_REQUEST")
        self.assertFalse(Path(req["destination"]).exists())

    def test_desktop_rechecks_approval_after_staging_and_preserves_the_entire_original(self):
        self.sign()
        req = self.desktop("apply", "policy-changed", base=self.old, patch=self.delta,
                           signature=self.signature, authority=self.policy)
        expected = {p: sha(p) for p in (self.old, self.new, self.delta)}
        execute = update._studio_run

        def stage_then_revoke(request, location):
            report = execute(request, location)
            self.policy.write_bytes(fixtures.document(dict(self.public, revoked=[self.approval["keyId"]])))
            return report

        with patch.object(update, "_studio_run", stage_then_revoke):
            with self.assertRaises(update.UpdateError) as error:
                update._studio_delivery(req)
        self.assertEqual(error.exception.code, "TRUST_CHANGED")
        self.assertFalse(Path(req["destination"]).exists())
        self.assertFalse(any(p.name.startswith(".caesura-update-") for p in self.base.iterdir()))
        self.assertEqual({p: sha(p) for p in expected}, expected)

    def test_desktop_process_loss_before_publication_never_exposes_a_half_ready_folder(self):
        self.sign()
        req = self.desktop("apply", "not-published", base=self.old, patch=self.delta,
                           signature=self.signature, authority=self.policy)
        expected = {p: sha(p) for p in (self.old, self.new, self.delta)}
        interrupted = """
import os, sys
sys.path.insert(0, sys.argv[1])
import studio_player_update as update
update.studio_export._publish_project = lambda *_: os._exit(87)
raise SystemExit(update.main(['studio']))
"""
        status = subprocess.run([sys.executable, "-I", "-S", "-B", "-c", interrupted, ROOT / "scripts"],
                                input=fixtures.document(req), capture_output=True, cwd=self.base, timeout=35)
        self.assertEqual(status.returncode, 87, status.stderr)
        destination = Path(req["destination"])
        self.assertFalse(destination.exists())
        abandoned, = self.base.glob(".caesura-update-*")
        self.assertEqual(sha(abandoned / "player.zip"), sha(self.new))
        result = self.run_desktop(dict(req, work=str(self.base / "separate-attempt")))
        self.assertEqual(result["phase"], "rebuilt")
        self.assertEqual(sha(destination / "player.zip"), sha(self.new))
        self.assertEqual({p: sha(p) for p in expected}, expected)
        self.assertTrue(abandoned.is_dir())


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--node", type=Path, required=True)
    arguments, suite = parser.parse_known_args()
    NODE = arguments.node.resolve(strict=True)
    unittest.main(argv=[sys.argv[0], *suite], verbosity=2)
