"""Local agent configuration and the engine's two bounded analysis operations."""
import json
import os
from pathlib import Path
import stat
import subprocess
import sys

import caesura_build as build
from studio_diagnostics import _source_files, diagnose

CLIENTS = ("codex", "cursor", "claude", "gemini", "vscode", "windsurf", "cline", "roo", "opencode", "opencode-v1", "json")


def configuration(client, command, args):
    if client == "codex":
        return f"[mcp_servers.caesura]\ncommand = {json.dumps(command, ensure_ascii=False)}\nargs = {json.dumps(args, ensure_ascii=False)}"
    spec = {"command": command, "args": args}
    if client == "vscode":
        result = {"servers": {"caesura": {"type": "stdio", **spec}}}
    elif client == "opencode":
        result = {"mcp": {"servers": {"caesura": {"type": "local", "command": [command, *args]}}}}
    elif client == "opencode-v1":
        result = {"mcp": {"caesura": {"type": "local", "command": [command, *args], "enabled": True}}}
    else:
        result = {"mcpServers": {"caesura": spec}}
    return json.dumps(result, ensure_ascii=False, indent=2)


def launch(args):
    try:
        root = build.resolve_project(args.project)
        command = str(build.find_engine(args.engine).resolve())
        argv = ["--mcp", str(root)]
        if args.write:
            argv.append("--write")
        if args.config:
            print(configuration(args.config, command, argv))
            return 0
        # Pass the agent's original pipes through untouched, including EOF.
        return subprocess.call([command, *argv])
    except (OSError, build.BuildError, ValueError) as error:
        print(f"caesura mcp: {error}", file=sys.stderr)
        return 1


def explore(root, entry, *, max_tokens):
    """Match Studio's strict JSON-lines protocol. Never run an author's entry.lua."""
    if type(max_tokens) is not int or not 1 <= max_tokens <= 2000:
        raise ValueError("Invalid route token limit")
    files, parts = [], []
    total = 0
    for scene in sorted(_source_files(root, visible=True)):
        if scene.suffix.lower() not in build.KAG_SCENES:
            continue
        build._no_output_links(scene)
        before = scene.lstat()
        if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or len(files) >= 1024:
            raise ValueError("Invalid scene inventory")
        with scene.open("rb") as reader:
            if not os.path.samestat(before, os.fstat(reader.fileno())):
                raise ValueError("Scene changed while opening")
            data = reader.read(2 * 1024 * 1024 + 1)
        total += len(data)
        if len(data) > 2 * 1024 * 1024 or total > 12 * 1024 * 1024 or b"\0" in data:
            raise ValueError("Invalid scene source")
        text = data.decode("utf-8-sig").replace("\r\n", "\n").replace("\r", "\n")
        chunks = [text[i:i+65536] for i in range(0, len(text), 65536)] or [""]
        parts.extend(chunks)
        files.append({"path": scene.relative_to(root).as_posix(), "parts": len(chunks)})
    if not any(row["path"] == entry for row in files):
        raise ValueError("No KAG Neo entry")
    header = dict(schema=1, mode="explore", entry=entry, files=files, seed=1,
                  maxTokens=max_tokens, maxStates=64, maxDepth=12, timeMs=5000)
    payload = "".join(json.dumps(v, ensure_ascii=False) + "\n" for v in [header, *parts]).encode()
    proc = subprocess.run([build.find_lua(), "-E", "scripts/studio_route_explorer.lua"],
                          input=payload, cwd=build.ROOT, capture_output=True, check=True, timeout=15)
    result = json.loads(proc.stdout)
    # Report the observed endpoints, not a claim of exhaustive coverage.
    for row in result["results"]:
        row["stepCount"] = len(row.pop("steps"))
        row.pop("proof", None)
    result["visitedNodes"] = len(result.pop("nodes"))
    # Only the examples are capped at 200. Keep the full count from the explorer.
    result.pop("unvisited", None)
    result.pop("edges", None)
    return result


def report(args):
    try:
        root = Path(args.project)
        if not root.is_absolute() or not root.is_dir():
            return 2
        from studio_export import _studio_folder_id
        build._no_output_links(root)
        if _studio_folder_id(root.stat()) != args.expected_source:
            return 2
        # Ignore relative executables inherited from an agent’s working directory.
        os.environ["CAESURA_LUA"] = str(build.find_lua(offline=True))
        if args.operation == "project_check":
            engine = build.find_engine(build.ROOT) if args.target == "native" else None
            data = diagnose(root, args.target, engine=engine, visible=True)
            data["errors"] = sum(row["severity"] == "error" for row in data["diagnostics"])
            data["totalDiagnostics"] = len(data["diagnostics"])
            data["diagnostics"] = data["diagnostics"][:200]
        else:
            data = explore(root, args.entry, max_tokens=args.max_tokens)
        build._no_output_links(root)
        if _studio_folder_id(root.stat()) != args.expected_source:
            return 2
        response = json.dumps(data, ensure_ascii=False, allow_nan=False)
        if len(response.encode()) > 2 * 1024 * 1024:
            return 2
        print(response)
        return 0
    except (OSError, ValueError, KeyError, build.BuildError, subprocess.SubprocessError) as error:
        print("Caesura MCP analysis failed", type(error).__name__, file=sys.stderr)
        return 2


def register(subparsers):
    mcp = subparsers.add_parser("mcp", help="Serve a local project over MCP or print an agent configuration")
    mcp.add_argument("--project", required=True, help="One project directory")
    mcp.add_argument("--engine", help="Path to the Caesura executable")
    mcp.add_argument("--write", action="store_true", help="Enable explicit revision-checked .Ksn edits")
    mcp.add_argument("--config", choices=CLIENTS, help="Only print a configuration snippet. No settings are written.")
    mcp.set_defaults(func=launch)
    internal = subparsers.add_parser("agent-report", help="Check a saved project or explore its routes in isolation")
    internal.add_argument("operation", choices=("project_check", "route_explore"))
    internal.add_argument("project")
    internal.add_argument("--entry", required=True)
    internal.add_argument("--expected-source", required=True)
    internal.add_argument("--target", choices=("native", "web"), default="web")
    internal.add_argument("--max-tokens", type=int, default=500, help="KAG instructions per route (1 to 2000)")
    internal.set_defaults(func=report)
