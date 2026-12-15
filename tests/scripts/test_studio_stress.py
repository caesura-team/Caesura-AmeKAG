"""Freeze Studio's C/Deep data and exercise production KAG compilation, outlines and execution."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
import zlib

ROOT = Path(__file__).resolve().parents[2]
FIXTURES = ROOT / "tests/fixtures/studio"
sys.path.insert(0, str(ROOT / "scripts"))
from caesura_build import find_lua


def cli(action, path):
    return subprocess.run([sys.executable, "-I", "-B", FIXTURES / "stress.py", action, path],
                          cwd=path.parent, capture_output=True, text=True, encoding="utf-8", timeout=60)


def probe(folder, *flags):
    return subprocess.run([find_lua(), FIXTURES / "stress.lua", ROOT / "scripts", folder.name, *flags],
                          cwd=folder, capture_output=True, text=True, encoding="utf-8", timeout=90)


class StudioStress(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temporary = tempfile.TemporaryDirectory(prefix="caesura-stress-")
        cls.addClassCleanup(temporary.cleanup)
        cls.base = Path(temporary.name).resolve()
        cls.output = cls.base / "压力样本 C"
        built = cli("--output", cls.output)
        if built.returncode:
            raise AssertionError(built.stdout + built.stderr)
        cls.report = json.loads((cls.output / "stress.json").read_bytes())

    def test_frozen_rebuild_and_inventory(self):
        other = self.base / "交接后"
        result = cli("--output", other)
        self.assertEqual(result.returncode, 0, result.stderr)
        expected = (FIXTURES / "stress.sha256").read_text(encoding="ascii").strip()
        for directory in (self.output, other):
            ledger = (directory / "stress.json").read_bytes()
            self.assertEqual(hashlib.sha256(ledger).hexdigest(), expected)
            self.assertEqual(self.report["seed"], 20261215)
            files = {path.relative_to(directory).as_posix() for path in directory.rglob("*") if path.is_file()}
            self.assertEqual(files, set(self.report["files"]) | {"stress.json"})
            for name, record in self.report["files"].items():
                data = (directory / name).read_bytes()
                self.assertEqual(record["sha256"], hashlib.sha256(data).hexdigest(), name)
                self.assertEqual(record["bytes"], len(data), name)
        result = cli("--verify", other)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_real_studio_outlines_and_compiler_resolve_all_edges_and_chinese_text(self):
        for case, expected in {
            "C": (100, 1000, 3000, 99, 100000, 1000),
            "Deep": (10, 10000, 9999, 9, 0, 0),
        }.items():
            with self.subTest(case=case):
                project = self.output / case
                result = probe(project)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                observed = json.loads(result.stdout.splitlines()[-1])
                fields = ("scripts", "scenes", "edges", "cross_file", "han", "assets")
                self.assertEqual(tuple(observed[key] for key in fields), expected)
                planned = self.report["cases"][case]
                for key in fields:
                    self.assertEqual(planned[key], observed[key])
                self.assertEqual(observed["reachable"], planned["scenes"])
                self.assertEqual(len(list(project.rglob("*.ks"))), planned["scripts"])
                self.assertEqual(observed["script_bytes"], sum(p.stat().st_size for p in project.rglob("*.ks")))
                self.assertEqual(planned["bytes"], sum(p.stat().st_size for p in project.rglob("*") if p.is_file()))
                print(case, observed)

    def test_png_indices_are_distinct_and_decodable(self):
        images = list((self.output / "C/assets/bg").glob("*.png"))
        self.assertEqual(len(images), 1000)
        unique = set()
        for image in images:
            data = image.read_bytes()
            self.assertEqual(data[:8], b"\x89PNG\r\n\x1a\n")
            offset = 8
            chunks = {}
            while offset < len(data):
                size, tag = struct.unpack_from(">I4s", data, offset)
                body = data[offset + 8:offset + 8 + size]
                crc, = struct.unpack_from(">I", data, offset + 8 + size)
                self.assertEqual(zlib.crc32(tag + body), crc)
                chunks[tag.decode("ascii")] = body
                offset += 12 + size
            self.assertEqual(chunks["IEND"], b"")
            self.assertEqual(struct.unpack(">IIBBBBB", chunks["IHDR"]), (32, 18, 8, 3, 0, 0, 0))
            raw = zlib.decompress(chunks["IDAT"])
            self.assertEqual(len(raw), 33 * 18)
            self.assertFalse(any(raw[::33]))
            self.assertLess(max(raw), len(chunks["PLTE"]) // 3)
            unique.add(raw)
        self.assertEqual(len(unique), len(images))

    def test_headless_runner_takes_the_first_route_and_visits_every_deep_node_in_order(self):
        # The runtime owns a writable cache/ksc. Never execute from the frozen copy.
        for case, count in (("C", 1000), ("Deep", 10000)):
            with self.subTest(case=case):
                folder = self.base / "play" / case
                shutil.copytree(self.output / case, folder)
                result = probe(folder, "--play")
                self.assertEqual(result.returncode, 0, result.stdout[-1500:] + result.stderr[-1500:])
                summary = json.loads(result.stdout.splitlines()[-1])
                self.assertEqual(summary["visited"], count)
                self.assertEqual(summary["cross_file"], self.report["cases"][case]["cross_file"])
                self.assertEqual(summary["choices"], 900 if case == "C" else 0)
                print(case, summary)

    def test_changed_edge_rejected_even_if_ledger_is_adjusted(self):
        root = self.base / "edited"
        shutil.copytree(self.output, root)
        name = "C/assets/script/chapter001.ks"
        scene = root / name
        data = scene.read_bytes().replace(b"*s0002", b"*absent", 1)
        scene.write_bytes(data)
        report = json.loads((root / "stress.json").read_bytes())
        report["files"][name].update(sha256=hashlib.sha256(data).hexdigest(), bytes=len(data))
        (root / "stress.json").write_text(json.dumps(report), encoding="utf-8")
        refused = cli("--verify", root)
        self.assertEqual(refused.returncode, 1)
        self.assertIn(name, refused.stderr)
        failed = probe(root / "C")
        self.assertNotEqual(failed.returncode, 0)
        self.assertIn("*absent", failed.stderr)
        self.assertEqual(scene.read_bytes(), data)

    def test_existing_directory_and_aliased_targets_are_never_replaced(self):
        host = self.base / "outside"
        host.mkdir()
        sentinel = host / "note"
        sentinel.write_bytes(b"private")
        link = self.base / "alias"
        if os.name == "nt":
            import _winapi
            _winapi.CreateJunction(str(host), str(link))
            self.addCleanup(link.rmdir)
        else:
            link.symlink_to(host, target_is_directory=True)
            self.addCleanup(link.unlink)
        for target in (host, link / "copy"):
            refused = cli("--output", target)
            self.assertEqual(refused.returncode, 1, refused.stdout)
        self.assertEqual(list(host.iterdir()), [sentinel])
        self.assertEqual(sentinel.read_bytes(), b"private")


if __name__ == "__main__":
    unittest.main(verbosity=2)
