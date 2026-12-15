"""Author-game distribution checks. Synthetic package bytes never run as tools."""
import hashlib
import json
import os
from pathlib import Path
import plistlib
import stat
import struct
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile
import zlib

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import studio_player_distribution as dist
from studio_player_icons import PlayerIcon


GAME = "39e0132f-e97b-44a2-a6dc-fbe1d2b6e064"
IDENTITY = dict(name="观潮 🎵", version="1.2-rc.1", gameId=GAME)
ENTRY = "projects/night/chapters/first.ks"
BOOT = "projects/night/caesura-boot.lua"
ICON = ROOT / "assets/icon-512.png"


def sha(data):
    return hashlib.sha256(data).hexdigest()


def document(data):
    return json.dumps(data, ensure_ascii=False).encode("utf-8")


def engine_image(host):
    header = bytearray(192)
    if host == "Windows":
        header[:2] = b"MZ"
        struct.pack_into("<I", header, 60, 96)
        header[96:102] = b"PE\0\0\x64\x86"
    elif host == "Linux":
        header[:6] = b"\x7fELF\x02\x01"
        struct.pack_into("<H", header, 18, 62)
    else:
        header[:8] = b"\xcf\xfa\xed\xfe\x0c\x00\x00\x01"
    return bytes(header)


def game_files(host):
    binary = "CaesuraAmeKAG.exe" if host == "Windows" else "CaesuraAmeKAG"
    engine = engine_image(host)
    capabilities = {"passed": True, "profile": {"binary_sha256": sha(engine)}}
    info = dict(kind="caesura-game-only", schema=1, identity=IDENTITY, game="night",
                host={"os": host}, engine_binary=binary, entry_scene=ENTRY, boot_script=BOOT,
                runtime_libs=[], dev_mode=False, capabilities=capabilities)
    return {
        "caesura.game.json": document({"schema": 1, **IDENTITY}),
        "projects/night/caesura.project.json": document(IDENTITY),
        "BUILD-INFO.json": document(info),
        "HOW-TO-PLAY.txt": b"Read me",
        "scripts/config.lua": b'config.dev_mode = false\nconfig.entry_script = "../projects/night/caesura-boot.lua"\n',
        "scripts/kag/init.lua": b"return {}",
        "scripts/studio_preview_layers.lua": b"return {}",
        "assets/fonts/NotoSansCJKsc-Regular.otf": b"font fixture",
        "assets/fonts/LICENSE-NotoSansCJK.txt": b"license",
        ENTRY: b"*start\n",
        BOOT: ('local GAME_ROOT  = "projects/night"\nlocal STORY_PATH = "' + ENTRY + '"\n').encode(),
        binary: engine,
    }


class DistributionTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="caesura-delivery-")
        self.addCleanup(directory.cleanup)
        self.base = Path(directory.name).resolve()
        self.count = 0

    def fixture(self, host="Windows", *, mutate=None, corrupt=False, link=False):
        self.count += 1
        files = game_files(host)
        if mutate:
            mutate(files)
        folders = {part.as_posix() for name in files for part in Path(name).parents if str(part) != "."}
        ledger = dict(schema=1, kind="caesura-native-output",
                      files={name: sha(data) for name, data in files.items()},
                      directories=sorted(folders | {"saves", "logs", "settings"}))
        files[".caesura-output.json"] = document(ledger)
        if corrupt:
            files[ENTRY] = b"changed after review"
        archive = self.base / f"candidate-{self.count}.zip"
        with zipfile.ZipFile(archive, "x", zipfile.ZIP_DEFLATED) as stream:
            for name, data in files.items():
                item = zipfile.ZipInfo(archive.stem + "/" + name)
                item.create_system = 3
                item.external_attr = (stat.S_IFREG | (0o755 if name.startswith("CaesuraAmeKAG") else 0o644)) << 16
                if link and name == ENTRY:
                    item.external_attr = (stat.S_IFLNK | 0o777) << 16
                    data = b"../caesura-boot.lua"
                stream.writestr(item, data)
        return archive, sha(archive.read_bytes()), self.base / ("work-" + str(self.count))

    def prepared(self, *args, **kwargs):
        archive, fingerprint, work = self.fixture(*args, **kwargs)
        return dist.prepare_source(archive, fingerprint, work)

    def test_native_ledger_identity_and_non_default_entry(self):
        package = self.prepared()
        self.assertEqual(package.identity, IDENTITY)
        self.assertEqual(package.entry, ENTRY)
        self.assertEqual(package.boot, BOOT)
        self.assertIn("scripts/studio_preview_layers.lua", package.files)
        self.assertEqual((package.root / ENTRY).read_bytes(), b"*start\n")
        package.verify_stable()
        archive, digest, work = self.fixture()
        renamed = archive.rename(self.base / "released.zip")
        independently_named = dist.prepare_source(renamed, digest, work)
        self.assertEqual(independently_named.entry, ENTRY)
        independently_named.verify_stable()

    def test_a_zip_receipt_is_not_authority_for_edited_files_or_projects(self):
        archive, _, work = self.fixture()
        with self.assertRaises(dist.DistributionError) as failed:
            dist.prepare_source(archive, "0" * 64, work)
        self.assertEqual(failed.exception.code, "SOURCE_CHANGED")
        for corruption in (dict(corrupt=True), dict(link=True),
                           dict(mutate=lambda files: files.pop(ENTRY)),
                           dict(mutate=lambda files: files.update({"tools/worker.exe": b"MZ"})),
                           dict(mutate=lambda files: files.update({"scripts/macos_launch_services.swift": b"dev"})),
                           dict(mutate=lambda files: files.update({"scripts/dev_mode.lua": b"dev"})),
                           dict(mutate=lambda files: files.update({"projects/night/plugin.dll": b"dll"})),
                           dict(mutate=lambda files: files.update({"assets/bg/.caesura-studio-tx-secret.png": b"private"})),
                           dict(mutate=lambda files: files.update({"scripts/config.lua": b"config.dev_mode = true"})),
                           dict(mutate=lambda files: files.update({"caesura.game.json": document(dict(IDENTITY, schema=2))})),
                           dict(mutate=lambda files: files.update({"projects/night/caesura.project.json":
                                                                  document(dict(IDENTITY, name="other"))})),
                           dict(mutate=lambda files: files.update({BOOT: b'local STORY_PATH = "other.ks"'})),
                           dict(mutate=lambda files: files.update({"CaesuraAmeKAG.exe": b"MZ unapproved"}))):
            with self.subTest(index=self.count):
                with self.assertRaises(dist.DistributionError):
                    self.prepared(**corruption)

    def test_staged_change_or_changed_source_invalidates_the_same_attempt(self):
        for original in (False, True):
            archive, fingerprint, work = self.fixture()
            prepared = dist.prepare_source(archive, fingerprint, work)
            edited = archive if original else prepared.root / ENTRY
            edited.write_bytes(b"foreign")
            with self.assertRaises(dist.DistributionError) as failed:
                prepared.verify_stable()
            self.assertEqual(failed.exception.code, "SOURCE_CHANGED")
            self.assertEqual(edited.read_bytes(), b"foreign")

    def test_windows_script_installs_to_a_new_version_without_erasing_profiles(self):
        package = self.prepared()
        script = dist.windows_script(package)
        self.assertIn(GAME, script)
        self.assertIn("RequestExecutionLevel user", script)
        self.assertIn("StdUtils::HashFile", script)
        self.assertIn("SHA2-256", script)
        self.assertIn("studio_preview_layers.lua", script)
        self.assertIn("CreateShortcut", script)
        self.assertIn("WriteUninstaller", script)
        self.assertIn("Rename ", script)
        self.assertNotIn("RMDir /r", script)
        self.assertNotIn("$APPDATA", script)
        self.assertNotIn("ExecWait", script)
        self.assertNotIn(str(self.base), script)
        for name in ("projects/night/" + "$" + "{danger}.ks", "projects/night/path!name.ps1"):
            with self.assertRaises(dist.DistributionError):
                dist.windows_script(self.prepared(mutate=lambda files: files.update({name: b"data"})))

    def test_installer_payload_verification_checks_hashes_after_decompression(self):
        def fake(body):
            # Model the pinned compiler's non-solid DEFLATE data blocks.
            # No executable is launched, and a fresh CRC alone cannot
            # authorize an incorrect file in the player inventory.
            stream = bytearray()
            for raw in (b"header", b"compiler", b"first", b"plugin", body, b"icon", b"patch", b"uninstall"):
                block = zlib.compress(raw)[2:-4]
                stream.extend(struct.pack("<I", len(block) | 0x80000000) + block)
            section = struct.pack("<II12sII", 0, 0xDEADBEEF, b"NullsoftInst", 6, len(stream) + 32) + stream
            return b"MZ".ljust(512, b"\0") + section + struct.pack("<I", zlib.crc32(section))

        path = self.base / "fake.exe"
        original = fake(b"second")
        expected = [sha(b"first"), sha(b"second")]
        with patch.object(dist, "NSIS_SYSTEM", sha(b"compiler")), patch.object(dist, "STDUTILS", sha(b"plugin")):
            path.write_bytes(original)
            dist.verify_windows_payload(path, expected, sha(b"icon"))
            for data in (original[:-4], original[:-1] + bytes([original[-1] ^ 1]), fake(b"edits")):
                path.write_bytes(data)
                with self.assertRaises(dist.DistributionError):
                    dist.verify_windows_payload(path, expected, sha(b"icon"))

    def test_late_output_race_cannot_replace_an_existing_product(self):
        source = self.base / "private.exe"
        output = self.base / "new.exe"
        source.write_bytes(b"reviewed candidate")
        with self.assertRaises(dist.DistributionError):
            dist._publish(source, output, sha(source.read_bytes()), lambda: output.write_bytes(b"another process"))
        self.assertEqual(output.read_bytes(), b"another process")
        self.assertEqual(source.read_bytes(), b"reviewed candidate")
        self.assertEqual(set(self.base.iterdir()), {source, output})

    def test_native_layouts_do_not_depend_on_a_demo_or_authoring_helper(self):
        linux = self.prepared("Linux")
        desktop = dist.linux_desktop(linux)
        self.assertIn("Name=" + IDENTITY["name"], desktop)
        self.assertIn("Icon=com.caesura.game." + GAME, desktop)
        self.assertIn("Exec=AppRun", desktop)
        app = self.prepared("Darwin")
        info, launch = dist.apple_metadata(app)
        self.assertEqual(info["CFBundleIdentifier"], "com.caesura.game." + GAME)
        self.assertEqual(info["CFBundleDisplayName"], IDENTITY["name"])
        self.assertEqual(plistlib.loads(plistlib.dumps(info)), info)
        self.assertEqual(launch, dict(schema=1, gameId=GAME, entry=ENTRY, boot=BOOT, sourceSha256=app.sha256))
        layout = dist.finder_layout("观潮 🎵.app")
        self.assertIn("观潮 🎵.app".encode("utf-16be"), layout)
        self.assertIn("Applications".encode("utf-16be"), layout)
        self.assertNotIn("Caesura.app".encode("utf-16be"), layout)

    def test_publication_cannot_replace_an_old_product_or_publish_partial_bytes(self):
        archive, digest, work = self.fixture()
        output = self.base / "existing.exe"
        output.write_bytes(b"previous release")
        with self.assertRaises(dist.DistributionError) as failed:
            dist.build_distribution(archive=archive, sha256=digest, format="windows-installer",
                                    work=work, output=output)
        self.assertEqual(failed.exception.code, "OUTPUT_EXISTS")
        self.assertEqual(output.read_bytes(), b"previous release")
        with self.assertRaises(dist.DistributionError):
            dist.build_distribution(archive=archive, sha256=digest, format="windows-installer",
                                    work=self.base / "blocked", output=self.base / "new.exe")
        self.assertFalse((self.base / "new.exe").exists())
        self.assertEqual(sha(archive.read_bytes()), digest)

    def test_rejects_unknown_local_tools_before_launch(self):
        host = {"win32": "Windows", "linux": "Linux"}.get(sys.platform, "Windows")
        key, suffix = ("windows-installer", ".exe") if host == "Windows" else ("linux-appimage", ".AppImage")
        archive, digest, work = self.fixture(host)
        output = self.base / ("game" + suffix)
        forged = self.base / "tools"
        forged.mkdir()
        (forged / "makensis.exe").write_bytes(b"MZ")
        with patch("subprocess.run", side_effect=AssertionError("untrusted executable")):
            with self.assertRaises(dist.DistributionError) as failure:
                dist.build_distribution(archive=archive, sha256=digest, format=key,
                                        work=work, output=output, tool_root=forged)
        self.assertIn(failure.exception.code, ("TOOL_MISMATCH", "TOOLS_NOT_FOUND", "HOST_UNSUPPORTED"))
        self.assertFalse(output.exists())

    def test_icon_conversion_is_bounded_and_does_not_execute_any_decoder(self):
        png = ICON.read_bytes()
        with patch("subprocess.run", side_effect=AssertionError("external decoder")):
            icon = PlayerIcon(png)
            self.assertTrue(icon.ico().startswith(b"\0\0\1\0"))
            icns = icon.icns()
            self.assertEqual(icns[:4], b"icns")
            self.assertEqual(int.from_bytes(icns[4:8], "big"), len(icns))
            result = icon.png(256)
            self.assertEqual(struct.unpack(">II", result[16:24]), (256, 256))
            PlayerIcon(result)
            for raw in (b"bad", png[:-4], png + b"tail", png[:20] + b"\xff" + png[21:]):
                with self.assertRaises(ValueError):
                    PlayerIcon(raw)


if __name__ == "__main__":
    unittest.main(verbosity=2)
