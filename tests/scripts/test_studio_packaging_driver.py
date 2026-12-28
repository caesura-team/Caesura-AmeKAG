"""Platform layouts, executable identity, and portable-resource preservation."""

import argparse
import hashlib
import json
import os
import shutil
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import tarfile
import io
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
from package_studio import builder_command, check_inputs, copy_distribution, host_target, matches_target  # noqa: E402


def executable_header(target):
    header = bytearray(128)
    if target == "windows-x64":
        header[:2] = b"MZ"
        struct.pack_into("<I", header, 60, 64)
        header[64:70] = b"PE\0\0\x64\x86"
    elif target == "linux-x64":
        header[:6] = b"\x7fELF\x02\x01"
        struct.pack_into("<H", header, 18, 62)
    else:
        header[:4] = b"\xcf\xfa\xed\xfe"
        struct.pack_into("<I", header, 4, 0x0100000C)
    return header


def windows_image(*imports, delayed=()):
    image = executable_header("windows-x64") + bytearray(896)
    optional = 88
    struct.pack_into("<H", image, 70, 1)
    struct.pack_into("<H", image, 84, 240)
    struct.pack_into("<H", image, optional, 0x20B)
    struct.pack_into("<I", image, optional + 108, 16)
    struct.pack_into("<III", image, optional + 240 + 12, 0x1000, 512, 512)
    name_start = 768
    for dlls, directory, start, stride, name_field in ((imports, 1, 512, 20, 12), (delayed, 13, 640, 32, 4)):
        if not dlls:
            continue
        struct.pack_into("<II", image, optional + 112 + directory * 8,
                         0x1000 + start - 512, stride * (len(dlls) + 1))
        for index, name in enumerate(dlls):
            entry = start + index * stride
            struct.pack_into("<I", image, entry, 1)
            struct.pack_into("<I", image, entry + name_field, 0x1000 + name_start - 512)
            encoded = name.encode("ascii") + b"\0"
            image[name_start:name_start + len(encoded)] = encoded
            name_start += len(encoded)
    return image


def mach_fixture(code, signature_length):
    # Structural fixture only. A re-sign changes the signature and the two
    # lengths in __LINKEDIT but must never authorize changed executable bytes.
    image = bytearray(256 + signature_length)
    struct.pack_into("<8I", image, 0, 0xfeedfacf, 0x0100000C, 0, 2, 2, 88, 0, 0)
    struct.pack_into("<II16sQQQQ", image, 32, 0x19, 72, b"__LINKEDIT",
                     0, signature_length, 256, signature_length)
    struct.pack_into("<4I", image, 104, 0x1d, 16, 256, signature_length)
    image[128:128+len(code)] = code
    struct.pack_into(">II", image, 256, 0xfade0cc0, signature_length)
    return image


