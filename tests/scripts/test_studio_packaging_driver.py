"""Platform layouts, executable identity, and portable-resource preservation."""

import argparse
import os
from pathlib import Path
import struct
import sys
import tempfile
import unittest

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


class StudioPackagingDriverTests(unittest.TestCase):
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

    def test_windows_engine_and_lua_require_redistributables_beside_the_executables(self):
        target = host_target("win32", "AMD64")
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            engine, python = root / "engine", root / "python"
            for folder, files in (
                (engine, ("scripts/caesura.py", "scripts/studio_export.py", "tools/project_templates/manifest.json",
                          "assets/fonts/NotoSansCJKsc-Regular.otf", "assets/fonts/LICENSE-NotoSansCJK.txt",
                          "LICENSE", "SDL3.dll", target.engine, target.lua)),
                (python, ("LICENSE.txt", target.python)),
            ):
                for file in files:
                    path = folder / file
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(windows_image("KERNEL32.dll"))
                    if path.suffix == ".exe":
                        path.chmod(0o700)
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
