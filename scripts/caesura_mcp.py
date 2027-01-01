"""Local agent configuration and bounded analysis of saved project inputs."""
from collections import Counter
from contextlib import ExitStack, closing
import hashlib
from itertools import groupby
import json
import os
import re
from pathlib import Path
import stat
import subprocess
import sys
import unicodedata

import caesura_build as build
from studio_diagnostics import _source_files, diagnose

CLIENTS = ("codex", "cursor", "claude", "gemini", "vscode", "windsurf", "cline", "roo", "opencode", "opencode-v1", "json")
REFERENCE_OPERATIONS = ("scene_references", "asset_references")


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


class _PageChanged(Exception):
    pass


class _ReferenceLimit(Exception):
    pass


def _validate_page(args, maximum):
    if args.limit is None:
        args.limit = maximum
    if type(args.limit) is not int or not 1 <= args.limit <= maximum:
        raise ValueError("Invalid analysis page size")
    if args.cursor is not None and not re.fullmatch(r"[0-9a-f]{72}", args.cursor):
        raise ValueError("Invalid analysis cursor")


def _page(rows, args, state, **selector):
    limit, cursor = args.limit, args.cursor
    start = int(cursor[:8], 16) if cursor else 0
    page = {"truncated": start + limit < len(rows)}
    if cursor or page["truncated"]:
        # Recompute on demand. For diagnostics, media availability can change
        # the sorted report even if the saved scripts have not changed.
        for row in rows:
            state.update(json.dumps(row, sort_keys=True, ensure_ascii=False, allow_nan=False).encode())

        def position(index):
            offset = index.to_bytes(4, "big")
            revision = state.copy()
            revision.update(offset)
            return offset.hex() + revision.hexdigest()

        if cursor and (not 0 < start < len(rows) or start % limit or cursor != position(start)):
            raise _PageChanged
        if page["truncated"]:
            page["nextArguments"] = dict(selector, limit=limit, cursor=position(start + limit))
    return rows[start:start + limit], page


def _diagnostic_page(root, args):
    _validate_page(args, 200)
    engine = build.find_engine(build.ROOT) if args.target == "native" else None
    state = hashlib.sha256(json.dumps([args.expected_source, args.target, args.limit]).encode())
    data = diagnose(root, args.target, engine=engine, visible=True, source_hash=state)
    rows = data["diagnostics"]
    data["errors"] = sum(row["severity"] == "error" for row in rows)
    data["totalDiagnostics"] = len(rows)
    data["diagnostics"], page = _page(rows, args, state, target=args.target)
    return {**data, **page}


def _reference_names(args):
    """Read the native workspace's NUL-delimited UTF-8 names, never rescan the project."""
    maximum = 2 * 1024 * 1024
    # SDL can provide no stdin for an empty inventory on Windows. The digest
    # must still match the empty byte string and scene queries need a target.
    inventory = sys.stdin.buffer.read(maximum + 1) if sys.stdin is not None else b""
    if len(inventory) > maximum or inventory.count(b"\0") > 1024:
        raise _ReferenceLimit
    if (inventory and not inventory.endswith(b"\0")) or hashlib.sha256(inventory).hexdigest() != args.inventory:
        raise _PageChanged
    names = inventory[:-1].decode("utf-8").split("\0") if inventory else []
    if (args.operation == "scene_references" and args.scene not in names) or names != sorted(set(names)):
        raise _PageChanged
    for name in names:
        raw = name.encode()
        if (len(raw) > 4096 or not raw.lower().endswith((b".ks", b".ksn")) or raw.count(b"/") > 64
                or re.search(r'[\\:"?*<>|\x00-\x1f]', name)):
            raise ValueError("Invalid scene path")
        for part in name.split("/"):
            if (not part or part.startswith(".") or part == "node_modules" or part.endswith((".", " "))
                    or re.fullmatch(r"con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]",
                                    part.partition(".")[0], flags=re.ASCII | re.IGNORECASE)):
                raise ValueError("Invalid scene path")
    return names


