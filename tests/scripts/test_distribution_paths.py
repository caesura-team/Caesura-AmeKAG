"""Keep build-machine paths out of packaged game runtimes.

This also runs against each Release engine during CTest. Pass other installed
binaries explicitly when checking a final payload or its bundled runtimes.
"""
import argparse
import os
from pathlib import Path
import sys
import tempfile
import unittest


def embedded_roots(binary: Path, roots):
    markers = {}
    for i, root in enumerate(roots):
        raw = os.fspath(root)
        if not raw or raw in ("/", "\\") or not root.is_absolute() or root == Path(root.anchor):
            raise ValueError("Expected an absolute build or checkout directory")
        # Some __FILE__ values in third-party libraries use Windows paths
        # even though CMake-generated definitions use forward slashes.
        for spelling in (raw.replace("\\", "/"), raw.replace("/", "\\")):
            for encoding in ("utf-8", "utf-16-le"):
                markers[spelling.encode(encoding).lower()] = i
    overlap = max(map(len, markers)) - 1
    found, tail = set(), b""
    with binary.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            data = tail + chunk.lower()
            found.update(index for marker, index in markers.items() if marker in data)
            tail = data[-overlap:]
    return sorted(found)


class DistributionPaths(unittest.TestCase):
    def test_utf8_and_wide_paths_across_buffer_boundaries(self):
        with tempfile.TemporaryDirectory() as scratch:
            file = Path(scratch) / "player.bin"
            roots = [Path(scratch) / "SOURCE 甲", Path(scratch) / "OUT"]
            file.write_bytes(b"0" * (1024 * 1024 - 7) + roots[0].as_posix().lower().encode("utf8")
                             + b"\0" + str(roots[1]).replace("/", "\\").encode("utf-16-le"))
            self.assertEqual(embedded_roots(file, roots), [0, 1])
            file.write_bytes(b"src/entry/Engine.cpp\0external/bx/file.cpp")
            self.assertEqual(embedded_roots(file, roots), [])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--binary", action="append", type=Path, default=[])
    parser.add_argument("--engine", type=Path)
    parser.add_argument("--config")
    parser.add_argument("--forbid", action="append", type=Path, default=[])
    args = parser.parse_args()
    if args.engine:
        if args.config is None:
            parser.error("--engine requires --config")
        if args.config.casefold() == "release":
            args.binary.append(args.engine)
            # Studio identifies the engine without launching a candidate.
            # Optimized builds must retain the same complete version marker.
            sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
            from package_studio import studio_versions
            marker = ("Caesura (AmeKAG) v" + studio_versions()[1]).encode("ascii") + b"\0"
            if marker not in args.engine.read_bytes():
                raise ValueError("Release engine has no complete Studio version marker")
    if not unittest.TextTestRunner().run(unittest.defaultTestLoader.loadTestsFromTestCase(DistributionPaths)).wasSuccessful():
        return 1
    failed = False
    for binary in args.binary:
        roots = args.forbid or [Path(__file__).resolve().parents[2]]
        if not binary.is_file() or not binary.stat().st_size:
            raise ValueError("Missing runtime binary")
        found = embedded_roots(binary, roots)
        # Report only labels and counts. Do not repeat private roots in CI logs.
        print(f"{binary.name}: {len(found)} embedded build roots")
        failed |= bool(found)
    return int(failed)


if __name__ == "__main__":
    sys.exit(main())
