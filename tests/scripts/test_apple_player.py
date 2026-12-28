"""Local Apple player checks. A fixture pass is not a device run."""
import json
from pathlib import Path
import plistlib
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
from apple_ios_target import deployment_target
from verify_apple_player import RESOURCE_MANIFEST, verify


class ApplePlayerTest(unittest.TestCase):
    def test_neo_runtime_manifest_uses_exact_checkout_files_and_license(self):
        names = RESOURCE_MANIFEST.read_text(encoding="utf-8").splitlines()
        self.assertEqual(names, sorted(set(names)))
        self.assertIn("LICENSE", names)
        self.assertIn("demo/galgame_demo.Ksn", names)
        self.assertIn("scripts/demo_story.Ksn", names)
        root = Path(__file__).resolve().parents[2]
        for name in names:
            file = root / name
            self.assertTrue(file.is_file() and not file.is_symlink(), name)
            self.assertIn(file.name, [p.name for p in file.parent.iterdir()])

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def test_deployment_uses_the_selected_sdk_and_retains_the_engine_minimum(self):
        settings = self.root / "SDKSettings.json"
        settings.write_text(json.dumps({"SupportedTargets": {
            "iphoneos": {"MinimumDeploymentTarget": "15.0"},
            "iphonesimulator": {"MinimumDeploymentTarget": "9.0"}
        }}), encoding="utf-8")
        self.assertEqual(deployment_target(self.root, "iphoneos"), "15.0")
        self.assertEqual(deployment_target(self.root, "iphonesimulator"), "14.0")
        settings.write_text('{"SupportedTargets":{"iphoneos":{"MinimumDeploymentTarget":"latest"}}}',
                            encoding="utf-8")
        with self.assertRaises(ValueError):
            deployment_target(self.root, "iphoneos")

    def make_bundle(self, ios):
        app = self.root / ("iOS.app" if ios else "macOS.app")
        root = app if ios else app / "Contents"
        binary = (root if ios else root / "MacOS") / "Player"
        binary.parent.mkdir(parents=True)
        binary.write_bytes(b"binary fixture")
        resources = (root if ios else root / "Resources") / "CaesuraContent"
        info = {"CFBundleExecutable": "Player", "CFBundleIdentifier": "org.example.player",
                "CFBundleVersion": "1", "CFBundleShortVersionString": "1.1.0"}
        if ios:
            info.update(UIDeviceFamily=[1, 2], UILaunchScreen={}, UIApplicationSupportsIndirectInputEvents=True,
                        UISupportedInterfaceOrientations=[
                "UIInterfaceOrientationLandscapeLeft", "UIInterfaceOrientationLandscapeRight"])
        (root / "Info.plist").write_bytes(plistlib.dumps(info))
        for name in RESOURCE_MANIFEST.read_text(encoding="utf-8").splitlines():
            file = resources / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(b"fixture")
        return app, resources

    def test_actual_products_require_resources_inside_the_bundle(self):
        for ios in (False, True):
            with self.subTest(ios=ios):
                app, resources = self.make_bundle(ios)
                verify(app, ios)
                (resources / "scripts").rename(self.root / (app.name + "-external"))
                with self.assertRaisesRegex(ValueError, "scripts/config.lua"):
                    verify(app, ios)

    def test_missing_second_scene_cannot_pass_the_check(self):
        app, resources = self.make_bundle(True)
        (resources / "assets/bg/hana.png").unlink()
        with self.assertRaisesRegex(ValueError, "assets/bg/hana.png"):
            verify(app, True)

    def test_demo_script_cannot_be_omitted(self):
        app, resources = self.make_bundle(False)
        (resources / "demo/galgame_demo.Ksn").unlink()
        with self.assertRaisesRegex(ValueError, "demo/galgame_demo.Ksn"):
            verify(app, False)

    def test_unlisted_resource_cannot_pass_the_check(self):
        app, resources = self.make_bundle(False)
        (resources / "assets/local-debug.json").write_text("{}", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "assets/local-debug.json"):
            verify(app, False)

    def test_ios_input_and_executable_must_belong_to_the_player(self):
        app, _ = self.make_bundle(True)
        info = plistlib.loads((app / "Info.plist").read_bytes())
        del info["UIApplicationSupportsIndirectInputEvents"]
        (app / "Info.plist").write_bytes(plistlib.dumps(info))
        with self.assertRaisesRegex(ValueError, "indirect input"):
            verify(app, True)
        info["UIApplicationSupportsIndirectInputEvents"] = True
        outside = self.root / "outside"
        outside.write_bytes(b"binary fixture")
        info["CFBundleExecutable"] = "../outside"
        (app / "Info.plist").write_bytes(plistlib.dumps(info))
        with self.assertRaisesRegex(ValueError, "player executable"):
            verify(app, True)

    def test_ios_requires_both_device_families(self):
        app, _ = self.make_bundle(True)
        plist = app / "Info.plist"
        info = plistlib.loads(plist.read_bytes())
        for families in ([], [1], [2], ["1", "2"], [True, 2]):
            with self.subTest(families=families):
                info["UIDeviceFamily"] = families
                plist.write_bytes(plistlib.dumps(info))
                with self.assertRaisesRegex(ValueError, "iPhone and iPad"):
                    verify(app, True)

    def test_signing_material_cannot_hide_outside_the_content_tree(self):
        app, _ = self.make_bundle(False)
        (app / "Contents/Resources/development.mobileprovision").write_bytes(b"fixture")
        with self.assertRaisesRegex(ValueError, "Unsafe player resource"):
            verify(app, False)

    def test_profiles_are_only_permitted_at_the_ios_signing_location(self):
        app, resources = self.make_bundle(True)
        (app / "embedded.mobileprovision").write_bytes(b"fixture")
        verify(app, True)
        (resources / "assets/secret.p12").write_bytes(b"fixture")
        with self.assertRaisesRegex(ValueError, "Unsafe player resource"):
            verify(app, True)

    def test_legacy_fixture_copies_at_the_bundle_root_are_rejected(self):
        app, _ = self.make_bundle(True)
        for name in ("assets", "scripts", "demo"):
            with self.subTest(name=name):
                (app / name).mkdir()
                with self.assertRaisesRegex(ValueError, "fixture"):
                    verify(app, True)
                (app / name).rmdir()

    def test_developer_files_are_not_part_of_the_player(self):
        app, resources = self.make_bundle(True)
        (resources / "projects").mkdir()
        with self.assertRaisesRegex(ValueError, "author projects"):
            verify(app, True)


if __name__ == "__main__":
    unittest.main()