def _reference_sources(root, args, names):
    """Only read regular scripts in the desktop host's exact visible inventory."""
    from studio_text_transaction import Folder, Failure

    def hidden(info):
        # Missing visibility metadata on these hosts cannot authorize a read.
        if os.name == "nt":
            return getattr(info, "st_file_attributes", -1) & stat.FILE_ATTRIBUTE_HIDDEN
        if sys.platform == "darwin":
            return getattr(info, "st_flags", -1) & stat.UF_HIDDEN
        return False

    class ReferenceFolder(Folder):
        # The host inventory is a snapshot. Also check visibility on the
        # pinned parent chain and leaf before and after each actual read.
        def check(self):
            info = super().check()
            if self.path != root and hidden(info):
                raise _PageChanged
            return info

        def status(self, name):
            info = super().status(name)
            if info is not None and hidden(info):
                raise _PageChanged
            return info

        def open(self, name, flags, mode=0o600):
            fd = super().open(name, flags, mode)
            try:
                self.check()
                if hidden(os.fstat(fd)):
                    raise _PageChanged
                return fd
            except BaseException:
                os.close(fd)
                raise

    remaining = 12 * 1024 * 1024
    sources = {}
    try:
        with ExitStack() as roots:
            parent = None
            if os.name == "nt":
                for path in reversed(root.parents):
                    parent = roots.enter_context(closing(Folder(path, parent)))
            workspace = roots.enter_context(closing(ReferenceFolder(root, parent)))
            if workspace.identity != args.expected_source:
                raise _PageChanged
            # Pin a directory once for consecutive siblings, including on a
            # deep branch. Folder.read rechecks the parent chain per file.
            for parts, siblings in groupby(names, lambda name: name.split("/")[:-1]):
                with ExitStack() as handles:
                    current = workspace
                    for part in parts:
                        current = handles.enter_context(closing(ReferenceFolder(current.path / part, current)))
                    for name in siblings:
                        leaf = name.rpartition("/")[2]
                        source, _ = current.read(leaf, min(2 * 1024 * 1024, remaining))
                        remaining -= len(source)
                        sources[name] = source
    except FileNotFoundError as error:
        raise _PageChanged from error
    except Failure as error:
        if error.code == "TOO_LARGE":
            raise _ReferenceLimit from error
        if error.code in ("PROJECT_CHANGED", "REVISION_CONFLICT", "NOT_FOUND"):
            raise _PageChanged from error
        raise ValueError("Invalid project document") from error
    return sources


def _semantic_references(sources, selector, *, media=False):
    # One trusted interpreter for the batch. Project paths are data, never
    # executable arguments or files opened by the Lua language service.
    payload = bytearray()
    names = []

    def append(value):
        payload.extend(json.dumps(value, ensure_ascii=False).encode() + b"\n")
        if len(payload) > 24 * 1024 * 1024:
            raise _ReferenceLimit

    append(selector)
    for name, raw in sources.items():
        try:
            text = raw.decode("utf-8-sig").replace("\r\n", "\n").replace("\r", "\n")
        except UnicodeDecodeError:
            continue
        if "\0" in text:
            continue
        chunks = [text[i:i+65536] for i in range(0, len(text), 65536)] or [""]
        names.append(name)
        append(dict(path=name, parts=len(chunks)))
        for chunk in chunks:
            append(chunk)
    analyzer = (["scripts/studio_asset_references.lua", "--mcp"] if media else
                ["scripts/studio_scene_outline.lua", "semantics", "references"])
    result = subprocess.run([build.find_lua(), "-E", *analyzer], input=payload, cwd=build.ROOT,
                            capture_output=True, timeout=15)
    if result.returncode == 3 or len(result.stdout) > 8 * 1024 * 1024:
        raise _ReferenceLimit
    result.check_returncode()
    records = result.stdout.splitlines()
    if len(records) != len(names):
        raise ValueError("Incomplete semantic response")
    return {name: json.loads(record) for name, record in zip(names, records)}


def _asset_page(args, names, reports, state):
    def fold(value):
        return unicodedata.normalize("NFC", value.casefold())

    folded = fold(args.asset)
    references, unproven = [], []
    incomplete = 0
    for path in names:
        if path not in reports:
            incomplete += 1
            unproven.append(dict(path=path, reason="invalid_scene_encoding"))
            continue
        report = reports[path]
        references.extend(dict(path=path, **row) for row in report["references"])
        # A command can be both unknown and have an unhandled storage field.
        # Merge warnings per location and reason, not per line or document.
        warnings = {(row.pop("offset"), row["reason"]): row for row in report["unproven"]}
        for candidate, sites in report["variants"].items():
            # Never expose candidates or promote a possible alias to a match.
            if fold(candidate) == folded:
                reason = "case_variant_media_reference"
                for offset, line, command in sites:
                    warnings[offset, reason] = dict(line=line, command=command, reason=reason)
        for key in sorted(warnings):
            incomplete += int(warnings[key]["reason"] == "invalid_scene_syntax")
            unproven.append(dict(path=path, **warnings[key]))
    selected, paging = _page(references + unproven, args, state, path=args.asset)
    return dict(path=args.asset, totalReferences=len(references), totalUnproven=len(unproven),
                unanalysedFiles=incomplete, authorLuaFiles=args.author_lua_files,
                references=[row for row in selected if "reason" not in row],
                unproven=[row for row in selected if "reason" in row], **paging)


