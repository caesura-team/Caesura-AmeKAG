import http.client
import json
from pathlib import Path
import tempfile
import threading
import unittest

from catalog import ROOT
from server import Board, listen
from tracker import Tracker


class Web(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.board = Board(ROOT, Tracker(self.base / "test.db"), offline=True)
        self.host = listen(self.board, 0, self.base)
        self.port = self.host.server_port
        self.origin = f"http://127.0.0.1:{self.port}"
        self.addCleanup(self.host.server_close)
        threading.Thread(target=self.host.serve_forever, daemon=True).start()
        self.addCleanup(self.host.shutdown)
        self.addCleanup(self.board.closed.set)
        self.headers = {
            "Content-Type": "application/json",
            "X-Console-Key": self.board.key,
            "Origin": self.origin,
        }
        self.payload = {
            "id": "S01-1",
            "fields": {"status": "doing", "percent": 10},
            "version": 0,
            "basis": 0,
            "planHash": self.board.plan["hash"],
        }

    def call(self, path="/api/state", data=None, **headers):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request(
                "GET" if data is None else "POST",
                path,
                json.dumps(data).encode() if data is not None else None,
                headers=headers,
            )
            res = conn.getresponse()
            return res.status, json.loads(res.read())
        finally:
            conn.close()

    def test_read_write_conflicts(self):
        url = "/api/update"
        self.assertEqual(self.call()[0], 200)
        self.assertEqual(self.call(url, self.payload, **self.headers)[0], 200)
        self.assertEqual(self.call(url, self.payload, **self.headers)[0], 409)
        self.payload.update(version=1, planHash="old")
        self.assertEqual(self.call(url, self.payload, **self.headers)[0], 409)
        row = self.call()[1]["items"][0]
        self.assertEqual(row["percent"], 10)

    def test_cross_origin_and_unknown_files_blocked(self):
        for override in (
            {"Host": "some.test"},
            {"Origin": "https://example.org"},
            {"X-Console-Key": "wrong"},
            {"Content-Type": "text/plain"},
        ):
            self.assertEqual(self.call("/api/update", self.payload, **{**self.headers, **override})[0], 403)
        self.assertEqual(self.call("/test.db")[0], 404)
        self.assertEqual(self.call("/assets/../test.db")[0], 404)
        self.assertEqual(self.call("/api/state", Host="example.com")[0], 403)
        self.assertEqual(self.board.tracker.revision(), 0)

    def test_live_reader_observes_external_writes(self):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=7)
        self.addCleanup(conn.close)
        conn.request("GET", "/api/events")
        stream = conn.getresponse()
        self.addCleanup(stream.close)
        self.assertEqual(stream.status, 200)
        self.assertTrue(stream.readline().startswith(b"data:"))
        self.assertEqual(stream.readline(), b"\n")
        Tracker(self.board.tracker.path).update(self.board.plan, "S01-1", 0, {"owner": "local"}, "cli")
        self.board.scan()
        self.assertTrue(stream.readline().startswith(b"data:"))
        self.assertEqual(self.call()[1]["items"][0]["owner"], "local")

    def test_dashboard_navigation_and_static_assets(self):
        (self.base / "index.html").write_bytes(b"index")
        (self.base / "favicon.svg").write_bytes(b"<svg/>")
        headers = {
            "Sec-Fetch-Site": "cross-site",
            "Sec-Fetch-Mode": "navigate",
            "Sec-Fetch-Dest": "document",
        }
        for path, extra, expected, mime in (
            ("/", headers, 200, "text/html"),
            ("/favicon.svg", {}, 200, "image/svg+xml"),
            ("/api/state", headers, 403, "application/json"),
            ("/api/events", headers, 403, "application/json"),
            ("/", {**headers, "Host": "host.invalid"}, 403, "application/json"),
            ("/", {**headers, "Sec-Fetch-Dest": "iframe"}, 403, "application/json"),
        ):
            with self.subTest(path=path, extra=extra):
                conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=3)
                try:
                    conn.request("GET", path, headers=extra)
                    response = conn.getresponse()
                    self.assertEqual(response.status, expected)
                    self.assertEqual(response.headers.get_content_type(), mime)
                    self.assertIn("frame-ancestors 'none'", response.headers["Content-Security-Policy"])
                finally:
                    conn.close()

    def test_bad_unicode_cannot_corrupt_snapshot(self):
        payload = {**self.payload, "fields": {"note": "\ud800"}}
        self.assertEqual(self.call("/api/update", payload, **self.headers)[0], 400)
        status, data = self.call()
        self.assertEqual((status, data["revision"]), (200, 0))

    def test_partial_github_results_keep_working_source(self):
        from unittest.mock import patch

        self.board.remote.update(checkedAt="earlier", runs=[{"id": 1}], release={"name": "old"})
        result = dict(
            checkedAt="now",
            runs=[{"id": 2}],
            release=None,
            error="GitHub 发行版 暂不可用",
            missing=["release"],
        )
        with patch("feeds.remote_snapshot", return_value=result):
            self.board._remote()
        self.assertEqual(self.board.remote["runs"], [{"id": 2}])
        self.assertEqual(self.board.remote["release"], {"name": "old"})
        self.assertTrue(self.board.remote["error"])
        self.assertEqual(self.board.remote["checkedAt"], "earlier")
        self.assertEqual(self.board.tracker.cached_remote()["runs"], [{"id": 2}])

    def test_stale_form_after_dependency_reconfirmed(self):
        def update(key, version, fields, basis):
            return self.call(
                "/api/update",
                {**self.payload, "id": key, "fields": fields, "version": version, "basis": basis},
                **self.headers,
            )[0]

        done = dict(status="done", evidence="original")
        self.assertEqual(update("S01-1", 0, done, 0), 200)
        self.assertEqual(update("S01-2", 0, done, 1), 200)
        self.assertEqual(update("S01-1", 1, dict(status="doing"), 0), 200)
        self.assertEqual(update("S01-1", 3, done, 0), 200)
        self.assertEqual(update("S01-2", 2, {**done, "note": "old form"}, 1), 409)
        self.assertTrue(self.call()[1]["items"][1]["stale"])
        self.assertEqual(update("S01-2", 2, dict(note="implicit"), 4), 409)
        self.assertEqual(update("S01-2", 2, done, 4), 200)
        self.assertFalse(self.call()[1]["items"][1]["stale"])

    def test_single_instance_per_port_and_store(self):
        with self.assertRaises(OSError):
            other = listen(self.board, self.port, self.base)
            other.server_close()
        store = self.board.tracker
        self.assertEqual(self.board.instance, Board(ROOT, store, offline=True).instance)
        self.assertNotEqual(self.board.instance, Board(ROOT, store, offline=False).instance)
        self.assertNotEqual(
            self.board.instance, Board(ROOT, Tracker(self.base / "other.db"), offline=True).instance
        )
        self.assertEqual(self.call()[1]["instance"], self.board.instance)
