"""Exercise the Studio document service through the shipped engine entry point."""
import base64
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
import wave


ENGINE = Path(sys.argv.pop(1)).resolve()


def digest(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


class StudioWorkspaceTest(unittest.TestCase):
    def setUp(self):
        self.external = tempfile.TemporaryDirectory(prefix="caesura-studio-")
        self.addCleanup(self.external.cleanup)
        self.work = Path(self.external.name)
        self.root = self.work / "中文 项目"
        self.root.mkdir()
        (self.root / "scenes").mkdir()
        (self.root / "caesura.project.json").write_text(
            '{"name":"作者项目","entry":"scenes/第二幕.ks"}', encoding="utf-8"
        )
        self.text = "\ufeff*start\r\n台词 🪷\r\n"
        self.story = self.root / "scenes" / "第二幕.ks"
        self.story.write_bytes(self.text.encode("utf-8"))
        (self.root / "story.ks").write_bytes(b"")
        (self.root / "broken.ks").write_bytes(b"\xff")
        (self.work / "outside.ks").write_bytes(b"outside")

    def requests(self, *requests, **process_options):
        wire = "".join(
            json.dumps({"id": index, "method": method, "params": params}, ensure_ascii=False) + "\n"
            for index, (method, params) in enumerate(requests)
        )
        proc = subprocess.run(
            [str(ENGINE), "--studio-workspace", str(self.root)],
            input=wire.encode("utf-8"),
            capture_output=True,
            cwd=self.work,
            timeout=30,
            **process_options,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr.decode("utf-8", errors="replace"))
        replies = [json.loads(line) for line in proc.stdout.splitlines()]
        self.assertEqual([reply["id"] for reply in replies], list(range(len(requests))))
        return replies

    def test_unicode_workspace_and_typed_read_errors(self):
        info, doc, empty, missing, bad_encoding, outside = self.requests(
            ("workspace.info", {}),
            ("document.read", {"path": "scenes/第二幕.ks"}),
            ("document.read", {"path": "story.ks"}),
            ("document.read", {"path": "missing.ks"}),
            ("document.read", {"path": "broken.ks"}),
            ("document.read", {"path": "../outside.ks"}),
        )
        self.assertEqual(Path(info["result"]["root"]), self.root.resolve())
        self.assertEqual(info["result"]["name"], "作者项目")
        self.assertEqual(info["result"]["entry"], "scenes/第二幕.ks")
        self.assertEqual(info["result"]["documents"], ["broken.ks", "scenes/第二幕.ks", "story.ks"])
        self.assertEqual(doc["result"]["text"], self.text)
        self.assertEqual(doc["result"]["revision"], digest(self.text))
        self.assertEqual(empty["result"]["text"], "")
        self.assertEqual(empty["result"]["revision"], digest(""))
        self.assertEqual(missing["error"]["code"], "NOT_FOUND")
        self.assertEqual(bad_encoding["error"]["code"], "INVALID_UTF8")
        self.assertEqual(outside["error"]["code"], "INVALID_PATH")

    def test_save_retry_conflict_and_reopen(self):
        first = {"path": "scenes/第二幕.ks", "text": self.text + "新台词\r\n",
                 "expectedRevision": digest(self.text)}
        competing = {**first, "text": "must retain both writers"}
        saved, stale, retry = self.requests(
            ("document.save", first), ("document.save", competing), ("document.save", first)
        )
        self.assertEqual(saved["result"]["revision"], digest(first["text"]))
        self.assertEqual(stale["error"]["code"], "REVISION_CONFLICT")
        self.assertEqual(retry["result"], saved["result"])
        self.assertEqual(self.story.read_bytes(), first["text"].encode("utf-8"))
        opened, = self.requests(("document.read", {"path": first["path"]}))
        self.assertEqual(opened["result"], saved["result"])
        self.assertEqual(list(self.story.parent.iterdir()), [self.story])

    def test_readonly_and_oversized_retain_original(self):
        old_mode = self.story.stat().st_mode
        self.story.chmod(stat.S_IREAD)
        try:
            refused, large = self.requests(
                ("document.save", {"path": "scenes/第二幕.ks", "text": "no", "expectedRevision": digest(self.text)}),
                ("document.save", {"path": "scenes/第二幕.ks", "text": "x" * (2 * 1024 * 1024 + 1),
                                   "expectedRevision": digest(self.text)}),
            )
        finally:
            self.story.chmod(old_mode)
        self.assertEqual(refused["error"]["code"], "READ_ONLY")
        self.assertEqual(large["error"]["code"], "TOO_LARGE")
        self.assertEqual(self.story.read_bytes(), self.text.encode("utf-8"))

    def test_failed_write_retains_original_and_removes_stage(self):
        request = ("document.save", {"path": "scenes/第二幕.ks", "text": "x" * 2048,
                                     "expectedRevision": digest(self.text)})
        if os.name == "nt":
            # Allow Studio to read and stage, then deny the publication.
            import ctypes
            from ctypes import wintypes

            kernel = ctypes.WinDLL("kernel32", use_last_error=True)
            open_file = kernel.CreateFileW
            open_file.argtypes = (
                wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
                wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE,
            )
            open_file.restype = wintypes.HANDLE
            kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
            kernel.CloseHandle.restype = wintypes.BOOL
            locked_file = open_file(str(self.story), 0x80000000, 3, None, 3, 0, None)
            if locked_file in (None, ctypes.c_void_p(-1).value):
                self.fail(f"Could not open lock fixture: {ctypes.get_last_error()}")
            try:
                failure, = self.requests(request)
            finally:
                kernel.CloseHandle(locked_file)
        else:
            # Permit one partial write and cause the next to fail with EFBIG.
            import resource
            import signal

            def limit_stage_size():
                signal.signal(signal.SIGXFSZ, signal.SIG_IGN)
                resource.setrlimit(resource.RLIMIT_FSIZE, (1024, 1024))

            failure, = self.requests(request, preexec_fn=limit_stage_size, restore_signals=False)

        self.assertEqual(failure["error"]["code"], "WRITE_FAILED")
        self.assertEqual(self.story.read_bytes(), self.text.encode("utf-8"))
        self.assertEqual(list(self.story.parent.iterdir()), [self.story])

    def test_external_edit_and_invalid_path_shapes(self):
        revision = digest(self.text)
        self.story.write_bytes(b"external changes")
        responses = self.requests(
            ("document.save", {"path": "scenes/第二幕.ks", "text": "workspace text", "expectedRevision": revision}),
            ("document.read", {"path": str(self.work / "outside.ks")}),
            ("document.read", {"path": "scenes\\第二幕.ks"}),
            ("document.read", {"path": "story.ks:stream.ks"}),
            ("document.read", {"path": "scenes//第二幕.ks"}),
            ("document.read", {"path": "scenes./第二幕.ks"}),
            ("document.read", {"path": "NUL.ks"}),
            ("eval", {"code": "return 'restricted'"}),
        )
        self.assertEqual(responses[0]["error"]["code"], "REVISION_CONFLICT")
        self.assertEqual([r["error"]["code"] for r in responses[1:-1]], ["INVALID_PATH"] * 6)
        self.assertEqual(responses[-1]["error"]["code"], "UNKNOWN_METHOD")
        self.assertEqual(self.story.read_bytes(), b"external changes")

    def test_refuses_linked_subdirectories(self):
        external = self.work / "external"
        external.mkdir()
        (external / "escape.ks").write_bytes(b"external")
        link = self.root / "linked"
        if os.name == "nt":
            subprocess.run(["cmd.exe", "/d", "/c", "mklink", "/J", str(link), str(external)],
                           check=True, capture_output=True, timeout=15)
        else:
            link.symlink_to(external, target_is_directory=True)
        info, read, save = self.requests(
            ("workspace.info", {}),
            ("document.read", {"path": "linked/escape.ks"}),
            ("document.save", {"path": "linked/escape.ks", "text": "blocked", "expectedRevision": digest("external")}),
        )
        self.assertNotIn("linked/escape.ks", info["result"]["documents"])
        self.assertEqual(read["error"]["code"], "INVALID_PATH")
        self.assertEqual(save["error"]["code"], "INVALID_PATH")
        self.assertEqual((external / "escape.ks").read_bytes(), b"external")


    def test_imports_and_lists_project_assets(self):
        png = base64.b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1cAAAAASUVORK5CYII="
        )
        source = self.work / "窗外.png"
        source.write_bytes(png)
        voice = self.work / "第一句.wav"
        with wave.open(str(voice), "wb") as output:
            output.setparams((1, 2, 8000, 1, "NONE", "not compressed"))
            output.writeframes(b"\x01\x00")
        nested = self.root / "assets" / "fg" / "表情"
        nested.mkdir(parents=True)
        (nested / "开心.PNG").write_bytes(png)
        (nested / "ignored.txt").write_bytes(b"not an image")
        (self.root / "assets" / "ignored.png").write_bytes(png)

        imported, dialogue, listed = self.requests(
            ("assets.import", {"source": str(source), "kind": "bg"}),
            ("assets.import", {"source": str(voice), "kind": "voice"}),
            ("assets.list", {}),
        )
        expected_image = {"kind": "bg", "name": "窗外.png", "path": "assets/bg/窗外.png"}
        expected_voice = {"kind": "voice", "name": "第一句.wav", "path": "assets/voice/第一句.wav"}
        self.assertEqual(imported["result"], expected_image)
        self.assertEqual(dialogue["result"], expected_voice)
        self.assertEqual(listed["result"]["assets"], [
            expected_image,
            {"kind": "fg", "name": "开心.PNG", "path": "assets/fg/表情/开心.PNG"},
            expected_voice,
        ])
        self.assertEqual((self.root / expected_image["path"]).read_bytes(), png)
        self.assertEqual((self.root / expected_voice["path"]).read_bytes(), voice.read_bytes())

    def test_asset_import_refuses_collision_format_and_size(self):
        source = self.work / "房间.png"
        source.write_bytes(b"new bytes")
        target = self.root / "assets" / "bg" / source.name
        target.parent.mkdir(parents=True)
        target.write_bytes(b"original bytes")
        large = self.work / "over.wav"
        with large.open("wb") as audio:
            audio.truncate(64 * 1024 * 1024 + 1)
        duplicate, wrong_kind, traversal, relative, oversize = self.requests(
            ("assets.import", {"source": str(source), "kind": "bg"}),
            ("assets.import", {"source": str(source), "kind": "voice"}),
            ("assets.import", {"source": str(source), "kind": "../../bg"}),
            ("assets.import", {"source": source.name, "kind": "bg"}),
            ("assets.import", {"source": str(large), "kind": "voice"}),
        )
        self.assertEqual(duplicate["error"]["code"], "ASSET_EXISTS")
        self.assertEqual(wrong_kind["error"]["code"], "INVALID_ASSET")
        self.assertEqual(traversal["error"]["code"], "INVALID_ASSET")
        self.assertEqual(relative["error"]["code"], "INVALID_PATH")
        self.assertEqual(oversize["error"]["code"], "TOO_LARGE")
        self.assertEqual(target.read_bytes(), b"original bytes")
        self.assertEqual(list(target.parent.iterdir()), [target])

    def test_asset_preview_ranges_revisions_and_path_scope(self):
        asset = self.root / "assets" / "voice" / "台词.wav"
        asset.parent.mkdir(parents=True)
        payload = bytes(range(16))
        asset.write_bytes(payload)
        preview = {"path": "assets/voice/台词.wav", "offset": 4, "length": 6}
        sliced, past_end, oversized, script, traversal, negative = self.requests(
            ("assets.read", preview),
            ("assets.read", {**preview, "offset": 17}),
            ("assets.read", {**preview, "length": 256 * 1024 + 1}),
            ("assets.read", {**preview, "path": "scenes/第二幕.ks"}),
            ("assets.read", {**preview, "path": "assets/voice/../../broken.ks"}),
            ("assets.read", {**preview, "offset": -1}),
        )
        result = sliced["result"]
        self.assertEqual(result["path"], preview["path"])
        self.assertEqual(result["kind"], "voice")
        self.assertEqual(base64.b64decode(result["bytes"]), payload[4:10])
        self.assertEqual(result["size"], len(payload))
        self.assertEqual([r["error"]["code"] for r in (past_end, oversized, negative)], ["INVALID_RANGE"] * 3)
        self.assertEqual([r["error"]["code"] for r in (script, traversal)], ["INVALID_PATH"] * 2)

        matched, = self.requests(("assets.read", {**preview, "expectedRevision": result["revision"]}))
        self.assertEqual(matched["result"], result)
        replacement = asset.with_name("replacement.wav")
        replacement.write_bytes(bytes(reversed(payload)))
        replacement.replace(asset)
        stale, metadata, eof = self.requests(
            ("assets.read", {**preview, "expectedRevision": result["revision"]}),
            ("assets.read", {**preview, "offset": 0, "length": 0}),
            ("assets.read", {**preview, "offset": len(payload) - 2, "length": 9}),
        )
        self.assertEqual(stale["error"]["code"], "ASSET_CHANGED")
        self.assertEqual(metadata["result"]["bytes"], "")
        self.assertNotEqual(metadata["result"]["revision"], result["revision"])
        self.assertEqual(base64.b64decode(eof["result"]["bytes"]), bytes([1, 0]))

    def test_asset_import_refuses_linked_destination(self):
        linked = self.root / "assets" / "bg"
        linked.parent.mkdir()
        external = self.work / "external"
        external.mkdir()
        (external / "linked.png").write_bytes(b"outside asset")
        source = self.work / "chosen.png"
        source.write_bytes(b"choice")
        if os.name == "nt":
            subprocess.run(["cmd.exe", "/d", "/c", "mklink", "/J", str(linked), str(external)],
                           check=True, capture_output=True, timeout=15)
        else:
            linked.symlink_to(external, target_is_directory=True)

        listed, refused, read = self.requests(
            ("assets.list", {}),
            ("assets.import", {"source": str(source), "kind": "bg"}),
            ("assets.read", {"path": "assets/bg/linked.png", "offset": 0, "length": 4}),
        )
        self.assertEqual(listed["result"]["assets"], [])
        self.assertEqual(refused["error"]["code"], "INVALID_PATH")
        self.assertEqual(read["error"]["code"], "INVALID_PATH")
        self.assertEqual(list(external.iterdir()), [external / "linked.png"])



if __name__ == "__main__":
    unittest.main()
