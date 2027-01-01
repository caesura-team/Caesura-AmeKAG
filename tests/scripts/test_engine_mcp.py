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
            client.call("scene_references", "ANALYSIS_FAILED", path="story.Ksn")
            self.assertEqual(client.rpc("ping")["result"], {})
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

    def test_project_check_pages_do_not_lose_items_or_change_the_summary(self):
        source = ('*start\r\n' + ''.join(f'[bg storage="assets/bg/no_{i:03d}.png"]\r\n'
                                         for i in range(217)) + '[end]\r\n').encode()
        self.story.write_bytes(source)
        (self.project / "entry.lua").write_text("error('do not run author Lua')", encoding="utf8")
        with self.server() as c:
            c.initialize()
            first = c.call("project_check")
            self.assertEqual((len(first["diagnostics"]), first["totalDiagnostics"], first["errors"]),
                             (200, 218, 217))
            self.assertTrue(first["truncated"])
            self.assertNotIn(str(self.project), json.dumps(first, ensure_ascii=False))
            following = first["nextArguments"]
            self.assertEqual((following["target"], following["limit"]), ("web", 200))
            last = c.call("project_check", **following)
            self.assertFalse(last["truncated"])
            self.assertNotIn("nextArguments", last)
            self.assertEqual((last["passed"], last["totalDiagnostics"], last["errors"]), (False, 218, 217))
            rows = first["diagnostics"] + last["diagnostics"]
            self.assertEqual([r["line"] for r in rows if r["code"] == "MEDIA_NOT_FOUND"], list(range(2, 219)))
            self.assertEqual(rows[-1]["code"], "AUTHOR_LUA_UNANALYSED")
            self.assertEqual(c.call("project_check", **following), last)
        self.assertEqual(self.story.read_bytes(), source)

    def test_project_check_native_pages_preserve_equal_diagnostics_and_reject_a_stale_scene(self):
        # Both scenes report the same missing media. A saved text change need
        # not affect any diagnostic, so comparing just the row list is unsafe.
        source = '[ch text="甲"]\n[bg storage="assets/bg/missing.png"]\n[end]\n'
        self.story.write_bytes(source.encode())
        other = self.project / "风.Ksn"
        other.write_bytes(source.encode())
        with self.server() as c:
            c.initialize()
            first = c.call("project_check", target="native", limit=1)
            args = first["nextArguments"]
            self.assertEqual((args["target"], args["limit"]), ("native", 1))
            last = c.call("project_check", **args)
            one, = first["diagnostics"]
            two, = last["diagnostics"]
            self.assertEqual((one["path"], two["path"]), ("story.Ksn", other.name))
            self.assertEqual(one["message"], two["message"])
            self.assertEqual((last["errors"], last["target"], last["totalDiagnostics"]), (2, "native", 2))
            self.assertFalse(last["truncated"])
            self.assertNotIn("nextArguments", last)
            before = other.stat()
            other.write_bytes(source.replace("甲", "乙").encode())
            os.utime(other, ns=(before.st_atime_ns, before.st_mtime_ns))
            c.call("project_check", "REVISION_CONFLICT", **args)
            refreshed = c.call("project_check", target="native", limit=1)
            self.assertNotEqual(refreshed["nextArguments"], args)
            self.assertEqual(refreshed["diagnostics"], [one])
            self.assertEqual(c.call("project_check", **refreshed["nextArguments"])["diagnostics"], [two])

    def test_project_check_continuation_tracks_inputs_and_diagnostic_changes(self):
        self.story.write_text('[bg storage="assets/bg/miss.png"]\n[bg storage="assets/bg/second.png"]\n',
                              encoding="utf8")
        with self.server() as c:
            c.initialize()
            page = c.call("project_check", limit=1)
            args = page["nextArguments"]
            self.assertEqual(set(args), {"cursor", "limit", "target"})
            c.call("project_check", "REVISION_CONFLICT", **{**args, "target": "native"})
            c.call("project_check", "REVISION_CONFLICT", **{**args, "limit": 2})
            cursor = args["cursor"]
            changed = cursor[:-1] + ("1" if cursor[-1] == "0" else "0")
            for stale in (changed, "0" * 8 + cursor[8:], "f" * 8 + cursor[8:]):
                c.call("project_check", "REVISION_CONFLICT", **{**args, "cursor": stale})
            hidden = self.project / ".draft.Ksn"
            hidden.write_text("[bad]", encoding="utf8")
            self.assertEqual(c.call("project_check", **args)["diagnostics"][0]["line"], 2)
            asset = self.project / "assets/bg/second.png"
            asset.parent.mkdir(parents=True)
            asset.write_bytes(b"regular media fixture")
            c.call("project_check", "REVISION_CONFLICT", **args)
            one = c.call("project_check", limit=1)
            self.assertEqual((one["totalDiagnostics"], one["errors"]), (1, 1))
            self.assertFalse(one["truncated"])
            self.assertNotIn("nextArguments", one)

    def test_project_check_binds_page_size_and_unchanged_rows_after_manifest_edit(self):
        self.story.write_bytes(b'[bg storage="one.png"]\n[bg storage="two.png"]\n[bg storage="three.png"]\n')
        with self.server() as c:
            c.initialize()
            first = c.call("project_check", limit=2)
            args = first["nextArguments"]
            # Offset 2 is also a valid start for limit 1. The cursor is not.
            c.call("project_check", "REVISION_CONFLICT", **{**args, "limit": 1})
            self.assertEqual(c.call("project_check", **args)["diagnostics"][0]["line"], 3)
            manifest = self.project / "caesura.project.json"
            manifest.write_text('{"entry":"story.Ksn","description":"新版"}', encoding="utf8")
            c.call("project_check", "REVISION_CONFLICT", **args)
            fresh = c.call("project_check", limit=2)
            self.assertEqual(fresh["diagnostics"], first["diagnostics"])
            self.assertNotEqual(fresh["nextArguments"], args)

    def test_project_check_counts_bad_utf8_toward_the_project_budget(self):
        broken = b"\xff" * (2 * 1024 * 1024)
        for number in range(17):
            (self.project / f"{number:02}.Ksn").write_bytes(broken)
        with self.server() as c:
            c.initialize()
            report = c.call("project_check")
            codes = [row["code"] for row in report["diagnostics"]]
            self.assertEqual(codes.count("PROJECT_TOO_LARGE"), 1)
            self.assertEqual(codes.count("PROJECT_FILE_ENCODING"), 16)
            self.assertFalse(report["passed"])
            self.assertFalse(report["truncated"])

    def test_project_check_cursor_can_resume_in_a_new_process_only_for_the_same_workspace(self):
        self.story.write_bytes(b'[bg storage="missing.png"]\n' + b'[bg storage="second.png"]\n')
        with self.server() as c:
            c.initialize()
            follow = c.call("project_check", limit=1)["nextArguments"]
        with self.server() as c:
            c.initialize()
            page = c.call("project_check", **follow)
            self.assertEqual(page["diagnostics"][0]["line"], 2)
        clone = self.base / "副本"
        clone.mkdir()
        for name in ("story.Ksn", "caesura.project.json"):
            (clone / name).write_bytes((self.project / name).read_bytes())
        self.project = clone
        with self.server() as c:
            c.initialize()
            c.call("project_check", "REVISION_CONFLICT", **follow)
            fresh = c.call("project_check", limit=1)
            self.assertEqual(c.call("project_check", **fresh["nextArguments"]), page)

    def test_project_check_page_schema_is_strict_and_only_accepts_bounded_positions(self):
        with self.server() as c:
            tools = c.rpc("tools/list", _meta=META)["result"]["tools"]
            check, = (tool for tool in tools if tool["name"] == "project_check")
            self.assertTrue(check["annotations"]["readOnlyHint"])
            fields = check["inputSchema"]["properties"]
            self.assertEqual(fields["cursor"]["type"], "string")
            size = fields["limit"]
            self.assertEqual((size["type"], size["minimum"], size["maximum"], size["default"]),
                             ("integer", 1, 200, 200))
            invalid = [{"limit": v} for v in (0, 201, -1, None, False, "1", 1.25, 2 ** 64 - 1)]
            invalid += [{"cursor": v} for v in (None, 1, [], "", "f" * 4096, "../other.Ksn", "a\0b")]
            for args in invalid + [{"path": "story.Ksn"}, {"target": "all"}]:
                reply = c.rpc("tools/call", _meta=META, name="project_check", arguments=args)
                self.assertEqual(reply["error"]["code"], -32602, args)
            page = c.rpc("tools/call", _meta=META, name="project_check", arguments={"limit": 200})["result"]
            self.assertFalse(page["isError"])
            self.assertTrue(page["structuredContent"]["passed"])
            self.assertEqual(page["structuredContent"]["diagnostics"], [])
            self.assertNotIn("nextArguments", page["structuredContent"])
        self.assertEqual(self.story.read_bytes(), self.original.encode())

    def test_outline_observes_kag_tokens_without_external_tools_or_author_code(self):
        from unittest.mock import patch
        content = ('\ufeff*first[ch text="标题"]\r\n'
                   '; *comment\r  *second|题字\n'
                   '"""台词\n*inside_block\n台词"""\r\n'
                   '[ch text="对白\n*inside_quote\n结尾"]\n'
                   '[ch text=[=[对白\n*inside_long\n结尾]=]]\n'
                   '[iscript]\nlocal value = [[\n*inside_script\n]]\nerror("do not execute")\n[endscript]\n'
                   '[macro name=box]\n*inside_macro\n[endmacro]\n'
                   '[label name=command_label]\n[p]*after\n*branch-外章\n[end]\n')
        self.story.write_bytes(content.encode())
        for root in (self.project, self.base):
            (root / "scripts").mkdir()
            for name in ("tokenizer.lua", "lpeg.lua"):
                (root / "scripts" / name).write_text('error("unexpected project module")', encoding="utf8")
        missing = str(self.base / "unavailable.exe")
        with patch.dict(os.environ, {"CAESURA_PYTHON": missing, "CAESURA_LUA": missing}), self.server() as c:
            c.initialize()
            c.call("project_check", "ANALYSIS_FAILED")
            doc = c.call("scene_read", path="story.Ksn")
            self.assertEqual(doc["text"], content)
            result = c.call("scene_outline", path="story.Ksn")
            self.assertEqual(result["revision"], doc["revision"])
            self.assertEqual(result["labels"], [{"label": "first", "line": 1},
                                                {"label": "second", "line": 3},
                                                {"label": "after", "line": 23},
                                                {"label": "branch", "line": 24}])
            tail = c.call("scene_outline", path="story.Ksn", startLine=5)
            self.assertEqual(tail["labels"], result["labels"][2:])
        self.assertEqual(self.story.read_bytes(), content.encode())

    def test_outline_paging_can_resume_multiple_labels_on_the_same_line(self):
        self.story.write_bytes('\ufeff*open\r\n*p*q *r[p]*s\r*last\n'.encode())
        with self.server() as c:
            c.initialize()
            args = dict(path="story.Ksn", limit=1)
            collected = []
            for name, line in [("open", 1), ("p", 2), ("q", 2), ("r", 2), ("s", 2), ("last", 3)]:
                page = c.call("scene_outline", **args)
                self.assertEqual(page["labels"], [{"label": name, "line": line}])
                collected.extend(page["labels"])
                args = page.get("nextArguments")
                self.assertEqual(page["truncated"], bool(args))
                if name == "q":
                    stale = args.copy()
            self.assertIsNone(args)
            self.assertEqual(c.call("scene_outline", path="story.Ksn")["labels"], collected)
            self.assertEqual(c.call("scene_outline", path="story.Ksn", startLine=2, limit=4)["labels"],
                             collected[1:5])
            self.story.write_bytes(b"*replacement\n")
            c.call("scene_outline", "REVISION_CONFLICT", **stale)

    def test_outline_continuation_scope_and_hidden_documents(self):
        self.story.write_bytes(b"*first *second\n[p]\n*last")
        (self.project / ".secret.Ksn").write_bytes(b"*private")
        with self.server() as c:
            c.initialize()
            page = c.call("scene_outline", path="story.Ksn", limit=1)
            follow = page["nextArguments"]
            self.assertEqual((follow["startLine"], follow["startInLine"]), (1, 2))
            for missing in ("expectedRevision", "startLine"):
                args = {k: v for k, v in follow.items() if k != missing}
                reply = c.rpc("tools/call", name="scene_outline", arguments=args)
                self.assertEqual(reply["error"]["code"], -32602)
            for value in (0, -1, False, "2", 1.5, None):
                reply = c.rpc("tools/call", name="scene_outline", arguments={**follow, "startInLine": value})
                self.assertEqual(reply["error"]["code"], -32602)
            for line in (1, 2):
                c.call("scene_outline", "LINE_OUT_OF_RANGE", **{**follow, "startLine": line, "startInLine": 3})
            for path in (".secret.Ksn", "../outside.Ksn"):
                c.call("scene_outline", "INVALID_PATH", path=path)
            bad = c.rpc("tools/call", name="scene_search", arguments={"query": "first", "startInLine": 1})
            self.assertEqual(bad["error"]["code"], -32602)
            self.assertEqual(c.call("scene_outline", **follow)["labels"], [{"label": "second", "line": 1}])

    def test_outline_rejects_incomplete_regions_and_recovers_in_the_same_process(self):
        with self.server() as c:
            c.initialize()
            for region in ('"""incomplete', '[iscript]', '[macro name=box]', '[ch text="unfinished'):
                with self.subTest(region=region):
                    source = '*entry\n' + region + '\n*not_safe\n'
                    self.story.write_bytes(source.encode())
                    c.call("scene_outline", "OUTLINE_INCOMPLETE", path="story.Ksn")
                    self.assertEqual(c.call("scene_read", path="story.Ksn")["text"], source)
            self.story.write_bytes(b'; *not_a_label\n"""\n   \n"""\n*good\n[end]')
            self.assertEqual(c.call("scene_outline", path="story.Ksn")["labels"], [{"label": "good", "line": 5}])

    def test_outline_caps_pages_and_recovers_after_resource_limit(self):
        with self.server() as c:
            c.initialize()
            self.story.write_bytes(("*a" * 1001).encode())
            first = c.call("scene_outline", path="story.Ksn")
            self.assertEqual(len(first["labels"]), 1000)
            remaining = c.call("scene_outline", **first["nextArguments"])
            self.assertEqual(remaining["labels"], [{"label": "a", "line": 1}])
            self.assertFalse(remaining["truncated"])
            self.story.write_bytes(b"*a" * (1024 * 1024))
            c.call("scene_outline", "OUTLINE_LIMIT", path="story.Ksn")
            self.story.write_bytes(b"*new\n")
            self.assertEqual(c.call("scene_outline", path="story.Ksn")["labels"], [{"label": "new", "line": 1}])

    def test_scene_references_use_resolved_paths_and_real_command_lines(self):
        target = "assets/script/雨.ks"
        folder = self.project / "assets/script"
        folder.mkdir(parents=True)
        (self.project / target).write_bytes('\ufeff*arrival\r\n[goto label=*arrival]\r[end]\n'.encode())
        (folder / "雨.Ksn").write_bytes(b"*arrival\n[end]\n")
        self.story.write_bytes(('\ufeff*arrival\r\n[call target="雨.ks::*arrival"]\r'
                                '[jump storage="雨.ks"]\n[goto label="雨.ks::*arrival"]\n'
                                '[link target="雨.ks::*arrival"]\n'
                                '[select]\n[sel target="assets/script/雨.ks::*arrival" text="雨"]\n[endselect]\n'
                                '[button target="assets/script/雨.ks" text="雨"][endbutton]\n'
                                '[call\r\n target="雨.ks::*arrival"]\n'
                                '[jump target="雨.Ksn::*arrival"]\n'
                                '[jump target=*arrival]\n'
                                '; [call target="雨.ks::*arrival"]\n'
                                '"""\n[jump target="雨.ks"]\n"""\n'
                                '[ch text=[=[人物说「雨.ks::*arrival」]=]]\n[end]\n').encode())
        before = {p: p.read_bytes() for p in self.project.rglob("*") if p.is_file()}
        with self.server() as c:
            c.initialize()
            chapter = c.call("scene_references", path=target)
            self.assertEqual((chapter["targetState"], chapter["totalReferences"], chapter["totalDynamic"]),
                             ("resolved", 7, 0))
            self.assertEqual([(r["line"], r["command"], r["kind"], r["label"]) for r in chapter["references"]], [
                (2, "call", "call", "arrival"), (3, "jump", "jump", None),
                (4, "goto", "jump", "arrival"), (5, "link", "link", "arrival"),
                (7, "sel", "choice", "arrival"), (9, "button", "choice", None),
                (10, "call", "call", "arrival")])
            self.assertTrue(all(r["path"] == "story.Ksn" and r["state"] == "resolved"
                                for r in chapter["references"]))
            anchor = c.call("scene_references", path=target, label="*arrival")
            self.assertEqual(anchor, c.call("scene_references", path=target, label="arrival"))
            self.assertEqual(anchor["totalReferences"], 6)
            self.assertEqual([(r["path"], r["line"]) for r in anchor["references"]],
                             [(target, 2)] + [("story.Ksn", n) for n in (2, 4, 5, 7, 10)])
            other = c.call("scene_references", path="assets/script/雨.Ksn", label="arrival")
            self.assertEqual([r["line"] for r in other["references"]], [12])
        self.assertEqual(before, {p: p.read_bytes() for p in self.project.rglob("*") if p.is_file()})

    def test_scene_references_distinguish_ambiguous_dynamic_and_missing(self):
        chapter = self.project / "assets/script/harbor.Ksn"
        chapter.parent.mkdir(parents=True)
        chapter.write_bytes(b'*same\n*same\n[label name=other]\n[end]\n')
        self.story.write_bytes(b'[call target="harbor.Ksn::*same"]\n[jump target="harbor.Ksn::*absent"]\n'
                               b'[jump target="&f.route"]\n[macro name=hop][call target="harbor.Ksn"][endmacro]\n'
                               b'[iscript]\nerror("never run")\n[endscript]\n[call target="harbor.Ksn::*other"]')
        with self.server() as c:
            c.initialize()
            target = "assets/script/harbor.Ksn"
            report = c.call("scene_references", path=target)
            self.assertEqual((report["totalReferences"], report["totalDynamic"], report["unanalysedFiles"]),
                             (3, 2, 1))
            self.assertEqual([r["state"] for r in report["references"]], ["ambiguous", "missing", "resolved"])
            self.assertEqual([(r["state"], r["line"]) for r in report["dynamic"]], [("dynamic", 3), ("dynamic", 4)])
            for label, state in (("same", "ambiguous"), ("absent", "missing"), ("other", "resolved")):
                anchor = c.call("scene_references", path=target, label=label)
                self.assertEqual(anchor["targetState"], state)
                self.assertEqual([r["state"] for r in anchor["references"]], [state])
                self.assertEqual(anchor["totalDynamic"], 2)
            chapter.write_bytes(b'*first\n"""\n*same\n')
            damaged = c.call("scene_references", path=target, label="same")
            self.assertEqual(damaged["targetState"], "unreadable")
            self.assertEqual(damaged["unanalysedFiles"], 2)
            self.assertEqual(damaged["references"][0]["state"], "unreadable")

    def test_scene_references_share_a_page_budget_and_recheck_sources(self):
        target = "assets/script/port.Ksn"
        chapter = self.project / target
        chapter.parent.mkdir(parents=True)
        chapter.write_bytes(b"*open\n[end]\n")
        self.story.write_bytes(b'[call target="port.Ksn::*open"]\n' * 3 + b'[jump target="&f.next"]\n' * 2)
        with self.server() as c:
            c.initialize()
            first = c.call("scene_references", path=target, limit=2)
            self.assertEqual((len(first["references"]), first["dynamic"]), (2, []))
            args = first["nextArguments"]
            self.assertEqual((args["path"], args["limit"]), (target, 2))
            second = c.call("scene_references", **args)
            self.assertEqual([r["line"] for r in second["references"]], [3])
            self.assertEqual([r["line"] for r in second["dynamic"]], [4])
            last = c.call("scene_references", **second["nextArguments"])
            self.assertEqual(last["references"], [])
            self.assertEqual([r["line"] for r in last["dynamic"]], [5])
            self.assertNotIn("nextArguments", last)
            self.assertFalse(last["truncated"])
            for page in (first, second, last):
                self.assertEqual((page["totalReferences"], page["totalDynamic"]), (3, 2))
            for change in ({"path": "story.Ksn"}, {"label": "open"}, {"limit": 1}):
                c.call("scene_references", "REVISION_CONFLICT", **{**args, **change})
            (self.project / ".secret.Ksn").write_bytes(b'[jump target="port.Ksn"]')
            self.assertEqual(c.call("scene_references", **args), second)
            chapter.write_bytes(b"*open\n; saved without changing links\n[end]\n")
            c.call("scene_references", "REVISION_CONFLICT", **args)

    def test_scene_references_use_workspace_visibility_not_the_export_ignore_list(self):
        # A script in a backup folder is still visible in the editor. Hidden
        # directories, links and node_modules are not part of this inventory.
        folders = ("season.bak", "season.pyo", "__pycache__", "甲", "乙", "a", "Z", "équipe")
        scene = b'[call target="dock.Ksn::*arrival"]\n'
        for folder in (*folders, ".draft", "node_modules"):
            origin = self.project / folder
            origin.mkdir()
            (origin / "chapter.Ksn").write_bytes(scene)
        target = self.project / "assets/script/dock.Ksn"
        target.parent.mkdir(parents=True)
        target.write_bytes(b"*arrival\n[end]\n")
        with self.server() as c:
            c.initialize()
            documents = c.call("project_info")["documents"]
            expected = [p for p in documents if p.endswith("/chapter.Ksn")]
            self.assertEqual(len(expected), len(folders))
            result = c.call("scene_references", path="assets/script/dock.Ksn", label="arrival")
            self.assertEqual([row["path"] for row in result["references"]], expected)
            self.assertEqual(result["totalReferences"], len(expected))
            for folder in (".draft", "node_modules"):
                c.call("scene_references", "INVALID_PATH", path=folder + "/chapter.Ksn")

    def test_scene_references_follow_large_native_inventories_even_with_deep_paths(self):
        scene = b'[call target="dock.Ksn"]\n'
        target = self.project / "assets/script/dock.Ksn"
        target.parent.mkdir(parents=True)
        target.write_bytes(b"[end]\n")
        # Exercise multiple pipe writes and exceed the Windows command line.
        for i in range(500):
            name = f"{i:03}-{'a' * 140}.Ksn"
            (self.project / name).write_bytes(scene if i in (0, 499) else b"")
        if os.name == "nt":
            # Python may see paths beyond the native engine's Windows limit.
            # The actual project_info result governs on either kind of host.
            deep = ("章" * 80 + "/") * 16 + "q" * 236 + ".Ksn"
            self.assertEqual(len(deep.encode()), 4096)
            path = Path("\\\\?\\" + str(self.project / deep))
            path.parent.mkdir(parents=True)
            path.write_bytes(scene)
        with self.server() as c:
            c.initialize()
            info = c.call("project_info")
            self.assertNotIn("sceneInventory", info)
            docs = info["documents"]
            self.assertGreater(sum(map(len, docs)), 65536)
            expected = [p for p in docs if p.startswith(("000-", "499-", "章"))]
            page = c.call("scene_references", path="assets/script/dock.Ksn", limit=1)
            self.assertEqual(page["totalReferences"], len(expected))
            self.assertEqual(page["references"][0]["path"], expected[0])
            second = c.call("scene_references", **page["nextArguments"])
            self.assertEqual(second["references"][0]["path"], expected[1])
            (self.project / "another.Ksn").write_bytes(b"")
            c.call("scene_references", "REVISION_CONFLICT", **page["nextArguments"])
            for i in range(1024 - len(docs) - 1):
                (self.project / f"extra{i}.ks").write_bytes(b"")
            self.assertEqual(c.call("scene_references", path="story.Ksn")["totalReferences"], 0)
            (self.project / "one-too-many.Ksn").write_bytes(b"")
            c.call("scene_references", "REFERENCE_LIMIT", path="story.Ksn")
            self.assertEqual(c.rpc("ping")["result"], {})

    def test_scene_references_helper_requires_the_exact_native_inventory(self):
        from hashlib import sha256
        scripts = Path(__file__).resolve().parents[2] / "scripts"
        sys.path.insert(0, str(scripts))
        try:
            from studio_export import _studio_folder_id
        finally:
            sys.path.pop(0)
        native = b"story.Ksn\0"
        (self.base / "private.Ksn").write_bytes(b'[jump target="&f.private"]\n')
        (self.project / "extra.Ksn").write_bytes(b'[jump target="&f.extra"]\n')

        def analyze(data, expected=native, status=0):
            cmd = [sys.executable, "-I", "-B", "-X", "utf8", str(scripts / "caesura.py"),
                   "agent-report", "scene_references", str(self.project), "--entry=story.Ksn",
                   "--scene=story.Ksn", "--expected-source", _studio_folder_id(self.project.stat()),
                   "--inventory", sha256(expected).hexdigest()]
            result = subprocess.run(cmd, cwd=self.base, input=data, capture_output=True, timeout=15)
            self.assertEqual(result.returncode, status, result.stderr)
            self.assertNotIn(b"f.private", result.stdout + result.stderr)
            return json.loads(result.stdout) if not status else None

        self.assertEqual(analyze(native)["totalDynamic"], 0)
        for data in (b"", native[:-1], b"extra.Ksn\0" + native):
            self.assertEqual(analyze(data)["code"], "REVISION_CONFLICT")
        for data in (native + native, native + b"extra.Ksn\0", b"extra.Ksn\0"):
            self.assertEqual(analyze(data, data)["code"], "REVISION_CONFLICT")
        for name in (b"../private.Ksn", b"entry.lua", b".draft.Ksn", b"node_modules/x.ks"):
            data = name + b"\0" + native
            analyze(data, data, status=2)
        if os.name == "nt" or sys.platform == "darwin":
            with self.hidden_by_os(self.story):
                self.assertEqual(analyze(native)["code"], "REVISION_CONFLICT")
            folder = self.project / "folder"
            folder.mkdir()
            (folder / "inside.ks").write_bytes(b"[end]")
            data = b"folder/inside.ks\0" + native
            with self.hidden_by_os(folder):
                self.assertEqual(analyze(data, data)["code"], "REVISION_CONFLICT")

    def test_scene_references_reject_oversized_pages_but_allow_smaller_pages(self):
        row = b'[jump target="&' + b'a' * 240000 + b'"]\n'
        for i in range(3):
            (self.project / f"{i}.Ksn").write_bytes(row * 3)
        with self.server() as c:
            c.initialize()
            c.call("scene_references", "REFERENCE_LIMIT", path="story.Ksn")
            args = {"path": "story.Ksn", "limit": 5}
            for count in (5, 4):
                result = c.call("scene_references", **args)
                self.assertEqual(result["totalDynamic"], 9)
                self.assertEqual(len(result["dynamic"]), count)
                args = result.get("nextArguments")
            self.assertIsNone(args)

    def test_scene_references_are_read_only_and_scoped_to_visible_scripts(self):
        with self.server() as c:
            tools = c.rpc("tools/list", _meta=META)["result"]["tools"]
            tool, = (t for t in tools if t["name"] == "scene_references")
            self.assertTrue(tool["annotations"]["readOnlyHint"])
            self.assertEqual(tool["inputSchema"]["required"], ["path"])
            self.assertEqual(tool["inputSchema"]["properties"]["limit"]["maximum"], 100)
            for args in ({"limit": 101}, {"limit": 0}, {"limit": True}, {"limit": 1.2},
                         {"label": ""}, {"label": "*"}, {"label": "a::*b"}, {"label": None},
                         {"cursor": "../path"}, {"target": "web"}, {"entry": "outside.Ksn"}):
                reply = c.rpc("tools/call", _meta=META, name="scene_references",
                              arguments={"path": "story.Ksn", **args})
                self.assertEqual(reply["error"]["code"], -32602, args)
            for path in ("../outside.Ksn", "story.ksn", ".hidden.Ksn", "entry.lua", "missing.Ksn"):
                e = c.rpc("tools/call", _meta=META, name="scene_references", arguments={"path": path})
                self.assertEqual(e["result"]["structuredContent"]["code"], "INVALID_PATH")
            e = c.rpc("tools/call", _meta=META, name="scene_references", arguments={"path": "story.Ksn"})
            self.assertEqual(e["result"]["structuredContent"]["totalReferences"], 0)

    def media(self, path):
        file = self.project / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(b"unparsed media")
        return file

    def test_asset_references_follow_studio_literals_and_positions(self):
        path = "assets/fg/雨.png"
        self.media(path)
        cast = {"schema": 1, "assets": [{"id": "rain", "path": path, "kind": "fg"}], "roles": []}
        theme = {"schema": 1, "title": path, "components": [{"id": "image", "asset": path}]}
        prefix = '[ch text="🎐 assets/fg/雨.png"] [fg storage='
        source = ('\ufeff; @caesura-cast-v1 ' + json.dumps(cast, ensure_ascii=False) + '\r\n'
                  '; assets/fg/雨.png\r\n' + prefix + '"assets/fg/雨.png"]\r\n'
                  '[ch name=Rain text="你好" sprite="assets/fg/雨.png"]\r\n'
                  '[preload type=texture path="assets/fg/雨.png, other.png, assets/fg/雨.png"]\r\n'
                  '[unlock type=cg id="assets/fg/雨.png"][unlock type=music id="assets/fg/雨.png"]\r\n'
                  '[ui_theme data=[=[' + json.dumps(theme, ensure_ascii=False) + ']=]]\r\n'
                  '[preload type=scene path="assets/fg/雨.png"]\r\n'
                  '[fg storage="other.png" file="assets/fg/雨.png"]\r\n[end]\n')
        self.story.write_bytes(source.encode())
        with self.server() as client:
            client.initialize()
            result = client.call("asset_references", path=path)
            self.assertEqual((result["path"], result["totalReferences"]), (path, 7))
            rows = result["references"]
            self.assertEqual([(r["line"], r["command"]) for r in rows],
                             [(1, "cast"), (3, "fg"), (4, "ch"), (5, "preload"), (5, "preload"),
                              (6, "unlock"), (7, "ui_theme")])
            self.assertEqual(rows[1]["column"], len(prefix.encode("utf-16-le")) // 2 + 1)
            self.assertLess(rows[3]["column"], rows[4]["column"])
            self.assertTrue(all(set(row) == {"path", "line", "column", "command"} and row["path"] == "story.Ksn"
                                for row in rows))
            self.assertEqual([row["line"] for row in result["unproven"]], [8, 9])
            self.assertEqual(result["unanalysedFiles"], 0)
        self.assertEqual(self.story.read_bytes(), source.encode())

    def test_asset_references_separate_dynamic_invalid_and_unreadable_scripts(self):
        path = "assets/bg/dawn.png"
        self.media(path)
        self.story.write_bytes(b'[bg storage="assets/bg/dawn.png"]\n'
                               b'[bg storage="&f.art"]\n[bg storage="../private.png"]\n'
                               b'[bg storage="assets/bg/DAWN.png"]\n[custom storage="assets/bg/dawn.png"]\n'
                               b'[macro name=paint][bg storage="assets/bg/dawn.png"][endmacro]\n'
                               b'[iscript]\nerror("never execute author code")\n[endscript]\n')
        (self.project / "broken.Ksn").write_bytes(b'[bg storage="assets/bg/dawn.png"]\n[if exp=true]')
        (self.project / "invalid.ks").write_bytes(b'\xff')
        (self.project / "entry.lua").write_bytes(b'error("never execute author code")')
        with self.server() as client:
            client.initialize()
            result = client.call("asset_references", path=path)
            self.assertEqual((result["totalReferences"], result["references"][0]["line"]), (1, 1))
            self.assertEqual((result["unanalysedFiles"], result["authorLuaFiles"]), (2, 1))
            warnings = result["unproven"]
            self.assertEqual(len(warnings), result["totalUnproven"])
            self.assertEqual([row["reason"] for row in warnings[:2]],
                             ["invalid_scene_syntax", "invalid_scene_encoding"])
            self.assertEqual([row["line"] for row in warnings[2:]], [2, 3, 4, 5, 6, 6, 7])
            self.assertTrue({"dynamic_media_path_unproven", "case_variant_media_reference",
                             "unsafe_or_empty_media_path", "unresolved_media_command",
                             "embedded_lua_or_expression"}.issubset({row["reason"] for row in warnings}))
            for private in ("f.art", "private.png", "never execute", "entry.lua", "DAWN.png"):
                self.assertNotIn(private, json.dumps(result))

    def test_asset_references_keep_unicode_spelling_variants_unproven(self):
        from unicodedata import normalize
        pairs = (("Été.PNG", "été.PNG"), ("Море.png", "море.png"), ("café.png", "cafe\u0301.png"))
        for name, _ in pairs:
            self.media("assets/bg/" + name)
        body = ('[preload type=texture path="assets/bg/别的.png,assets/bg/été.PNG,assets/bg/море.png"]\n'
                '[bg storage="assets/bg/cafe\u0301.png"]\n[bg storage="assets/bg/café.png"]\n'
                '[ch text="assets/bg/été.PNG"]\n')
        self.story.write_bytes(body.encode())
        with self.server() as client:
            client.initialize()
            # Some hosts expose decomposed names even after an NFC write.
            listed = {normalize("NFC", item["name"]): item["name"] for item in client.call("asset_list")["assets"]}
            for i, (name, variant) in enumerate(pairs):
                with self.subTest(name=name):
                    exact = listed[name]
                    if exact == variant:
                        variant = name
                    client.call("asset_references", "INVALID_PATH", path="assets/bg/" + variant)
                    report = client.call("asset_references", path="assets/bg/" + exact)
                    literal = 3 if exact == name else 2
                    self.assertEqual([r["line"] for r in report["references"]], [literal] if i == 2 else [])
                    warning = 1 if i < 2 else (2 if literal == 3 else 3)
                    self.assertEqual([(r["reason"], r["line"]) for r in report["unproven"]],
                                     [("case_variant_media_reference", warning)])
                    for hidden in ("别的.png", variant, "candidates"):
                        self.assertNotIn(hidden, json.dumps(report, ensure_ascii=False))

    def test_asset_references_do_not_expand_repeated_unrelated_paths_into_warnings(self):
        asset = "assets/bg/雨.png"
        self.media(asset)
        other = "assets/bg/" + ("x" * 210 + "/") * 10 + "晴.png"
        self.story.write_bytes((f'[bg storage="{other}"]\n' * 500).encode())
        with self.server() as client:
            client.initialize()
            page = client.call("asset_references", path=asset)
            self.assertEqual((page["totalReferences"], page["totalUnproven"]), (0, 0))
            self.assertFalse(page["truncated"])
            values = ",".join(["&f.x"] * 14000)
            self.story.write_bytes(f'[preload type=texture path="{values}"]'.encode())
            page = client.call("asset_references", path=asset)
            self.assertEqual(page["totalUnproven"], 1)
            self.assertEqual(page["unproven"][0]["reason"], "dynamic_media_path_unproven")

    def test_asset_references_share_pages_and_bind_original_sources_and_target(self):
        path = "assets/voice/wharf.ogg"
        self.media(path)
        other = "assets/voice/another.ogg"
        self.media(other)
        self.story.write_bytes(b'[ch text="Hi" voice_en="assets/voice/wharf.ogg"]\n' * 3
                               + b'[playvoice storage="&f.next"]\n' * 2)
        with self.server() as client:
            client.initialize()
            first = client.call("asset_references", path=path, limit=2)
            args = first["nextArguments"]
            second = client.call("asset_references", **args)
            last = client.call("asset_references", **second["nextArguments"])
            for page in (first, second, last):
                self.assertEqual((page["totalReferences"], page["totalUnproven"]), (3, 2))
            self.assertEqual([r["line"] for r in first["references"] + second["references"]], [1, 2, 3])
            self.assertEqual([r["line"] for r in second["unproven"] + last["unproven"]], [4, 5])
            self.assertFalse(last["truncated"])
            self.assertNotIn("nextArguments", last)
            self.assertEqual(last["references"], [])
            for changes in ({"path": other}, {"limit": 1}, {"cursor": "0" * 72}):
                client.call("asset_references", "REVISION_CONFLICT", **{**args, **changes})
            (self.project / ".hidden.Ksn").write_bytes(b'[playvoice storage="&hidden"]')
            (self.project / path).write_bytes(b"replacement media bytes")
            self.assertEqual(client.call("asset_references", **args), second)
            author = self.project / "extra.lua"
            author.write_bytes(b'error("do not execute")')
            client.call("asset_references", "REVISION_CONFLICT", **args)
            author.unlink()
            self.story.write_bytes(self.story.read_bytes() + b"; unchanged references\n")
            client.call("asset_references", "REVISION_CONFLICT", **args)
            fresh = client.call("asset_references", path=path, limit=2)["nextArguments"]
            (self.project / "new.Ksn").write_bytes(b"")
            client.call("asset_references", "REVISION_CONFLICT", **fresh)

    def test_asset_references_enforce_exact_paths_and_read_only_schema(self):
        asset = "assets/se/sub/knock.WAV"
        self.media(asset)
        self.media("assets/se/.hidden/knock.WAV")
        private = self.base / "outside.WAV"
        private.write_bytes(b"private")
        os.link(private, self.project / "assets/se/alias.WAV")
        for mode in ((), ("--write",)):
            with self.server(*mode) as client:
                tools = client.rpc("tools/list", _meta=META)["result"]["tools"]
                tool, = (t for t in tools if t["name"] == "asset_references")
                self.assertTrue(tool["annotations"]["readOnlyHint"])
                self.assertEqual(tool["inputSchema"]["required"], ["path"])
                self.assertEqual(set(tool["inputSchema"]["properties"]), {"path", "limit", "cursor"})
                for args in ({"limit": False}, {"limit": 101}, {"cursor": "bad"}, {"apply": True},
                             {"rename": "other.wav"}, {"label": "anchor"}, {"path": None}, {"command": "cmd"}):
                    reply = client.rpc("tools/call", _meta=META, name="asset_references",
                                       arguments={"path": asset, **args})
                    self.assertEqual(reply["error"]["code"], -32602)
                client.initialize()
                for name in ("story.Ksn", "assets/se/.hidden/knock.WAV", asset.lower(), "../outside.WAV",
                             str(private), "assets/se/alias.WAV", "assets/se/no.WAV", asset.replace("/", "\\")):
                    client.call("asset_references", "INVALID_PATH", path=name)
                self.assertEqual(client.call("asset_references", path=asset)["totalReferences"], 0)
        self.assertEqual(private.read_bytes(), b"private")

    def test_asset_references_allow_empty_kag_inventory_and_large_media(self):
        asset = "assets/bgm/loop.flac"
        media = self.media(asset)
        with media.open("r+b") as stream:
            stream.truncate(64 * 1024 * 1024 + 1)
        self.story.unlink()
        (self.project / "caesura.project.json").unlink()
        with self.server() as client:
            client.initialize()
            self.assertEqual(client.call("project_info")["documents"], [])
            for count in (0, 1):
                if count:
                    (self.project / "entry.lua").write_bytes(b'error("do not execute")')
                info = client.call("asset_references", path=asset)
                self.assertEqual((info["references"], info["unproven"], info["authorLuaFiles"]), ([], [], count))
                self.assertNotIn("nextArguments", info)
        self.assertEqual(media.stat().st_size, 64 * 1024 * 1024 + 1)

    if os.name == "nt":
        def test_asset_references_do_not_need_read_access_to_media_or_author_lua(self):
            import ctypes
            from contextlib import ExitStack
            kernel = ctypes.WinDLL("kernel32", use_last_error=True)
            kernel.CreateFileW.argtypes = [ctypes.c_wchar_p, ctypes.c_uint32, ctypes.c_uint32,
                                            ctypes.c_void_p, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_void_p]
            kernel.CreateFileW.restype = ctypes.c_void_p
            kernel.CloseHandle.argtypes = [ctypes.c_void_p]
            asset = "assets/bg/locked.png"
            media = self.media(asset)
            entry = self.project / "entry.lua"
            entry.write_bytes(b'error("never run")')
            self.story.write_bytes(b'[bg storage="assets/bg/locked.png"]\n')
            with ExitStack() as locks:
                for file in (media, entry):
                    handle = kernel.CreateFileW(str(file), 0x80000000, 0, None, 3, 0x80, None)
                    self.assertNotEqual(handle, ctypes.c_void_p(-1).value, ctypes.get_last_error())
                    locks.callback(kernel.CloseHandle, handle)
                    with self.assertRaises(PermissionError):
                        file.read_bytes()
                with self.server() as client:
                    client.initialize()
                    result = client.call("asset_references", path=asset)
                    self.assertEqual((result["totalReferences"], result["authorLuaFiles"]), (1, 1))
                    self.assertEqual(result["references"][0]["path"], "story.Ksn")

    if os.name == "nt" or sys.platform == "darwin":
        @contextmanager
        def hidden_by_os(self, path):
            import stat
            if os.name == "nt":
                import ctypes
                set_attributes = ctypes.windll.kernel32.SetFileAttributesW
                before = path.stat().st_file_attributes
                self.assertTrue(set_attributes(str(path), before | stat.FILE_ATTRIBUTE_HIDDEN))
                try:
                    yield
                finally:
                    self.assertTrue(set_attributes(str(path), before))
            else:
                before = path.stat().st_flags
                os.chflags(path, before | stat.UF_HIDDEN)
                try:
                    yield
                finally:
                    os.chflags(path, before)

        def test_references_exclude_os_hidden_sources_and_targets_without_changing_lists(self):
            asset = "assets/bg/sub/dock.png"
            media = self.media(asset)
            scene = "assets/script/port.Ksn"
            chapter = self.project / scene
            chapter.parent.mkdir(parents=True)
            chapter.write_bytes(b"*open\n[end]\n")
            body = b'[bg storage="assets/bg/sub/dock.png"][call target="port.Ksn::*open"]\n' * 2
            self.story.write_bytes(body)
            other = self.project / "extra"
            other.mkdir()
            side = other / "side.Ksn"
            side.write_bytes(body)
            lua = other / "local.lua"
            lua.write_bytes(b'error("not a KAG input")')
            with self.server() as client:
                client.initialize()
                info = client.call("project_info")
                listed = client.call("asset_list")
                before = client.call("scene_references", path=scene, limit=1)
                assets = client.call("asset_references", path=asset, limit=1)
                self.assertEqual((before["totalReferences"], assets["totalReferences"], assets["authorLuaFiles"]),
                                 (4, 4, 1))
                for hidden in (self.story, side, other):
                    with self.subTest(hidden=hidden), self.hidden_by_os(hidden):
                        self.assertEqual(client.call("project_info"), info)
                        self.assertEqual(client.call("asset_list"), listed)
                        selected = "story.Ksn" if hidden == self.story else "extra/side.Ksn"
                        client.call("scene_references", "INVALID_PATH", path=selected)
                        for tool, query, page in (("scene_references", scene, before),
                                                  ("asset_references", asset, assets)):
                            client.call(tool, "REVISION_CONFLICT", **page["nextArguments"])
                            report = client.call(tool, path=query)
                            self.assertEqual(report["totalReferences"], 2)
                            self.assertNotIn(selected, json.dumps(report))
                            if tool == "asset_references":
                                self.assertEqual(report["authorLuaFiles"], int(hidden != other))
                with self.subTest(hidden=lua), self.hidden_by_os(lua):
                    self.assertEqual(client.call("asset_references", path=asset)["authorLuaFiles"], 0)
                    client.call("asset_references", "REVISION_CONFLICT", **assets["nextArguments"])
                for hidden in (media, media.parent, media.parent.parent, self.project / "assets"):
                    with self.subTest(hidden=hidden), self.hidden_by_os(hidden):
                        self.assertEqual(client.call("asset_list"), listed)
                        client.call("asset_references", "INVALID_PATH", path=asset)
                for hidden in (chapter, chapter.parent, self.project / "assets"):
                    with self.subTest(hidden=hidden), self.hidden_by_os(hidden):
                        self.assertEqual(client.call("project_info"), info)
                        client.call("scene_references", "INVALID_PATH", path=scene)
                with self.hidden_by_os(self.project / "caesura.project.json"):
                    self.assertEqual(client.call("project_info"), info)
                    client.call("scene_references", "INVALID_PATH", path=scene)
                    client.call("asset_references", "INVALID_PATH", path=asset)
                self.assertEqual(client.call("asset_references", path=asset, limit=1), assets)
                self.assertEqual(client.call("scene_references", path=scene, limit=1), before)

    def test_asset_references_report_semantic_limits_without_claiming_a_syntax_error(self):
        path = "assets/bg/night.png"
        self.media(path)
        with self.server() as client:
            client.initialize()
            for source in (b"[p]" * 13108, b";" + b"," * 65537):
                self.story.write_bytes(source)
                client.call("asset_references", "REFERENCE_LIMIT", path=path)
            self.story.write_bytes(b'[bg storage="assets/bg/night.png"]')
            self.assertEqual(client.call("asset_references", path=path)["totalReferences"], 1)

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