class StudioPackagingDriverTests(unittest.TestCase):

    def studio_inputs(self, resources, target):
        engine = resources / "engine"
        python = resources / "toolchain/python"
        for name in ("scripts/caesura.py", "scripts/caesura_build.py", "scripts/studio_export.py",
                     "scripts/studio_ksn.py", "scripts/caesura_mcp.py",
                     "scripts/studio_text_transaction.py", "scripts/studio_game_identity.py", "scripts/studio_timeline.lua",
                     "scripts/studio_player_distribution.py", "scripts/studio_player_icons.py",
                     "scripts/studio_player_update.py", "scripts/studio_player_signature.mjs", "scripts/package_verification.py",
                     "scripts/player_payload.json",
                     "scripts/studio_mobile_project.py", "scripts/studio_android_unsigned.py", "scripts/android_elf.py",
                     "scripts/mobile_templates/ios/CMakeLists.txt", "scripts/mobile_templates/android/MainActivity.java",
                     "scripts/studio_route_explorer.lua", "scripts/studio_route_guard.lua",
                     "scripts/studio_route_trace.lua", "scripts/studio_route_random.lua",
                     "scripts/studio_preview_build.py", "scripts/studio_preview_layers.lua", "scripts/validation_process.py",
                     "scripts/config.lua", "scripts/kag/init.lua", "scripts/kag_runner.lua", "scripts/kag.lua",
                     "scripts/sandbox.lua", "scripts/studio_scene_outline.lua", "scripts/studio_semantics.lua", "scripts/studio_diagnostics.py",
                     "scripts/studio_asset_references.py", "scripts/studio_asset_references.lua",
                     "scripts/studio_localization.py", "scripts/studio_localization.lua",
                     "scripts/package_game.mjs", "scripts/web_capability_profile.mjs",
                     "assets/fonts/NotoSansCJKsc-Regular.otf", "assets/fonts/LICENSE-NotoSansCJK.txt", "assets/icon-512.png",
                     "LICENSE", target.sdl_pattern.replace("*", "1")):
            item = engine / name
            item.parent.mkdir(parents=True, exist_ok=True)
            item.write_bytes(b"required")
        shutil.copytree(Path(__file__).resolve().parents[2] / "tools/project_templates",
                        engine / "tools/project_templates")
        for item in (engine / target.engine, engine / target.lua, python / target.python):
            item.parent.mkdir(parents=True, exist_ok=True)
            binary = windows_image("KERNEL32.dll") if target.name == "windows-x64" else executable_header(target.name)
            item.write_bytes(binary)
            item.chmod(0o755)
        (python / "LICENSE.txt").write_bytes(b"Python")
        return engine, python

    def test_inputs_require_the_kag_bootstrap_and_every_desktop_starter(self):
        for system, machine in (("win32", "AMD64"), ("linux", "x86_64"), ("darwin", "arm64")):
            with self.subTest(system=system), tempfile.TemporaryDirectory() as temporary:
                target = host_target(system, machine)
                engine, python = self.studio_inputs(Path(temporary), target)
                check_inputs(engine, python, None, target)
                paths = ["scripts/caesura_build.py", "scripts/studio_preview_build.py", "scripts/studio_preview_layers.lua",
                         "scripts/validation_process.py", "scripts/config.lua", "scripts/kag/init.lua",
                         "scripts/kag_runner.lua", "scripts/studio_scene_outline.lua", "scripts/studio_semantics.lua", "scripts/sandbox.lua"]
                paths.extend(f"tools/project_templates/{template}/{name}"
                             for template in ("blank", "basic", "showcase")
                             for name in ("caesura.project.json", "entry.lua", "story.Ksn"))
                paths.append("tools/project_templates/basic/assets/bg/station.png")
                for name in paths:
                    with self.subTest(missing=name):
                        item = engine / name
                        old = item.read_bytes()
                        item.unlink()
                        try:
                            with self.assertRaises(ValueError) as failure:
                                check_inputs(engine, python, None, target)
                            self.assertIn(str(item), str(failure.exception))
                        finally:
                            item.write_bytes(old)
                check_inputs(engine, python, None, target)

    def packaged_tools(self, output, target):
        from package_studio import sha256, stage_professional, studio_versions
        resources = output / target.resources[0]
        engine, python = self.studio_inputs(resources, target)
        shutil.copytree(Path(__file__).resolve().parents[2] / "scripts", engine / "scripts",
                        dirs_exist_ok=True, ignore=shutil.ignore_patterns("__pycache__", "*.pyc", "*.pyo"))
        with (engine / target.engine).open("ab") as stream:
            stream.write(b"Caesura (AmeKAG) v" + studio_versions()[1].encode() + b"\0")
            stream.write(b"INVALID_ENTRY\0ENTRY_WOULD_CHANGE\0")
            stream.write(b"A copy cannot install a game bootstrap script.\0")
        with (engine / target.lua).open("ab") as stream:
            stream.write(b"$LuaVersion: Lua 5.4.7  Copyright")
        expected = {
            "professional": stage_professional(Path(__file__).resolve().parents[2] / "editor",
                                               resources / "professional"),
            "engineSha256": sha256(engine / target.engine),
            "luaSha256": sha256(engine / target.lua),
            "python": {"version": "Python 3.12.16", "sha256": sha256(python / target.python)},
        }
        return resources, engine, python, expected

    def seal_payload(self, resources, target, expected, signed=False):
        from package_studio import write_toolchain
        options = write_toolchain(resources / "engine", resources / "toolchain/python", target, expected,
                                  signed_mac=signed)
        metadata = {"version": expected["studioVersion"]}
        for option in options:
            key, value = option.removeprefix("--config.extraMetadata.").split("=", 1)
            metadata[key] = value
        package = json.dumps(metadata).encode()
        header = json.dumps({"files": {"package.json": {"size": len(package), "offset": "0"}}}).encode()
        padded = header + bytes(-len(header) % 4)
        framing = struct.pack("<4I", 4, len(padded) + 8, len(padded) + 4, len(header))
        (resources / "app.asar").write_bytes(framing + padded + package)

    def test_only_requested_player_build_tools_may_ship(self):
        from package_studio import verify_payload
        target = host_target("linux", "x86_64")
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            resources, _, _, expected = self.packaged_tools(root, target)
            self.seal_payload(resources, target, expected)
            verify_payload(root, target, expected, True)
            tools = resources / "toolchain/player"
            tools.mkdir()
            (tools / "runtime-x64").write_bytes(b"unreviewed")
            with self.assertRaisesRegex(ValueError, "player tools"):
                verify_payload(root, target, expected, True)

    def test_linux_player_tools_verify_the_installed_bytes_and_exact_inventory(self):
        from package_studio import sha256, stage_player_tools, verify_payload
        import studio_player_distribution as distribution
        target = host_target("linux", "x86_64")
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            resources, _, _, expected = self.packaged_tools(root, target)
            source = root / "vendor"
            builder, runtime = source / "linux-x64/mksquashfs", source / "runtime-x64"
            builder.parent.mkdir(parents=True)
            builder.write_bytes(b"compiler")
            runtime.write_bytes(b"runtime")
            (source / "unused").write_bytes(b"developer-only")
            tools = resources / "toolchain/player"
            with patch.dict(distribution.APPIMAGE, {"x64": (sha256(builder), sha256(runtime))}):
                expected["playerTools"] = stage_player_tools(target, source, None, tools)
                self.assertEqual(set(expected["playerTools"]), {"linux-x64/mksquashfs", "runtime-x64"})
                self.assertFalse((tools / "unused").exists())
                self.seal_payload(resources, target, expected)
                verify_payload(root, target, expected, True)
                unexpected = tools / "compiler.log"
                unexpected.write_bytes(b"private")
                with self.assertRaisesRegex(ValueError, "player tools"):
                    verify_payload(root, target, expected, True)
                unexpected.unlink()
                (tools / "runtime-x64").write_bytes(b"changed")
                with self.assertRaisesRegex(ValueError, "player tools"):
                    verify_payload(root, target, expected, True)
                runtime.write_bytes(b"wrong")
                with self.assertRaises(ValueError):
                    stage_player_tools(target, source, None, root / "broken")

    def test_windows_player_tools_require_a_pinned_separate_plugin_and_keep_the_notice(self):
        from package_studio import sha256, stage_player_tools, verify_player_tools
        import studio_player_distribution as distribution
        target = host_target("win32", "amd64")
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            source = root / "NSIS"
            plugin = root / "StdUtils.dll"
            plugin.write_bytes(b"approved plugin")
            pins = {}
            for name in distribution.NSIS_FILES:
                item = source / name
                item.parent.mkdir(parents=True, exist_ok=True)
                item.write_bytes(name.encode())
                pins[name] = sha256(item)
            with patch.dict(distribution.NSIS_FILES, pins), patch.object(distribution, "STDUTILS", sha256(plugin)):
                for other, selected in [(target, None), (host_target("linux", "x86_64"), plugin),
                                        (host_target("darwin", "arm64"), None)]:
                    with self.assertRaises(ValueError):
                        stage_player_tools(other, source, selected, root / "wrong")
                tools = root / "player"
                manifest = stage_player_tools(target, source, plugin, tools)
                self.assertEqual(manifest, {"nsis/" + k: v for k, v in pins.items()} | {"StdUtils.dll": sha256(plugin)})
                self.assertEqual((tools / "nsis/COPYING").read_bytes(), b"COPYING")
                verify_player_tools(tools, target, manifest)
                (tools / "nsis/Bin/makensis.exe").unlink()
                with self.assertRaisesRegex(ValueError, "player tools"):
                    verify_player_tools(tools, target, manifest)
                plugin.write_bytes(b"changed")
                with self.assertRaises(ValueError):
                    stage_player_tools(target, source, plugin, root / "changed")

    def test_host_checks_toolchain_revision_and_external_manifest_pin(self):
        from package_studio import verify_payload
        target = host_target("linux", "x86_64")
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary)
            resources, engine, python, expected = self.packaged_tools(output, target)
            manifest = engine / "STUDIO-TOOLCHAIN.json"
            self.seal_payload(resources, target, expected)
            verify_payload(output, target, expected, True)
            for name, value in (("schema", 123), ("protocolVersion", 100),
                                ("platform", "windows-x64"), ("engineVersion", "99.0.0"),
                                ("studioVersion", "99.0.0")):
                with self.subTest(field=name):
                    changed = {**expected, name: value}
                    manifest.write_text(json.dumps(changed), encoding="utf-8")
                    with self.assertRaisesRegex(ValueError, name):
                        verify_payload(output, target, changed, True)
            manifest.write_text(json.dumps(expected), encoding="utf-8")
            (resources / "app.asar").write_bytes(b"no pinned digest")
            with self.assertRaisesRegex(ValueError, "app.asar"):
                verify_payload(output, target, expected, True)

    def test_installed_template_script_and_library_changes_fail_before_invocation(self):
        from package_studio import verify_payload
        target = host_target("linux", "x86_64")
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary)
            resources, engine, python, expected = self.packaged_tools(output, target)
            self.seal_payload(resources, target, expected)
            for name in ("scripts/studio_export.py", "scripts/kag/init.lua",
                         "tools/project_templates/basic/story.Ksn", "libSDL3.so.1",
                         "tools/project_templates/basic/assets/bg/station.png"):
                with self.subTest(component=name), patch("package_studio.subprocess.run") as launch:
                    path = engine / name
                    data = path.read_bytes()
                    path.write_bytes(data + b"changed")
                    try:
                        with self.assertRaisesRegex(ValueError, Path(name).name):
                            verify_payload(output, target, expected, True)
                        launch.assert_not_called()
                    finally:
                        path.write_bytes(data)

    def test_package_rejects_unsupported_protocol_and_tool_versions(self):
        target = host_target("linux", "x86_64")
        with tempfile.TemporaryDirectory() as temporary:
            resources, engine, python, expected = self.packaged_tools(Path(temporary), target)
            for key, bad in (("python", "Python 3.13.0"), ("node", "v24.14.9"), ("node", "v25.1.0")):
                with self.subTest(version=bad):
                    changed = {**expected, key: {"version": bad, "sha256": "0" * 64}}
                    with self.assertRaisesRegex(ValueError, key.title()):
                        self.seal_payload(resources, target, changed)
            executable = engine / target.engine
            executable.write_bytes(executable.read_bytes().replace(b"ENTRY_WOULD_CHANGE", b"older protocol"))
            with self.assertRaisesRegex(ValueError, "protocol"):
                self.seal_payload(resources, target, expected)

    def test_explicit_protocol_overrides_legacy_fingerprints_and_rejects_unknown_versions(self):
        from package_studio import sha256
        target = host_target("win32", "AMD64")
        with tempfile.TemporaryDirectory() as temporary:
            resources, engine, _, expected = self.packaged_tools(Path(temporary), target)
            executable = engine / target.engine
            original = executable.read_bytes()
            old = original.replace(b"A copy cannot install a game bootstrap script.", b"")
            for image in (old, original + b"Caesura.Studio.Workspace/2\0",
                          original + b"Caesura.Studio.Workspace/1\0Caesura.Studio.Workspace/10\0"):
                executable.write_bytes(image)
                expected["engineSha256"] = sha256(executable)
                with self.assertRaisesRegex(ValueError, "protocol"):
                    self.seal_payload(resources, target, expected)
            executable.write_bytes(old + b"Caesura.Studio.Workspace/1\0")
            expected["engineSha256"] = sha256(executable)
            self.seal_payload(resources, target, expected)
            self.assertEqual(expected["protocolVersion"], 1)

    def test_input_scripts_match_checkout_across_line_endings_but_package_hashes_use_exact_bytes(self):
        from package_studio import sha256, verify_payload
        target = host_target("linux", "x86_64")
        with tempfile.TemporaryDirectory() as temporary:
            resources, engine, _, expected = self.packaged_tools(Path(temporary), target)
            export = engine / "scripts/studio_export.py"
            lf = export.read_bytes().replace(b"\r\n", b"\n")
            export.write_bytes(lf.replace(b"\n", b"\r\n"))
            self.seal_payload(resources, target, expected)
            self.assertEqual(expected["scripts"]["studio_export.py"], sha256(export))
            art = engine / "tools/project_templates/basic/assets/bg/station.png"
            raw = art.read_bytes()
            self.assertEqual(expected["templates"]["basic/assets/bg/station.png"], sha256(art))
            try:
                art.write_bytes(raw.replace(b"\r\n", b"\n", 1))
                with self.assertRaisesRegex(ValueError, "station.png"):
                    self.seal_payload(resources, target, expected.copy())
            finally:
                art.write_bytes(raw)
            export.write_bytes(lf)
            with self.assertRaisesRegex(ValueError, "studio_export.py"):
                verify_payload(Path(temporary), target, expected, True)
            for name in ("scripts/caesura_build.py", "scripts/studio_export.py", "scripts/kag/init.lua",
                         "tools/project_templates/basic/story.Ksn"):
                with self.subTest(file=name):
                    source = engine / name
                    original = source.read_bytes()
                    try:
                        source.unlink()
                        with self.assertRaisesRegex(ValueError, source.name):
                            self.seal_payload(resources, target, expected)
                        source.write_bytes(original + b" ")
                        with self.assertRaisesRegex(ValueError, source.name):
                            self.seal_payload(resources, target, expected)
                    finally:
                        source.write_bytes(original)

    def test_macos_changed_tool_requires_signed_bundle_verification(self):
        from package_studio import sha256, verify_payload
        target = host_target("darwin", "arm64")
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary)
            resources, engine, _, expected = self.packaged_tools(output, target)
            tool = engine / target.lua
            code = b"$LuaVersion: Lua 5.4.7  Copyright"
            tool.write_bytes(mach_fixture(code, 20))
            expected["luaSha256"] = sha256(tool)
            self.seal_payload(resources, target, expected, signed=True)
            tool.write_bytes(mach_fixture(code, 100))
            with patch("package_studio.subprocess.run") as launch:
                with self.assertRaisesRegex(ValueError, "lua"):
                    verify_payload(output, target, expected, True)
                launch.assert_not_called()
                verify_payload(output, target, expected, False)
                launch.assert_called_once_with(
                    ["codesign", "--verify", "--deep", "--strict", str(resources.parent.parent)], check=True)
                launch.side_effect = OSError("codesign unavailable")
                with self.assertRaisesRegex(OSError, "codesign unavailable"):
                    verify_payload(output, target, expected, False)
                launch.reset_mock()
                tool.write_bytes(mach_fixture(b"unrelated tool", 100))
                with self.assertRaisesRegex(ValueError, "lua"):
                    verify_payload(output, target, expected, False)
                launch.assert_not_called()

    def test_payload_rejects_replaced_tools_by_name_before_launching_node(self):
        from package_studio import TERMINAL_JS, TERMINAL_PACKAGE, sha256, verify_payload
        target = host_target("linux", "x86_64")
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary)
            resources, engine, python, expected = self.packaged_tools(output, target)
            node = resources / "toolchain/node" / target.node
            node.parent.mkdir(parents=True)
            node.write_bytes(executable_header(target.name))
            node.chmod(0o755)
            (node.parent.parent / "LICENSE").write_bytes(b"Node")
            terminal = {}
            for name in ("package.json", "terminal-worker.cjs", "LICENSE", "LICENSE-xterm", "LICENSE-addon-fit",
                         "build/Release/pty.node", *(f"lib/{name}" for name in TERMINAL_JS)):
                item = resources / "studio-pty" / name
                item.parent.mkdir(parents=True, exist_ok=True)
                data = executable_header(target.name) if name.endswith(".node") else b"terminal"
                item.write_bytes(TERMINAL_PACKAGE if name == "package.json" else data)
                terminal[name] = sha256(item)
            profile = engine / "web/dist/capabilities-build.json"
            profile.parent.mkdir(parents=True)
            profile.write_bytes(b"{}")
            expected.update({
                "node": {"version": "v22.23.2", "sha256": sha256(node)},
                "terminal": terminal,
                "webProfileSha256": sha256(profile),
            })
            self.seal_payload(resources, target, expected)
            with patch("package_studio.subprocess.run") as launch:
                verify_payload(output, target, expected, True)
                launch.assert_called_once()
                self.assertEqual(launch.call_args.args[0][0], str(node))
                for item in (engine / target.engine, engine / target.lua, python / target.python, node):
                    with self.subTest(tool=item.name):
                        launch.reset_mock()
                        original = item.read_bytes()
                        item.write_bytes(original + b"same architecture, other bytes")
                        try:
                            with self.assertRaises(ValueError) as failure:
                                verify_payload(output, target, expected, True)
                            self.assertIn(item.name, str(failure.exception))
                            launch.assert_not_called()
                        finally:
                            item.write_bytes(original)
                launch.reset_mock()
                verify_payload(output, target, expected, True)
                launch.assert_called_once()

    def test_python_stage_omits_machine_local_cache_and_symbols_without_editing_input(self):
        from package_studio import stage_python
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source, target = root / "python", root / "clean"
            cache = source / "Lib/package/__pycache__"
            cache.mkdir(parents=True)
            (cache / "load.cpython-312.pyc").write_bytes(b"absolute local path")
            (source / "python.pdb").write_bytes(b"build symbols")
            (source / "Lib/package/load.py").write_text("value = 1", encoding="utf-8")
            (source / "LICENSE.txt").write_text("Python license", encoding="utf-8")
            (source / "Lib/standalone.pyc").write_bytes(b"standalone bytecode module")
            stage_python(source, target)
            self.assertFalse((target / "Lib/package/__pycache__").exists())
            self.assertFalse((target / "python.pdb").exists())
            self.assertEqual((target / "Lib/package/load.py").read_text(), "value = 1")
            self.assertEqual((target / "LICENSE.txt").read_text(), "Python license")
            self.assertEqual((target / "Lib/standalone.pyc").read_bytes(), b"standalone bytecode module")
            self.assertTrue((cache / "load.cpython-312.pyc").exists())
            self.assertTrue((source / "python.pdb").exists())

    def test_terminal_package_loads_commonjs_even_below_a_module_project(self):
        from package_studio import stage_terminal, verify_terminal, TERMINAL_JS, sha256
        node = os.environ.get("CAESURA_TEST_NODE") or shutil.which("node")
        if not node:
            self.skipTest("The module loader check needs Node, required in a full validation build")
        target = host_target("linux", "x86_64")
        with tempfile.TemporaryDirectory() as temporary:
            editor = Path(temporary)
            (editor / "package.json").write_text('{"type":"module"}', encoding="utf-8")
            modules = editor / "node_modules"
            vendor = modules / "node-pty"
            for item in [editor / "professional/terminal-worker.cjs", vendor / "LICENSE",
                         modules / "@xterm/xterm/LICENSE", modules / "@xterm/addon-fit/LICENSE",
                         *(vendor / "lib" / name for name in TERMINAL_JS)]:
                item.parent.mkdir(exist_ok=True, parents=True)
                item.write_text("// fixture", encoding="utf-8")
            (vendor / "lib/index.js").write_text("module.exports = require('./utils')", encoding="utf-8")
            (vendor / "lib/utils.js").write_text("module.exports = 42", encoding="utf-8")
            (vendor / "package.json").write_text('{"scripts":{"test":"unused"}}', encoding="utf-8")
            (vendor / "build/Release").mkdir(parents=True)
            (vendor / "build/Release/pty.node").write_bytes(executable_header(target.name))
            payload = editor / "studio-pty"
            manifest = stage_terminal(editor, payload, target)
            probe = subprocess.run([node, "--input-type=commonjs", "-e",
                                    "console.log(require(process.argv[1]))", str(payload / "lib/index.js")],
                                   cwd=editor, capture_output=True, timeout=15)
            self.assertEqual(probe.returncode, 0, probe.stderr)
            self.assertEqual(probe.stdout.strip(), b"42")
            boundary = payload / "package.json"
            self.assertEqual(json.loads(boundary.read_bytes()), {"type": "commonjs"})
            self.assertEqual(manifest["package.json"], sha256(boundary))
            boundary.write_text('{"type":"module"}', encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "terminal"):
                verify_terminal(payload, manifest, target, True)
            manifest["package.json"] = sha256(boundary)
            with self.assertRaisesRegex(ValueError, "terminal module type"):
                verify_terminal(payload, manifest, target, True)

    def test_terminal_packaging_pins_only_runtime_files_for_the_selected_host(self):
        from package_studio import stage_terminal, verify_terminal, TERMINAL_JS
        for system, arch, folder, binaries in (
                ("win32", "amd64", "prebuilds/win32-x64", ["conpty.node", "conpty_console_list.node"]),
                ("darwin", "arm64", "prebuilds/darwin-arm64", ["pty.node", "spawn-helper"]),
                ("linux", "x86_64", "build/Release", ["pty.node"])):
            with self.subTest(system=system), tempfile.TemporaryDirectory() as temporary:
                target = host_target(system, arch)
                editor = Path(temporary) / "editor"
                modules = editor / "node_modules"
                vendor = modules / "node-pty"
                payload = editor / "studio-pty"
                for item in [editor / "professional/terminal-worker.cjs", vendor / "LICENSE",
                             modules / "@xterm/xterm/LICENSE", modules / "@xterm/addon-fit/LICENSE",
                             vendor / "lib/injected.js", vendor / "lib/index.test.js",
                             *(vendor / "lib" / file for file in TERMINAL_JS)]:
                    item.parent.mkdir(exist_ok=True, parents=True)
                    item.write_text("pinned", encoding="utf-8")
                (vendor / folder).mkdir(parents=True)
                for name in binaries:
                    (vendor / folder / name).write_bytes(executable_header(target.name))
                manifest = stage_terminal(editor, payload, target)
                self.assertIn("terminal-worker.cjs", manifest)
                self.assertEqual(json.loads((payload / "package.json").read_bytes()), {"type": "commonjs"})
                self.assertNotIn("lib/injected.js", manifest)
                self.assertNotIn("lib/index.test.js", manifest)
                self.assertEqual({Path(name).name for name in manifest if name.startswith("build/")}, set(binaries))
                verify_terminal(payload, manifest, target, True)
                (payload / "lib/index.js").write_text("modified", encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "terminal"):
                    verify_terminal(payload, manifest, target, False)
                (vendor / folder / binaries[0]).write_bytes(bytes(128))
                with self.assertRaisesRegex(ValueError, "terminal"):
                    stage_terminal(editor, editor / "bad", target)

    def workbench_fixture(self, root, target="windows-x64"):
        source = root / "workbench-input"
        source.mkdir()
        mac = target == "macos-arm64"
        app = source / ("VSCodium.app/Contents/Resources/app" if mac else "resources/app")
        app.mkdir(parents=True)
        binary = source / ("VSCodium.app/Contents/MacOS/VSCodium" if mac else "VSCodium.exe")
        binary.parent.mkdir(parents=True, exist_ok=True)
        binary.write_bytes(executable_header(target))
        binary.chmod(0o755)
        (app / "product.json").write_text(
            '{"applicationName":"codium","version":"1.143.17232"}', encoding="utf-8")
        (app / "package.json").write_text('{"name":"vscodium"}', encoding="utf-8")
        for name in ("LICENSE.txt", "ThirdPartyNotices.txt"):
            (app / name).write_text("Vendor notices", encoding="utf-8")
        archive = root / "workbench.zip"
        with zipfile.ZipFile(archive, "w") as bundle:
            for file in source.rglob("*"):
                if file.is_file():
                    bundle.write(file, file.relative_to(source).as_posix())
        return archive

    def test_standalone_studio_ships_its_own_tools_and_rejects_a_changed_session(self):
        from package_studio import stage_professional, verify_professional
        with tempfile.TemporaryDirectory() as temporary:
            target = Path(temporary) / "professional"
            manifest = stage_professional(Path(__file__).resolve().parents[2] / "editor", target)
            self.assertIn("kag-service.lua", manifest)
            self.assertIn("session.cjs", manifest)
            self.assertIn("language.cjs", manifest)
            self.assertIn("debug-stage.lua", manifest)
            self.assertFalse(any("node-tests" in key for key in manifest))
            verify_professional(target, manifest)
            (target / "session.cjs").write_text("module.exports = {}", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Studio"):
                verify_professional(target, manifest)

    def test_workbench_identity_is_checked_before_extraction_or_output(self):
        from stage_studio_workbench import stage_workbench
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve(strict=True)
            archive = self.workbench_fixture(root)
            output = root / "output"
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                stage_workbench(archive, output, "windows-x64")
            self.assertFalse(output.exists())

    def test_workbench_installs_extension_helpers_and_preserves_vendor_notices(self):
        import stage_studio_workbench as workbench
        with tempfile.TemporaryDirectory() as temporary:
            # macOS may create the fixture via /var -> /private/var. Only
            # canonicalize the test-owned root, never a supplied output path.
            root = Path(temporary).resolve(strict=True)
            archive = self.workbench_fixture(root)
            repository = root / "repo"
            extension = repository / "editor/workbench-extension"
            extension.mkdir(parents=True)
            (extension / "package.json").write_text(
                '{"name":"studio-workbench","publisher":"caesura","main":"./extension.cjs"}', encoding="utf-8")
            (extension / "extension.cjs").write_text("module.exports={}", encoding="utf-8")
            shutil.copytree(Path(__file__).resolve().parents[2] / "editor/professional", repository / "editor/professional")
            helpers = repository / "editor/electron"
            helpers.mkdir()
            for name in workbench.RUNTIME_HELPERS:
                (helpers / name).write_text("module.exports={}", encoding="utf-8")
            digest = hashlib.sha256(archive.read_bytes()).hexdigest()
            with patch.dict(workbench.ARCHIVE_SHA256, {"windows-x64": digest}):
                output = root / "workbench"
                result = workbench.stage_workbench(archive, output, "windows-x64", repo=repository)
                self.assertEqual(result["archiveSha256"], digest)
                self.assertEqual((output / result["executable"]).read_bytes(), executable_header("windows-x64"))
                installed = output / result["extension"]
                self.assertEqual((installed / "professional/session.cjs").read_bytes(),
                                 (repository / "editor/professional/session.cjs").read_bytes())
                self.assertFalse(any((installed / "professional").glob("*.node-tests.cjs")))
                for name in workbench.RUNTIME_HELPERS:
                    self.assertEqual((installed / "runtime" / name).read_bytes(), (helpers / name).read_bytes())
                self.assertEqual((output / "resources/app/LICENSE.txt").read_text(), "Vendor notices")
                self.assertEqual(json.loads((output / "CAESURA-WORKBENCH.json").read_text()), result)
                with self.assertRaisesRegex(FileExistsError, "exists"):
                    workbench.stage_workbench(archive, output, "windows-x64", repo=repository)
                (output / "resources/app/product.json").write_text("changed", encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "distribution changed"):
                    workbench.verify_workbench(output, "windows-x64", expected=result)

    def test_mac_workbench_preserves_the_pinned_app_executable(self):
        import stage_studio_workbench as workbench
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve(strict=True)
            archive = self.workbench_fixture(root, "macos-arm64")
            digest = hashlib.sha256(archive.read_bytes()).hexdigest()
            output = root / "workbench"
            with patch.dict(workbench.ARCHIVE_SHA256, {"macos-arm64": digest}):
                result = workbench.stage_workbench(archive, output, "macos-arm64")
                self.assertEqual(result["executable"], "VSCodium.app/Contents/MacOS/VSCodium")
                executable = output / result["executable"]
                self.assertEqual(executable.read_bytes(), executable_header("macos-arm64"))
                executable.rename(executable.with_name("Electron"))
                with self.assertRaisesRegex(ValueError, "Missing packaging input"):
                    workbench.verify_workbench(output, "macos-arm64", expected=result)

    def test_workbench_pinned_archive_still_refuses_member_traversal(self):
        import stage_studio_workbench as workbench
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve(strict=True)
            archive = root / "bad.zip"
            with zipfile.ZipFile(archive, "w") as bundle:
                bundle.writestr("../outside", "unexpected")
            digest = hashlib.sha256(archive.read_bytes()).hexdigest()
            with patch.dict(workbench.ARCHIVE_SHA256, {"windows-x64": digest}):
                with self.assertRaisesRegex(RuntimeError, "Unsafe package path component"):
                    workbench.stage_workbench(archive, root / "output", "windows-x64")
            self.assertFalse((root / "outside").exists())
            self.assertFalse((root / "output").exists())

    @unittest.skipIf(os.name == "nt", "Creating a POSIX directory link requires a POSIX host")
    def test_workbench_refuses_redirected_output_parent(self):
        import stage_studio_workbench as workbench
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve(strict=True)
            archive = self.workbench_fixture(root)
            destination = root / "destination"
            destination.mkdir()
            alias = root / "redirect"
            alias.symlink_to(destination, target_is_directory=True)
            digest = hashlib.sha256(archive.read_bytes()).hexdigest()
            with patch.dict(workbench.ARCHIVE_SHA256, {"windows-x64": digest}):
                with self.assertRaisesRegex(RuntimeError, "Attempt parent must not traverse"):
                    workbench.stage_workbench(archive, alias / "output", "windows-x64")
            self.assertEqual(list(destination.iterdir()), [])

    @unittest.skipIf(os.name == "nt", "POSIX archive mode and symlink preservation requires a POSIX host")
    def test_workbench_tar_preserves_executable_and_relative_links(self):
        import stage_studio_workbench as workbench
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve(strict=True)
            repository = root / "repo"
            extension = repository / "editor/workbench-extension"
            extension.mkdir(parents=True)
            (extension / "package.json").write_text(
                '{"name":"studio-workbench","publisher":"caesura","main":"./extension.cjs"}')
            (extension / "extension.cjs").write_text("module.exports={}")
            shutil.copytree(Path(__file__).resolve().parents[2] / "editor/professional", repository / "editor/professional")
            helpers = repository / "editor/electron"
            helpers.mkdir()
            for name in workbench.RUNTIME_HELPERS:
                (helpers / name).write_text("module.exports={}")
            archive = root / "linux.tar.gz"
            files = {
                "codium": executable_header("linux-x64"),
                "resources/app/product.json": b'{"applicationName":"codium","version":"1.143.17232"}',
                "resources/app/package.json": b'{"name":"VSCodium"}',
                "resources/app/LICENSE.txt": b"Vendor license",
                "resources/app/ThirdPartyNotices.txt": b"Vendor notices",
            }
            with tarfile.open(archive, "w:gz") as bundle:
                for name, value in files.items():
                    member = tarfile.TarInfo(name)
                    member.size = len(value)
                    member.mode = 0o755 if name == "codium" else 0o644
                    bundle.addfile(member, io.BytesIO(value))
                link = tarfile.TarInfo("codium-alias")
                link.type = tarfile.SYMTYPE
                link.linkname = "codium"
                bundle.addfile(link)
            digest = hashlib.sha256(archive.read_bytes()).hexdigest()
            with patch.dict(workbench.ARCHIVE_SHA256, {"linux-x64": digest}):
                output = root / "workbench"
                workbench.stage_workbench(archive, output, "linux-x64", repo=repository)
                self.assertTrue(os.access(output / "codium", os.X_OK))
                self.assertEqual((output / "codium-alias").readlink(), Path("codium"))

    def test_windows_installer_handles_mixed_architecture_python_payload(self):
        import package_studio
        key = "ELECTRON_BUILDER_7Z_FILTER"
        # Windows installs the entire portable Python tree, including the
        # ARM64 launchers in pip's distlib, through the embedded Nsis7z.
        with patch.dict(os.environ, {key: "ARM"}):
            self.assertEqual(package_studio.builder_environment(host_target("win32", "AMD64"))[key], "BCJ")
            self.assertEqual(os.environ[key], "ARM")
            for target in (host_target("linux", "x86_64"), host_target("darwin", "arm64")):
                self.assertEqual(package_studio.builder_environment(target)[key], "ARM")
        with patch.dict(os.environ):
            os.environ.pop(key, None)
            self.assertEqual(package_studio.builder_environment(host_target("win32", "AMD64"))[key], "BCJ")
            self.assertNotIn(key, os.environ)

    def test_target_profiles_use_native_bin_and_builder_architecture(self):
        args = argparse.Namespace(out=Path("out"), unpacked=False, electron_dist=None)
        profiles = [
            ("win32", "AMD64", "windows-x64", "python.exe", "--win", "--x64"),
            ("linux", "x86_64", "linux-x64", "bin/python3", "--linux", "--x64"),
            ("darwin", "arm64", "macos-arm64", "bin/python3", "--mac", "--arm64"),
        ]
        for system, machine, name, interpreter, os_flag, arch_flag in profiles:
            with self.subTest(name=name):
                target = host_target(system, machine)
                self.assertEqual(target.name, name)
                self.assertEqual(target.python, interpreter)
                command = builder_command(args, target, Path("editor"))
                self.assertIn(os_flag, command)
                self.assertIn(arch_flag, command)
                self.assertEqual(command[command.index("--publish") + 1], "never")

        with self.assertRaisesRegex(ValueError, "Unsupported"):
            host_target("darwin", "x86_64")

    def test_architecture_headers_reject_platform_swaps(self):
        profiles = [host_target("win32", "AMD64"), host_target("linux", "x86_64"),
                    host_target("darwin", "arm64")]
        with tempfile.TemporaryDirectory() as temporary:
            binary = Path(temporary) / "runtime"
            for expected in profiles:
                binary.write_bytes(executable_header(expected.name))
                for candidate in profiles:
                    with self.subTest(actual=expected.name, selected=candidate.name):
                        self.assertEqual(matches_target(binary, candidate), candidate == expected)

    def test_macos_fat_binary_requires_arm64_slice(self):
        target = host_target("darwin", "arm64")
        header = bytearray(128)
        header[:4] = b"\xca\xfe\xba\xbf"
        struct.pack_into(">II", header, 4, 1, 0x0100000C)
        with tempfile.TemporaryDirectory() as temporary:
            fat = Path(temporary) / "universal"
            fat.write_bytes(header)
            self.assertTrue(matches_target(fat, target))
            struct.pack_into(">I", header, 8, 0x01000007)
            fat.write_bytes(header)
            self.assertFalse(matches_target(fat, target))

    def test_refuse_stale_native_install_without_removing_author_files(self):
        target = host_target("win32", "AMD64")
        with tempfile.TemporaryDirectory() as temporary:
            engine, python = self.studio_inputs(Path(temporary), target)
            check_inputs(engine, python, None, target)
            for name in ("lib/zstd_static.lib", "lib64/libsoloud.a", "Lib/FreeType.LIB"):
                with self.subTest(name=name):
                    archive = engine / name
                    archive.parent.mkdir(parents=True, exist_ok=True)
                    archive.write_bytes(b"!<arch>\n")
                    with self.assertRaisesRegex(ValueError, "fresh install"):
                        check_inputs(engine, python, None, target)
                    self.assertEqual(archive.read_bytes(), b"!<arch>\n")
                    archive.unlink()
            check_inputs(engine, python, None, target)

    def test_windows_engine_and_lua_require_redistributables_beside_the_executables(self):
        target = host_target("win32", "AMD64")
        with tempfile.TemporaryDirectory() as temporary:
            engine, python = self.studio_inputs(Path(temporary), target)
            check_inputs(engine, python, None, target)

            (engine / target.engine).write_bytes(windows_image("KERNEL32.dll", "MSVCP140.dll"))
            (engine / target.lua).write_bytes(windows_image(delayed=("MSVCP140.dll",)))
            with self.assertRaisesRegex(ValueError, "msvcp140.dll"):
                check_inputs(engine, python, None, target)

            (engine / "msvcp140.dll").write_bytes(windows_image("VCRUNTIME140_1.dll"))
            with self.assertRaisesRegex(ValueError, "vcruntime140_1.dll"):
                check_inputs(engine, python, None, target)
            (engine / "vcruntime140_1.dll").write_bytes(windows_image())
            with self.assertRaisesRegex(ValueError, "msvcp140.dll"):
                check_inputs(engine, python, None, target)

            lua_dir = (engine / target.lua).parent
            (lua_dir / "msvcp140.dll").write_bytes(windows_image("VCRUNTIME140_1.dll"))
            (lua_dir / "vcruntime140_1.dll").write_bytes(executable_header("linux-x64"))
            with self.assertRaisesRegex(ValueError, "vcruntime140_1.dll"):
                check_inputs(engine, python, None, target)
            (lua_dir / "vcruntime140_1.dll").write_bytes(windows_image())
            check_inputs(engine, python, None, target)

            (engine / target.lua).write_bytes(windows_image("MSVCP140D.dll"))
            with self.assertRaisesRegex(ValueError, "Debug CRT msvcp140d.dll"):
                check_inputs(engine, python, None, target)

            (engine / target.lua).write_bytes(windows_image())
            (engine / target.engine).write_bytes(windows_image("extra-media.dll"))
            (engine / "extra-media.dll").write_bytes(windows_image("MSVCP140D.dll"))
            with self.assertRaisesRegex(ValueError, "extra-media.dll imports the Debug CRT"):
                check_inputs(engine, python, None, target)

    @unittest.skipIf(os.name == "nt", "Unix standalone Python uses relative interpreter links")
    def test_distribution_copy_preserves_links_and_refuses_host_targets(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            distribution = root / "distribution"
            distribution.mkdir()
            alias = root / "distribution-alias"
            alias.symlink_to(distribution, target_is_directory=True)
            source = alias / "python"
            (source / "bin").mkdir(parents=True)
            interpreter = source / "bin/python3.12"
            interpreter.write_text("Contents")
            interpreter.chmod(0o700)
            (source / "bin/python3").symlink_to("python3.12")
            output = root / "portable"
            copy_distribution(source, output)
            self.assertEqual((output / "bin/python3").readlink(), Path("python3.12"))
            self.assertTrue(os.access(output / "bin/python3", os.X_OK))

            external = distribution / "host"
            external.write_text("Host-only")
            (source / "bin/external").symlink_to("../../host")
            with self.assertRaisesRegex(ValueError, "leaves its input tree"):
                copy_distribution(source, root / "rejected")


if __name__ == "__main__":
    unittest.main()
