"""Check Android ARM64 ELF load segments without loading the library."""
import os
from pathlib import Path
import struct
import zipfile


def verify_arm64_pages(path: Path) -> None:
    """Validate file and memory bounds and the 16 KiB PT_LOAD contract."""
    with path.open("rb") as stream:
        _verify_stream(stream, os.fstat(stream.fileno()).st_size, path.name)


def _verify_stream(stream, size, name):
    def check(ok, message):
        if not ok:
            raise ValueError(f"{name}: {message}")

    header = stream.read(64)
    check(len(header) == 64 and header[:7] == b"\x7fELF\x02\x01\x01",
          "Invalid ELF64 little-endian header")
    check(struct.unpack_from("<HHI", header, 16) == (3, 183, 1), "Invalid AArch64 shared ELF header")
    table, = struct.unpack_from("<Q", header, 32)
    header_size, stride, count = struct.unpack_from("<HHH", header, 52)
    check(header_size == 64 and stride == 56 and 0 < count <= 4096
          and header_size <= table <= size - stride * count, "Invalid ELF program header table")
    stream.seek(table)
    rows = stream.read(stride * count)
    check(len(rows) == stride * count, "Truncated ELF program header table")

    loaded = False
    for kind, _, offset, address, _, file_bytes, mem_bytes, alignment in struct.iter_unpack("<II6Q", rows):
        check(file_bytes <= mem_bytes and offset <= size - file_bytes, "ELF segment exceeds file")
        if kind != 1:  # PT_LOAD
            continue
        check(address + mem_bytes <= 1 << 64, "ELF segment exceeds address space")
        check(alignment >= 16384 and (alignment & (alignment - 1)) == 0
              and offset % alignment == address % alignment, "Invalid ELF 16 KiB load alignment")
        loaded = loaded or mem_bytes > 0
    check(loaded, "ELF has no loadable segment")


def verify_apk_offsets(path: Path) -> None:
    """Check stored ARM64 libraries at their actual local ZIP data offsets."""
    with path.open("rb") as stream, zipfile.ZipFile(stream) as package:
        for item in package.infolist():
            if not item.filename.startswith("lib/arm64-v8a/") or not item.filename.endswith(".so"):
                continue
            stream.seek(item.header_offset)
            raw = stream.read(30)
            if len(raw) != 30 or raw[:4] != b"PK\x03\x04":
                raise ValueError("Invalid local APK header")
            method, = struct.unpack_from("<H", raw, 8)
            name_size, extra_size = struct.unpack_from("<HH", raw, 26)
            if method != item.compress_type or method not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                raise ValueError("Invalid APK library compression method")
            # Compressed files are extracted. AAB entries are repackaged into
            # APKs and their original offsets have no bearing on direct loading.
            data_start = item.header_offset + len(raw) + name_size + extra_size
            if method == zipfile.ZIP_STORED and data_start % 16384:
                raise ValueError(f"{item.filename}: unaligned APK data offset for 16 KiB pages")


def verify_game_package(path: Path) -> None:
    """Check the native contents of the final single-ABI APK or base bundle."""
    if path.suffix not in (".apk", ".aab"):
        raise ValueError("Expected APK or AAB")
    prefix = "lib/arm64-v8a/" if path.suffix == ".apk" else "base/lib/arm64-v8a/"
    expected = {prefix + name for name in ("libCaesuraAmeKAG.so", "libSDL3.so")}
    with zipfile.ZipFile(path) as package:
        entries = package.infolist()
        names = {entry.filename for entry in entries}
        manifest = "AndroidManifest.xml" if path.suffix == ".apk" else "base/manifest/AndroidManifest.xml"
        libs = [entry for entry in entries if entry.filename.lower().endswith(".so")]
        if len(names) != len(entries) or manifest not in names or {e.filename for e in libs} != expected:
            raise ValueError("Missing or unexpected package manifest or native library")
        for entry in libs:
            with package.open(entry) as stream:
                _verify_stream(stream, entry.file_size, entry.filename)
    if path.suffix == ".apk":
        verify_apk_offsets(path)


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--package", action="store_true", help="Check a complete ARM64 APK or AAB")
    parser.add_argument("files", type=Path, nargs="+")
    options = parser.parse_args()
    for library in options.files:
        try:
            if options.package:
                verify_game_package(library)
            else:
                verify_arm64_pages(library)
        except (OSError, ValueError, RuntimeError, zipfile.BadZipFile) as error:
            parser.exit(1, f"{error}\nRebuild the ARM64 runtime and package with 16 KiB page support.\n")
        label = "package" if options.package else "ELF segment"
        print(f"{library.name} passed the ARM64 16 KiB {label} check.")
