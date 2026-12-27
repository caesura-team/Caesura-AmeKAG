"""Validate independent Android/iOS author projects without a device or signing key."""
import hashlib
import json
from pathlib import Path
import plistlib
import struct
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_studio_player_distribution as fixture
import studio_android_unsigned as builder
import studio_mobile_project as mobile


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


class MobileTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="caesura-mobile-")
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name).resolve()
        self.factory = fixture.DistributionTests("test_native_ledger_identity_and_non_default_entry")
        self.factory.base, self.factory.count = self.base, 0
        self.archive, self.digest, _ = self.factory.fixture(mutate=lambda f: f.update({
            "assets/bg/下雨.png": b"bg", "cache/ksc/first.ksc": b"desktop bytecode"}))
        self.params = dict(archive=self.archive, sha256=self.digest, work=self.base / "work",
                           output=self.base / "project", build_number=12)

    def make(self, platform, **changes):
        options = {**self.params, "platform": platform, **changes}
        result = mobile.build_mobile_project(**options)
        self.assertTrue(result["ok"])
        self.assertEqual(result["gameId"], fixture.GAME)
        self.assertEqual(result["sourceSha256"], self.digest)
        self.assertEqual(result["checks"]["device"], "not_run")
        self.assertEqual(sha(self.archive), self.digest)
        return result

    def test_android_export_declares_project_repositories_for_aapt2(self):
        self.make("android")
        project = self.params["output"]
        # AGP resolves AAPT2 for the app, outside buildscript.repositories.
        settings = project / "settings.gradle"
        self.assertRegex(settings.read_text("utf8"),
                         r"dependencyResolutionManagement\s*\{\s*repositories\s*\{"
                         r"\s*google\(\)\s*;?\s*mavenCentral\(\)\s*\}\s*\}")
        manifest = json.loads((project / "CaesuraMobile.json").read_bytes())
        self.assertEqual(manifest["files"]["settings.gradle"], sha(settings))

    def test_android_application_id_does_not_replace_the_jni_bridge_class(self):
        result = self.make("android")
        project = self.params["output"]
        main = project / "app/src/main"
        gradle = (project / "app/build.gradle").read_text("utf8")
        self.assertIn('applicationId "' + result["applicationId"] + '"', gradle)
        self.assertIn("versionCode 12", gradle)
        self.assertIn('versionName "1.2-rc.1"', gradle)
        self.assertIn("signingConfig null", gradle)
        self.assertNotIn("System.getenv", gradle)
        self.assertFalse(result["runtimeReady"])
        readme = (project / "README.md").read_text("utf8")
        self.assertIn("选择 Android 运行库", readme)
        self.assertIn("--runtime-sha256", readme)
        self.assertIn("--android-runtime", readme)
        self.assertIn("jniLibs", readme)
        self.assertNotIn(":app:assemble", readme)
        self.assertNotIn(":app:bundleRelease", readme)
        activity = (main / "java/com/caesura/app/MainActivity.java").read_text("utf8")
        self.assertIn("package com.caesura.app;", activity)
        self.assertIn("nativeOnAudioFocusChanged", activity)
        self.assertNotIn("deleteRecursive", activity)
        self.assertIn("--resource-root", activity)
        self.assertIn("--player-data-root", activity)
        self.assertTrue((main / "java/org/libsdl/app/SDLActivity.java").is_file())
        index = main / "assets/game/index.json"
        self.assertIn(sha(index), activity)
        manifest = json.loads(index.read_bytes())
        self.assertEqual(manifest["entry"], fixture.ENTRY)
        self.assertEqual(manifest["boot"], fixture.BOOT)
        self.assertEqual(manifest["gameId"], fixture.GAME)
        for row in manifest["files"]:
            asset = main / "assets/game/data" / row["sha256"]
            self.assertEqual(sha(asset), row["sha256"])
            self.assertEqual(asset.stat().st_size, row["size"])
            if row["path"] == "BUILD-INFO.json":
                data = json.loads(asset.read_bytes())
                self.assertEqual(data["host"]["os"], "Android")
                self.assertEqual(data["engine_binary"], "libCaesuraAmeKAG.so")
                self.assertEqual(data["sourceSha256"], self.digest)
        names = {item["path"] for item in manifest["files"]}
        self.assertIn(fixture.ENTRY, names)
        self.assertIn("assets/bg/下雨.png", names)
        self.assertIn("scripts/studio_preview_layers.lua", names)
        self.assertNotIn("CaesuraAmeKAG.exe", names)
        self.assertNotIn("cache/ksc/first.ksc", names)
        self.assertNotIn("demo/entry.lua", names)
        android = "{http://schemas.android.com/apk/res/android}"
        root = ET.parse(main / "AndroidManifest.xml").getroot()
        self.assertEqual(root.find("application/activity").get(android + "name"), "com.caesura.app.MainActivity")
        self.assertFalse(any("INTERNET" in item.get(android + "name", "") for item in root.findall("uses-permission")))
        self.assertTrue((main / "res/mipmap-xxxhdpi/ic_launcher.png").is_file())

    def test_ios_contains_authored_resources_and_an_unsigned_xcode_generation_entry(self):
        result = self.make("ios")
        project = self.params["output"]
        manifest = json.loads((project / "CaesuraMobile.json").read_bytes())
        info = plistlib.loads((project / "Info.plist").read_bytes())
        self.assertEqual(info["CFBundleIdentifier"], result["applicationId"])
        self.assertEqual(info["CFBundleDisplayName"], fixture.IDENTITY["name"])
        self.assertEqual(info["CFBundleVersion"], "12")
        self.assertEqual(manifest["gameId"], fixture.GAME)
        resources = project / "Resources"
        metadata = json.loads((resources / "CaesuraPlayer.json").read_bytes())
        self.assertEqual(metadata, dict(schema=1, entry=fixture.ENTRY, boot=fixture.BOOT,
                                        sourceSha256=self.digest, gameId=fixture.GAME))
        game = resources / "CaesuraGame"
        self.assertTrue((game / fixture.ENTRY).is_file())
        self.assertEqual(json.loads((game / "BUILD-INFO.json").read_bytes())["host"]["os"], "iOS")
        self.assertFalse((game / "demo").exists())
        self.assertFalse((game / "cache").exists())
        self.assertFalse((game / "CaesuraAmeKAG.exe").exists())
        self.assertTrue((game / "assets/bg/下雨.png").is_file())
        self.assertIn("CAESURA_APPLE_GAME_PROJECT", (project / "CMakeLists.txt").read_text("utf8"))
        self.assertTrue((project / "Assets.xcassets/AppIcon.appiconset/Contents.json").is_file())
        self.assertNotIn(str(self.base), json.dumps(manifest, ensure_ascii=False))

    def fake_runtime(self):
        folder = self.base / "runtime"
        folder.mkdir()
        for name in ("libSDL3.so", "libCaesuraAmeKAG.so"):
            data = bytearray(fixture.engine_image("Linux"))
            struct.pack_into("<HH", data, 16, 3, 183)
            (folder / name).write_bytes(bytes(data) + name.encode())
        return folder

    def test_release_checks_load_segments_in_both_libraries_before_starting_tools(self):
        # The two libraries have independent headers. A good first segment
        # must not hide a later segment requiring a smaller page.
        def image(alignment=16384, offset=0, count=2):
            identity = b"\x7fELF\x02\x01\x01" + bytes(9)
            head = struct.pack("<16sHHIQQQIHHHHHH", identity, 3, 183, 1, 0, 64, 0, 0,
                               64, 56, count, 0, 0, 0)
            first = struct.pack("<II6Q", 1, 5, 0, 0, 0, 64, 64, 16384)
            second = struct.pack("<II6Q", 1, 6, offset, 65536, 0, 24, 32, alignment)
            return head + first + second

        libs = self.fake_runtime()
        # This empty SDK is the next independent check. No tool can run.
        cases = [
            ("release", image(), image(65536), "TOOLS_NOT_FOUND"),
            ("debug", image(4096), image(4096), "TOOLS_NOT_FOUND"),
            ("release", image(4096), image(), "ANDROID_PAGE_ALIGNMENT"),
            ("release", image(), image(4096), "ANDROID_PAGE_ALIGNMENT"),
            ("release", image(), image(24576), "ANDROID_PAGE_ALIGNMENT"),
            ("release", image(offset=8), image(), "ANDROID_PAGE_ALIGNMENT"),
            ("release", image(count=0), image(), "ANDROID_PAGE_ALIGNMENT"),
            ("release", image(count=3), image(), "ANDROID_PAGE_ALIGNMENT"),
        ]
        for i, (mode, engine, sdl, expected) in enumerate(cases):
            with self.subTest(case=i, mode=mode):
                (libs / "libCaesuraAmeKAG.so").write_bytes(engine)
                (libs / "libSDL3.so").write_bytes(sdl)
                path = self.base / f"project-{i}"
                result = self.make("android", android_runtime=libs, runtime_sha256=mobile.runtime_digest(libs),
                                   work=self.base / f"export-{i}", output=path)
                manifest = json.loads((path / "CaesuraMobile.json").read_bytes())
                self.assertIs(manifest.get("runtime16KiB"), i == 0)
                gradle = (path / "app/build.gradle").read_text("utf8")
                self.assertIn("preReleaseBuild", gradle)
                self.assertNotIn("@@RELEASE_LIBRARIES@@", gradle)
                readme = (path / "README.md").read_text("utf8")
                self.assertIn(":app:assembleDebug", readme)
                self.assertEqual(":app:assembleRelease" in readme, i == 0)
                self.assertEqual(":app:bundleRelease" in readme, i == 0)
                if i == 0:
                    for name in mobile.JNI:
                        self.assertIn(sha(libs / name), gradle)
                else:
                    self.assertIn("def approved = [:]", gradle)
                out = self.base / f"out-{i}"
                with self.assertRaises(builder.AndroidBuildError) as error:
                    builder.assemble_unsigned(project=path, project_sha256=result["projectSha256"], mode=mode,
                                              sdk=self.base, jdk=self.base, bundletool=self.base / "no-tools",
                                              tools_sha256="0" * 64, work=self.base / f"build-{i}", output=out)
                self.assertEqual(error.exception.code, expected)
                self.assertFalse(out.exists())

    def test_runtime_must_be_the_reviewed_android_arm64_pair(self):
        folder = self.fake_runtime()
        fingerprint = mobile.runtime_digest(folder)
        result = self.make("android", android_runtime=folder, runtime_sha256=fingerprint)
        self.assertTrue(result["runtimeReady"])
        self.assertEqual(result["runtimeSha256"], fingerprint)
        self.assertIn(fingerprint, (self.params["output"] / "README.md").read_text("utf8"))
        native = self.params["output"] / "app/src/main/jniLibs/arm64-v8a"
        self.assertEqual({p.name: sha(p) for p in native.iterdir()}, {p.name: sha(p) for p in folder.iterdir()})
        (folder / "libCaesuraAmeKAG.so").write_bytes(fixture.engine_image("Linux"))
        with self.assertRaises(mobile.MobileError):
            self.make("android", android_runtime=folder, runtime_sha256=fingerprint,
                      work=self.base / "work2", output=self.base / "new")
        self.assertFalse((self.base / "new").exists())

    def test_independent_games_and_renamed_upgrades_keep_the_correct_application_identifier(self):
        first = self.make("android")
        for index, game_id in enumerate((fixture.GAME, "dfbe06fe-6062-4644-8c40-3f71d5fb709a")):
            def mutate(files):
                for name in ("BUILD-INFO.json", "caesura.game.json", "projects/night/caesura.project.json"):
                    doc = json.loads(files[name])
                    (doc["identity"] if name == "BUILD-INFO.json" else doc).update(
                        name="新名称 & <作品> '100%'", gameId=game_id, version="2.0")
                    files[name] = fixture.document(doc)
            archive, digest, _ = self.factory.fixture(mutate=mutate)
            output = self.base / f"next-{index}.zip"
            result = mobile.build_mobile_project(archive=archive, sha256=digest, platform="android",
                                                 work=self.base / f"next-{index}", output=output, build_number=13)
            self.assertEqual(result["gameId"], game_id)
            self.assertEqual(result["applicationId"] == first["applicationId"], game_id == fixture.GAME)
            with zipfile.ZipFile(output) as delivered:
                self.assertIsNone(delivered.testzip())
                strings = ET.fromstring(delivered.read("app/src/main/res/values/strings.xml"))
                self.assertIn("新名称 & <作品>", strings.find("string").text)
                self.assertFalse(any(p.endswith((".exe", ".key", ".keystore", ".p12")) for p in delivered.namelist()))

    def test_refuses_existing_products_and_invalid_numbers_before_publication(self):
        output = self.params["output"]
        for bad in (0, True, -1, 2100000001):
            with self.assertRaises(mobile.MobileError):
                self.make("android", build_number=bad, work=self.base / ("invalid-" + str(bad)))
            self.assertFalse(output.exists())
        output.mkdir()
        (output / "mine.txt").write_text("user", encoding="utf-8")
        with self.assertRaises(mobile.MobileError) as error:
            self.make("ios")
        self.assertEqual(error.exception.code, "OUTPUT_EXISTS")
        self.assertEqual((output / "mine.txt").read_bytes(), b"user")

    def test_no_silent_desktop_fallback_for_missing_identity_and_platform_only_assets(self):
        for i, change in enumerate((lambda files: files.pop("caesura.game.json"),
                                    lambda files: files.update({"shaders/example.metallib": b"desktop binary"}))):
            source, digest, _ = self.factory.fixture(mutate=change)
            with self.assertRaises(mobile.MobileError):
                self.make("android", archive=source, sha256=digest, work=self.base / f"invalid-{i}")
            self.assertFalse(self.params["output"].exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)
