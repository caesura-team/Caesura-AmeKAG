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
