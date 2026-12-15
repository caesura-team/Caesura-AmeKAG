"""Local Caesura AI development monitor and optional evidence CLI."""

import argparse
import errno
from hashlib import sha256
import json
from pathlib import Path
import os
import sqlite3
import subprocess
import sys
import threading
import urllib.request
import webbrowser

from catalog import ROOT, read_plan
from tracker import Tracker, TEXT, TASKS, CHECKS
from server import Board, listen

DIST = Path(__file__).resolve().parent / "dist"
DEFAULT_PORT = 4179


def db_path():
    if not (ROOT / ".git").exists():
        raise ValueError("请在包含 .git 的计划仓库运行控制台")
    common = subprocess.check_output(
        ["git", "rev-parse", "--path-format=absolute", "--git-common-dir"],
        cwd=ROOT,
        encoding="utf-8",
        timeout=8,
    ).strip()
    project = sha256(os.path.normcase(str(Path(common).resolve())).encode()).hexdigest()[:16]
    base = Path(
        os.environ.get("LOCALAPPDATA") or os.environ.get("XDG_STATE_HOME") or Path.home() / ".local/state"
    )
    return base / "Caesura" / "IterationConsole" / project / "progress.sqlite3"


def serve(tracker, args):
    if not (DIST / "index.html").is_file():
        raise ValueError("缺少前端文件，请先在工具目录执行 npm ci 和 npm run build")
    board = Board(ROOT, tracker, offline=args.offline)
    try:
        http = listen(board, args.port, DIST)
    except OSError as exc:
        url = f"http://127.0.0.1:{args.port}"
        if args.open and (
            exc.errno in (errno.EADDRINUSE, errno.EACCES) or getattr(exc, "winerror", 0) in (10013, 10048)
        ):
            with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(
                url + "/api/state", timeout=2
            ) as reply:
                existing = json.load(reply)
                if (
                    existing.get("instance") == board.instance
                    and existing.get("planHash") == board.plan["hash"]
                ):
                    webbrowser.open(url)
                    return
                raise ValueError("端口已由其他实例使用，请指定其他 --port")
        raise
    threading.Thread(target=board.watch, daemon=True).start()
    url = f"http://127.0.0.1:{http.server_port}"
    print(f"{url}/\n数据文件 {tracker.path}", flush=True)
    if args.open:
        webbrowser.open(url)
    try:
        http.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        board.closed.set()
        with board.condition:
            board.condition.notify_all()
        http.server_close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, help="显式指定进度库，可用于隔离演练")
    cmd = parser.add_subparsers(dest="action", required=True)
    web = cmd.add_parser("serve", help="仅监听本机回环地址")
    web.add_argument("--port", type=int, default=DEFAULT_PORT)
    web.add_argument("--open", action="store_true")
    web.add_argument("--offline", action="store_true", help="禁用 GitHub 查询")
    show = cmd.add_parser("show", help="查看单项，省略 ID 时输出整个计划")
    show.add_argument("id", nargs="?")
    update = cmd.add_parser("update", help="更新单项，保留未指定字段")
    update.add_argument("id")
    update.add_argument("--status", choices=sorted(set(TASKS + CHECKS)))
    update.add_argument("--percent", type=int)
    update.add_argument("--expect", type=int, help="仅在版本号匹配时保存")
    for key in TEXT:
        update.add_argument("--" + key)
    args = parser.parse_args()
    store = Tracker(args.db or db_path())
    if args.action == "serve":
        return serve(store, args)
    plan = read_plan(ROOT)

    def item():
        data = store.snapshot(plan)
        if not args.id:
            return data
        found = next((row for row in data["items"] if row["id"] == args.id), None)
        if not found:
            raise ValueError("未找到该编号")
        return found

    if args.action == "update":
        version = item()["version"] if args.expect is None else args.expect
        patch = {k: v for k, v in vars(args).items() if k in {*TEXT, "status", "percent"} and v is not None}
        if (
            "percent" in patch
            and "status" not in patch
            and item()["status"] == "todo"
            and 0 < patch["percent"] < 100
        ):
            patch["status"] = "doing"
        store.update(plan, args.id, version, patch, "cli")
    print(json.dumps(item(), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):
        if stream is not None:
            stream.reconfigure(encoding="utf8")
    try:
        main()
    except (ValueError, OSError, sqlite3.Error, subprocess.SubprocessError) as exc:
        print(f"控制台无法完成操作。{exc}", file=sys.stderr)
        sys.exit(1)
