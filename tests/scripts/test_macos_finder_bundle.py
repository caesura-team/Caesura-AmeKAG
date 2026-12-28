"""Filesystem contracts. Only the native macOS lane exercises Apple tools and launch."""
import os
from pathlib import Path
import plistlib
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
MCP_GUIDE = Path("docs/guides/engine-mcp.md")
sys.path.insert(0, str(ROOT / "scripts"))
import macos_finder_bundle as finder
from package_verification import inspect_inventory, PackageVerificationError

BUILD = {
    "schema": "caesura.package-build.v1", "platform": "macos",
    "configuration": "Release", "version": "1.2.1", "archive_basename": "CaesuraAmeKAG-1.2.1-Darwin-arm64",
    "engine_relative_path": "CaesuraAmeKAG", "lua_relative_path": "external/lua/lua",
    "required_configuration": {"schema": 1, "sdl_linkage": "static", "sdl_libraries": [],
                               "ffmpeg": False, "steam": False, "live2d": False},
}


def put(root, name, content=b"fixture"):
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content)
    return path


class FinderBundleTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="Caesura installation ")
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.stage = self.base / "DragNDrop" / BUILD["archive_basename"]
        for name in ("CaesuraAmeKAG", "external/lua/lua", "scripts/config.lua", "scripts/kag/init.lua",
                     "assets/fonts/NotoSansCJKsc-Regular.otf", "demo/entry.lua", "demo/galgame_demo.Ksn",
                     "tools/project_templates/manifest.json",
                     "web-editor/dist/index.html", "assets/icon-512.png", "projects/.gitkeep"):
            put(self.stage, name, name.encode())
        put(self.stage, MCP_GUIDE, (ROOT / MCP_GUIDE).read_bytes())
        (self.stage / "CaesuraAmeKAG").chmod(0o755)
        (self.stage / "external/lua/lua").chmod(0o755)
        self.app = self.stage / "Caesura.app"
        self.contents = self.app / "Contents"
        self.resources = self.contents / "Resources/CaesuraContent"

    def build(self, metadata=BUILD):
        def icon(source, output):
            self.assertEqual(source.read_bytes(), b"assets/icon-512.png")
            output.write_bytes(b"icns\0\0\0\x0cdata")

        with patch.object(finder, "_icon", side_effect=icon), patch.object(finder, "_sign") as sign:
            finder.assemble(self.stage, metadata)
        sign.assert_called_once()
        put(self.contents, "_CodeSignature/CodeResources")
        self.assertEqual([p.name for p in self.stage.iterdir()], ["Caesura.app"])

    def test_drag_payload_is_one_native_app_and_preserves_exact_toolkit_bytes(self):
        before = inspect_inventory(self.stage)
        self.build()
        info = plistlib.loads((self.contents / "Info.plist").read_bytes())
        self.assertEqual(info["CFBundleIdentifier"], "com.caesura.amekag")
        self.assertEqual(info["CFBundleExecutable"], "CaesuraAmeKAG")
        self.assertEqual(info["CFBundlePackageType"], "APPL")
        self.assertEqual(info["CFBundleShortVersionString"], "1.2.1")
        self.assertEqual(info["CFBundleIconFile"], "Caesura.icns")
        self.assertEqual((self.contents / "MacOS/CaesuraAmeKAG").read_bytes(), b"CaesuraAmeKAG")
        self.assertFalse((self.resources / "CaesuraAmeKAG").exists())
        self.assertTrue((self.contents / "Helpers/lua").is_file())
        self.assertTrue((self.resources / "scripts/kag/init.lua").is_file())
        kit = self.base / "kit"
        finder.project_toolkit(self.app, kit, BUILD)
        self.assertEqual(inspect_inventory(kit)["sha256"], before["sha256"])

    def test_installed_mcp_guide_survives_app_and_toolkit_projection(self):
        expected = (ROOT / MCP_GUIDE).read_bytes()
        self.build()
        self.assertEqual((self.resources / MCP_GUIDE).read_bytes(), expected)
        kit = self.base / "kit"
        finder.project_toolkit(self.app, kit, BUILD)
        self.assertEqual((kit / MCP_GUIDE).read_bytes(), expected)

    def test_missing_empty_or_unexpected_docs_leave_the_installation_intact(self):
        guide = self.stage / MCP_GUIDE
        for case in ("missing", "empty", "extra"):
            with self.subTest(case=case):
                if case == "missing":
                    guide.unlink()
                elif case == "empty":
                    guide.write_bytes(b"")
                else:
                    guide.write_bytes((ROOT / MCP_GUIDE).read_bytes())
                    put(self.stage, "docs/guides/other.dylib")
                before = inspect_inventory(self.stage)
                with self.assertRaisesRegex(ValueError, "docs"):
                    finder.assemble(self.stage, BUILD)
                self.assertEqual(inspect_inventory(self.stage), before)
                self.assertFalse(self.app.exists())

    def test_app_docs_are_checked_again_before_projecting_the_toolkit(self):
        self.build()
        extra = put(self.resources, "docs/extra/readme.md")
        kit = self.base / "kit"
        with self.assertRaisesRegex(ValueError, "docs"):
            finder.project_toolkit(self.app, kit, BUILD)
        self.assertFalse(kit.exists())
        extra.unlink()
        extra.parent.rmdir()
        (self.resources / MCP_GUIDE).unlink()
        with self.assertRaisesRegex(ValueError, "docs"):
            finder.project_toolkit(self.app, kit, BUILD)
        self.assertFalse(kit.exists())

    def test_wrong_stage_cannot_consume_an_ordinary_installation(self):
        ordinary = self.base / BUILD["archive_basename"]
        self.stage.rename(ordinary)
        before = inspect_inventory(ordinary)
        with self.assertRaisesRegex(ValueError, "stage"):
            finder.assemble(ordinary, BUILD)
        self.assertEqual(inspect_inventory(ordinary), before)

    def test_android_export_sources_survive_the_finder_toolkit_round_trip(self):
        from studio_mobile_project import SDL_JAVA
        java = Path("android/app/src/main/java/org/libsdl/app")
        for name in SDL_JAVA:
            put(self.stage, java / name, name.encode())
        before = inspect_inventory(self.stage)
        self.build()
        kit = self.base / "kit"
        finder.project_toolkit(self.app, kit, BUILD)
        self.assertEqual(inspect_inventory(kit)["sha256"], before["sha256"])
        put(self.resources, "android/unrelated.dylib")
        with self.assertRaisesRegex(ValueError, "Android"):
            finder.project_toolkit(self.app, self.base / "extra", BUILD)

    def test_incomplete_android_export_payload_is_not_published(self):
        put(self.stage, "android/app/src/main/java/org/libsdl/app/SDLActivity.java")
        with self.assertRaisesRegex(ValueError, "Android"):
            self.build()
        self.assertFalse(self.app.exists())

    def test_preflight_keeps_broken_installation_intact(self):
        (self.stage / "scripts/kag/init.lua").unlink()
        before = inspect_inventory(self.stage)
        with self.assertRaisesRegex(ValueError, "init.lua"):
            finder.assemble(self.stage, BUILD)
        self.assertEqual(inspect_inventory(self.stage), before)

    def test_an_empty_first_scene_cannot_ship(self):
        put(self.stage, "demo/galgame_demo.Ksn", b"")
        with self.assertRaisesRegex(ValueError, "galgame_demo.Ksn"):
            self.build()

    def test_undeclared_binary_cannot_be_hidden_in_the_bundle(self):
        put(self.stage, "unrelated.dylib")
        with self.assertRaisesRegex(ValueError, "unrelated.dylib"):
            finder.assemble(self.stage, BUILD)
        self.assertFalse(self.app.exists())

    def test_tampered_plist_or_injected_executable_is_rejected(self):
        self.build()
        with self.assertRaisesRegex(ValueError, "version"):
            finder.project_toolkit(self.app, self.base / "kit", dict(BUILD, version="1.9.1"))
        rogue = put(self.contents, "MacOS/other-program")
        with self.assertRaisesRegex(ValueError, "MacOS"):
            finder.project_toolkit(self.app, self.base / "kit", BUILD)
        rogue.unlink()
        put(self.resources, "CaesuraAmeKAG")
        with self.assertRaisesRegex(ValueError, "shadow|collision"):
            finder.project_toolkit(self.app, self.base / "kit", BUILD)

    def test_external_applications_link_is_only_a_drag_target(self):
        self.build()
        shutil.copyfile(finder.TEMPLATE, self.stage / ".DS_Store")
        shortcut = self.stage / "Applications"
        with self.assertRaisesRegex(ValueError, "Applications"):
            finder.check_volume(self.app)
        if os.name == "nt":
            # Windows checkout policies can reject native link creation. The
            # positive macOS symlink is exercised on both Unix hosts below.
            shortcut.mkdir()
            with self.assertRaisesRegex(ValueError, "Applications"):
                finder.check_volume(self.app)
            return
        shortcut.symlink_to("/Applications", target_is_directory=True)
        finder.check_volume(self.app)
        rogue = put(self.stage, "extra")
        with self.assertRaisesRegex(ValueError, "extra"):
            finder.check_volume(self.app)
        rogue.unlink()
        shortcut.unlink()
        shortcut.symlink_to("/tmp", target_is_directory=True)
        with self.assertRaisesRegex(ValueError, "Applications"):
            finder.check_volume(self.app)

    def test_frameworks_keep_only_declared_internal_loader_aliases(self):
        metadata = dict(BUILD, required_configuration=dict(BUILD["required_configuration"],
                        sdl_linkage="shared", sdl_libraries=["libSDL3.0.dylib"]))
        put(self.stage, "libSDL3.0.dylib", b"library")
        if os.name == "nt":
            # The actual build is Darwin-only. Check confinement even on
            # Windows runners without the symlink privilege.
            metadata["required_configuration"]["sdl_libraries"] = ["../libSDL3.0.dylib"]
            with self.assertRaises(ValueError):
                finder.assemble(self.stage, metadata)
            return
        self.build(metadata)
        link = self.contents / "MacOS/libSDL3.0.dylib"
        self.assertEqual(os.readlink(link), "../Frameworks/libSDL3.0.dylib")
        kit = self.base / "kit"
        finder.project_toolkit(self.app, kit, metadata)
        self.assertEqual((kit / "libSDL3.0.dylib").read_bytes(), b"library")
        self.assertFalse((kit / "libSDL3.0.dylib").is_symlink())
        link.unlink()
        link.symlink_to("../Helpers/lua")
        with self.assertRaises((ValueError, PackageVerificationError)):
            finder.project_toolkit(self.app, self.base / "wrong", metadata)


if __name__ == "__main__":
    unittest.main()