def _reference_page(root, args, names):
    _validate_page(args, 100)
    media = args.operation == "asset_references"
    selector = {"path": args.asset if media else args.scene}
    if media:
        # The workspace checked exact membership and leaf metadata. The
        # helper only compares this identifier with static KAG dependencies.
        if (not args.asset or len(args.asset.encode()) > 4096 or args.label is not None or args.scene is not None
                or args.author_lua_files is None or args.author_lua_files < 0
                or not args.asset.startswith(("assets/bg/", "assets/fg/", "assets/bgm/", "assets/se/", "assets/voice/"))
                or re.search(r'[\\:"?*<>|\x00-\x1f]', args.asset)
                or any(not part or part.startswith(".") for part in args.asset.split("/"))):
            raise ValueError("Invalid asset reference request")
    if args.label is not None:
        if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,1023}", args.label):
            raise ValueError("Invalid label")
        selector["label"] = args.label
    sources = _reference_sources(root, args, names)
    reports = _semantic_references(sources, selector, media=media)
    if _reference_sources(root, args, names) != sources:
        raise _PageChanged
    identity = [args.operation, args.expected_source, selector, args.inventory, args.limit]
    if media:
        identity.append(args.author_lua_files)
    state = hashlib.sha256(json.dumps(identity, ensure_ascii=False).encode())
    for raw in sources.values():
        state.update(hashlib.sha256(raw).digest())
    if media:
        return _asset_page(args, names, reports, state)
    target = reports.get(args.scene)
    definitions = Counter(target["definitions"] if target else ())

    def resolve(label):
        if label and definitions[label] > 1:
            return "ambiguous"
        if not target or target["damaged"]:
            return "unreadable"
        return "missing" if label and not definitions[label] else "resolved"

    references, dynamic = [], []
    incomplete = len(sources) - len(reports)
    for path in sources:
        if path in reports:
            report = reports[path]
            incomplete += int(report["partial"])
            for row in report["edges"]:
                row["path"] = path
                if row.pop("dynamic"):
                    row["state"] = "dynamic"
                    dynamic.append(row)
                else:
                    row["state"] = resolve(row["label"])
                    references.append(row)
    selected, paging = _page(references + dynamic, args, state, **selector)
    return dict(**selector, targetState=resolve(args.label), totalReferences=len(references),
                totalDynamic=len(dynamic), unanalysedFiles=incomplete,
                references=[row for row in selected if row["state"] != "dynamic"],
                dynamic=[row for row in selected if row["state"] == "dynamic"], **paging)


def report(args):
    try:
        root = Path(args.project)
        from studio_export import _studio_folder_id
        try:
            # Consume the native pipe before any early toolchain failure.
            names = _reference_names(args) if args.operation in REFERENCE_OPERATIONS else ()
            if not root.is_absolute() or not root.is_dir():
                return 2
            build._no_output_links(root)
            if _studio_folder_id(root.stat()) != args.expected_source:
                return 2
            # Ignore relative executables inherited from an agent’s working directory.
            os.environ["CAESURA_LUA"] = str(build.find_lua(offline=True))
            if args.operation == "project_check":
                data = _diagnostic_page(root, args)
            elif args.operation in REFERENCE_OPERATIONS:
                data = _reference_page(root, args, names)
            else:
                data = explore(root, args.entry, max_tokens=args.max_tokens)
        except _PageChanged:
            data = {"code": "REVISION_CONFLICT"}
        except _ReferenceLimit:
            data = {"code": "REFERENCE_LIMIT"}
        build._no_output_links(root)
        if _studio_folder_id(root.stat()) != args.expected_source:
            return 2
        response = json.dumps(data, ensure_ascii=False, allow_nan=False)
        if len(response.encode()) > 2 * 1024 * 1024:
            if args.operation not in REFERENCE_OPERATIONS:
                return 2
            response = json.dumps({"code": "REFERENCE_LIMIT"})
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
    internal = subparsers.add_parser("agent-report", help="Run isolated author analysis for the native MCP host")
    internal.add_argument("operation", choices=("project_check", "route_explore", *REFERENCE_OPERATIONS))
    internal.add_argument("--scene")
    internal.add_argument("--asset")
    internal.add_argument("--author-lua-files", type=int)
    internal.add_argument("--label")
    internal.add_argument("--inventory", help="SHA-256 of the native scene list supplied over stdin")
    internal.add_argument("project")
    internal.add_argument("--entry", required=True)
    internal.add_argument("--expected-source", required=True)
    internal.add_argument("--target", choices=("native", "web"), default="web")
    internal.add_argument("--max-tokens", type=int, default=500, help="KAG instructions per route (1 to 2000)")
    internal.add_argument("--limit", type=int, help="Page size, up to 200 diagnostics or 100 reference results")
    internal.add_argument("--cursor", help="Continue an analysis page using its previous cursor")
    internal.set_defaults(func=report)
