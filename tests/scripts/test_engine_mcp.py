"""Exercise the actual engine as a line-delimited MCP host would. No SDK required."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import threading
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ENGINE = Path(sys.argv.pop(1)).resolve()
MODERN = "2026-07-28"
LEGACY = "2025-11-25"
CLIENT = {"name": "author-test", "version": "1"}
META = {"io.modelcontextprotocol/protocolVersion": MODERN,
        "io.modelcontextprotocol/clientInfo": CLIENT, "io.modelcontextprotocol/clientCapabilities": {}}


class Client:
    def __init__(self, process):
        self.p = process
        self.count = 0

    def rpc(self, method, **params):
        self.count += 1
        request = {"jsonrpc": "2.0", "id": self.count, "method": method, "params": params}
        self.send(request)
        response = self.read()
        assert response["id"] == self.count and response["jsonrpc"] == "2.0", response
        return response

    def send(self, message):
        self.p.stdin.write(json.dumps(message, ensure_ascii=False).encode() + b"\n")
        self.p.stdin.flush()

    def read(self):
        line = self.p.stdout.readline()
        if not line:
            raise AssertionError("Engine closed the MCP pipe before a response")
        return json.loads(line)

    def initialize(self, version=LEGACY):
        response = self.rpc("initialize", protocolVersion=version, clientInfo=CLIENT, capabilities={})
        self.send({"jsonrpc": "2.0", "method": "notifications/initialized"})
        return response["result"]

    def call(self, name, error=None, **arguments):
        result = self.rpc("tools/call", name=name, arguments=arguments)["result"]
        data = json.loads(result["content"][0]["text"])
        assert result.get("isError", False) == bool(error), data
        if error:
            assert data["code"] == error, data
        elif "structuredContent" in result:
            assert data == result["structuredContent"], result
        return data


class EngineMcp(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.project = self.base / "海边 🌉"
        self.project.mkdir()
        self.story = self.project / "story.Ksn"
        self.original = '\ufeff*start\r\n[ch text="旧句。"]\r\n[p]\r\n[end]\r\n'
        self.story.write_bytes(self.original.encode())
        (self.project / "caesura.project.json").write_text('{"entry":"story.Ksn"}', encoding="utf8")

    @contextmanager
    def server(self, *args):
        proc = subprocess.Popen([str(ENGINE), "--mcp", str(self.project), *args], cwd=self.base,
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        try:
            yield Client(proc)
            proc.stdin.close()
            self.assertEqual(proc.wait(timeout=8), 0, proc.stderr.read()[-500:])
            self.assertEqual(proc.stdout.read(), b"")
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=8)
            for stream in (proc.stdin, proc.stdout, proc.stderr):
                stream.close()

    def test_configuration_formats_use_the_selected_binary_and_one_project(self):
        cli = Path(__file__).resolve().parents[2] / "scripts/caesura.py"
        for client in ("codex", "claude", "gemini", "cursor", "cline", "windsurf", "roo", "json",
                       "vscode", "opencode", "opencode-v1"):
            with self.subTest(client=client):
                command = [sys.executable, "-I", "-B", "-X", "utf8", str(cli), "mcp", "--project",
                           str(self.project), "--engine", str(ENGINE), "--config", client]
                args = ["--mcp", str(self.project)]
                if client in ("vscode", "opencode-v1"):
                    command.append("--write")
                    args.append("--write")
                result = subprocess.run(command, cwd=self.base, capture_output=True, timeout=15, check=True)
                text = result.stdout.decode("utf-8")
                if client == "codex":
                    header, binary, params = text.splitlines()
                    self.assertEqual(header, "[mcp_servers.caesura]")
                    self.assertEqual(json.loads(binary.removeprefix("command = ")), str(ENGINE))
                    self.assertEqual(json.loads(params.removeprefix("args = ")), args)
                elif client == "opencode":
                    self.assertEqual(json.loads(text)["mcp"]["servers"]["caesura"],
                                     {"type": "local", "command": [str(ENGINE), *args]})
                elif client == "opencode-v1":
                    self.assertEqual(json.loads(text)["mcp"]["caesura"]["command"], [str(ENGINE), *args])
                else:
                    server = json.loads(text)["servers" if client == "vscode" else "mcpServers"]["caesura"]
                    self.assertEqual(server["command"], str(ENGINE))
                    self.assertEqual(server["args"], args)
        self.assertEqual(list(self.base.iterdir()), [self.project])

    def test_help_without_starting_window(self):
        p = subprocess.run([str(ENGINE), "--help"], timeout=5, capture_output=True, cwd=self.base)
        self.assertEqual(p.returncode, 0)
        self.assertIn(b"--mcp", p.stdout)

    def test_handshake_and_tools_are_scoped_and_read_only(self):
        with self.server() as c:
            reply = c.initialize()
            self.assertEqual(reply["protocolVersion"], LEGACY)
            self.assertIn("tools", reply["capabilities"])
            self.assertEqual(c.rpc("ping")["result"], {})
            tools = {t["name"]: t for t in c.rpc("tools/list")["result"]["tools"]}
            self.assertTrue(all(t["annotations"]["readOnlyHint"] for t in tools.values()))
            self.assertNotIn("scene_replace", tools)
            self.assertEqual(c.rpc("tools/call", name="scene_save", arguments={})["error"]["code"], -32602)
            info = c.call("project_info")
            self.assertEqual(info["entry"], "story.Ksn")
            self.assertNotIn("root", info)
            doc = c.call("scene_read", path=info["entry"])
            self.assertEqual(doc["text"], self.original)
            self.assertEqual(c.call("scene_search", query="旧句")["matches"][0]["line"], 2)
            self.assertEqual(c.call("scene_outline", path="story.Ksn")["labels"][0]["label"], "start")
            self.assertEqual(c.call("asset_list")["assets"], [])
            self.assertEqual(c.rpc("resources/read", uri="caesura://project/info")["result"]["contents"][0]["mimeType"], "application/json")
            self.assertIn("caesura://project/guide", [v["uri"] for v in c.rpc("resources/list")["result"]["resources"]])
            self.assertEqual(c.rpc("resources/read", uri="file:///etc/passwd")["error"]["code"], -32002)
            self.assertEqual(c.rpc("prompts/get", name="review_story")["result"]["messages"][0]["role"], "user")
            self.assertNotIn("run_lua", tools)
        self.assertEqual(self.story.read_bytes(), self.original.encode())

    def test_scene_windows_round_trip_exact_bytes_and_pin_following_pages(self):
        lines = ['\ufeff*start\r\n', '\n', '[ch text="潮汐 🌙"]\r', '终点\r\n', '[end]']
        original = ''.join(lines).encode()
        self.story.write_bytes(original)
        with self.server() as c:
            c.initialize()
            full = c.call("scene_read", path="story.Ksn")
            first = c.call("scene_read", path="story.Ksn", limit=2)
            self.assertEqual(first["revision"], full["revision"])
            self.assertEqual((first["startLine"], first["endLine"], first["totalLines"]), (1, 2, 5))
            self.assertTrue(first["partial"])
            self.assertEqual(first["text"], ''.join(lines[:2]))
            page = c.call("scene_read", **first["nextArguments"])
            self.assertEqual((page["startLine"], page["endLine"]), (3, 4))
            last = c.call("scene_read", **page["nextArguments"])
            self.assertTrue(last["partial"])
            self.assertNotIn("nextArguments", last)
            self.assertEqual((first["text"] + page["text"] + last["text"]).encode(), original)
            c.call("scene_read", "LINE_OUT_OF_RANGE", path="story.Ksn", startLine=6)
            self.story.write_bytes(b"*new\n" + original)
            c.call("scene_read", "REVISION_CONFLICT", **first["nextArguments"])

    def test_empty_and_terminated_line_windows(self):
        with self.server() as c:
            c.initialize()
            for content in ("", "\ufeff", "\n", "*start\r", "🌊\r\n"):
                with self.subTest(content=content):
                    self.story.write_bytes(content.encode())
                    result = c.call("scene_read", path="story.Ksn", startLine=1)
                    self.assertEqual(result["text"], content)
                    self.assertEqual((result["endLine"], result["totalLines"]), (1, 1))
                    self.assertFalse(result["partial"])
                    self.assertNotIn("nextArguments", result)
                    c.call("scene_read", "LINE_OUT_OF_RANGE", path="story.Ksn", startLine=2)

    def test_exact_search_cap_does_not_invent_an_extra_page(self):
        self.story.write_bytes(('同一句。\n' * 100).encode())
        with self.server() as c:
            c.initialize()
            page = c.call("scene_search", query="同一句")
            self.assertEqual(len(page["matches"]), 100)
            self.assertFalse(page["truncated"])
            self.assertNotIn("nextArguments", page)
            self.story.write_bytes(('同一句。\n' * 105).encode())
            first = c.call("scene_search", path="story.Ksn", query="同一句")
            self.assertTrue(first["truncated"])
            last = c.call("scene_search", **first["nextArguments"])
            self.assertEqual([m["line"] for m in last["matches"]], list(range(101, 106)))
            self.assertFalse(last["truncated"])
            self.assertNotIn("nextArguments", last)

    def test_search_continues_across_files_and_detects_stale_positions(self):
        other = self.project / "雨.Ksn"
        other.write_bytes('无\r\n旧句。🌙\r旧句。'.encode())
        with self.server() as c:
            c.initialize()
            first = c.call("scene_search", query="旧句", limit=1)
            self.assertEqual([(r["path"], r["line"]) for r in first["matches"]], [("story.Ksn", 2)])
            args = first["nextArguments"]
            self.assertEqual((args["startPath"], args["startLine"]), ("雨.Ksn", 2))
            second = c.call("scene_search", **args)
            match, = second["matches"]
            self.assertEqual((match["path"], match["line"], match["text"]), ("雨.Ksn", 2, "旧句。🌙"))
            page = c.call("scene_read", path=match["path"], startLine=match["line"],
                          expectedRevision=match["revision"], limit=1)
            self.assertEqual(page["text"], "旧句。🌙\r")
            third = c.call("scene_search", **second["nextArguments"])
            self.assertEqual([row["line"] for row in third["matches"]], [3])
            self.assertFalse(third["truncated"])
            self.assertEqual(c.call("scene_search", path="story.Ksn", query="旧句")["matches"], first["matches"])
            other.write_bytes("旧句。\n".encode())
            c.call("scene_search", "REVISION_CONFLICT", **args)
            c.call("scene_read", "REVISION_CONFLICT", path=match["path"], startLine=2,
                   expectedRevision=match["revision"])

    def test_outline_pages_count_labels_not_physical_lines(self):
        self.story.write_bytes('\ufeff*a|首页\r\n  *b\r\n无\r*c;结局\n[end]\n'.encode())
        with self.server() as c:
            c.initialize()
            first = c.call("scene_outline", path="story.Ksn", limit=2)
            self.assertEqual(first["labels"], [{"label": "a", "line": 1}, {"label": "b", "line": 2}])
            last = c.call("scene_outline", **first["nextArguments"])
            self.assertEqual(last["labels"], [{"label": "c", "line": 4}])
            self.assertFalse(last["truncated"])
            self.assertNotIn("nextArguments", last)
            self.story.write_bytes(b"*other\n")
            c.call("scene_outline", "REVISION_CONFLICT", **first["nextArguments"])

    def test_revision_checked_replacement_only_changes_the_selected_line(self):
        text = '\ufeff重复\r\n重复\n相同相同\r重复\r\n[end]\n'
        self.story.write_bytes(text.encode())
        with self.server("--write") as c:
            c.initialize()
            rev = c.call("scene_read", path="story.Ksn")["revision"]
            args = dict(path="story.Ksn", expectedRevision=rev, oldText="重复", newText="改稿 🌙")
            c.call("scene_replace", "MATCH_COUNT", **args)
            c.call("scene_replace", "MATCH_COUNT", line=3, **args)
            c.call("scene_replace", "MATCH_COUNT", line=3, **{**args, "oldText": "相同"})
            c.call("scene_replace", "LINE_OUT_OF_RANGE", line=6, **args)
            for key, value in (("newText", "a\nb"), ("oldText", "重复\r"), ("newText", "a\rb")):
                rejected = c.rpc("tools/call", name="scene_replace", arguments={**args, "line": 1, key: value})
                self.assertEqual(rejected["error"]["code"], -32602)
            self.assertEqual(self.story.read_bytes(), text.encode())
            result = c.call("scene_replace", line=2, **args)
            expected = '\ufeff重复\r\n改稿 🌙\n相同相同\r重复\r\n[end]\n'
            self.assertEqual(self.story.read_bytes(), expected.encode())
            c.call("scene_replace", "REVISION_CONFLICT", line=4, **args)
            c.call("scene_replace", line=1, **{**args, "expectedRevision": result["revision"]})
            self.assertEqual(self.story.read_bytes(), expected.replace("重复", "改稿 🌙", 1).encode())

    def test_page_parameters_are_strict_and_cannot_widen_file_access(self):
        (self.base / "outside.Ksn").write_text("hidden", encoding="utf8")
        with self.server("--write") as c:
            c.initialize()
            catalog = {t["name"]: t["inputSchema"] for t in c.rpc("tools/list")["result"]["tools"]}
            for tool, parameter, maximum in (("scene_read", "limit", 500), ("scene_search", "limit", 100),
                                             ("scene_outline", "limit", 1000), ("scene_replace", "line", 2147483647)):
                field = catalog[tool]["properties"][parameter]
                self.assertEqual((field["type"], field["minimum"], field["maximum"]), ("integer", 1, maximum))
                for value in (False, 0, -1, 1.25, "3", None, maximum + 1, 2 ** 64 - 1):
                    args = {"path": "story.Ksn", parameter: value}
                    if tool == "scene_search":
                        args["query"] = "旧句"
                    if tool == "scene_replace":
                        args.update(oldText="旧句", newText="改稿", expectedRevision="old")
                    rejected = c.rpc("tools/call", name=tool, arguments=args)
                    self.assertEqual(rejected["error"]["code"], -32602, (tool, value))
            for extra in ({"startLine": 2}, {"expectedRevision": "old"},
                          {"path": "story.Ksn", "startPath": "story.Ksn"}):
                self.assertEqual(c.rpc("tools/call", name="scene_search",
                                       arguments={"query": "旧句", **extra})["error"]["code"], -32602)
            for path in ("../outside.Ksn", ".git/secret.Ksn", "other.Ksn", "story.ksn"):
                c.call("scene_search", "INVALID_PATH", startPath=path, query="hidden")
            self.assertEqual(c.call("scene_read", path="story.Ksn")["text"], self.original)
        self.assertEqual(self.story.read_bytes(), self.original.encode())

    def test_emptying_a_line_never_joins_separate_carriage_return_and_line_feed(self):
        with self.server("--write") as c:
            c.initialize()
            for before, after in ((b"A\rB\nC", None), (b"A\nB\nC", b"A\n\nC"), (b"A\rB\r\nC", b"A\r\r\nC")):
                with self.subTest(before=before):
                    self.story.write_bytes(before)
                    args = dict(path="story.Ksn", line=2, oldText="B", newText="",
                                expectedRevision=c.call("scene_read", path="story.Ksn")["revision"])
                    c.call("scene_replace", "LINE_BREAK_CONFLICT" if after is None else None, **args)
                    self.assertEqual(self.story.read_bytes(), before if after is None else after)
                    self.assertEqual(c.call("scene_read", path="story.Ksn", startLine=3)["text"], "C")

    def test_unreadable_next_scene_cannot_discard_a_complete_page(self):
        other = self.project / "雨.Ksn"
        other.write_bytes(b"\xff")
        with self.server() as c:
            c.initialize()
            page = c.call("scene_search", query="旧句", limit=1)
            self.assertEqual([m["line"] for m in page["matches"]], [2])
            self.assertTrue(page["truncated"])
            self.assertEqual(page["blocked"], {"code": "INVALID_UTF8", "path": "雨.Ksn"})
            c.call("scene_search", "INVALID_UTF8", **page["nextArguments"])
            other.write_bytes("旧句 🌙".encode())
            final = c.call("scene_search", **page["nextArguments"])
            self.assertEqual(final["matches"][0]["text"], "旧句 🌙")
            self.assertFalse(final["truncated"])

    def test_oversized_file_after_a_full_page_is_explicit_and_repairable(self):
        other = self.project / "雨.Ksn"
        other.write_bytes(b"z" * (2 * 1024 * 1024 + 1))
        with self.server() as c:
            c.initialize()
            page = c.call("scene_search", query="旧句", limit=1)
            self.assertEqual(page["blocked"], {"code": "TOO_LARGE", "path": "雨.Ksn"})
            self.assertEqual(len(page["matches"]), 1)
            self.assertNotIn("expectedRevision", page["nextArguments"])
            c.call("scene_search", "TOO_LARGE", **page["nextArguments"])
            other.write_bytes(b"*other\n")
            repaired = c.call("scene_search", **page["nextArguments"])
            self.assertEqual(repaired, {"truncated": False, "matches": []})

    def test_search_byte_budget_returns_a_resumable_position_even_without_matches(self):
        # The first 32 MiB exactly fill one project-wide search budget.
        data = b"x" * (2 * 1024 * 1024)
        for i in range(16):
            (self.project / f"{i:02}.Ksn").write_bytes(data)
        with self.server() as c:
            c.initialize()
            page = c.call("scene_search", query="旧句")
            self.assertEqual(page["matches"], [])
            self.assertTrue(page["truncated"])
            args = page["nextArguments"]
            self.assertEqual((args["startPath"], args["startLine"]), ("story.Ksn", 1))
            self.assertEqual(args["expectedRevision"], c.call("scene_read", path="story.Ksn")["revision"])
            result = c.call("scene_search", **args)
            self.assertEqual([m["line"] for m in result["matches"]], [2])
            self.assertFalse(result["truncated"])
            self.story.write_bytes(b"*new\n")
            c.call("scene_search", "REVISION_CONFLICT", **args)

    def test_stateless_requests_and_recovery_after_invalid_frames(self):
        with self.server() as c:
            c.p.stdin.write(b'{broken\n')
            c.p.stdin.flush()
            self.assertEqual(c.read()["error"]["code"], -32700)
            self.assertEqual(c.rpc("tools/list")["error"]["code"], -32600)
            e = c.rpc("server/discover", _meta={**META, "io.modelcontextprotocol/protocolVersion": "2100-01-01"})
            self.assertEqual(e["error"]["code"], -32022)
            self.assertIn(MODERN, e["error"]["data"]["supported"])
            d = c.rpc("server/discover", _meta=META)["result"]
            self.assertIn(MODERN, d["supportedVersions"])
            self.assertIn("io.modelcontextprotocol/serverInfo", d["_meta"])
            for result in (d, c.rpc("tools/list", _meta=META)["result"],
                           c.rpc("resources/list", _meta=META)["result"],
                           c.rpc("resources/templates/list", _meta=META)["result"],
                           c.rpc("resources/read", uri="caesura://project/info", _meta=META)["result"],
                           c.rpc("prompts/list", _meta=META)["result"],
                           c.rpc("prompts/get", name="review_story", _meta=META)["result"]):
                self.assertEqual(result["ttlMs"], 0)
                self.assertEqual(result["cacheScope"], "private")
            c.send({"jsonrpc": "2.0", "method": "notifications/cancelled", "params": {"requestId": 99}})
            result = c.rpc("tools/call", name="project_info", arguments={}, _meta=META)["result"]
            self.assertEqual(result["resultType"], "complete")
            self.assertFalse(result["isError"])
            self.assertEqual(result["structuredContent"]["entry"], "story.Ksn")
            self.assertEqual(c.rpc("tools/list")["error"]["code"], -32600)
            self.assertEqual(c.rpc("unknown", _meta=META)["error"]["code"], -32601)

    def test_legacy_clients_and_unsupported_version_negotiation(self):
        for version in ("2024-11-05", "2025-03-26", "2025-06-18", LEGACY, "2099-12-31"):
            with self.subTest(version=version), self.server() as c:
                reply = c.initialize(version)
                self.assertEqual(reply["protocolVersion"], version if not version.startswith("2099") else LEGACY)
                self.assertTrue(c.rpc("tools/list")["result"]["tools"])
                rejected = c.rpc("tools/call", name="scene_read", arguments={"path": "../x.Ksn"})["result"]
                self.assertTrue(rejected["isError"])
                self.assertEqual("structuredContent" in rejected, reply["protocolVersion"] >= "2025-06-18")

    def test_two_simultaneous_saves_publish_exactly_one_revision(self):
        with self.server("--write") as a, self.server("--write") as b, ThreadPoolExecutor(max_workers=2) as pool:
            a.initialize()
            b.initialize()
            for n in range(6):
                revision = a.call("scene_read", path="story.Ksn")["revision"]
                barrier = threading.Barrier(2, timeout=10)
                def save(client, text):
                    barrier.wait()
                    return client.rpc("tools/call", name="scene_save", arguments={
                        "path": "story.Ksn", "expectedRevision": revision, "text": text})["result"]
                texts = [f"*chapter{n}\n" + char * 65536 for char in "ab"]
                futures = [pool.submit(save, c, text) for c, text in zip((a, b), texts)]
                outcomes = [item.result(timeout=12) for item in futures]
                success, = [i for i, x in enumerate(outcomes) if not x["isError"]]
                self.assertEqual(outcomes[1-success]["structuredContent"]["code"], "REVISION_CONFLICT")
                self.assertEqual(self.story.read_bytes(), texts[success].encode())

    def test_parent_directory_identity_is_pinned(self):
        with self.server() as c:
            c.initialize()
            self.assertEqual(c.call("project_info")["entry"], "story.Ksn")
            moved = self.base / "moved"
            if os.name == "nt":
                with self.assertRaises(PermissionError):
                    self.project.rename(moved)
                self.assertEqual(c.call("scene_read", path="story.Ksn")["text"], self.original)
            else:
                self.project.rename(moved)
                self.project.mkdir()
                self.story.write_bytes(b"unrelated")
                for tool in ("project_info", "project_check", "route_explore"):
                    c.call(tool, "PROJECT_CHANGED")
                c.call("scene_read", "PROJECT_CHANGED", path="story.Ksn")
                self.assertEqual(self.story.read_bytes(), b"unrelated")


    def test_concurrent_edits_prevent_lost_updates_and_preserve_bytes(self):
        with self.server("--write") as a, self.server("--write") as b:
            a.initialize()
            b.initialize()
            r = a.call("scene_read", path="story.Ksn")["revision"]
            self.assertEqual(r, b.call("scene_read", path="story.Ksn")["revision"])
            response = a.call("scene_replace", path="story.Ksn", expectedRevision=r,
                              oldText="旧句", newText="潮水来了 🐚")
            self.assertNotEqual(response["revision"], r)
            b.call("scene_save", "REVISION_CONFLICT", path="story.Ksn", expectedRevision=r, text="stale")
            self.assertEqual(self.story.read_bytes(), self.original.replace("旧句", "潮水来了 🐚").encode())
            created = b.call("scene_create", path="assets/script/番外.Ksn", text="*extra\n[return]\n")
            self.assertEqual(b.call("scene_read", path=created["path"])["text"], "*extra\n[return]\n")
            b.call("scene_create", "DOCUMENT_EXISTS", path=created["path"], text="new")
            b.call("scene_create", "INVALID_PATH", path="typo.ksn", text="ignored")
            a.call("scene_replace", "MATCH_COUNT", path="story.Ksn", expectedRevision=response["revision"],
                   oldText="[", newText="ambiguous")
            self.assertEqual(self.story.read_bytes(), self.original.replace("旧句", "潮水来了 🐚").encode())

    def test_no_unconfined_access_no_hidden_edits(self):
        outside = self.base / "outside.Ksn"
        outside.write_bytes(b"untouched")
        (self.project / ".git").mkdir()
        (self.project / ".git/secret.Ksn").write_bytes(b"secret")
        with self.server("--write") as c:
            c.initialize()
            for name in ("../outside.Ksn", ".git/secret.Ksn", str(outside), "entry.lua", "x\\other.Ksn"):
                c.call("scene_read", "INVALID_PATH", path=name)
                c.call("scene_create", "INVALID_PATH", path=name, text="forbidden")
            r = c.call("scene_read", path="story.Ksn")["revision"]
            (self.project / ".caesura-studio-transaction").mkdir()
            c.call("scene_save", "TEXT_RECOVERY_REQUIRED", path="story.Ksn", expectedRevision=r, text="blocked")
            self.assertEqual(c.rpc("tools/call", name="project_info", arguments={"root": ".."})["error"]["code"], -32602)
        self.assertEqual(outside.read_bytes(), b"untouched")
        self.assertEqual(self.story.read_bytes(), self.original.encode())

    def test_hidden_files_and_aliased_data_are_not_authoring_inputs(self):
        hidden = self.project / ".notes"
        hidden.mkdir()
        (hidden / "chapter.Ksn").write_text("[jump target=*private_target]", encoding="utf8")
        (self.project / ".draft.Ksn").write_text("[jump target=*private_target]", encoding="utf8")
        with self.server("--write") as client:
            client.initialize()
            self.assertEqual(client.call("project_info")["documents"], ["story.Ksn"])
            self.assertNotIn("private_target", json.dumps(client.call("project_check")))
            self.assertNotIn("chapter.Ksn", json.dumps(client.call("route_explore")))
            other = self.base / "private.Ksn"
            other.write_text("[jump target=*outside_target]", encoding="utf8")
            os.link(other, self.project / "alias.Ksn")
            client.call("scene_read", "INVALID_PATH", path="alias.Ksn")
            self.assertNotIn("outside_target", json.dumps(client.call("project_check")))
            client.call("route_explore", "ANALYSIS_FAILED")
            (self.project / "caesura.project.json").write_text('{"entry":".draft.Ksn"}', encoding="utf8")
            client.call("project_info", "INVALID_ENTRY")

    def test_linked_manifest_is_not_a_project_description(self):
        meta = self.project / "caesura.project.json"
        meta.unlink()
        other = self.base / "private.json"
        other.write_text('{"name":"external"}', encoding="utf8")
        os.link(other, meta)
        with self.server() as client:
            client.initialize()
            client.call("project_info", "INVALID_PATH")

    def test_invalid_edit_bytes_leave_source_and_revision_intact(self):
        with self.server("--write") as client:
            client.initialize()
            before = client.call("scene_read", path="story.Ksn")
            for tool, payload in (("scene_save", {"text": "bad\0"}),
                                  ("scene_replace", {"oldText": "旧句", "newText": "\0"})):
                with self.subTest(tool=tool):
                    client.call(tool, "INVALID_REQUEST", path="story.Ksn",
                                expectedRevision=before["revision"], **payload)
                    self.assertEqual(client.call("scene_read", path="story.Ksn"), before)
        self.assertEqual(self.story.read_bytes(), self.original.encode())

    def test_inferred_entry_and_assets_use_only_visible_paths(self):
        (self.project / "caesura.project.json").unlink()
        self.story.rename(self.project / "main.Ksn")
        (self.project / ".draft.Ksn").write_bytes(b"*draft")
        hidden = self.project / "assets/bg/.private"
        hidden.mkdir(parents=True)
        (hidden / "hidden.png").write_bytes(b"\x89PNG\r\n\x1a\n")
        with self.server("--write") as client:
            client.initialize()
            info = client.call("project_info")
            self.assertEqual((info["entry"], info["documents"]), ("main.Ksn", ["main.Ksn"]))
            self.assertEqual(client.call("asset_list")["assets"], [])
            client.call("scene_create", path="assets/script/second.Ksn", text="*start")
            self.assertEqual(client.call("project_info")["entry"], "main.Ksn")

    def test_route_length_is_opt_in_and_each_call_retains_the_other_budgets(self):
        # Long enough to stop before the ending with the normal agent budget.
        self.story.write_bytes(b"*start\n" + b"[wait ms=1]\n" * 510 + b"[end]\n")
        original = self.story.read_bytes()
        (self.project / "entry.lua").write_text('error("do not execute author code")', encoding="utf8")
        with self.server() as c:
            c.initialize()
            short = c.call("route_explore")
            self.assertEqual(short["status"], "partial")
            self.assertEqual(short["limits"], {"maxDepth": 12, "maxStates": 64, "maxTokens": 500, "timeMs": 5000})
            self.assertEqual(short["results"][0]["reason"], "tokens")
            extended = c.call("route_explore", maxTokens=2000)
            self.assertEqual(extended["limits"], {**short["limits"], "maxTokens": 2000})
            self.assertEqual(extended["status"], "complete")
            ending, = extended["results"]
            self.assertEqual(ending["status"], "ending")
            self.assertGreater(ending["stepCount"], 500)
            self.assertLessEqual(ending["stepCount"], 2000)
            self.assertEqual(short["results"][0]["stepCount"], 500)
            self.assertNotIn("steps", ending)
            self.assertNotIn("proof", ending)
            minimal = c.call("route_explore", maxTokens=1)
            self.assertEqual((minimal["status"], minimal["results"][0]["stepCount"]), ("partial", 1))
            self.assertEqual(c.call("route_explore")["limits"]["maxTokens"], 500)
        self.assertEqual(self.story.read_bytes(), original)

    def test_route_budget_schema_and_read_only_isolation(self):
        with self.server() as c:
            tools = c.rpc("tools/list", _meta=META)["result"]["tools"]
            tool, = (t for t in tools if t["name"] == "route_explore")
            self.assertTrue(tool["annotations"]["readOnlyHint"])
            field = tool["inputSchema"]["properties"]["maxTokens"]
            self.assertEqual((field["type"], field["minimum"], field["default"], field["maximum"]),
                             ("integer", 1, 500, 2000))
            invalid = [{"maxTokens": x} for x in (0, -1, 2001, False, 1.5, "500", None, 2 ** 64 - 1)]
            for args in [*invalid, {"timeMs": 10000}, {"maxStates": 128}, {"script": "entry.lua"}]:
                reply = c.rpc("tools/call", _meta=META, name="route_explore", arguments=args)
                self.assertEqual(reply["error"]["code"], -32602, args)
            wrong_tool = c.rpc("tools/call", _meta=META, name="project_check", arguments={"maxTokens": 1})
            self.assertEqual(wrong_tool["error"]["code"], -32602)
            result = c.rpc("tools/call", _meta=META, name="route_explore", arguments={"maxTokens": 1})["result"]
            self.assertEqual(result["structuredContent"]["limits"]["maxTokens"], 1)
        self.assertEqual(self.story.read_bytes(), self.original.encode())

    def test_unvisited_total_is_not_the_number_of_examples_in_the_trace(self):
        # Lua retains at most 200 examples but still counts all parsed positions.
        self.story.write_bytes(b"[end]\n" + b"[wait ms=1]\n" * 251)
        with self.server() as c:
            c.initialize()
            report = c.call("route_explore")
            self.assertEqual(report["results"][0]["status"], "ending")
            self.assertEqual(report["visitedNodes"], 1)
            self.assertEqual(report["unvisitedCount"], 251)
            self.assertNotIn("unvisited", report)

    def test_real_check_and_bounded_route(self):
        with self.server() as c:
            c.initialize()
            report = c.call("project_check")
            self.assertEqual(report["errors"], 0, report)
            native = c.call("project_check", target="native")
            self.assertEqual(native["errors"], 0, native)
            result = c.call("route_explore")
            self.assertGreaterEqual(len(result["results"]), 1, result)
            self.story.write_text("*start\n[jump target=*missing]\n", encoding="utf8")
            report = c.call("project_check")
            item, = report["diagnostics"]
            self.assertEqual((item["code"], item["severity"], item["path"], item["line"]),
                             ("KAG_MISSING_LABEL", "warning", "story.Ksn", 2))
            self.story.write_text('*start\n[bg storage="assets/bg/absent.png"]\n[end]\n', encoding="utf8")
            report = c.call("project_check")
            self.assertEqual(report["errors"], 1)
            self.assertFalse(report["passed"])
            self.assertEqual(report["diagnostics"][0]["code"], "MEDIA_NOT_FOUND")


if __name__ == "__main__":
    unittest.main()
