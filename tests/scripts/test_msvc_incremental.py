"""A real header-only change must invalidate the object under the selected Ninja toolchain."""
from pathlib import Path
import argparse
import subprocess
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
from validation_process import run_owned_command


def main():
    parser = argparse.ArgumentParser()
    for argument in ("cmake", "compiler", "generator", "ninja"):
        parser.add_argument("--" + argument, required=True)
    args = parser.parse_args()
    module = Path(__file__).resolve().parents[2] / "cmake/CaesuraMsvcDependencies.cmake"
    with tempfile.TemporaryDirectory(prefix="caesura headers ") as directory:
        root = Path(directory)
        build = root / "build"
        header = root / "value.h"
        (root / "CMakeLists.txt").write_text(
            "cmake_minimum_required(VERSION 3.25)\nproject(Headers LANGUAGES CXX)\n"
            f'include("{module.as_posix()}")\nadd_executable(sample main.cpp)\n', encoding="utf-8")
        (root / "main.cpp").write_text('#include "value.h"\nint main(){return VALUE;}\n', encoding="utf-8")
        header.write_text("#define VALUE 0\n", encoding="ascii")
        subprocess.run([args.cmake, "-S", str(root), "-B", str(build), "-G", args.generator,
                        "-DCMAKE_CXX_COMPILER=" + args.compiler, "-DCMAKE_MAKE_PROGRAM=" + args.ninja], check=True)
        binary = build / "Debug" / "sample.exe" if "Multi-Config" in args.generator else build / "sample.exe"
        for expected in (0, 7):
            if expected:
                header.write_text("#define VALUE 7\n", encoding="ascii")
            # The Windows validation launcher has a private console. Its cl
            # output must still match the prefix detected by the parent.
            with (root / "build.log").open("wb") as log:
                code = run_owned_command([args.cmake, "--build", str(build), "--config", "Debug"],
                                         root, log, log, 45)
            if code:
                raise RuntimeError((root / "build.log").read_bytes()[-4096:])
            result = subprocess.run([str(binary)], cwd=root)
            if result.returncode != expected:
                raise AssertionError(f"Stale binary, expected {expected}, received {result.returncode}")
        deps = subprocess.check_output([args.ninja, "-C", str(build), "-t", "deps"])
        if b"value.h" not in deps:
            raise AssertionError("Compiler dependency log omitted value.h")


if __name__ == "__main__":
    main()
