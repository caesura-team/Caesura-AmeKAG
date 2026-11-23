"""Platform layouts, executable identity, and portable-resource preservation."""

import argparse
import os
from pathlib import Path
import struct
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
from package_studio import builder_command, copy_distribution, host_target, matches_target  # noqa: E402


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

    @unittest.skipIf(os.name == "nt", "Unix standalone Python uses relative interpreter links")
    def test_distribution_copy_preserves_links_and_refuses_host_targets(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "python"
            (source / "bin").mkdir(parents=True)
            interpreter = source / "bin/python3.12"
            interpreter.write_text("Contents")
            interpreter.chmod(0o700)
            (source / "bin/python3").symlink_to("python3.12")
            output = root / "portable"
            copy_distribution(source, output)
            self.assertEqual((output / "bin/python3").readlink(), Path("python3.12"))
            self.assertTrue(os.access(output / "bin/python3", os.X_OK))

            external = root / "host"
            external.write_text("Host-only")
            (source / "bin/external").symlink_to("../../host")
            with self.assertRaisesRegex(ValueError, "leaves its input tree"):
                copy_distribution(source, root / "rejected")


if __name__ == "__main__":
    unittest.main()
