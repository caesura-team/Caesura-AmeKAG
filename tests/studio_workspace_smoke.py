"""Exercise the Studio document service through the shipped engine entry point."""
import base64
from concurrent.futures import ThreadPoolExecutor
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
    def test_neo_scripts_are_writable_and_preferred_without_relabelling_legacy_documents(self):
        (self.root / "caesura.project.json").unlink()
        (self.root / "story.Ksn").write_bytes(self.text.encode())
        info, opened, saved, added = self.requests(
            ("workspace.info", {}),
            ("document.read", {"path": "story.Ksn"}),
            ("document.save", {"path": "story.Ksn", "text": self.text + "[end]", "expectedRevision": digest(self.text)}),
            ("document.create", {"path": "scenes/夏天.Ksn", "text": "*start", "expectedEntry": "story.Ksn"}))
        self.assertEqual(info["result"]["entry"], "story.Ksn")
        self.assertIn("story.ks", info["result"]["documents"])
        self.assertEqual(opened["result"]["text"], self.text)
        self.assertEqual(saved["result"]["revision"], digest(self.text + "[end]"))
        self.assertIn("result", added)
        self.assertEqual((self.root / "scenes/夏天.Ksn").read_bytes(), b"*start")
        self.assertEqual((self.root / "story.ks").read_bytes(), b"")

    def test_compatibility_metadata_tracks_entry_precedence_without_migrating_the_original(self):
        manifest = self.root / "caesura.project.json"
        for data, status, version, entry in (
            ({"version": "1.0", "entry": "scenes/第二幕.ks"}, "explicit", "1.0", "scenes/第二幕.ks"),
            ({"version": 1, "custom": [True, 8]}, "inferred", "", "story.ks"),
            (None, "unmanaged", "", "story.ks"),
        ):
            if data is None:
                manifest.unlink()
            else:
                manifest.write_bytes(json.dumps(data, ensure_ascii=False).encode("utf-8") + b"\r\n")
            before = manifest.read_bytes() if data else None
            reply, = self.requests(("workspace.info", {}))
            self.assertEqual(reply["result"]["entry"], entry)
            self.assertEqual(reply["result"].get("compatibility"), {"entryMode": status, "version": version})
            self.assertEqual(manifest.read_bytes() if manifest.exists() else None, before)

    def test_native_help_advertises_the_workspace_protocol(self):
        result = subprocess.run([str(ENGINE), "--help"], cwd=self.work,
                                capture_output=True, timeout=10, check=True)
        self.assertIn(b"Studio workspace protocol: Caesura.Studio.Workspace/1", result.stdout)

    def test_save_with_short_lived_reader_checks_disk_again_before_publication(self):
        params = {"path": "scenes/第二幕.ks", "text": self.text + "编辑器的内容\r\n",
                  "expectedRevision": digest(self.text)}
        if os.name != "nt":
            with self.story.open("rb") as reader:
                saved, = self.requests(("document.save", params))
                self.assertEqual(reader.read(), self.text.encode("utf-8"))
            self.assertEqual(saved.get("result", {}).get("revision"), digest(params["text"]), saved)
            self.assertEqual(self.story.read_bytes(), params["text"].encode("utf-8"))
            return
        self.check_windows_reader(params, self.text, ("none", "external", "transaction"))

    if os.name == "nt":
        def test_reader_closing_during_large_revision_check_cannot_lose_an_edit(self):
            # A large on-disk revision widens the window between the final
            # read and publication. Keep the replacement small and constant.
            original = ";" + "a" * 1799999
            params = {"path": "scenes/第二幕.ks", "text": "working edit",
                      "expectedRevision": digest(original)}
            self.check_windows_reader(params, original, ("external",))

    def check_windows_reader(self, params, original, competitors):
        import ctypes
        from ctypes import wintypes
        import time

        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        change = kernel.FindFirstChangeNotificationW
        change.argtypes = (wintypes.LPCWSTR, wintypes.BOOL, wintypes.DWORD)
        change.restype = wintypes.HANDLE
        wait = kernel.WaitForSingleObject
        wait.argtypes = (wintypes.HANDLE, wintypes.DWORD)
        wait.restype = wintypes.DWORD
        close = kernel.FindCloseChangeNotification
        close.argtypes = (wintypes.HANDLE,)
        close.restype = wintypes.BOOL

        for competing in competitors:
            with self.subTest(competing=competing), ThreadPoolExecutor(max_workers=1) as pool:
                self.story.write_bytes(original.encode("utf-8"))
                # Wait for the actual staging path, not a guess about engine startup time.
                notice = change(str(self.story.parent), False, 1)
                self.assertNotIn(notice, (None, ctypes.c_void_p(-1).value))
                try:
                    with self.story.open("rb"):
                        pending = pool.submit(self.requests, ("document.save", params))
                        self.assertEqual(wait(notice, 5000), 0)
                        time.sleep(0.035)
                        if competing == "external":
                            self.story.write_bytes(b"external revision")
                        if competing == "transaction":
                            (self.root / ".caesura-studio-transaction").mkdir()
                    reply, = pending.result(timeout=10)
                finally:
                    close(notice)
                if competing == "transaction":
                    self.assertEqual(reply.get("error", {}).get("code"), "TEXT_RECOVERY_REQUIRED", reply)
                    self.assertEqual(self.story.read_bytes(), original.encode("utf-8"))
                elif competing == "external":
                    self.assertEqual(reply.get("error", {}).get("code"), "REVISION_CONFLICT", reply)
                    self.assertEqual(self.story.read_bytes(), b"external revision")
                else:
                    self.assertEqual(reply.get("result", {}).get("revision"), digest(params["text"]), reply)
                    self.assertEqual(self.story.read_bytes(), params["text"].encode("utf-8"))
                self.assertEqual(list(self.story.parent.iterdir()), [self.story])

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

    def test_live_workspace_pins_or_rechecks_the_selected_directory(self):
        # Opening another process and waiting for workspace.info guarantees
        # the worker already owns the original root, without timing sleeps.
        moved = self.work / "moved"
        with subprocess.Popen([str(ENGINE), "--studio-workspace", str(self.root)], cwd=self.work,
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE) as proc, ThreadPoolExecutor(max_workers=1) as pool:
            try:
                def request(method, params):
                    wire = json.dumps({"id": 1, "method": method, "params": params}) + "\n"
                    proc.stdin.write(wire.encode("utf-8"))
                    proc.stdin.flush()
                    return json.loads(pool.submit(proc.stdout.readline).result(timeout=10))

                self.assertEqual(request("workspace.info", {})["result"]["entry"], "scenes/第二幕.ks")
                if os.name == "nt":
                    # Attribute access alone does not deny a Windows rename.
                    with self.assertRaises(PermissionError):
                        self.root.rename(moved)
                    self.assertEqual(request("document.read", {"path": "story.ks"})["result"]["text"], "")
                else:
                    self.root.rename(moved)
                    self.root.mkdir()
                    (self.root / "story.ks").write_bytes(b"other project")
                    reply = request("document.save", {"path": "story.ks", "text": "bad",
                                                      "expectedRevision": digest("")})
                    self.assertEqual(reply.get("error", {}).get("code"), "PROJECT_CHANGED", reply)
                    self.assertEqual((moved / "story.ks").read_bytes(), b"")
                    self.assertEqual((self.root / "story.ks").read_bytes(), b"other project")
            finally:
                proc.stdin.close()
                try:
                    proc.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
                    raise
        if os.name == "nt":
            self.root.rename(moved)  # the directory was released at shutdown
            self.assertEqual((moved / "story.ks").read_bytes(), b"")

    def test_unknown_transaction_marker_is_kept_read_only(self):
        marker = self.root / ".caesura-studio-transaction"
        marker.write_bytes(b"unknown")
        self.check_pending_transaction()
        self.assertEqual(marker.read_bytes(), b"unknown")

    def test_pending_text_transaction_blocks_writes_but_keeps_ordinary_reads(self):
        marker = self.root / ".caesura-studio-transaction"
        marker.mkdir()
        (marker / "journal.json").write_bytes(b"unverified")
        self.check_pending_transaction()
        self.assertEqual((marker / "journal.json").read_bytes(), b"unverified")

    def check_pending_transaction(self):
        source = self.work / "picture.png"
        source.write_bytes(b"\x89PNG\r\n\x1a\npayload")
        info, read, inspected, save, create, imported = self.requests(
            ("workspace.info", {}),
            ("document.read", {"path": "scenes/第二幕.ks"}),
            ("assets.inspectSource", {"source": str(source), "kind": "bg"}),
            ("document.save", {"path": "scenes/第二幕.ks", "text": "bad",
                               "expectedRevision": digest(self.text)}),
            ("document.create", {"path": "assets/script/new.ks", "text": "bad"}),
            ("assets.import", {"source": str(source), "kind": "bg"}))
        self.assertEqual(info["result"]["entry"], "scenes/第二幕.ks")
        self.assertEqual(read["result"]["text"], self.text)
        self.assertEqual(inspected["result"]["sourceSha256"], hashlib.sha256(source.read_bytes()).hexdigest())
        self.assertEqual([r.get("error", {}).get("code") for r in (save, create, imported)],
                         ["TEXT_RECOVERY_REQUIRED"] * 3)
        self.assertFalse((self.root / "assets").exists())
        self.assertEqual(self.story.read_bytes(), self.text.encode("utf-8"))

    def test_transaction_paths_are_not_documents_or_assets_even_when_named_like_media(self):
        scripts = ["scenes/.CAESURA-STUDIO-TX-fake.lua", "scenes/.caesura-studio-transaction/backup.ks"]
        pictures = ["assets/bg/.caesura-studio-tx-1.png", "assets/bg/.caesura-studio-transaction/file.png"]
        for name in scripts + pictures:
            file = self.root / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(b"private")
        (self.root / "scenes/.legacy.ks").write_bytes(b"ordinary legacy script")
        info, assets, *blocked = self.requests(
            ("workspace.info", {}), ("assets.list", {}),
            *(("document.read", {"path": name}) for name in scripts),
            *(("document.save", {"path": name, "expectedRevision": digest("private"), "text": "bad"})
              for name in scripts),
            *(("assets.read", {"path": name, "offset": 0, "length": 5}) for name in pictures))
        self.assertEqual(info["result"]["documents"],
                         ["broken.ks", "scenes/.legacy.ks", "scenes/第二幕.ks", "story.ks"])
        self.assertEqual(assets["result"]["assets"], [])
        self.assertEqual([r.get("error", {}).get("code") for r in blocked], ["INVALID_PATH"] * len(blocked))
        for name in scripts + pictures:
            self.assertEqual((self.root / name).read_bytes(), b"private")
        marker = self.root / ".caesura-studio-transaction"
        marker.mkdir()
        (marker / "recovery.ks").write_bytes(b"private")
        info, rejected = self.requests(("workspace.info", {}),
                                       ("document.read", {"path": ".caesura-studio-transaction/recovery.ks"}))
        self.assertNotIn(".caesura-studio-transaction/recovery.ks", info["result"]["documents"])
        self.assertEqual(rejected["error"]["code"], "INVALID_PATH")

    def test_recovery_copy_preserves_legacy_and_explicit_entries(self):
        manifest = self.root / "caesura.project.json"
        manifest.write_text('{"name":"old project"}', encoding="utf-8")
        (self.root / "story.ks").unlink()
        (self.root / "broken.ks").unlink()
        (self.root / "chapter.ks").write_bytes(b"first")
        before = {path: path.read_bytes() for path in self.root.rglob("*") if path.is_file()}
        for name in ("chapter-副本.ks", "a.ks", "story.ks"):
            with self.subTest(copy=name):
                reply, = self.requests(("document.create", {
                    "path": name, "text": self.text, "expectedEntry": "chapter.ks",
                }))
                self.assertEqual(reply.get("error", {}).get("code"), "ENTRY_WOULD_CHANGE", reply)
                self.assertFalse((self.root / name).exists())
        self.assertEqual(before, {path: path.read_bytes() for path in self.root.rglob("*") if path.is_file()})
        copy, info = self.requests(("document.create", {
            "path": "chapter_副本.ks", "text": self.text, "expectedEntry": "chapter.ks",
        }), ("workspace.info", {}))
        self.assertEqual(copy["result"]["text"], self.text)
        self.assertEqual(info["result"]["entry"], "chapter.ks")
        self.assertEqual((self.root / "chapter_副本.ks").read_bytes(), self.text.encode("utf-8"))
        manifest.write_text('{"entry":"scenes/第二幕.ks"}', encoding="utf-8")
        stale, copy, info = self.requests(
            ("document.create", {"path": "z.ks", "text": self.text, "expectedEntry": "chapter.ks"}),
            ("document.create", {"path": "a.ks", "text": self.text, "expectedEntry": "scenes/第二幕.ks"}),
            ("workspace.info", {}))
        self.assertEqual(stale["error"]["code"], "PROJECT_CHANGED")
        self.assertFalse((self.root / "z.ks").exists())
        self.assertEqual(copy["result"]["text"], self.text)
        self.assertEqual(info["result"]["entry"], "scenes/第二幕.ks")

    def test_copy_must_not_install_a_game_boot_script(self):
        for name in ("entry.lua", "ENTRY.LUA"):
            with self.subTest(copy=name):
                reply, = self.requests(("document.create", {
                    "path": name, "text": "-- local copy\n", "expectedEntry": "scenes/第二幕.ks",
                }))
                self.assertEqual(reply.get("error", {}).get("code"), "ENTRY_WOULD_CHANGE", reply)
                self.assertFalse((self.root / name).exists())
        nested, normal = self.requests(
            ("document.create", {"path": "scenes/entry.lua", "text": "-- copy", "expectedEntry": "scenes/第二幕.ks"}),
            ("document.create", {"path": "entry.lua", "text": "-- explicitly requested"}))
        self.assertEqual(nested["result"]["text"], "-- copy")
        self.assertEqual(normal["result"]["text"], "-- explicitly requested")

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

    def test_invalid_explicit_entry_never_opens_a_different_story(self):
        manifest = self.root / "caesura.project.json"
        (self.root / "folder.ks").mkdir()
        (self.root / "notes.txt").write_bytes(b"not a script")
        (self.root / "story.ks").write_bytes(b"\xef\xbb\xbf*start\r\nother story\r\n")

        def snapshot():
            return {file.relative_to(self.work): file.read_bytes()
                    for file in self.work.rglob("*") if file.is_file()}

        for entry in ("missing.ks", "../outside.ks", str(self.story), "scenes\\第二幕.ks",
                      "folder.ks", "notes.txt", "", None, False, 12, {}, ["story.ks"]):
            with self.subTest(entry=entry):
                value = json.dumps({"entry": entry}, ensure_ascii=False)
                manifest.write_bytes(("\ufeff" + value + "\r\n").encode("utf-8"))
                before = snapshot()
                info, = self.requests(("workspace.info", {}))
                self.assertEqual(snapshot(), before)
                self.assertEqual(info.get("error", {}).get("code"), "INVALID_ENTRY", info)
                self.assertNotIn("result", info)

        # A valid entry can still be selected after correcting only the manifest.
        (self.root / "entry.lua").write_bytes(b"error('must never run on open')")
        manifest.write_bytes(b'{"entry":"entry.lua"}')
        before = snapshot()
        info, = self.requests(("workspace.info", {}))
        self.assertEqual(info["result"]["entry"], "entry.lua")
        self.assertEqual(snapshot(), before)

    def test_legacy_entry_selection_without_an_explicit_field(self):
        manifest = self.root / "caesura.project.json"
        original = b'\xef\xbb\xbf{"name":"legacy"}\r\n'
        manifest.write_bytes(original)
        (self.root / "broken.ks").unlink()
        (self.root / "entry.lua").write_bytes(b"return {}")
        (self.root / "a.lua").write_bytes(b"return true")
        (self.root / "a.KS").write_bytes(b"*start")
        for expected in ("story.ks", "a.KS", "scenes/第二幕.ks", "entry.lua", "a.lua"):
            with self.subTest(entry=expected):
                info, = self.requests(("workspace.info", {}))
                self.assertEqual(info["result"]["entry"], expected)
                self.assertEqual(manifest.read_bytes(), original)
            (self.root / expected).unlink()
        manifest.unlink()
        info, = self.requests(("workspace.info", {}))
        self.assertEqual(info["result"]["entry"], "")
        self.assertFalse(manifest.exists())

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

    def test_create_documents_round_trip_and_inventory(self):
        sources = {
            "开场.ks": "\ufeff; 序章 🎬\r\n*start\n[ch text=\"你好\"]\r\n[end]\n",
            "scenes/转场.lua": "return { name='夏音' }\n",
            "assets/script/支线.ks": "*start\n[return]\n",
            "assets/script/blank.LUA": "",
        }
        replies = self.requests(
            *(("document.create", {"path": name, "text": text}) for name, text in sources.items()),
            ("workspace.info", {}),
        )
        info = replies.pop()["result"]
        self.assertEqual(info["entry"], "scenes/第二幕.ks")
        for (name, text), reply in zip(sources.items(), replies):
            self.assertEqual(reply.get("result"), {"path": name, "text": text, "revision": digest(text)}, reply)
            self.assertIn(name, info["documents"])
            self.assertEqual((self.root / name).read_bytes(), text.encode())
            document, = self.requests(("document.read", {"path": name}))
            self.assertEqual(document["result"], reply["result"])
        updated = {"path": "assets/script/blank.LUA", "text": "return true\n", "expectedRevision": digest("")}
        saved, = self.requests(("document.save", updated))
        self.assertEqual(saved["result"]["revision"], digest(updated["text"]))
        self.assertFalse(list(self.root.rglob(".caesura-studio-*.tmp")))

    def test_create_is_exclusive_under_competing_processes(self):
        name = "assets/script/同名.ks"

        def create(text):
            reply, = self.requests(("document.create", {"path": name, "text": text}))
            return reply

        with ThreadPoolExecutor(max_workers=2) as pool:
            writers = list(pool.map(create, ["甲" * 65536, "乙" * 65536]))
        created = [r["result"] for r in writers if "result" in r]
        self.assertEqual(len(created), 1, [r.get("error") for r in writers])
        self.assertEqual([r["error"]["code"] for r in writers if "error" in r], ["DOCUMENT_EXISTS"])
        self.assertEqual(create(created[0]["text"])["error"]["code"], "DOCUMENT_EXISTS")
        self.assertEqual((self.root / name).read_bytes(), created[0]["text"].encode())
        self.assertFalse(list(self.root.rglob(".caesura-studio-*.tmp")))

    def test_create_rejects_unsafe_paths_and_oversized_text_without_writing(self):
        for folder in (".settings", "node_modules", "Node_Modules"):
            (self.root / folder).mkdir(exist_ok=True)
        hidden = self.root / ".legacy.ks"
        hidden.write_bytes(b"legacy")
        before = sorted(self.root.rglob("*"))
        invalid = [
            "", ".ks", ".hidden.ks", ".settings/new.lua", "node_modules/a.ks", "Node_Modules/a.ks",
            "outside.txt", "assets/script/boot.json", "../outside.ks", "scenes/../escape.lua",
            "/outside.ks", "C:/outside.ks", "scenes\\new.ks", "scenes//new.ks", "scenes/./new.ks",
            "new.ks ", "new.ks.", "scenes /new.ks", "nul.ks", "LPT2.lua", "com¹.foo.ks",
            "AUX .ks", "CONIN$.lua", "doc.ks:new.ks", "a\u0000.ks", "a\n.ks", "a?.lua",
            "a" * 256 + ".lua", "a/" * 65 + "chapter.ks", "abc/" * 1024 + "chapter.ks",
            str(self.work / "outside.ks"),
        ]
        replies = self.requests(*(("document.create", {"path": name, "text": "unsafe"}) for name in invalid))
        for name, reply in zip(invalid, replies):
            self.assertEqual(reply["error"]["code"], "INVALID_PATH", name)
        params = {"path": "assets/script/new.ks"}
        missing, wrong, nul, large, folder, duplicate, old = self.requests(
            ("document.create", params),
            ("document.create", {**params, "text": []}),
            ("document.create", {**params, "text": "abc\u0000def"}),
            ("document.create", {**params, "text": "x" * (2 * 1024 * 1024 + 1)}),
            ("document.create", {"path": "unknown/new.ks", "text": "unsafe"}),
            ("document.create", {"path": "broken.ks", "text": "unsafe"}),
            ("document.read", {"path": ".legacy.ks"}),
        )
        self.assertEqual([r["error"]["code"] for r in (missing, wrong, nul, large, folder, duplicate)],
                         ["INVALID_REQUEST"] * 3 + ["TOO_LARGE", "NOT_FOUND", "DOCUMENT_EXISTS"])
        self.assertEqual(old["result"]["text"], "legacy")
        self.assertEqual(before, sorted(self.root.rglob("*")))
        self.assertEqual((self.root / "broken.ks").read_bytes(), b"\xff")
        self.assertEqual((self.work / "outside.ks").read_bytes(), b"outside")

    def test_create_refuses_linked_chapter_root_and_existing_leaves(self):
        external = self.work / "shared"
        external.mkdir()
        linked = self.root / "assets"
        if os.name == "nt":
            subprocess.run(["cmd.exe", "/d", "/c", "mklink", "/J", str(linked), str(external)],
                           check=True, capture_output=True, timeout=15)
        else:
            linked.symlink_to(external, target_is_directory=True)
        alias = self.root / "alias.ks"
        outside = self.work / "outside.ks"
        if os.name == "nt":
            os.link(outside, alias)
        else:
            alias.symlink_to(outside)
        folder, existing, leaf = self.requests(
            ("document.create", {"path": "assets/script/new.ks", "text": "unsafe"}),
            ("document.create", {"path": "assets/new.ks", "text": "unsafe"}),
            ("document.create", {"path": "alias.ks", "text": "unsafe"}),
        )
        self.assertEqual([r["error"]["code"] for r in (folder, existing)], ["INVALID_PATH"] * 2)
        self.assertEqual(leaf["error"]["code"], "DOCUMENT_EXISTS")
        self.assertEqual(list(external.iterdir()), [])
        self.assertEqual(outside.read_bytes(), b"outside")
        self.assertFalse(list(self.root.rglob(".caesura-studio-*.tmp")))

    def test_create_refuses_link_at_final_chapter_directory(self):
        target = self.work / "foreign"
        target.mkdir()
        link = self.root / "assets" / "script"
        link.parent.mkdir()
        if os.name == "nt":
            subprocess.run(["cmd.exe", "/d", "/c", "mklink", "/J", str(link), str(target)],
                           check=True, capture_output=True, timeout=15)
        else:
            link.symlink_to(target, target_is_directory=True)
        refused, = self.requests(("document.create", {"path": "assets/script/new.lua", "text": "unsafe"}))
        self.assertEqual(refused["error"]["code"], "INVALID_PATH")
        self.assertEqual(list(target.iterdir()), [])

    def test_create_rejects_hidden_folder_but_retains_legacy_reads(self):
        hidden = self.root / ("private" if os.name == "nt" or sys.platform == "darwin" else ".private")
        hidden.mkdir()
        if os.name == "nt":
            import ctypes
            from ctypes import wintypes

            mark = ctypes.WinDLL("kernel32", use_last_error=True).SetFileAttributesW
            mark.argtypes = (wintypes.LPCWSTR, wintypes.DWORD)
            mark.restype = wintypes.BOOL
            self.assertTrue(mark(str(hidden), stat.FILE_ATTRIBUTE_HIDDEN))
        elif sys.platform == "darwin":
            os.chflags(hidden, stat.UF_HIDDEN)
        (hidden / "old.ks").write_bytes(b"old")
        refused, legacy = self.requests(
            ("document.create", {"path": hidden.name + "/new.lua", "text": "unsafe"}),
            ("document.read", {"path": hidden.name + "/old.ks"}),
        )
        self.assertEqual(refused["error"]["code"], "INVALID_PATH")
        self.assertEqual(legacy["result"]["text"], "old")
        self.assertEqual(list(hidden.iterdir()), [hidden / "old.ks"])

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
            refused, = self.requests(
                ("document.create", {"path": "scenes/draft.ks", "text": "x" * 2048}),
                preexec_fn=limit_stage_size, restore_signals=False,
            )
            self.assertEqual(refused["error"]["code"], "WRITE_FAILED")
            self.assertFalse((self.root / "scenes/draft.ks").exists())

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
        (self.root / "caesura.project.json").write_bytes(b'{"entry":"linked/escape.ks"}')
        rejected, = self.requests(("workspace.info", {}))
        self.assertEqual(rejected.get("error", {}).get("code"), "INVALID_ENTRY", rejected)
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

    def asset_conflict(self):
        source = self.root / "assets/se/雨声.wav"
        target = self.root / "assets/voice" / source.name
        for file, value in ((source, 1), (target, 2)):
            file.parent.mkdir(parents=True, exist_ok=True)
            with wave.open(str(file), "wb") as audio:
                audio.setparams((1, 2, 8000, 1, "NONE", "not compressed"))
                audio.writeframes(bytes([value, 0]) * 40000)
        return source, target

    def reviewed(self, source, target):
        params = {"kind": "voice", "source": str(source)}
        def metadata(file):
            return "assets.read", {"path": file.relative_to(self.root).as_posix(), "offset": 0, "length": 0}
        inspected, selected, current = self.requests(("assets.inspectImport", params), metadata(source), metadata(target))
        expected = {"kind": "voice", "name": target.name, "path": target.relative_to(self.root).as_posix(),
                    "sourceRevision": selected["result"]["revision"], "existingRevision": current["result"]["revision"],
                    "sourceSha256": hashlib.sha256(source.read_bytes()).hexdigest(),
                    "existingSha256": hashlib.sha256(target.read_bytes()).hexdigest()}
        self.assertEqual(inspected.get("result"), expected, inspected)
        return {**params, "name": target.name, "resolution": "replace",
                **{key: expected[key] for key in ("sourceRevision", "existingRevision", "sourceSha256", "existingSha256")}}

    def test_asset_inspection_is_read_only_and_only_describes_a_real_collision(self):
        source = self.work / "window.png"
        source.write_bytes(b"\x89PNG\r\n\x1a\n" + b"x" * 16)
        result, = self.requests(("assets.inspectImport", {"kind": "bg", "source": str(source)}))
        self.assertEqual(result["error"]["code"], "NOT_FOUND")
        self.assertFalse((self.root / "assets").exists())

    def test_shared_media_is_never_masked_when_the_author_chooses_another_name(self):
        source = self.work / "classroom.png"
        initial = b"\x89PNG\r\n\x1a\n" + b"a" * 128
        source.write_bytes(initial)
        params = {"source": str(source), "kind": "bg"}
        report, = self.requests(("assets.inspectSource", params))
        self.assertFalse((self.root / "assets").exists())
        self.assertIn("result", report, report)
        self.assertEqual(report["result"]["sourceSha256"], hashlib.sha256(initial).hexdigest())
        intent = {**params, "resolution": "copy", "name": "教室.png",
                  "sourceSha256": report["result"]["sourceSha256"],
                  "sourceRevision": report["result"]["sourceRevision"]}
        bad, missing, good, duplicate = self.requests(
            ("assets.import", {**intent, "name": "classroom.png"}),
            ("assets.import", {**intent, "sourceSha256": ""}),
            ("assets.import", intent), ("assets.import", intent))
        self.assertEqual(bad["error"]["code"], "INVALID_ASSET")
        self.assertEqual(missing["error"]["code"], "ASSET_CHANGED")
        self.assertEqual(good["result"]["path"], "assets/bg/教室.png")
        self.assertEqual(duplicate["error"]["code"], "ASSET_EXISTS")
        self.assertEqual((self.root / good["result"]["path"]).read_bytes(), initial)
        source.write_bytes(initial[:-1] + b"b")
        stale, = self.requests(("assets.import", {**intent, "name": "晚归.png"}))
        self.assertEqual(stale["error"]["code"], "ASSET_CHANGED")
        self.assertEqual([p.name for p in (self.root / "assets/bg").iterdir()], ["教室.png"])

    def test_asset_reviewed_rename_and_replace_keep_both_names_and_invalidate_old_revisions(self):
        source, target = self.asset_conflict()
        before, replacement = target.read_bytes(), source.read_bytes()
        params = self.reviewed(source, target)
        second = target.with_name("夜雨.wav")
        rename = ("assets.import", {**params, "resolution": "rename", "name": second.name})
        renamed, repeat = self.requests(rename, rename)
        self.assertEqual(renamed.get("result"), {"kind": "voice", "path": "assets/voice/夜雨.wav", "name": second.name})
        self.assertEqual(repeat["error"]["code"], "ASSET_EXISTS")
        self.assertEqual(second.read_bytes(), replacement)
        self.assertEqual(target.read_bytes(), before)
        params = self.reviewed(source, target)
        replace = ("assets.import", params)
        replaced, stale, repeated = self.requests(replace, ("assets.read", {
            "path": "assets/voice/雨声.wav", "offset": 0, "length": 16,
            "expectedRevision": params["existingRevision"]}), replace)
        self.assertEqual(replaced.get("result"), {"kind": "voice", "path": "assets/voice/雨声.wav", "name": target.name})
        self.assertEqual(stale["error"]["code"], "ASSET_CHANGED")
        self.assertEqual(repeated["error"]["code"], "ASSET_CHANGED")
        self.assertEqual(source.read_bytes(), replacement)
        self.assertEqual(target.read_bytes(), replacement)
        self.assertEqual(set(target.parent.iterdir()), {target, second})

    def test_asset_conflict_refuses_unreviewed_or_unsafe_new_names(self):
        source, target = self.asset_conflict()
        before = target.read_bytes()
        params = self.reviewed(source, target)
        for name in ("../escape.wav", "子目录/escape.wav", "a\\b.wav", ".hidden.wav",
                     "CON.wav", "wrong.mp3", "x.ks", "space .wav", "unsafe.wav:stream.wav"):
            with self.subTest(name=name):
                rejected, = self.requests(("assets.import", {**params, "resolution": "rename", "name": name}))
                self.assertIn(rejected.get("error", {}).get("code"), ("INVALID_PATH", "INVALID_ASSET"))
        for candidate in (dict(params, name="changed.wav"), dict(params, resolution="delete"),
                          {key: value for key, value in params.items() if key != "resolution"},
                          {key: value for key, value in params.items() if key != "existingSha256"}):
            rejected, = self.requests(("assets.import", candidate))
            self.assertIn(rejected.get("error", {}).get("code"), ("INVALID_REQUEST", "INVALID_ASSET"))
        self.assertEqual(target.read_bytes(), before)
        self.assertEqual(list(target.parent.iterdir()), [target])
        self.assertFalse((self.root / "assets/escape.wav").exists())

    def test_asset_commit_requires_both_stamps_and_whole_content_hashes(self):
        source, target = self.asset_conflict()
        before = target.read_bytes()
        params = self.reviewed(source, target)
        for field in ("sourceRevision", "existingRevision", "sourceSha256", "existingSha256"):
            with self.subTest(field=field):
                rejected, = self.requests(("assets.import", {**params, field: "a" * 64}))
                self.assertEqual(rejected["error"]["code"], "ASSET_CHANGED")
        for file in (source, target):
            with self.subTest(path=file):
                params = self.reviewed(source, target)
                changed = file.read_bytes()[:-1] + b"\x07"
                current = file.stat()
                file.write_bytes(changed)
                os.utime(file, ns=(current.st_atime_ns, current.st_mtime_ns))
                rejected, renamed = self.requests(("assets.import", params), ("assets.import", {
                    **params, "name": "new.wav", "resolution": "rename"}))
                self.assertEqual(rejected["error"]["code"], "ASSET_CHANGED")
                self.assertEqual(renamed["error"]["code"], "ASSET_CHANGED")
                self.assertEqual(target.read_bytes(), changed if file == target else before)
                params = self.reviewed(source, target)
                duplicate = file.with_suffix(".copy")
                duplicate.write_bytes(changed)
                duplicate.replace(file)
                stale, = self.requests(("assets.import", params))
                self.assertEqual(stale["error"]["code"], "ASSET_CHANGED")
        self.assertEqual(list(target.parent.iterdir()), [target])

    def test_asset_import_checks_media_signatures_and_refuses_corrupt_collisions(self):
        for suffix in ("png", "jpg", "jpeg", "wav", "ogg", "mp3", "flac"):
            with self.subTest(suffix=suffix):
                file = self.work / ("recording." + suffix)
                file.write_bytes(b"not a media file")
                kind = "bg" if suffix in ("png", "jpg", "jpeg") else "se"
                result, = self.requests(("assets.import", {"kind": kind, "source": str(file)}))
                self.assertEqual(result.get("error", {}).get("code"), "INVALID_ASSET", result)
                self.assertFalse((self.root / "assets" / kind / file.name).exists())
        source, target = self.asset_conflict()
        target.write_bytes(b"corrupt")
        inspect, = self.requests(("assets.inspectImport", {"source": str(source), "kind": "voice"}))
        self.assertEqual(inspect["error"]["code"], "INVALID_ASSET")
        self.assertEqual(target.read_bytes(), b"corrupt")

    def test_asset_replacement_does_not_damage_readonly_locked_or_aliased_files(self):
        source, target = self.asset_conflict()
        before = target.read_bytes()
        mode = target.stat().st_mode
        target.chmod(stat.S_IREAD)
        try:
            params = self.reviewed(source, target)
            readonly, = self.requests(("assets.import", params))
            self.assertEqual(readonly["error"]["code"], "READ_ONLY")
        finally:
            target.chmod(mode)
        params = self.reviewed(source, target)
        if os.name == "nt":
            with target.open("rb"):
                failed, = self.requests(("assets.import", params))
        else:
            import resource
            import signal

            def limit_stage_size():
                signal.signal(signal.SIGXFSZ, signal.SIG_IGN)
                resource.setrlimit(resource.RLIMIT_FSIZE, (1024, 1024))
            failed, = self.requests(("assets.import", params), preexec_fn=limit_stage_size, restore_signals=False)
        self.assertEqual(failed["error"]["code"], "WRITE_FAILED", failed)
        self.assertEqual(target.read_bytes(), before)
        foreign = self.work / "outside.wav"
        os.link(target, foreign)
        rejected, = self.requests(("assets.import", params))
        self.assertIn(rejected["error"]["code"], ("INVALID_PATH", "ASSET_CHANGED"))
        self.assertEqual(foreign.read_bytes(), before)
        self.assertEqual(target.read_bytes(), before)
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
