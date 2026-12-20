"""Offline player-package verifier tests. No signing or network is used."""
import hashlib
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import studio_android_unsigned as builder


def digest(data):
    return hashlib.sha256(data).hexdigest()


class AndroidUnsignedTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="caesura-unsigned-")
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name).resolve()
        self.payload = {
            "assets/game/index.json": b'{"name":"fixture"}',
            "assets/game/data/" + digest(b"scene"): b"scene",
            "lib/arm64-v8a/libCaesuraAmeKAG.so": b"engine",
            "lib/arm64-v8a/libSDL3.so": b"sdl",
        }
        self.expected = {key: digest(data) for key, data in self.payload.items()}
        self.expected["classes.dex"] = digest(b"dex")

    def make(self, kind, *, missing=None, changed=None, extra=None, resources=b"\x12\x01X"):
        if kind == "apk":
            files = {"AndroidManifest.xml": b"manifest", "resources.arsc": b"resources",
                     "classes.dex": b"dex", **self.payload}
        else:
            files = {"base/manifest/AndroidManifest.xml": b"manifest", "base/resources.pb": resources,
                     "base/dex/classes.dex": b"dex", "BundleConfig.pb": b"config",
                     **{"base/" + k: v for k, v in self.payload.items()}}
        if missing:
            del files[missing]
        if changed:
            files[changed] = b"modified"
        if extra:
            files[extra] = b"foreign"
        output = self.base / ("package-unsigned." + kind)
        with zipfile.ZipFile(output, "w") as archive:
            for key, data in files.items():
                archive.writestr(key, data)
        return output

    def test_bundle_must_not_distribute_the_resource_compilers_source_pool(self):
        # AAPT2 ResourceTable: package=2, source_pool=1, tool_fingerprint=4.
        # Source paths can occur after the package. Inspect the encoded table,
        # not a list of familiar host names or only its first field.
        package = b"\x12\x05fileX"
        fingerprint = b"\x22\x04aapt"
        self.assertFalse(builder.verify_unsigned(
            self.make("aab", resources=package + fingerprint), self.expected)["signed"])
        for path in (b"X:\\author\\private\\res\\mipmap\\a.png", b"/srv/build/owner/res/icon.png"):
            pool = b"\x0a" + bytes([len(path)]) + path
            for data in (pool + package, package + pool + fingerprint, b"\x12\xff", b"\x12\x08bad"):
                with self.subTest(data=data):
                    with self.assertRaises(builder.AndroidBuildError) as raised:
                        builder.verify_unsigned(self.make("aab", resources=data), self.expected)
                    self.assertNotIn("author", str(raised.exception))
                    self.assertNotIn("owner", str(raised.exception))

    def test_verifier_requires_all_assets_jni_and_byte_identical_dex(self):
        for kind in ("apk", "aab"):
            with self.subTest(kind=kind):
                root = "" if kind == "apk" else "base/"
                file = self.make(kind)
                self.assertEqual(builder.verify_unsigned(file, self.expected)["sha256"], digest(file.read_bytes()))
                for kwargs in (
                        {"missing": root + "lib/arm64-v8a/libCaesuraAmeKAG.so"},
                        {"changed": root + "assets/game/index.json"},
                        {"changed": "classes.dex" if kind == "apk" else "base/dex/classes.dex"},
                        {"extra": root + "assets/hidden.txt"}, {"extra": "META-INF/KEY.RSA"},
                        {"extra": root + "lib/arm64-v8a/more.so"},
                        {"extra": "classes2.dex" if kind == "apk" else "base/dex/classes2.dex"}):
                    with self.assertRaises(builder.AndroidBuildError):
                        builder.verify_unsigned(self.make(kind, **kwargs), self.expected)

    def test_partial_project_or_existing_output_does_not_run_tools(self):
        project, output = self.base / "project", self.base / "out"
        project.mkdir()
        marker = project / "CaesuraMobile.json"
        marker.write_bytes(b"{}")
        options = dict(project=project, project_sha256="0" * 64, mode="release", sdk=self.base,
                       jdk=self.base, bundletool=self.base / "tool.jar", tools_sha256="1" * 64,
                       work=self.base / "work", output=output)
        with patch("subprocess.run", side_effect=AssertionError("no untrusted calls")):
            with self.assertRaises(builder.AndroidBuildError):
                builder.assemble_unsigned(**options)
            self.assertFalse(output.exists())
            output.mkdir()
            (output / "old.apk").write_bytes(b"old package")
            with self.assertRaises(builder.AndroidBuildError):
                builder.assemble_unsigned(**dict(options, work=self.base / "attempt2"))
            self.assertEqual((output / "old.apk").read_bytes(), b"old package")
            self.assertEqual(marker.read_bytes(), b"{}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
