"""Loopback-only console. Browser edits enter the same ledger as CLI edits."""

import hmac
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import re
import secrets
import socket
import os
import sqlite3
import threading
import time
from urllib.parse import urlsplit

from catalog import paths, read_plan, PlanError, fingerprint
from tracker import Conflict, now
from monitor import Monitor, empty, worktree_state


def stamp(root):
    try:
        return tuple((p.stat().st_mtime_ns, p.stat().st_size) for p in paths(root))
    except OSError:
        return None


class Board:
    def __init__(self, root, tracker, offline=False):
        self.root, self.tracker, self.offline = root, tracker, offline
        self.instance = fingerprint(
            [os.path.normcase(str(root.resolve())), os.path.normcase(str(tracker.path.resolve())), offline]
        )
        self.key = secrets.token_urlsafe(32)
        self.condition = threading.Condition()
        self.closed = threading.Event()
        try:
            self.plan = read_plan(root)
            self.plan_error = ""
        except PlanError as exc:
            self.plan = {"hash": "", "order": (), "items": [], "groups": []}
            self.plan_error = str(exc)
        self.monitor = empty("正在连接本机 Codex…")
        self.workspace = {"files": [], "limited": False, "error": ""}
        self.stamp = stamp(root)
        self.serial = 1
        self.clients = 0
        self.version = tracker.revision()
        self.as_of = now()
        self.git = {"head": "", "branch": "", "commits": [], "error": ""}
        self.remote = tracker.cached_remote() or {"checkedAt": "", "runs": [], "release": None, "error": ""}
        self.refreshing = False
        self.last_attempt = -100.0
        self.last_git = -100.0

    def changed(self):
        # All writers hold the same lock. SSE carries invalidations only.
        self.serial += 1
        self.as_of = now()
        self.condition.notify_all()

    def scan(self):
        with self.condition:
            tick = stamp(self.root)
            if self.stamp != tick:
                try:
                    self.plan = read_plan(self.root)
                    self.plan_error = ""
                except PlanError as exc:
                    self.plan_error = str(exc)
                self.stamp = tick
                self.changed()
            revision = self.tracker.revision()
            if revision != self.version:
                self.version = revision
                self.changed()

    def refresh(self):
        if self.offline:
            return
        with self.condition:
            if self.refreshing or time.monotonic() - self.last_attempt < 10:
                return
            self.last_attempt = time.monotonic()
            self.refreshing = True
            self.changed()
        threading.Thread(target=self._remote, daemon=True).start()

    def _remote(self):
        try:
            from feeds import remote_snapshot

            result = remote_snapshot(self.root)
            if result["error"]:
                # Preserve the last full sync timestamp. Only reuse the feeds that failed.
                for name in result["missing"]:
                    if name in ("runs", "release"):
                        result[name] = self.remote[name]
                result["checkedAt"] = self.remote["checkedAt"]
            self.tracker.cache_remote(result)
        except Exception:
            result = {**self.remote, "missing": ["runs", "release"], "error": "GitHub 暂不可用，请稍后刷新"}
        with self.condition:
            self.remote = result
            self.refreshing = False
            self.changed()

    def watch_agents(self):
        observer = Monitor(self.root)
        while not self.closed.is_set():
            with self.condition:
                active = self.clients > 0
            if active:
                try:
                    snapshot = observer.scan()
                except (OSError, ValueError, sqlite3.Error, TypeError):
                    snapshot = empty("会话读取暂时中断，正在重试")
                with self.condition:
                    if self.monitor != snapshot:
                        self.monitor = snapshot
                        self.changed()
            self.closed.wait(1)

    def watch(self):
        from feeds import git_snapshot

        threading.Thread(target=self.watch_agents, daemon=True).start()
        active = False
        while not self.closed.is_set():
            with self.condition:
                connected = self.clients > 0
            if connected:
                try:
                    self.scan()
                    if not active:
                        self.refresh()
                    if not active or time.monotonic() - self.last_git > 5:
                        result = git_snapshot(self.root)
                        workspace = worktree_state(self.root)
                        self.last_git = time.monotonic()
                        with self.condition:
                            if result != self.git or workspace != self.workspace:
                                self.git = result
                                self.workspace = workspace
                                self.changed()
                except (sqlite3.Error, OSError, ValueError):
                    # Keep the observer alive on transient local contention.
                    pass
            active = connected
            self.closed.wait(1)

    def update(self, payload):
        with self.condition:
            self.scan()
            if self.plan_error or payload.get("planHash") != self.plan["hash"]:
                raise Conflict("计划文件已变化，请重新打开任务后再保存")
            if not isinstance(payload.get("id"), str) or not isinstance(payload.get("fields"), dict):
                raise ValueError("请求数据无效")
            self.version = self.tracker.update(
                self.plan,
                payload["id"],
                payload.get("version"),
                payload["fields"],
                "browser",
                payload.get("basis"),
            )
            self.changed()

    def snapshot(self):
        with self.condition:
            self.scan()
            return {
                **self.tracker.snapshot(self.plan),
                "asOf": self.as_of,
                "serial": self.serial,
                "planError": self.plan_error,
                "git": self.git,
                "monitor": self.monitor,
                "workspace": self.workspace,
                "remote": self.remote,
                "offline": self.offline,
                "refreshing": self.refreshing,
                "key": self.key,
                "instance": self.instance,
            }


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def send_headers(self, status, mime, length=None):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; frame-ancestors 'none'; "
            "base-uri 'none'; object-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'",
        )
        if length is not None:
            self.send_header("Content-Length", str(length))
        self.end_headers()

    def reply(self, status, value):
        body = json.dumps(value).encode()
        self.send_headers(status, "application/json; charset=utf-8", len(body))
        self.wfile.write(body)

    def local(self, entry=False):
        host = f"127.0.0.1:{self.server.server_port}"
        if (
            entry
            and self.headers.get("Sec-Fetch-Mode") == "navigate"
            and self.headers.get("Sec-Fetch-Dest") == "document"
        ):
            return self.headers.get("Host") == host
        return (
            self.headers.get("Host") == host
            and self.headers.get("Origin", "http://" + host) == "http://" + host
            and self.headers.get("Sec-Fetch-Site", "none") in ("none", "same-origin")
        )

    def events(self):
        b = self.server.board
        self.send_headers(200, "text/event-stream; charset=utf-8")
        last = 0
        with b.condition:
            b.clients += 1
        try:
            while not b.closed.is_set():
                with b.condition:
                    b.condition.wait_for(lambda: last != b.serial or b.closed.is_set(), 12)
                    serial = b.serial
                msg = f"data: {serial}\n\n" if last != serial else ": ping\n\n"
                self.wfile.write(msg.encode())
                self.wfile.flush()
                last = serial
        except (OSError, TimeoutError):
            pass
        finally:
            with b.condition:
                b.clients -= 1

    def do_GET(self):
        route = urlsplit(self.path).path
        if not self.local(entry=route in ("/", "/index.html")):
            return self.reply(403, {"error": "仅限本机控制台"})
        b = self.server.board
        if route == "/api/events":
            return self.events()
        try:
            if route == "/api/state":
                return self.reply(200, b.snapshot())
            if re.fullmatch(r"/api/history/[STXG][\d-]+", route):
                return self.reply(200, b.tracker.history(route.rsplit("/", 1)[1]))
            if route in ("/", "/index.html", "/favicon.svg") or re.fullmatch(
                r"/assets/[\w-]+\.(js|css|svg)", route
            ):
                file = self.server.dist / ("index.html" if route == "/" else route[1:])
                if file.is_file() and file.resolve().is_relative_to(self.server.dist):
                    body = file.read_bytes()
                    mime = {
                        ".html": "text/html; charset=utf-8",
                        ".js": "text/javascript",
                        ".css": "text/css",
                        ".svg": "image/svg+xml",
                    }[file.suffix]
                    self.send_headers(200, mime, len(body))
                    return self.wfile.write(body)
        except (sqlite3.Error, OSError):
            return self.reply(503, {"error": "无法读取本地记录"})
        self.reply(404, {"error": "未找到资源"})

    def do_POST(self):
        board = self.server.board
        if (
            not self.local()
            or not self.headers.get("Origin")
            or self.headers.get_content_type() != "application/json"
            or not hmac.compare_digest(self.headers.get("X-Console-Key", "").encode(), board.key.encode())
        ):
            return self.reply(403, {"error": "页面授权已失效，请重新载入"})
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 1 <= size <= 32768:
                return self.reply(413, {"error": "请求长度无效"})
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, dict):
                raise ValueError("请求格式错误")
            if self.path == "/api/update":
                board.update(data)
            elif self.path == "/api/refresh":
                board.refresh()
            else:
                return self.reply(404, {"error": "未知操作"})
            self.reply(200, board.snapshot())
        except Conflict as exc:
            self.reply(409, {"error": str(exc)})
        except (ValueError, RecursionError) as exc:
            self.reply(400, {"error": str(exc)})
        except (OSError, sqlite3.Error):
            self.reply(503, {"error": "本地记录暂时不可写，请重试"})


class LoopbackServer(ThreadingHTTPServer):
    allow_reuse_address = os.name != "nt"

    def server_bind(self):
        if os.name == "nt":
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def listen(board, port, dist):
    server = LoopbackServer(("127.0.0.1", port), Handler)
    server.board = board
    server.dist = Path(dist).resolve()
    return server
