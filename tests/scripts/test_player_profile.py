"""Exercise real native player saves in disposable identified/legacy games.

Only a supplied, trusted engine binary is executed. Isolate all player profiles
under the fixture, including attempts to import untrusted old slots.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
A = "f9ba9ad2-23bb-4031-a335-b1f612b7760f"
B = "7fdc3d8d-bb55-45b4-b9be-bda2b104401d"
EXE = None


def snapshot(root):
    return {path.relative_to(root).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
            for path in root.rglob("*") if path.is_file()}


def redirect(source, link):
    if os.name == "nt":
        import _winapi
        _winapi.CreateJunction(str(source), str(link))
    else:
        link.symlink_to(source, target_is_directory=True)


class PlayerProfileTests(unittest.TestCase):
    def test_version_query_does_not_start_a_game_or_touch_player_data(self):
        before = snapshot(self.base)
        version = subprocess.run([EXE, "--version"], cwd=self.base, env=self.env, capture_output=True, timeout=15)
        self.assertEqual(version.returncode, 0, version.stderr)
        self.assertRegex(version.stdout.strip(), rb"^Caesura \(AmeKAG\) v\d+\.\d+\.\d+$")
        self.assertEqual(snapshot(self.base), before)

    def setUp(self):
        fixture = tempfile.TemporaryDirectory(prefix="caesura-player-")
        self.addCleanup(fixture.cleanup)
        self.base = Path(fixture.name).resolve()
        self.profile = self.base / "玩家数据 🎼"
        self.game = self.base / "同名游戏"
        self.legacy = self.base / "旧版本" / "saves"
        for path in (self.profile, self.game / "assets", self.game / "scripts/kag", self.legacy):
            path.mkdir(parents=True)
        self.identity = self.game / "caesura.game.json"
        self.init = self.game / "scripts/kag/init.lua"
        self.init.write_text("error('IMPORT_MUST_NOT_EXECUTE_GAME_SCRIPTS')\n", encoding="utf-8")
        for script in ("config.lua", "backend_factory.lua", "system.lua", "music_room.lua", "viewport.lua", "sandbox.lua"):
            shutil.copyfile(ROOT / "scripts" / script, self.game / "scripts" / script)
        self.env = dict(os.environ)
        self.env.pop("CAESURA_RESOURCE_ROOT", None)
        self.select(A)

    def select(self, game_id, name="夜行列车", version="1.0"):
        self.identity.write_text(json.dumps(dict(schema=1, gameId=game_id, name=name, version=version),
                                            ensure_ascii=False), encoding="utf-8")

    def launch(self, *options, automatic=False, player=True):
        engine = EXE
        env = self.env.copy()
        if automatic:
            engine = self.game / EXE.name
            if not engine.exists():
                shutil.copy2(EXE, engine)
            search = "PATH" if os.name == "nt" else ("DYLD_LIBRARY_PATH" if sys.platform == "darwin" else "LD_LIBRARY_PATH")
            env[search] = str(EXE.parent)
        args = [] if automatic else ["--resource-root", self.game]
        if player:
            args.extend(["--player-data-root", self.profile])
        result = subprocess.run([engine, "--headless", *args, *options], cwd=self.base, env=env,
                                input=b'{"id":77,"method":"ping"}\n', capture_output=True, timeout=20)
        log = (result.stdout + result.stderr).decode("utf-8", "replace")
        self.assertNotIn("IMPORT_MUST_NOT_EXECUTE_GAME_SCRIPTS", log)
        return result.returncode, log

    def script(self, body, **options):
        self.init.write_text(body + "\nprint('PLAYER_PROFILE_PROBE_OK')\n", encoding="utf-8")
        code, log = self.launch(**options)
        self.assertEqual(code, 0, log[-2100:])
        self.assertIn("PLAYER_PROFILE_PROBE_OK", log, log[-2100:])
        self.assertIn('"id":77', log)

    def import_file(self, source, expected):
        code, log = self.launch("--import-legacy-save", source)
        self.assertEqual(code, 0 if expected in ("IMPORTED", "ALREADY_IMPORTED") else 1, log[-1800:])
        self.assertIn("[PlayerProfile] " + expected, log, log[-1800:])
        self.assertNotIn("PLAYER_PROFILE_PROBE_OK", log)

    def test_two_same_named_games_and_one_renamed_update_keep_all_slot_types(self):
        old = self.game / "saves"
        old.mkdir()
        (old / "save_0.json").write_bytes(b'{"data":{"route":"legacy"}}')
        supplied = snapshot(old)
        for game_id, route in ((A, "blue"), (B, "green")):
            self.select(game_id)
            self.script("""
                for _, slot in ipairs({0, 99, -1, -2}) do
                    assert(not KAG.save_exists(slot))
                    assert(KAG.save_game(slot, {route='%s', unlockedCG={art=true}}, 'start.ks', 12))
                end
            """ % route)
            for name in ("save_0", "save_99", "save_quick", "save_auto"):
                data = json.loads((self.profile / game_id / "saves" / (name + ".json")).read_bytes())
                self.assertEqual(data["data"]["route"], route)
        self.game = self.game.rename(self.base / "改名后的游戏")
        self.identity = self.game / "caesura.game.json"
        self.init = self.game / "scripts/kag/init.lua"
        self.select(A, "重制版", "2.0-rc.1")
        self.script("""
            for _, slot in ipairs({0, 99, -1, -2}) do
                local data = assert(KAG.load_game(slot))
                assert(data.route == "blue" and data.unlockedCG.art)
            end
            assert(KAG.delete_save(0))
            assert(not KAG.save_exists(0))
        """, automatic=sys.platform != "darwin")
        self.select(B)
        self.script("assert(KAG.load_game(0).route == 'green')\n"
                    "assert(KAG.get_save_dir() == 'player://" + B + "/saves/')")
        self.assertEqual(snapshot(self.game / "saves"), supplied)

    def test_legacy_player_remains_relative_and_explicit_import_needs_a_valid_identity(self):
        self.identity.unlink()
        self.script("assert(KAG.get_save_dir() == 'saves/'); "
                    "assert(KAG.save_game(3, {legacy=true}, 'start.ks', 2))", player=False)
        self.assertTrue((self.game / "saves/save_3.json").is_file())
        self.assertEqual(snapshot(self.profile), {})
        self.import_file(self.game / "saves/save_3.json", "IDENTITY_REQUIRED")

    def test_malformed_or_ambiguous_identity_cannot_fall_back_to_shared_saves(self):
        base = json.loads(self.identity.read_bytes())
        for data in (b"{", b"\xff", b"{}" + b" " * 32768,
                     json.dumps(dict(base, gameId=A.upper())).encode(),
                     json.dumps(dict(base, gameId="../../bad")).encode(),
                     json.dumps(dict(base, name="bad\nname")).encode(),
                     json.dumps(dict(base, version="not a version")).encode(),
                     json.dumps(dict(base, schema=2)).encode(),
                     b'{"gameId":"' + B.encode() + b'",' + json.dumps(base).encode()[1:]):
            with self.subTest(size=len(data)):
                self.identity.write_bytes(data)
                code, log = self.launch()
                self.assertEqual(code, 1, log[-1000:])
                self.assertIn("[PlayerProfile] INVALID_IDENTITY", log)
                self.assertFalse((self.game / "saves").exists())
                self.assertEqual(list(self.profile.iterdir()), [])

    def test_explicit_import_preserves_old_bytes_and_is_idempotent_after_upgrade(self):
        for leaf in ("save_2.json", "save_quick.json", "save_auto.json"):
            raw = b'{"timestamp":4,"data":{"legacy":true},"scene":"start.ks","token_index":3}\n'
            source = self.legacy / leaf
            source.write_bytes(raw)
            self.import_file(source, "IMPORTED")
            files = self.profile / A
            self.assertEqual((files / "saves" / leaf).read_bytes(), raw)
            backups = list((files / "legacy-backups").rglob(leaf))
            self.assertEqual(len(backups), 1)
            self.assertEqual(backups[0].read_bytes(), raw)
            self.assertEqual(source.read_bytes(), raw)
            original = snapshot(self.profile)
            self.import_file(source, "ALREADY_IMPORTED")
            self.assertEqual(snapshot(self.profile), original)
            source.write_bytes(b'{"data":{"other":true}}')
            self.import_file(source, "SLOT_CONFLICT")
            self.assertEqual(snapshot(self.profile), original)
            self.assertEqual(source.read_bytes(), b'{"data":{"other":true}}')
        self.select(A, version="2.0")
        self.script("for _, i in ipairs({2,-1,-2}) do assert(KAG.load_game(i).legacy) end")

    def test_legacy_backup_near_windows_path_limit_uses_a_publishable_temporary_name(self):
        # The digest directory and final filename fit the legacy Windows API,
        # but adding the usual process/sequence suffix can exceed MAX_PATH.
        raw = b'{"data":{"route":"kept"}}'
        leaf = "save_auto.json"
        source = self.legacy / leaf
        source.write_bytes(raw)
        digest = hashlib.sha256(raw).hexdigest()
        def backup():
            return self.profile / A / "legacy-backups" / digest
        padding = 241 - len(str(backup()).encode("utf-16-le")) // 2 - 1
        self.assertGreater(padding, 0)
        self.profile = self.profile / ("p" * padding)
        self.profile.mkdir()
        self.assertEqual(len(str(backup() / leaf).encode("utf-16-le")) // 2, 256)
        self.import_file(source, "IMPORTED")
        self.assertEqual(source.read_bytes(), raw)
        self.assertEqual((self.profile / A / "saves" / leaf).read_bytes(), raw)
        self.assertEqual((backup() / leaf).read_bytes(), raw)
        self.assertEqual([p.name for p in backup().iterdir()], [leaf])
        self.import_file(source, "ALREADY_IMPORTED")

    def test_invalid_slots_or_corrupt_legacy_envelopes_are_never_published(self):
        for name, data in (
            ("save_100.json", b'{"data":{}}'), ("save_01.json", b'{"data":{}}'),
            ("custom.json", b'{"data":{}}'), ("save_3.json", b"CAESopaque"),
            ("save_3.json", b'{"schema_version":999,"data":{}}'),
            ("save_3.json", b'{"schema_version":-1,"data":{}}'),
            ("save_3.json", b'{"data":null}'), ("save_3.json", b'{"data":12}'),
            ("save_3.json", b'{"schema_version":5,"data":{"items":[1,null,3]}}'),
            ("save_3.json", b'{"data":{"id":18446744073709551615}}'),
            ("save_3.json", b'{"timestamp":18446744073709551615,"data":{}}'),
            ("save_3.json", b'{"data":{},"data":{"changed":true}}'),
            ("save_3.json", b'{"data":{"key":' + b'[' * 200 + b'0' + b']' * 200 + b'}}'),
            ("save_3.json", b'{"data":{}}' + b' ' * (10 * 1024 * 1024))):
            with self.subTest(slot=name, size=len(data)):
                source = self.legacy / name
                source.write_bytes(data)
                self.import_file(source, "INVALID_LEGACY_SAVE")
                self.assertEqual(source.read_bytes(), data)
                self.assertEqual(snapshot(self.profile), {})

    def test_import_needs_no_game_code_and_does_not_trust_an_occupied_backup(self):
        (self.game / "scripts").rename(self.game / "ignored")
        (self.game / "assets").rmdir()
        source = self.legacy / "save_7.json"
        source.write_bytes(b'{"schema_version":5,"data":{"origin":"before"}}')
        digest = hashlib.sha256(source.read_bytes()).hexdigest()
        backup = self.profile / A / "legacy-backups" / digest / source.name
        backup.parent.mkdir(parents=True)
        backup.write_bytes(b"foreign backup")
        before = snapshot(self.profile)
        self.import_file(source, "IMPORT_FAILED")
        self.assertEqual(snapshot(self.profile), before)
        backup.unlink()
        self.import_file(source, "IMPORTED")
        self.assertEqual(backup.read_bytes(), source.read_bytes())
        self.assertEqual((self.profile / A / "saves" / source.name).read_bytes(), source.read_bytes())

    def test_rejects_aliased_identity_and_host_path_options_in_authoring_mode(self):
        shadow = self.base / "linked.json"
        os.link(self.identity, shadow)
        code, log = self.launch()
        self.assertEqual(code, 1)
        self.assertIn("[PlayerProfile] INVALID_IDENTITY", log)
        shadow.unlink()
        for option in ("--editor-stdio", "--studio-preview-stdio", "--editor"):
            code, log = self.launch(option)
            self.assertEqual(code, 1)
            self.assertIn("[PlayerProfile] PLAYER_ONLY", log)
        self.assertEqual(list(self.profile.iterdir()), [])

    def test_root_redirect_or_linked_slot_never_reaches_another_game(self):
        outside = self.base / "other"
        outside.mkdir()
        (outside / "save_1.json").write_bytes(b'{"data":{"theirs":true}}')
        original = snapshot(outside)
        redirect(outside, self.profile / A)
        self.import_file(outside / "save_1.json", "UNSAFE_PROFILE")
        self.assertEqual(snapshot(outside), original)
        self.select(B)
        saves = self.profile / B / "saves"
        saves.mkdir(parents=True)
        os.link(outside / "save_1.json", saves / "save_1.json")
        self.script("""
            assert(not KAG.save_exists(1))
            assert(not KAG.save_game(1, {bad=true}, 'story.ks', 2))
            assert(not KAG.delete_save(1))
        """)
        self.assertEqual(snapshot(outside), original)
        self.assertTrue((saves / "save_1.json").exists())

    def test_two_concurrent_imports_do_not_clobber_the_same_destination(self):
        self.select(B)
        first, second = self.legacy / "save_2.json", self.base / "save_2.json"
        first.write_bytes(b'{"data":{"route":"first"}}')
        second.write_bytes(b'{"data":{"route":"second"}}')
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda f: self.launch("--import-legacy-save", f), (first, second)))
        self.assertEqual(sorted(r[0] for r in results), [0, 1], results)
        self.assertTrue(any("[PlayerProfile] SLOT_CONFLICT" in log for _, log in results), results)
        actual = (self.profile / B / "saves/save_2.json").read_bytes()
        self.assertIn(actual, (first.read_bytes(), second.read_bytes()))
        self.assertIn(actual, [p.read_bytes() for p in (self.profile / B / "legacy-backups").rglob("save_2.json")])

    def test_disabling_cloud_keeps_the_private_local_store(self):
        self.script("""
            assert(KAG.save_game(8, {route="offline"}, "start.ks", 1))
            assert(KAG.configure_cloud(""))
            assert(KAG.load_game(8).route == "offline")
            assert(KAG.save_game(8, {route="offline2"}, "start.ks", 2))
            assert(KAG.load_game(8).route == "offline2")
        """)
        slot = self.profile / A / "saves/save_8.json"
        self.assertEqual(json.loads(slot.read_bytes())["data"]["route"], "offline2")
        self.assertFalse((self.game / "saves/save_8.json").exists())

    def test_readonly_legacy_files_never_supply_new_player_preferences_or_slots(self):
        originals = {
            "settings/window.lua": b'return {window_title="shared"}',
            "settings/config.lua": b'return {window_title="shared"}',
            "settings/volume.lua": b'return {bgm_volume=0.95}',
            "config/music_room.lua": b'{["not_mine"]=true}',
            "saves/save_0.json": b'{"data":{"route":"other"}}',
        }
        try:
            for leaf, data in originals.items():
                file = self.game / leaf
                file.parent.mkdir(exist_ok=True)
                file.write_bytes(data)
                file.chmod(0o444)
            self.script("""
                assert(config.window_title ~= "shared")
                assert(not KAG.save_exists(0))
                assert(KAG.save_game(0, {route="mine"}, "story.ks", 2))
                assert(config.save_all())
                assert(not _CAESURA_ENGINE.loadPreference("music"))
                assert(not _CAESURA_ENGINE.savePreference("config", {window_width=-800}))
                assert(not _CAESURA_ENGINE.savePreference("config", {window_title="unsafe\\0text"}))
            """)
            for leaf, data in originals.items():
                self.assertEqual((self.game / leaf).read_bytes(), data)
            self.assertEqual(json.loads((self.profile / A / "saves/save_0.json").read_bytes())["data"]["route"], "mine")
        finally:
            for leaf in originals:
                file = self.game / leaf
                if file.is_file():
                    file.chmod(0o600)

    def test_profile_settings_and_favorites_are_data_not_lua_code(self):
        self.script("""
            local host = assert(_CAESURA_ENGINE)
            assert(not host.savePreference("../a", {bad=true}))
            assert(not host.savePreference("config", {bad={nested=true}}))
            assert(not host.savePreference("config", {wrong=function() end}))
            assert(not host.savePreference("music", {bad="yes"}))
            config.window_title = "作品 A"
            config.bgm_volume = 0.35
            assert(config.save_all())
            assert(config.save_window_settings())
            package.loaded.backend = {}
            package.loaded.audio = {}
            package.loaded.fileutil = {}
            package.loaded["kag.operation"] = {}
            local room = require("music_room")
            assert(room.favorite("track"))
            assert(host.loadPreference("music").track)
            local system = require("system")
            assert(not system.save_config({text_speed=12}, "../outside.lua"))
            assert(system.save_config({text_speed=12}, "settings/config.lua"))
            assert(system.load_config("settings/config.lua").text_speed == 12)
        """)
        self.assertFalse((self.game / "settings/config.lua").exists())
        config_file = self.profile / A / "settings/config.json"
        self.assertEqual(json.loads(config_file.read_bytes())["window_title"], "作品 A")
        self.select(B)
        self.script("""
            config.load_all()
            assert(config.window_title ~= "作品 A")
            assert(not _CAESURA_ENGINE.loadPreference("music"))
        """)
        self.select(A, "改名", "2.0")
        self.script("config.load_all(); assert(config.window_title == '作品 A' and config.bgm_volume == 0.35)")
        config_file.write_bytes(b'error("CONFIG_MUST_NOT_RUN")')
        # A corrupt main file falls back to this same player's verified
        # window data, without executing either old or new configuration text.
        self.script("config.load_all(); assert(config.window_title == '作品 A' and config.bgm_volume ~= 0.35)")
        self.assertEqual(config_file.read_bytes(), b'error("CONFIG_MUST_NOT_RUN")')


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", type=Path, required=True)
    args, suite = parser.parse_known_args()
    EXE = args.engine.resolve(strict=True)
    unittest.main(argv=[sys.argv[0], *suite], verbosity=2)
