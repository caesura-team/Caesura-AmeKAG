#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
caesura_build.py — game-only desktop build & distribution packaging for the
Caesura (AmeKAG) creator CLI (backing store for "caesura build" / "caesura package").

Why this module exists
----------------------
The product task book (docs/plans/audit/Caesura-AmeKAG_产品化推进总任务书.md §7.1)
requires a *game-only package*: what a player downloads and double-clicks. Nothing
in the repo produced that shape before — CPack ships the whole developer tree
(scripts + demo + full 39 MB shared asset pool + projects/), and
scripts/package_game.mjs (Node CLI, t179) only produces the Web static site.

Design decision: this module NEVER configures or invokes a C++ toolchain.
------------------------------------------------------------------------
"caesura build" assembles a *runnable game directory around an engine binary that
already exists*. It does not run cmake. Reasons:
  1. Configuring MSVC/bgfx/SDL3/FFmpeg from a CLI wrapper cannot be made honest:
     the failure surface (missing generator, SDK, Steamworks, Live2D SDK, FFmpeg
     DLLs) is exactly the "CMake/bgfx/SDL concepts" the task book wants hidden,
     and a wrapper that shells out to cmake exposes them anyway — as a wall of
     compiler output.
  2. A creator iterating on a story rebuilds the *game*, not the engine. Coupling
     the two would make every package run a multi-minute C++ build.
  3. The engine is shipped to creators as a prebuilt binary (CPack ZIP / release
     artifact), so "an engine binary exists" is the normal state, not an edge case.
Therefore a missing engine binary is a first-class, actionable diagnostic (doctor
style: what was searched, what to do next), never a traceback.

Output shape (game-only)
------------------------
    <out>/
      CaesuraAmeKAG.exe          engine binary (+ every runtime lib beside it)
      SDL3.dll, av*.dll, ...     copied from the engine binary's directory
      scripts/                   engine Lua runtime (config.lua re-pointed)
      assets/                    engine-required assets (fonts/, lang/) + game assets
      projects/<game>/           the game itself (.Ksn scenes, entry.lua, assets)
      cache/ksc, saves, settings, logs
      BUILD-INFO.json            provenance manifest
      HOW-TO-PLAY.txt            player-facing launch note

projects/ is used as the in-package game root because scripts/sandbox.lua:314-316
allowlists exactly scripts/ | assets/ | tests/ | demo/ | projects/ for post-lockdown
io.open — a game placed anywhere else cannot perform cross-scene [jump] at runtime.
"""

import datetime
import errno
from functools import cache
import hashlib
import json
import os
import platform
import re
import secrets
import shutil
import stat
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path
from cubism_assets import shader_paths

# The repo path itself can contain non-ASCII (this checkout does), and the
# Windows console default code page mangles it. Match the convention already
# used by scripts/verify_release_candidate.py:35-39.
for _stream in (sys.stdout, sys.stderr):
    if getattr(_stream, "encoding", "") != "utf-8" and hasattr(_stream, "reconfigure"):
        try:
            _stream.reconfigure(encoding="utf-8")
        except Exception:
            pass

ROOT = Path(__file__).resolve().parent.parent

# Engine-required assets: hardcoded in src/entry/Engine.cpp:366 and
# src/script/bindings/RenderBinding.cpp:945,967 (default font) and read by
# scripts/i18n.lua:62 (language packs). A game-only package without these
# renders no text at all, so they ship unconditionally.
ENGINE_REQUIRED_ASSETS = ("fonts", "lang")

KAG_SCENES = (".ksn", ".ks")
PRUNE_DIR_NAMES = {"__pycache__", ".git", ".svn", "node_modules"}
PRUNE_SUFFIXES = {".pyc", ".pyo", ".bak"}
STUDIO_MEDIA = re.compile(r"\.caesura-studio-[0-9a-f]{32}\.(tmp|bak)")

# Where a bare project NAME is looked up (in order).
PROJECT_SEARCH_DIRS = ("projects", "tools/project_templates", "tests/projects", "demo")

# Where an engine binary is looked for (in order), relative to ROOT.
ENGINE_SEARCH_DIRS = (
    "build/Release", "build/Debug", "build",
    "bin/Release", "bin/Debug", "bin",
    "build/RelWithDebInfo", ".",
)


class BuildError(Exception):
    """A user-actionable failure. main() prints .args[0] and exits 1 — no traceback."""


# ----------------------------------------------------------------- helpers --

def _exe_name() -> str:
    return "CaesuraAmeKAG.exe" if os.name == "nt" else "CaesuraAmeKAG"


def _ignore_junk(_dir, names):
    return [n for n in names
            if n in PRUNE_DIR_NAMES or os.path.splitext(n)[1] in PRUNE_SUFFIXES]


def _check_media_transactions(root, directory, names):
    """Inspect input names before the generic .bak filter can hide a recovery directory."""
    for name in names:
        folded = name.casefold()
        if (folded == ".caesura-studio-transaction" or folded.startswith(".caesura-studio-tx-")
                or (folded.startswith(".caesura-identity-") and folded.endswith(".bak"))):
            raise BuildError(f"Unfinished Studio text or identity transaction: {name}. "
                             "Reopen Studio with the original profile and check recovery before exporting.")
        if not name.startswith(".caesura-studio-"):
            continue
        match = STUDIO_MEDIA.fullmatch(name)
        if not match:
            continue
        parts = (root.name, *Path(directory).relative_to(root).parts)
        if not any(os.path.normcase(part) == "assets" for part in parts):
            continue
        mode = (Path(directory) / name).lstat().st_mode
        if (match[1] == "tmp" and stat.S_ISREG(mode)) or (match[1] == "bak" and stat.S_ISDIR(mode)):
            raise BuildError(f"Unfinished Studio asset transaction: {name}. "
                             "Keep the recovery files and restore the asset before exporting.")


def _set_staged_owner_access(path: Path, access: int) -> None:
    observed = path.stat(follow_symlinks=False).st_mode
    mode = stat.S_IMODE(observed)
    if not stat.S_ISLNK(observed) and mode & access != access:
        path.chmod(mode | access)


def _copy_staged_file(src, dst):
    copied = shutil.copy2(src, dst)
    _set_staged_owner_access(Path(copied), stat.S_IRUSR | stat.S_IWUSR)
    return copied


@cache
def player_payload_policy():
    """The native packager, Web overlay and installer share this delivery contract."""
    try:
        spec = json.loads(Path(__file__).with_name("player_payload.json").read_bytes())
        if spec.pop("schema") != 1:
            raise ValueError("version")
        return {key: frozenset(spec[key]) for key in ("runtimeScripts", "extensions", "publicNames", "profileRoots",
                "privateDirectories", "privateNames", "privateSuffixes", "privateStems", "deniedMagic")}
    except (OSError, TypeError, ValueError, KeyError) as error:
        raise BuildError("Missing or invalid player_payload.json. Reinstall the authoring tools.") from error


def _private_project_file(name):
    policy = player_payload_policy()
    lower = name.casefold()
    stem = lower.rsplit(".", 1)[0]
    return (lower.startswith(".") or lower in policy["privateDirectories"] or lower in policy["privateNames"] or
            stem in policy["privateStems"] or stem.endswith((".local", ".private", ".secret", ".secrets")) or
            any(lower.endswith(ext) or ext + "." in lower for ext in policy["privateSuffixes"]))


def player_file_allowed(relative, *, asset_root=False, web=False, directory=False):
    """A directory decision also applies to an explicitly referenced child."""
    parts = Path(relative).parts
    if not parts or Path(relative).is_absolute() or any(p in ("", ".", "..") or "\\" in p or ":" in p for p in parts):
        return False
    policy = player_payload_policy()
    lower = tuple(part.casefold() for part in parts)
    assets = asset_root or lower[0] == "assets"
    if not assets and (lower[0] in policy["profileRoots"] or lower == ("config", "music_room.lua")):
        return False
    leaf = lower[-1]
    # Ordinary author-owned temporary media with names close to the old
    # recovery pattern are supported. Actual held transactions are checked
    # independently, before any normal private-file exclusions.
    old_media = assets and not directory and re.fullmatch(r"\.caesura-studio-[0-9a-f]{1,31}\.tmp", leaf)
    if any(_private_project_file(name) for name in lower[:-1]) or (_private_project_file(leaf) and not old_media):
        return False
    if directory:
        return True
    suffix = Path(leaf).suffix
    if suffix in policy["extensions"] or leaf in policy["publicNames"]:
        return True
    if suffix == ".bak":
        # Web has historically allowed ordinary media backups. Never copy
        # settings, keys, or programs hidden under a second extension.
        return web and assets and not _private_project_file(leaf[:-4])
    if assets and suffix == ".tmp":
        return bool(old_media or not _private_project_file(leaf[:-4]))
    if assets:
        raise BuildError(f"Unsupported player asset: {relative}. Move source files outside assets/ "
                         "or export the media in a supported format. No original file was changed.")
    return False


def _check_player_file(path, relative):
    before = path.lstat()
    if (not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or
            getattr(before, "st_file_attributes", 0) & 0x400):
        raise BuildError(f"Refusing linked or non-regular player input: {relative}")
    with path.open("rb") as stream:
        if not os.path.samestat(before, os.fstat(stream.fileno())):
            raise BuildError(f"Player input changed: {relative}")
        header = stream.read(1024)
        # Two leading letters alone are valid credits and script text.
        if header.startswith(b"MZ") and len(header) >= 64:
            offset = int.from_bytes(header[60:64], "little")
            if 64 <= offset <= before.st_size - 4:
                stream.seek(offset)
                if stream.read(4) == b"PE\0\0":
                    raise BuildError(f"Executable or signing data in player input: {relative}")
    if (any(header.startswith(bytes.fromhex(item)) for item in player_payload_policy()["deniedMagic"]) or
            re.search(rb"-----BEGIN (?:[A-Z0-9 ]*PRIVATE KEY|CERTIFICATE)-----", header)):
        raise BuildError(f"Executable or signing data in player input: {relative}")


def _exclude_player(root, current, names, *, asset_root=False, web=False, warn_media=False):
    current = Path(current)
    ignored = []
    for name in names:
        path = current / name
        relative = path.relative_to(root)
        info = path.lstat()
        folder = stat.S_ISDIR(info.st_mode)
        if not player_file_allowed(relative, asset_root=asset_root, web=web, directory=folder):
            ignored.append(name)
        elif stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
            raise BuildError(f"Refusing linked player input: {relative}")
        elif not folder:
            _check_player_file(path, relative)
    # Studio snapshots exclude these names before invoking the child CLI.
    # Report likely media collisions without echoing private names or bytes.
    if warn_media and any(not name.startswith(".") and
                          name.casefold() not in player_payload_policy()["privateNames"] and
                          Path(name).suffix.casefold() in player_payload_policy()["extensions"]
                          for name in ignored):
        print("[MEDIA_NAME_EXCLUDED] Reserved names in assets/ were excluded. "
              "Rename public media or its folder and update references. Check dynamic references too.",
              file=sys.stderr)
    return ignored


def _copy_tree(src: Path, dst: Path, *, player_project=False, asset_root=False) -> None:
    def exclude(directory, names):
        _check_media_transactions(src, directory, names)
        if player_project or asset_root:
            return _exclude_player(src, directory, names, asset_root=asset_root, warn_media=asset_root)
        return _ignore_junk(directory, names)

    if player_project or asset_root:
        _no_output_links(src)
    dst.mkdir(parents=True, exist_ok=True)
    shutil.copytree(src, dst, dirs_exist_ok=True, ignore=exclude,
                    copy_function=_copy_staged_file)
    # copytree applies the source directory modes after visiting the children.
    # The owned copy still needs pruning, boot generation, and asset overlays.
    _set_staged_owner_access(dst, stat.S_IRWXU)
    for directory, children, _ in os.walk(dst):
        for child in children:
            _set_staged_owner_access(Path(directory) / child, stat.S_IRWXU)


def _copied_files(directory, *, player_project=False):
    """Apply the same selection before capability checks as before copying."""
    for current, directories, files in os.walk(directory):
        _check_media_transactions(directory, current, directories + files)
        ignored = set(_exclude_player(directory, current, directories + files) if player_project
                      else _ignore_junk(current, directories + files))
        directories[:] = [name for name in directories if name not in ignored]
        for name in files:
            path = Path(current) / name
            if name not in ignored and path.is_file(): yield path


def _rel(p: Path) -> str:
    try:
        return str(p.relative_to(ROOT)).replace("\\", "/")
    except ValueError:
        return str(p).replace("\\", "/")


def _looks_like_caesura_output(out: Path) -> bool:
    """Best-effort marker: does this dir look like the residue of a 'caesura
    build' run that failed before BUILD-INFO.json was written? (The marker
    files are ones only assemble() creates; a crashed/killed build cannot run
    the t19 self-cleanup, so this distinguishes its residue from an unrelated
    user directory for the refusal message.)"""
    try:
        # Platform-agnostic engine-binary markers: residue carries the name
        # of the platform that BUILT it, and this wording chooser must not
        # flip its verdict based on which platform inspects the directory --
        # a planted CaesuraAmeKAG.exe marker read as "unrelated" on the
        # Linux/macOS guard (CI run 33184701644). Both branches refuse either
        # way; only the message differs, so matching generously is safe.
        _exe_markers = ("CaesuraAmeKAG.exe", "CaesuraAmeKAG")
        if any((out / n).is_file() for n in _exe_markers) \
                or (out / "HOW-TO-PLAY.txt").is_file():
            return True
        return any((out / "projects").glob("*/caesura-boot.lua"))
    except OSError:
        return False


OUTPUT_LEDGER = ".caesura-output.json"


def _canonical_output_path(path: Path) -> Path:
    """Pin parent aliases once, leaving the named output leaf for link checks."""
    absolute = Path(os.path.abspath(path))
    return absolute.parent.resolve() / absolute.name


def _no_output_links(path: Path) -> None:
    """Reject links in pinned destinations, including later parent replacements."""
    for part in (path, *path.parents):
        if os.path.lexists(part):
            value = part.lstat()
            if stat.S_ISLNK(value.st_mode) or getattr(value, "st_file_attributes", 0) & 0x400:
                raise BuildError("Refusing linked output path: %s" % part)


def _output_tree(out: Path, *, omit_ledger=False, ignore_junk=False, player=False, assets=False,
                 web=False, require_approved=False, warn_media=False, strict_walk=False) -> dict:
    files, directories = {}, []
    def unreadable(error):
        raise error

    for current, dirs, names in os.walk(out, followlinks=False, onerror=unreadable if strict_walk else None):
        # Studio snapshots and final delivery inventories share this path.
        _check_media_transactions(out, current, dirs + names)
        if player or assets or ignore_junk:
            ignored = set(_exclude_player(out, current, dirs + names, asset_root=assets, web=web, warn_media=warn_media)
                          if player or assets else _ignore_junk(current, dirs + names))
            if require_approved and ignored:
                raise BuildError("Unexpected private or developer file in the staged game. Rebuild the player.")
            dirs[:] = [name for name in dirs if name not in ignored]
            names = [name for name in names if name not in ignored]
        for name in sorted(dirs + names):
            path = Path(current) / name
            value = path.lstat()
            if stat.S_ISLNK(value.st_mode) or getattr(value, "st_file_attributes", 0) & 0x400:
                raise BuildError("Refusing linked output entry: %s" % path)
            key = path.relative_to(out).as_posix()
            if stat.S_ISDIR(value.st_mode):
                directories.append(key)
            elif stat.S_ISREG(value.st_mode):
                if not (omit_ledger and key == OUTPUT_LEDGER):
                    files[key] = _file_sha256(path)
            else:
                raise BuildError("Refusing non-regular output entry: %s" % path)
    return {"files": files, "directories": sorted(directories)}


def _player_assets(path, web=False, *, warn_media=False):
    _no_output_links(path)
    if not path.exists():
        return None
    if not path.is_dir():
        raise BuildError("The assets input must be an ordinary directory.")
    return _output_tree(path, assets=True, web=web, warn_media=warn_media)


def _output_state(path: Path):
    _no_output_links(path)
    if not path.exists():
        return None
    if path.is_dir():
        return _output_tree(path)
    if path.is_file():
        return _file_sha256(path)
    raise BuildError("Refusing non-regular output: %s" % path)


def _prepare_out(out: Path, *, kind="caesura-native-output"):
    """Read-only ownership check; a marker alone never grants delete rights."""
    state = _output_state(out)
    if state is None or state == {"files": {}, "directories": []}:
        return state
    if not out.is_dir():
        raise BuildError("Refusing to replace output that is not a directory: %s" % out)
    ledger = out / OUTPUT_LEDGER
    if not ledger.is_file():
        if not (out / "BUILD-INFO.json").exists() and _looks_like_caesura_output(out):
            raise BuildError(
                "Refusing to overwrite %s: a previous 'caesura build' into this "
                "directory FAILED before BUILD-INFO.json was written, leaving "
                "this partial output behind (a crashed/killed build cannot clean "
                "itself up). Delete it, or pick a new -o, then re-run." % _rel(out))
        raise BuildError(
            "Refusing to overwrite %s: it exists, is not empty, and has no "
            "verifiable content ownership (not a previous unchanged 'caesura build' output). "
            "Pick a new or empty -o directory, or delete it yourself."
            % _rel(out))
    try:
        recorded = json.loads(ledger.read_text(encoding="utf-8"))
    except (ValueError, OSError) as error:
        raise BuildError("Refusing output with unreadable ownership record: %s" % out) from error
    # Node sorts Unicode strings by UTF-16 code units; directory ordering is
    # not ownership, so compare both serializers' complete directory sets.
    if isinstance(recorded, dict) and isinstance(recorded.get("directories"), list) \
            and all(isinstance(name, str) for name in recorded["directories"]):
        recorded["directories"] = sorted(recorded["directories"])
    expected = {"kind": kind, "schema": 1, **_output_tree(out, omit_ledger=True)}
    if recorded != expected:
        raise BuildError("Refusing to replace modified output (added files, saves, or changed generated content): %s" % out)
    return state


def _seal_output(out: Path) -> None:
    payload = {"kind": "caesura-native-output", "schema": 1, **_output_tree(out, omit_ledger=True)}
    (out / OUTPUT_LEDGER).write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    _prepare_out(out)


def _zip_receipt(path: Path) -> Path:
    return path.with_name("." + path.name + ".caesura.json")


def _prepare_zip(path: Path):
    state, receipt_state = _output_state(path), _output_state(_zip_receipt(path))
    if state is None and receipt_state is None:
        return state, receipt_state
    try:
        expected = {"kind": "caesura-archive", "schema": 1, "file": path.name, "sha256": state}
        recorded = json.loads(_zip_receipt(path).read_text(encoding="utf-8"))
        if not isinstance(state, str) or recorded != expected:
            raise ValueError("changed archive")
    except (OSError, ValueError) as error:
        raise BuildError("Refusing to replace unowned or modified archive: %s" % path) from error
    return state, receipt_state


def _reserve_output_directory(parent: Path, prefix: str) -> Path:
    """Claim one private sibling. A writable flag does not prove Windows ACL access."""
    for _ in range(8):
        _no_output_links(parent)
        candidate = parent / (prefix + secrets.token_urlsafe(6))
        try:
            candidate.mkdir(mode=0o700)
        except (FileExistsError, PermissionError) as error:
            # Windows can also report access denied for an existing name.
            # Never retry based on os.access(parent, W_OK) alone.
            if (isinstance(error, FileExistsError) or os.name == "nt") and os.path.lexists(candidate):
                continue
            raise
        _no_output_links(candidate)
        return candidate
    raise FileExistsError(errno.EEXIST, "Could not reserve a unique output directory", str(parent))


def _publish_outputs(items, *, no_clobber_files=False) -> None:
    """Promote only complete candidates; restore earlier names on ordinary I/O failure.

    Filesystem renames cannot make several names power-loss atomic. Old copies
    remain in unique sibling backup directories until every rename succeeds.
    An interrupted promotion therefore retains recoverable previous bytes.
    """
    backups, promoted = [], []
    new_states = [_output_state(source) if source is not None else None for source, _, _ in items]
    try:
        for _, destination, expected in items:
            if _output_state(destination) != expected:
                raise BuildError("Output changed during packaging; preserved: %s" % destination)
        for index, (source, destination, expected) in enumerate(items):
            destination.parent.mkdir(parents=True, exist_ok=True)
            if expected is not None:
                container = _reserve_output_directory(destination.parent, "." + destination.name + ".previous-")
                backup = container / "previous"
                try:
                    destination.rename(backup)
                except OSError:
                    container.rmdir()
                    raise
                backups.append((destination, backup, expected))
                if _output_state(backup) != expected:
                    raise BuildError("Output changed while acquiring replacement: %s" % destination)
            elif os.path.lexists(destination):
                raise BuildError("Output appeared during packaging: %s" % destination)
            if source is None:
                # The old name is already in our rollback backup.
                continue
            linked = no_clobber_files and expected is None and os.name != "nt" and source.is_file()
            if linked:
                os.link(source, destination)
            else:
                source.rename(destination)
            promoted.append((index, source, destination, linked))
        for index, (_, destination, _) in enumerate(items):
            if _output_state(destination) != new_states[index]:
                raise BuildError("Published output changed before completion: %s" % destination)
    except BaseException:
        for index, source, destination, linked in reversed(promoted):
            try:
                if _output_state(destination) == new_states[index]:
                    if linked:
                        destination.unlink()
                    else:
                        destination.rename(source)
            except (OSError, BuildError):
                pass  # Preserve the public and backup names for recovery.
        for destination, backup, _ in reversed(backups):
            try:
                if not os.path.lexists(destination):
                    backup.rename(destination)
                    backup.parent.rmdir()
                    continue
            except OSError:
                pass
            print("[package] previous output retained for recovery: %s" % backup, file=sys.stderr)
        raise
    for _, backup, expected in backups:
        try:
            if _output_state(backup) != expected:
                raise BuildError("Previous output changed")
            if backup.is_dir():
                shutil.rmtree(backup)
            else:
                backup.unlink()
            backup.parent.rmdir()
        except (OSError, BuildError):
            print("[package] previous output retained for recovery: %s" % backup, file=sys.stderr)


def _assemble_clean(project: Path, entry_scene: Path, engine: Path, out: Path,
                    shared_assets: bool, dev_mode: bool, quiet: bool = False, capabilities=None,
                    studio_preview=False) -> dict:
    """Assemble privately; failures never expose or remove the old delivery."""
    if out.absolute().is_relative_to(project.resolve()):
        raise BuildError("Output must not be inside the source project: %s" % out)
    if capabilities is not None:
        if _file_sha256(engine) != capabilities["profile"]["binary_sha256"]:
            raise BuildError("Selected engine changed after capability validation.")
        _require_capability_inputs(capabilities, project)
    previous = _prepare_out(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="." + out.name + ".staging-", dir=out.parent) as temporary:
        candidate = Path(temporary) / "game"
        info = assemble(project, entry_scene, engine, candidate,
                        shared_assets=shared_assets, dev_mode=dev_mode, quiet=quiet, capabilities=capabilities,
                        studio_preview=studio_preview)
        _seal_output(candidate)
        _publish_outputs([(candidate, out, previous)])
        return info


def find_node(*, offline=False) -> str:
    """Resolve Node EXPLICITLY, never the bare name semantics alone.

    Node is already an implicit hard dependency of web packaging (vite/wasmoon
    toolchain); with the package_game.mjs CLI (t179) Git Bash is no longer
    required. Resolution order: CAESURA_NODE override -> PATH -> common
    installer locations. A bare-path resolution is still validated to be an
    actual file (nvm/nvs shims can shadow the real node on PATH).
    """
    env = os.environ.get("CAESURA_NODE", "").strip()
    if env and (not offline or Path(env).is_absolute()) and Path(env).is_file():
        return env
    if offline:
        raise BuildError("Offline Web export requires CAESURA_NODE to name an absolute bundled Node executable.")
    found = shutil.which("node")
    if found and Path(found).is_file():
        return found
    candidates = []
    if os.name == "nt":
        for root in (os.environ.get("ProgramW6432"), os.environ.get("ProgramFiles"),
                     os.environ.get("ProgramFiles(x86)"),
                     os.path.join(os.environ.get("LOCALAPPDATA", ""), "Programs")):
            if root:
                candidates.append(os.path.join(root, "nodejs", "node.exe"))
    else:
        candidates.extend(["/usr/local/bin/node", "/usr/bin/node"])
    for c in candidates:
        if Path(c).is_file():
            return c
    raise BuildError(
        "No Node.js found (web packaging requires node; set CAESURA_NODE)")


def find_lua(*, offline=False) -> str:
    """Explicit CAESURA_LUA, then packaged/build-tree interpreters, then PATH.

    external/lua/lua[.exe] exists in the RELEASE PACKAGE (installed from the
    lua_cli target) but is gitignored in a checkout: a fresh clone only has
    the interpreter at build/lua/<config>/lua[.exe] after cmake --build --
    the same place CI looks (ci.yml recurses build/lua first). Probing only
    external/lua/ went red on every machine without a stale hand-built relic
    or a PATH lua, while looking green on dev machines that have the relic.
    """
    # Validation supplies the exact lua_cli product for this build/configuration.
    # A configured path is authoritative, including when it is invalid.
    if "CAESURA_LUA" in os.environ:
        explicit = os.environ["CAESURA_LUA"]
        path = Path(explicit).resolve()
        if not explicit or (offline and not Path(explicit).is_absolute()) or not path.is_file():
            raise BuildError("CAESURA_LUA does not point at a Lua interpreter: %s"
                             % (explicit or "<empty>"))
        return str(path)

    candidates = [ROOT / "external/lua/lua.exe", ROOT / "external/lua/lua"]
    if not offline:
        for cfg in ("Release", "Debug", "RelWithDebInfo", "MinSizeRel", ""):
            base = (ROOT / "build" / "lua" / cfg) if cfg else (ROOT / "build" / "lua")
            candidates.append(base / "lua.exe")
            candidates.append(base / "lua")
    for c in candidates:
        if c.is_file():
            return str(c)
    if offline:
        raise BuildError("Offline export requires bundled Lua or an absolute CAESURA_LUA interpreter.")
    for c in ("lua5.4", "lua"):
        if shutil.which(c):
            return c
    raise BuildError(
        "No Lua 5.4 interpreter found.\n"
        "  Searched: external/lua/lua[.exe], build/lua/<config>/lua[.exe], "
        "lua5.4, lua (PATH)\n"
        "  Fix: build the engine first (cmake --build build), install Lua 5.4, "
        "or run from an extracted release package."
    )


# --------------------------------------------------------- project resolve --

def resolve_project(spec: str) -> Path:
    """A path (absolute / cwd-relative / ROOT-relative) or a bare project name."""
    cands = []
    p = Path(spec)
    if p.is_absolute():
        cands.append(p)
    else:
        cands.append(Path.cwd() / p)
        cands.append(ROOT / p)
        for d in PROJECT_SEARCH_DIRS:
            cands.append(ROOT / d / spec)
    for c in cands:
        if c.is_dir():
            return c.resolve()
    searched = "\n".join("    " + _rel(c) for c in cands)
    raise BuildError(
        "Project not found: %s\n"
        "  Searched:\n%s\n"
        "  Fix: pass a project directory, or create one:\n"
        "    python scripts/caesura.py create my_game --template basic"
        % (spec, searched)
    )


def collect_scenes(project: Path):
    scenes = sorted(path for path in _copied_files(project, player_project=True) if path.suffix.lower() in KAG_SCENES)
    if not scenes:
        raise BuildError(
            "No .Ksn scenes in project: %s\n"
            "  A Caesura game needs at least one KAG Neo scene (story.Ksn).\n"
            "  Fix: add story.Ksn, or point at the right directory." % _rel(project)
        )
    # The bundled compiler shares its cache stem across .ks and .Ksn.
    names = set()
    for scene in scenes:
        key = scene.relative_to(project).with_suffix("").as_posix().casefold()
        if key in names:
            raise BuildError(f"Ambiguous legacy and KAG Neo scenes: {scene.name}. Resolve the name conflict first.")
        names.add(key)
    return scenes


def pick_entry_scene(project: Path, scenes, requested):
    """Entry scene: --entry, then story.Ksn, legacy story.ks, or the shallowest scene."""
    if requested:
        normalized = str(requested).replace("\\", "/")
        selected = Path(normalized)
        exact = selected.resolve() if selected.is_absolute() else (project / selected).resolve()
        for scene in scenes:
            if scene.resolve() == exact:
                return scene
        if not selected.is_absolute() and "/" not in normalized:
            matches = [scene for scene in scenes if scene.name == normalized]
            if len(matches) == 1:
                return matches[0]
            if len(matches) > 1:
                raise BuildError(
                    "--entry basename is ambiguous: %s\n  Choose a project-relative path: %s"
                    % (requested, ", ".join(scene.relative_to(project).as_posix() for scene in matches))
                )
        raise BuildError(
            "--entry scene not found in project: %s\n  Available: %s"
            % (requested, ", ".join(scene.relative_to(project).as_posix() for scene in scenes))
        )
    for name in ("story.Ksn", "story.ks"):
        if (candidate := project / name) in scenes:
            return next(s for s in scenes if s == candidate)
    return sorted(scenes, key=lambda s: (len(s.relative_to(project).parts), s.name))[0]


# ---------------------------------------------------------- engine binary --

def find_engine(explicit=None, config=None):
    """Locate the engine binary. Returns Path. Raises BuildError with guidance."""
    searched = []
    if explicit:
        p = Path(explicit)
        if not p.is_absolute():
            p = (Path.cwd() / p).resolve()
        if p.is_dir():
            p = p / _exe_name()
        searched.append(p)
        if p.is_file():
            return p
        raise BuildError(
            "--engine does not point at an engine binary: %s\n"
            "  Expected a file (or a directory containing %s)." % (p, _exe_name())
        )
    if "CAESURA_ENGINE" in os.environ:
        env = os.environ["CAESURA_ENGINE"]
        p = Path(env).resolve()
        if env and p.is_dir():
            p = p / _exe_name()
        if env and p.is_file():
            return p
        raise BuildError("CAESURA_ENGINE does not point at an engine binary: %s"
                         % (env or "<empty>"))
    dirs = list(ENGINE_SEARCH_DIRS)
    if config:
        dirs.insert(0, "build/%s" % config)
        dirs.insert(1, "bin/%s" % config)
    for d in dirs:
        p = ROOT / d / _exe_name()
        if p not in searched:
            searched.append(p)
        if p.is_file():
            return p
    raise BuildError(
        "Engine binary not found -- nothing to build a game around.\n"
        "  Searched (in order):\n%s\n"
        "  This command packages a game AROUND an existing engine binary;\n"
        "  it deliberately does not configure or run a C++ toolchain.\n"
        "  Fix, pick one:\n"
        "    1. Use a release build of the engine:\n"
        "         python scripts/caesura.py build <project> --engine <dir-with-%s>\n"
        "       or set CAESURA_ENGINE=<dir-with-%s>\n"
        "    2. Build the engine once from this checkout:\n"
        "         cmake -B build -DCAESURA_LIVE2D=OFF\n"
        "         cmake --build build --config Release --parallel\n"
        "  Check your toolchain first with:  python scripts/caesura.py doctor"
        % ("\n".join("    " + _rel(s) for s in searched), _exe_name(), _exe_name())
    )


def runtime_libs(engine: Path):
    """Shared libraries sitting beside the engine binary (SDL3, FFmpeg, Steam...)."""
    sufs = (".dll",) if os.name == "nt" else (".so", ".dylib")
    out = []
    for f in sorted(engine.parent.iterdir()):
        if f.is_file() and (f.suffix.lower() in sufs or ".so." in f.name):
            out.append(f)
    return out


# ------------------------------------------------------------------ gating --

def run_ks_check(scenes, lua: str) -> None:
    failures = []
    for s in scenes:
        res = subprocess.run([lua, "scripts/ks_check.lua", _rel(s)],
                             cwd=str(ROOT), capture_output=True, text=True)
        tail = (res.stdout or "") + (res.stderr or "")
        if res.returncode != 0:
            failures.append((s, tail.strip()))
    if failures:
        lines = ["Contract check (ks_check) failed -- refusing to package a broken game:"]
        for s, out in failures:
            lines.append("  %s" % _rel(s))
            for ln in out.splitlines()[:20]:
                lines.append("      " + ln)
        lines.append("  Fix the scene(s) above, or re-run with --skip-check to package anyway.")
        raise BuildError("\n".join(lines))


def _file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def capability_catalog_sha256() -> str:
    generated = ROOT / "scripts" / "capability_catalog.lua"
    match = re.search(r'^\s*sha256 = "([0-9a-f]{64})",',
                      generated.read_text(encoding="utf-8"), re.MULTILINE)
    if not match:
        raise BuildError("Runtime capability catalog is missing or invalid.")
    source = ROOT / "config" / "runtime-capabilities.json"
    if source.is_file():
        text = source.read_text(encoding="utf-8").replace("\r\n", "\n")
        if hashlib.sha256(text.encode("utf-8")).hexdigest() != match.group(1):
            raise BuildError("Runtime capability catalog is stale; run scripts/generate_runtime_capabilities.py.")
    return match.group(1)


def native_capability_profile(engine: Path) -> dict:
    """Query the selected binary itself, with its identity checked on both sides."""
    before = _file_sha256(engine)
    try:
        result = subprocess.run([str(engine), "--capabilities-json"], cwd=engine.parent,
                                stdin=subprocess.DEVNULL,
                                capture_output=True, text=True, encoding="utf-8", timeout=15)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise BuildError("Selected engine capability query failed: " + type(error).__name__) from error
    if _file_sha256(engine) != before:
        raise BuildError("Selected engine changed during the capability query.")
    if result.returncode:
        raise BuildError("Selected engine cannot report capabilities; use a compatible U19-or-later engine binary.")
    try:
        def unique(pairs):
            record = {}
            for key, value in pairs:
                if key in record: raise ValueError("duplicate key")
                record[key] = value
            return record
        profile = json.loads(result.stdout, object_pairs_hook=unique)
        if not isinstance(profile, dict) or profile.get("target") != "native" or profile.get("scope") != "build":
            raise ValueError("not a native build profile")
    except (ValueError, TypeError) as error:
        raise BuildError("Selected engine returned an invalid capability profile.") from error
    profile["binary_sha256"] = before
    profile["binary"] = engine.name
    return profile


def _project_capability_files(project):
    files = {path.relative_to(project).as_posix(): _file_sha256(path)
             for path in _copied_files(project, player_project=True) if path.suffix.lower() in KAG_SCENES or path.match("*.lua")}
    metadata = project / "caesura.project.json"
    if metadata.exists(): files["caesura.project.json"] = _file_sha256(metadata)
    return dict(sorted(files.items()))


def _runtime_capability_files(directory):
    return dict(sorted((path.relative_to(directory).as_posix(), _file_sha256(path))
                       for path in _copied_files(directory) if path.match("*.lua")))


def _capability_inputs(project, scenes):
    project = project.resolve()
    return {"scope": "preflight_inputs", "catalog_sha256": capability_catalog_sha256(),
            "checked_scenes": sorted(scene.resolve().relative_to(project).as_posix() for scene in scenes),
            "scene_inventory": sorted(scene.relative_to(project).as_posix() for scene in collect_scenes(project)),
            "project_files": _project_capability_files(project),
            "runtime_lua": _runtime_capability_files(ROOT / "scripts")}


def _require_capability_inputs(report, project):
    project = project.resolve()
    expected = report.get("inputs")
    if not isinstance(expected, dict) or expected.get("checked_scenes") != expected.get("scene_inventory"):
        raise BuildError("Packaging requires capability checks for the complete project scene set.")
    scenes = collect_scenes(project)
    if _capability_inputs(project, scenes) != expected:
        raise BuildError("Project or runtime inputs changed after capability validation.")


def run_capability_check(project: Path, scenes, target: str, *, engine=None,
                         skip_syntax=False, output=None, studio_diagnostics=False) -> dict:
    """One real Lua checker owns declarations and statically identifiable calls."""
    # Reject an invalid authoritative interpreter before starting the selected
    # engine or any other external process, including when lint is skipped.
    lua = find_lua()
    project = project.resolve()
    scenes = list(scenes)
    inputs = None if studio_diagnostics else _capability_inputs(project, scenes)
    expected_digest = capability_catalog_sha256()
    if target == "native":
        profile = native_capability_profile(engine or find_engine())
        if profile.get("catalog_sha256") != expected_digest:
            raise BuildError("Selected engine does not match the runtime capability catalog.")
    elif target == "web":
        profile = {"schema": 1, "target": "web", "platform": "browser", "scope": "build",
                   "catalog_sha256": expected_digest, "compiled": {}}
    else:
        raise BuildError("Capability target must be native or web.")
    with tempfile.TemporaryDirectory(prefix="caesura-capability-check-") as scratch:
        scratch = Path(scratch)
        profile_path = scratch / "profile.json"
        profile_path.write_text(json.dumps(profile), encoding="utf-8")
        metadata = project / "caesura.project.json"
        if not metadata.exists():
            metadata = scratch / "legacy-project.json"
            metadata.write_text("{}\n", encoding="utf-8")
        report_path = scratch / "report.json"
        command = [lua, str(ROOT / "scripts" / "ks_check.lua"),
                   "--target", target, "--profile", str(profile_path),
                   "--project", str(metadata), "--json-output", str(report_path)]
        if skip_syntax: command.append("--capabilities-only")
        if studio_diagnostics:
            inventory = scratch / "scenes.json"
            inventory.write_text(json.dumps([str(scene) for scene in scenes], ensure_ascii=False), encoding="utf-8")
            command.extend(["--studio-inventory", str(inventory)])
        else:
            command.extend(str(scene.resolve()) for scene in scenes)
        try:
            # Some stdio hosts intentionally supply no console input handle.
            result = subprocess.run(command, cwd=ROOT, stdin=subprocess.DEVNULL, capture_output=True, text=True,
                                    encoding="utf-8", errors="replace", timeout=120)
        except subprocess.TimeoutExpired as error:
            raise BuildError("Capability checker did not finish before its deadline.") from error
        text = (result.stdout or "") + (result.stderr or "")
        if not report_path.is_file():
            raise BuildError("Capability checker did not produce a report:\n" + text[-12000:])
        report = json.loads(report_path.read_text(encoding="utf-8"))
        if studio_diagnostics:
            if result.returncode not in (0, 1) or not isinstance(report.get("studio"), dict):
                raise BuildError("The Studio capability checker did not return a complete report.")
            return report
        if _capability_inputs(project, scenes) != inputs:
            raise BuildError("Project or runtime inputs changed during capability validation.")
        report["profile"] = profile
        report["inputs"] = inputs
        for path in sorted(_copied_files(project, player_project=True)):
            if path.match("*.lua"):
                report["not_proven"].append({"reason": "unanalysed_lua_file",
                    "location": {"scene": str(path), "line": 0, "command": "lua"}})
        if output is not None:
            Path(output).write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        if result.returncode != 0 or report.get("passed") is not True:
            raise BuildError("ks_check: Scene contracts or required target capabilities are not satisfied:\n"
                             + text[-12000:]
                             + "\n--skip-check skips ordinary scene lint only; required capabilities still apply.")
        details = "\n".join(line for line in text.splitlines() if not line.startswith("Target capabilities:"))
        if details.strip(): print(details.rstrip())
        print("Target capabilities: PASS; %d unproved dynamic span(s) or Lua file(s)" % len(report["not_proven"]))
        return report


def _packaged_capability_report(report, project):
    """Keep diagnostics useful without shipping the author's absolute paths."""
    result = json.loads(json.dumps(report))
    profile = result.get("profile", {})
    result["profile"] = {key: profile[key] for key in
        ("schema", "target", "platform", "scope", "catalog_sha256", "compiled", "binary_sha256") if key in profile}
    if isinstance(profile.get("binary"), str):
        result["profile"]["binary"] = re.split(r"[/\\]", profile["binary"])[-1]
    def visit(value):
        if isinstance(value, dict):
            if isinstance(value.get("scene"), str) and Path(value["scene"]).is_absolute():
                try: value["scene"] = Path(value["scene"]).resolve().relative_to(project.resolve()).as_posix()
                except ValueError: value["scene"] = "project"
            for child in value.values(): visit(child)
        elif isinstance(value, list):
            for child in value: visit(child)
    visit(result)
    return result


# -------------------------------------------------------------- assembling --

BOOT_TEMPLATE = '''-- ==========================================================================
--  GENERATED by scripts/caesura_build.py — do not edit by hand.
--  Game-only boot shim: runs the author's entry.lua when it can locate its
--  own story, and otherwise starts the packaged entry scene directly.
--  Loaded by src/main.cpp:1204 as (scripts/ + config.entry_script).
-- ==========================================================================

local kag_runner = require("kag_runner")
local layers     = require("layers")

local GAME_ROOT  = %(game_root)s
local STORY_PATH = %(story_path)s
local capabilities = require("capability_runtime")
local capability_ok, capability_error, capability_detail = capabilities.configure_project_file(GAME_ROOT .. "/caesura.project.json", true)
if not capability_ok then
    error("Project capability configuration rejected: " .. (capability_detail and capabilities.message(capability_detail) or capability_error), 0)
end

-- Published for [iscript] blocks and project entry scripts that want to know
-- where they were packaged to.
_G.CAESURA_GAME_ROOT  = GAME_ROOT
_G.CAESURA_STORY_PATH = STORY_PATH

local project_entry = %(project_entry)s
if project_entry and loadfile then
    local chunk, load_err = loadfile(project_entry)
    if chunk then
        local ok, err = pcall(chunk)
        if not ok then
            print("[caesura] project entry.lua raised: " .. tostring(err))
        end
    elseif load_err then
        print("[caesura] project entry.lua not loadable: " .. tostring(load_err))
    end
end

-- The author's entry.lua may have failed to find its story (its search paths
-- are repo-relative). Verify the runner really started; otherwise boot the
-- packaged scene ourselves so the package is never a black window.
if not kag_runner.get_ctx() then
    print("[caesura] booting packaged entry scene: " .. STORY_PATH)
    local started, why = kag_runner.start(STORY_PATH)
    if not started then
        print("[caesura] FATAL: cannot start " .. STORY_PATH .. " (" .. tostring(why) .. ")")
    end
end

-- ---------------------------------------------------------------------------
--  Frame hooks. Engine.cpp calls the GLOBALS engine_update(dt) (Engine.cpp:757)
--  and engine_render() (Engine.cpp:1372) every frame, and _KAG_onClick on
--  input. A project entry.lua is NOT required to define them (neither
--  tests/projects/first_vn/entry.lua nor tools/project_templates/*/entry.lua
--  do -- only demo/entry.lua and scripts/*_demo_entry.lua), and without them
--  the story loads but never advances: a black window with audio silence.
--  Install the standard KAG hooks for whatever the project left undefined.
-- ---------------------------------------------------------------------------

local toast = nil
do
    local ok, mod = pcall(require, "toast")
    if ok then toast = mod end
end

if type(_G.engine_update) ~= "function" then
    function _G.engine_update(dt)
        dt = dt or 0.016
        if toast then pcall(function() toast.update(dt) end) end
        kag_runner.update(dt)
    end
end

if type(_G.engine_render) ~= "function" then
    function _G.engine_render()
        layers.render()
        kag_runner.render()
    end
end

if type(_G._KAG_onClick) ~= "function" then
    function _G._KAG_onClick()
        kag_runner.on_click()
    end
end
'''


def _lua_str(s: str) -> str:
    return '"%s"' % s.replace("\\", "/").replace('"', '\\"')


def patch_runtime_config(config_lua: Path, entry_rel: str, dev_mode: bool) -> None:
    """Re-point config.entry_script (and dev_mode) in the PACKAGED scripts/config.lua.

    Byte-level line replacement on purpose: the file mixes UTF-8 with mojibake
    box-drawing comments (scripts/config.lua:1), so a decode/encode round trip
    would corrupt it. Only the two ASCII assignment lines are touched.
    """
    data = config_lua.read_bytes()
    new_entry = ('config.entry_script = "%s"  -- caesura build (game-only)' % entry_rel).encode("utf-8")
    data, n = re.subn(rb"(?m)^config\.entry_script\s*=.*$", new_entry.replace(b"\\", b"\\\\"), data, count=1)
    if n != 1:
        raise BuildError(
            "Cannot re-point config.entry_script in %s (expected exactly one "
            "assignment, found %d). The engine runtime layout changed; update "
            "scripts/caesura_build.py." % (_rel(config_lua), n)
        )
    flag = b"true" if dev_mode else b"false"
    data, n2 = re.subn(rb"(?m)^config\.dev_mode\s*=[^\r\n]*",
                       b"config.dev_mode = " + flag +
                       b"  -- caesura build (" + (b"dev" if dev_mode else b"release") + b")",
                       data, count=1)
    if n2 != 1:
        raise BuildError("Cannot set config.dev_mode in %s (found %d assignments)."
                         % (_rel(config_lua), n2))
    config_lua.write_bytes(data)


def scan_asset_dependencies(scenes, *, capabilities=None, project=None):
    """Use the actual Lua tokenizer/command contracts; never scan source text as attributes."""
    files = [{"path": str(scene.resolve()),
              "name": scene.relative_to(project).as_posix() if project else scene.name}
             for scene in scenes]
    with tempfile.TemporaryDirectory(prefix="caesura-media-dependencies-") as temporary:
        request, output = Path(temporary) / "request.json", Path(temporary) / "report.json"
        request.write_text(json.dumps({"files": files, "capabilities": capabilities}, ensure_ascii=False), encoding="utf-8")
        script = """package.path=%s..';'..package.path
local json=require('capability_json')
local dependencies=require('kag.asset_dependencies')
local input=assert(io.open(%s,'rb'))
local request=assert(json.decode(input:read('*a')))
assert(input:close())
local checked=request.capabilities
if checked==json.null then checked=nil end
local report=dependencies.apply_capabilities(dependencies.scan_files(request.files),checked)
local encoded=assert(json.encode(report))
local output=assert(io.open(%s,'wb'))
assert(output:write(encoded))
assert(output:close())
""" % (_lua_str((ROOT / "scripts/?.lua").as_posix() + ";" + (ROOT / "scripts/?/init.lua").as_posix()),
       _lua_str(str(request)), _lua_str(str(output)))
        try:
            result = subprocess.run([find_lua(), "-e", script], cwd=ROOT, capture_output=True,
                                    text=True, encoding="utf-8", errors="replace", timeout=120)
        except subprocess.TimeoutExpired as error:
            raise BuildError("Media dependency collection exceeded its deadline.") from error
        if result.returncode != 0 or not output.is_file():
            raise BuildError("Media dependency collection failed:\n" + (result.stdout + result.stderr)[-12000:])
        report = json.loads(output.read_text(encoding="utf-8"))
        if report.get("schema") != 1 or not all(isinstance(report.get(field), list)
                for field in ("static", "dynamic", "skipped", "invalid")):
            raise BuildError("Media dependency collector returned an invalid report.")
        return report


def scan_asset_refs(scenes):
    return scan_asset_dependencies(scenes)["static"]


def scan_dynamic_asset_refs(scenes):
    return list(dict.fromkeys(item["path"] for item in scan_asset_dependencies(scenes)["dynamic"]))


def resolve_referenced_assets(refs, project: Path, out: Path):
    """Copy every referenced asset that is not in the package yet from the repo
    shared pool. Returns (copied, missing).

    Without this, a project that references the shared pool (every stock
    template does: tools/project_templates/basic/story.Ksn:57 uses
    assets/bg/hana.png, which does NOT exist under the template's own assets/)
    would ship with holes and render placeholders instead of art.
    """
    copied, missing = [], []
    for ref in refs:
        if not player_file_allowed(ref):
            raise BuildError("[MEDIA_NAME_REQUIRED] Referenced media has a reserved file or folder name. "
                             "Rename the public asset and update its script reference before exporting.")
        dst = out / ref
        if dst.is_file():
            _check_player_file(dst, ref)
            continue
        if dst.exists():
            raise BuildError("Media dependency is not a regular file: %s" % ref)
        for src in (project / ref, ROOT / ref):
            if src.is_file():
                _no_output_links(src)
                _check_player_file(src, ref)
                dst.parent.mkdir(parents=True, exist_ok=True)
                _copy_staged_file(src, dst)
                copied.append(ref)
                break
        else:
            missing.append(ref)
    return copied, missing


# Kept for CLI consumers auditing final trees. The policy below is stricter.
DEV_SCRIPT_SUFFIXES = {".py", ".sh", ".bat", ".mjs", ".vdf", ".bak", ".pyc", ".pyo"}


# This allowlist applies to the engine's scripts/, never user files in
# projects/. The player also supports explicit preview-stdio playback.
def _player_module(path: Path) -> bool:
    return path.as_posix() in player_payload_policy()["runtimeScripts"]


def prune_dev_scripts(scripts_dir: Path) -> int:
    removed = 0
    for p in sorted(scripts_dir.rglob("*")):
        if p.is_dir():
            continue
        if not _player_module(p.relative_to(scripts_dir)):
            p.unlink()
            removed += 1
    for d in sorted(scripts_dir.rglob("*"), reverse=True):
        if d.is_dir() and not any(d.iterdir()):
            d.rmdir()
    return removed


# Build-time scene precompile. Run INSIDE the package with the vendored Lua so
# cache/ksc/<scene>.ksc exists before the player's first launch.
#
# Why this is load-bearing, not an optimization: the engine caps Lua at
# 20,000,000 instructions per budget window (src/script/vm/LuaManager.cpp:63),
# reset once before the entry script (src/main.cpp:1207) and once per frame
# (src/entry/Engine.cpp:1023). A cold tokenize+compile of a large scene runs
# inside that single startup window, so a big story dies at boot with
# "Sandbox: instruction budget exceeded". Empirically reproduced with
# demo/example_game/story.Ksn (454 lines) -- the package booted only after the
# .ksc cache existed. flow.load_scene keys freshness on a content hash
# (scripts/flow.lua:47), so a precompiled cache stays valid until the scene is
# edited, and a stale one merely costs a recompile.
PRECOMPILE_LUA = '''-- generated by scripts/caesura_build.py (build-time scene precompile)
package.path = "scripts/?.lua;scripts/?/init.lua;scripts/kag/?.lua;" .. package.path
local report = assert(io.open("caesura-precompile.results", "w"))
local loaded, flow = pcall(require, "flow")
local compiled, compiler = pcall(require, "kag.compiler")
local function verify(scene)
    if not loaded or not compiled then return "SKIP", "package runtime unavailable" end
    local s, err = flow.load_scene(scene)
    if not s then return "FAIL", "scene load failed: " .. tostring(err) end
    if type(s.tokens) ~= "table" or type(s.tokens._compiled) ~= "table" then
        return "FAIL", "scene did not produce compiled tokens"
    end
    local compatible, reason = compiler.isCompatible(s.tokens)
    if not compatible then return "INCOMPATIBLE", "compiled tokens: " .. tostring(reason) end

    -- Successful source execution can hide a failed optional cache write.
    -- Read the actual file and deserialize with THIS packaged runtime; do not
    -- accept a successful load_scene or an in-memory compiler cache as proof.
    local path = s.path or scene
    local cache = "cache/ksc/" .. compiler.scene_cache_name(path)
    local file = io.open(cache, "rb")
    if not file then return "FAIL", "cache file unavailable" end
    local read, text = pcall(file.read, file, "*a")
    pcall(file.close, file)
    if not read or type(text) ~= "string" or text == "" then
        return "FAIL", "cache file empty or unreadable"
    end
    local chunk = load(text, "=package-cache", "t", {})
    if not chunk then return "FAIL", "cache file incomplete or malformed" end
    local decoded, data = pcall(chunk)
    if not decoded or type(data) ~= "table" then return "FAIL", "cache file malformed" end
    local tokens, why = compiler.deserialize(data)
    if not tokens then
        if why == "compiled-stream-shape" then return "FAIL", why end
        return "INCOMPATIBLE", "disk cache: " .. tostring(why)
    end
    compatible, reason = compiler.isCompatible(tokens)
    if not compatible then return "INCOMPATIBLE", "disk cache: " .. tostring(reason) end
    local hash = compiler.hashFile(path)
    if not hash then return "FAIL", "source hash unavailable" end
    if tokens._compiled._srcHash ~= hash then return "INCOMPATIBLE", "source-hash-mismatch" end
    return "OK", ""
end
local failed = 0
for index, scene in ipairs({%(scenes)s}) do
    local checked, status, reason = pcall(verify, scene)
    if not checked then status, reason = "FAIL", tostring(status) end
    reason = tostring(reason):gsub("[\\r\\n\\t]", " ")
    assert(report:write(tostring(index), "\\t", status, "\\t", reason, "\\n"))
    assert(report:flush())
    if status ~= "OK" then failed = failed + 1 end
end
assert(report:close())
os.exit(failed == 0 and 0 or 1)
'''


_PATH_SHAPED = re.compile(r"(?:[A-Za-z]:[\\/]|\\\\|/)[^\s'\"]{2,}")


def neutralize_paths(text):
    """Strip anything path-shaped out of a message bound for BUILD-INFO.

    BUILD-INFO ships to players, so no field may name the build machine's
    directory layout (N3). Subprocess and timeout errors embed the command
    line they failed on, so scrub rather than trust the message text.
    """
    return _PATH_SHAPED.sub("<path>", text) if text else text


def precompile_scenes(out: Path, scene_rels):
    """Verify caches with the packaged runtime; explicit incompatibility is fatal."""
    try:
        lua = find_lua()
    except BuildError as e:
        if "CAESURA_LUA" in os.environ:
            raise
        return [], [], "skipped (%s)" % str(e).splitlines()[0]
    lua_abs = str(Path(lua).resolve()) if Path(lua).exists() else lua
    script = out / "caesura-precompile.lua"
    report = out / "caesura-precompile.results"
    report.unlink(missing_ok=True)
    script.write_text(
        PRECOMPILE_LUA % {"scenes": ", ".join(_lua_str(s) for s in scene_rels)},
        encoding="utf-8", newline="\n")
    result_text = ""
    try:
        res = subprocess.run([lua_abs, "caesura-precompile.lua"], cwd=str(out),
                             capture_output=True, text=True, encoding="utf-8",
                             errors="replace", timeout=600)
        if report.is_file():
            result_text = report.read_text(encoding="utf-8")
    except (OSError, subprocess.SubprocessError) as exc:
        if "CAESURA_LUA" in os.environ:
            raise BuildError("CAESURA_LUA precompile execution failed: %s" % exc) from exc
        return [], [], "skipped (%s)" % exc
    finally:
        script.unlink(missing_ok=True)
        report.unlink(missing_ok=True)
    # (t24) the old compiler.lua Windows 'mkdir -p' defect was fixed in
    # b38ac5de (if not exist branch); the cleanup below was removed and the
    # absence of a stray '-p' directory is now locked by
    # test_no_stray_dash_p_directory_in_package instead.

    # A dedicated report carries one result per requested index. Runtime logs
    # are not evidence, and missing/duplicate results never mean success.
    records, invalid_report = {}, False
    incompatible = []
    for line in result_text.splitlines():
        fields = line.split("\t", 2)
        if len(fields) != 3 or not fields[0].isdigit():
            invalid_report = True
            continue
        index, status, reason = int(fields[0]), fields[1], fields[2]
        if status == "INCOMPATIBLE":
            scene = scene_rels[index - 1] if 1 <= index <= len(scene_rels) else "unknown scene"
            incompatible.append("%s %s" % (scene, reason))
        if not 1 <= index <= len(scene_rels) or index in records \
                or status not in {"OK", "FAIL", "SKIP", "INCOMPATIBLE"}:
            invalid_report = True
            continue
        records[index] = (status, reason)
    if incompatible:
        raise BuildError("Precompile found incompatible cache/runtime -- refusing to package:\n  "
                         + "\n  ".join(incompatible))
    ok_list, fail_list = [], []
    for index, scene in enumerate(scene_rels, 1):
        status, reason = records.get(index, ("FAIL", "scene cache was not verified"))
        if status == "OK" and not invalid_report:
            ok_list.append(scene)
        else:
            fail_list.append("%s %s" % (scene, neutralize_paths(
                "invalid precompile report" if invalid_report else reason)))
    note = "" if res.returncode == 0 else "lua exited %d" % res.returncode
    if records and len(records) == len(scene_rels) \
            and all(status == "SKIP" for status, _ in records.values()):
        note = "skipped (package runtime unavailable)"
    return ok_list, fail_list, note


def _copy_engine_license(assets: Path) -> None:
    """Ship the SDK notice in the portable payload shared by desktop, Android and iOS."""
    relative = "assets/licenses/Caesura.txt"
    folder = assets / "licenses"
    for item in assets.iterdir():
        if item.name.casefold() == "licenses" and (item.name != "licenses" or not item.is_dir()):
            raise BuildError(f"Reserved engine location {relative} conflicts with a project asset.")
    _no_output_links(folder)
    folder.mkdir(exist_ok=True)
    if any(item.name.casefold() == "caesura.txt" for item in folder.iterdir()):
        raise BuildError(f"Reserved engine location {relative} conflicts with a project asset.")
    notice = ROOT / "LICENSE"
    _no_output_links(notice)
    if not notice.is_file() or not notice.stat().st_size:
        raise BuildError("Missing engine LICENSE. Restore it from the same SDK.")
    with notice.open("rb") as source, (folder / "Caesura.txt").open("xb") as output:
        shutil.copyfileobj(source, output)


def assemble(project: Path, entry_scene: Path, engine: Path, out: Path,
             shared_assets: bool, dev_mode: bool, quiet=False, capabilities=None, studio_preview=False) -> dict:
    def say(msg):
        if not quiet:
            print(msg)

    game_name = project.name
    from studio_game_identity import read_identity, GameIdentityError
    try:
        identity = read_identity(project)
    except GameIdentityError as error:
        raise BuildError("Invalid project identity: " + error.code) from error
    _prepare_out(out)
    out.mkdir(parents=True)

    # 1. engine binary + every runtime lib beside it (no manual DLL copying
    #    is ever asked of the player — that is the whole point of game-only).
    _copy_staged_file(engine, out / engine.name)
    if capabilities is not None and _file_sha256(out / engine.name) != capabilities["profile"]["binary_sha256"]:
        raise BuildError("Packaged engine differs from the capability-checked binary.")
    libs = runtime_libs(engine)
    for lib in libs:
        _copy_staged_file(lib, out / lib.name)
    say("[build] engine: %s (+%d runtime lib%s)"
        % (engine.name, len(libs), "" if len(libs) == 1 else "s"))

    profile = capabilities["profile"] if capabilities is not None else {}
    if profile.get("compiled", {}).get("live2d"):
        shaders = shader_paths(profile.get("platform", ""))
        missing_shaders = [shader.as_posix() for shader in shaders if not (engine.parent / shader).is_file()]
        if missing_shaders:
            raise BuildError("Selected Cubism engine is missing shader files: " + ", ".join(missing_shaders))
        for shader in shaders:
            destination = out / shader
            destination.parent.mkdir(exist_ok=True)
            _copy_staged_file(engine.parent / shader, destination)
        if shaders:
            say("[build] Live2D: copied %d shader files from the selected engine" % len(shaders))

    # 2. engine Lua runtime
    _copy_tree(ROOT / "scripts", out / "scripts")
    if capabilities is not None and _runtime_capability_files(out / "scripts") != capabilities["inputs"]["runtime_lua"]:
        raise BuildError("Copied runtime differs from the capability-checked inputs.")
    for junk in ("game_logic.lua",):
        p = out / "scripts" / junk
        if p.exists():
            p.unlink()
    pruned = prune_dev_scripts(out / "scripts")
    say("[build] runtime: scripts/ (%d dev-only file%s pruned)"
        % (pruned, "" if pruned == 1 else "s"))

    # 3. assets — engine-required, then the game's own, then (opt-in) the pool
    (out / "assets").mkdir(exist_ok=True)
    for sub in ENGINE_REQUIRED_ASSETS:
        src = ROOT / "assets" / sub
        if src.is_dir():
            _copy_tree(src, out / "assets" / sub, asset_root=True)
    if shared_assets:
        _copy_tree(ROOT / "assets", out / "assets", asset_root=True)
        say("[build] assets: engine-required + repo shared pool (--with-shared-assets)")
    else:
        say("[build] assets: engine-required (%s) + game assets"
            % ", ".join(ENGINE_REQUIRED_ASSETS))
    proj_assets = project / "assets"
    if proj_assets.is_dir():
        _copy_tree(proj_assets, out / "assets", asset_root=True)

    # 4. the game itself, under the sandbox-allowlisted projects/ root
    game_root = "projects/%s" % game_name
    _copy_tree(project, out / "projects" / game_name, player_project=True)
    if capabilities is not None and _project_capability_files(out / "projects" / game_name) != capabilities["inputs"]["project_files"]:
        raise BuildError("Copied project differs from the capability-checked inputs.")
    story_rel = "%s/%s" % (game_root, entry_scene.relative_to(project).as_posix())
    say("[build] game: %s (entry scene %s)" % (game_root, story_rel))

    # 4b. assets the scenes actually reference but the project does not own
    #     (stock templates reference the repo shared pool by design).
    scenes = collect_scenes(project)
    dependencies = scan_asset_dependencies(scenes, capabilities=capabilities, project=project)
    if dependencies["invalid"]:
        raise BuildError("Invalid static media paths: " + ", ".join(item["path"] for item in dependencies["invalid"]))
    refs = dependencies["static"]
    copied, missing = resolve_referenced_assets(refs, project, out)
    dynamic = list(dict.fromkeys(item["path"] for item in dependencies["dynamic"]))
    say("[build] referenced assets: %d static (%d pulled from repo pool, %d missing)%s"
        % (len(refs), len(copied), len(missing),
           ", %d runtime-computed" % len(dynamic) if dynamic else ""))
    if missing:
        raise BuildError("Missing required static media: " + ", ".join(missing))
    if dynamic and not shared_assets:
        # A macro/expression path cannot be resolved statically: whatever the
        # author passes at runtime must already be in the package.
        say("[build]   NOTE runtime-computed asset path(s) -- verify their targets ship: %s"
            % ", ".join(dynamic[:5]))

    # All project and referenced assets must be in place before reserving
    # this name. Never replace an author's document or let one mask the notice.
    _copy_engine_license(out / "assets")

    # 5. generated boot shim + re-pointed runtime config
    project_entry = "%s/entry.lua" % game_root
    has_entry = (out / "projects" / game_name / "entry.lua").is_file()
    boot_rel = "%s/caesura-boot.lua" % game_root
    (out / boot_rel).write_text(BOOT_TEMPLATE % {
        "game_root": _lua_str(game_root),
        "story_path": _lua_str(story_rel),
        "project_entry": _lua_str(project_entry) if has_entry else "nil",
    }, encoding="utf-8", newline="\n")
    patch_runtime_config(out / "scripts" / "config.lua", "../" + boot_rel, dev_mode)
    say("[build] boot: scripts/config.lua -> ../%s (dev_mode=%s)"
        % (boot_rel, "true" if dev_mode else "false"))

    # 6. writable runtime dirs (the engine writes saves/settings/logs and the
    #    KAG compiler caches bytecode under cache/ksc)
    for d in ("cache/ksc", "saves", "settings", "logs"):
        (out / d).mkdir(parents=True, exist_ok=True)

    # 6b. precompile every scene into cache/ksc (see PRECOMPILE_LUA: a cold
    #     compile of a large scene blows the startup Lua instruction budget).
    scene_rels = ["%s/%s" % (game_root, p.relative_to(project).as_posix()) for p in scenes]
    pre_ok, pre_fail, pre_note = precompile_scenes(out, scene_rels)
    if pre_fail or pre_note:
        if pre_note.startswith("skipped"):
            # N5: honest SKIP -- no lua interpreter (or subprocess error). The
            # player pays a cold compile at first boot instead; say so, and
            # record it in BUILD-INFO rather than a single silent WARN line.
            say("[build] precompile: SKIPPED (%s) -- %d/%d scene(s) not pre-cached; "
                "the player pays a cold compile at boot"
                % (pre_note, len(pre_ok), len(scene_rels)))
        else:
            say("[build] precompile: %d/%d scene(s) cached%s"
                % (len(pre_ok), len(scene_rels), (" -- " + pre_note) if pre_note else ""))
        for f in pre_fail[:5]:
            say("[build]   WARN scene did not precompile: %s" % f)
        pre_status = "skipped" if pre_note.startswith("skipped") else "partial"
        pre_reason = neutralize_paths(
            pre_note or ("%d scene(s) failed" % len(pre_fail)))
    else:
        say("[build] precompile: %d/%d scene(s) cached into cache/ksc"
            % (len(pre_ok), len(scene_rels)))
        pre_status, pre_reason = "ok", ""

    # 7. provenance + player note
    # Only claim a checkout build when the binary actually came from this
    # tree: --engine may point at a CI artifact or another machine's build,
    # and a fixed label would state a falsehood about the package's origin.
    try:
        engine.resolve().relative_to(ROOT)
        engine_origin = "local checkout build"
    except ValueError:
        engine_origin = "prebuilt engine binary"
    info = {
        "kind": "caesura-game-only",
        "schema": 1,
        "game": game_name,
        "entry_scene": story_rel,
        "boot_script": boot_rel,
        "engine_binary": engine.name,
        # N3: provenance must stay neutral -- engine_source used to carry the
        # build machine's absolute checkout path into the player package.
        # No BUILD-INFO field may contain an absolute path (either slash form).
        "engine_origin": engine_origin,
        "engine_modified_utc": datetime.datetime.fromtimestamp(
            engine.stat().st_mtime, datetime.timezone.utc).isoformat(),
        "runtime_libs": [l.name for l in libs],
        "scenes": sorted(p.relative_to(project).as_posix() for p in scenes),
        "dev_mode": dev_mode,
        "shared_assets": shared_assets,
        "precompiled_scenes": pre_ok,
        "precompile_failures": pre_fail,
        "precompile": {"status": pre_status, "reason": pre_reason,
                       "scene_count": len(pre_ok)},
        "asset_refs": len(refs),
        "assets_pulled_from_repo": copied,
        "assets_missing": missing,
        "assets_runtime_computed": dynamic,
        "asset_dependency_unproven": [{"path": item["path"], "reason": item["reason"]}
                                      for item in dependencies["dynamic"]],
        "assets_skipped_capabilities": list(dict.fromkeys(item["path"] for item in dependencies["skipped"])),
        "host": {"os": platform.system(), "machine": platform.machine(),
                 "python": platform.python_version()},
    }
    if capabilities is not None:
        info["capabilities"] = _packaged_capability_report(capabilities, project)
    _output_tree(out / "assets", assets=True, require_approved=True)
    _output_tree(out / "projects" / game_name, player=True, require_approved=True)
    storage = "Saves are written to saves/, settings to settings/, logs to logs/."
    if identity and not studio_preview:
        info["identity"] = identity
        (out / "caesura.game.json").write_text(
            json.dumps({"schema": 1, **identity}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
        game_name = identity["name"] + " " + identity["version"]
        storage = ("Saves and settings are separate for each game ID, in the system preferences folder\n"
                   "Caesura/Games/" + identity["gameId"] + "/\n"
                   "Drop an old save_N.json, save_quick.json or save_auto.json on the player window.\n"
                   "Confirm to back it up and import it. Occupied slots are never overwritten.\n"
                   "Old Lua settings are not executed or migrated.\n\n"
                   "请把旧存档文件拖入游戏窗口，核对作品与槽位后确认备份并导入。\n"
                   "已有存档不会被覆盖，旧版 Lua 设置不会被执行或迁移。")
    (out / "BUILD-INFO.json").write_text(
        json.dumps(info, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    (out / "HOW-TO-PLAY.txt").write_text(
        "%s -- Caesura (AmeKAG)\n\n"
        "Open %s to play. Keep all files in this folder together.\n\n"
        "%s\nBuild provenance in BUILD-INFO.json\n" % (game_name, engine.name, storage),
        encoding="utf-8", newline="\n")
    return info


# ------------------------------------------------------------------ public --

def cmd_build(args) -> int:
    try:
        project = resolve_project(args.project)
        scenes = collect_scenes(project)
        entry_scene = pick_entry_scene(project, scenes, getattr(args, "entry", None))
        engine = find_engine(getattr(args, "engine", None), getattr(args, "config", None))
        out = Path(args.out) if args.out else (ROOT / "dist" / ("%s-game" % project.name))
        out = _canonical_output_path(out)
        capabilities = run_capability_check(project, scenes, "native", engine=engine,
                                             skip_syntax=args.skip_check)
        if not args.skip_check:
            print("[build] ks_check: %d scene(s) pass contracts" % len(scenes))
        else:
            print("[build] ks_check: SKIPPED (--skip-check)")
        info = _assemble_clean(project, entry_scene, engine, out,
                               shared_assets=args.with_shared_assets,
                               dev_mode=args.dev, capabilities=capabilities,
                               studio_preview=getattr(args, "studio_preview", False))
    except (BuildError, OSError) as e:
        # OSError: assembly I/O failure (disk full, source vanished, ...).
        # _assemble_clean already removed the partial output (t19/A2); report
        # the error plainly instead of a traceback.
        print("caesura build: %s" % e, file=sys.stderr)
        return 1
    if getattr(args, "_defer_complete", False):
        return 0
    print("")
    print("=" * 66)
    print("  GAME-ONLY BUILD COMPLETE -> %s" % out)
    print("    play:   %s" % (out / info["engine_binary"]))
    print("    scenes: %d   entry: %s" % (len(info["scenes"]), info["entry_scene"]))
    print("    package it:  python scripts/caesura.py package %s" % args.project)
    print("=" * 66)
    return 0


def _zip_dir(src: Path, zip_path: Path) -> int:
    """Write a fresh private candidate and verify every archived byte."""
    zip_path.parent.mkdir(parents=True, exist_ok=True)
    top = zip_path.name
    for suf in (".zip",):
        if top.endswith(suf):
            top = top[: -len(suf)]
    with zipfile.ZipFile(zip_path, "x", zipfile.ZIP_DEFLATED) as zf:
        for root, dirs, files in os.walk(src):
            dirs[:] = [d for d in dirs if d not in PRUNE_DIR_NAMES]
            for f in files:
                full = Path(root) / f
                zf.write(full, str(Path(top) / full.relative_to(src)))
    with zipfile.ZipFile(zip_path) as zf:
        if zf.testzip() is not None:
            raise BuildError("Archive verification failed: %s" % zip_path)
        for name, digest in _output_tree(src)["files"].items():
            if hashlib.sha256(zf.read(top + "/" + name)).hexdigest() != digest:
                raise BuildError("Archived content differs from completed package: %s" % name)
    return zip_path.stat().st_size


def _package_complete(produced) -> None:
    print("")
    print("=" * 66)
    print("  PACKAGE COMPLETE (%d artifact%s)" % (len(produced), "" if len(produced) == 1 else "s"))
    for path, size in produced:
        print("    %s  (%.2f MB)" % (path, size / (1024 * 1024)))
    print("=" * 66)


def _package_both(args, project: Path, out_dir: Path, output_root: Path | None) -> int:
    """Prepare both validated packages privately, then commit all six names."""
    tag = "win64" if os.name == "nt" else platform.system().lower()
    specifications = [(project.name + "-game", project.name + "-" + tag + ".zip", "caesura-native-output"),
                      (project.name + "-web", project.name + "-web.zip", "caesura-web-output")]
    previous, produced = {}, []
    try:
        def copied_inputs():
            # Both views use the player policy, including the Web-only
            # compatibility handling for ordinary .bak asset files.
            return {"project": _output_tree(project, player=True, web=True),
                    "runtime": _runtime_capability_files(ROOT / "scripts"),
                    "project_assets": _player_assets(project / "assets", web=True),
                    "shared_assets": _player_assets(ROOT / "assets", web=True)}
        checked_inputs = copied_inputs()
        def require_same_inputs():
            if copied_inputs() != checked_inputs:
                raise BuildError("Project, runtime, or asset inputs changed during combined packaging.")
        # Acquire no final name until every requested destination is eligible.
        for directory_name, archive_name, kind in specifications:
            directory, archive = out_dir / directory_name, out_dir / archive_name
            previous[directory] = _prepare_out(directory, kind=kind)
            previous[archive], previous[_zip_receipt(archive)] = _prepare_zip(archive)
        stage_parent = out_dir.parent
        allowed = output_root or ROOT.resolve()
        if not stage_parent.is_relative_to(allowed):
            # An explicit root bounds scratch as well as delivered files.
            stage_parent = output_root or ROOT
        stage_parent.mkdir(parents=True, exist_ok=True)
        if out_dir.exists() and out_dir.stat().st_dev != stage_parent.stat().st_dev:
            stage_parent = out_dir  # An actual mounted destination volume.
        with tempfile.TemporaryDirectory(prefix=".caesura-both-", dir=stage_parent) as temporary:
            prepared = Path(temporary)
            for target in ("windows", "web"):
                child_args = type("A", (), {**vars(args), "project": str(project),
                                             "target": target, "out": str(prepared),
                                             "output_root": str(output_root) if output_root else None,
                                             "_defer_complete": True})()
                result = cmd_package(child_args)
                if result != 0:
                    return result
                require_same_inputs()
            promotions = []
            for directory_name, archive_name, kind in specifications:
                directory, archive = out_dir / directory_name, out_dir / archive_name
                _prepare_out(prepared / directory_name, kind=kind)
                _prepare_zip(prepared / archive_name)
                for destination in (archive, _zip_receipt(archive), directory):
                    promotions.append((prepared / destination.name, destination, previous[destination]))
                produced.append((archive, (prepared / archive_name).stat().st_size))
            require_same_inputs()
            _publish_outputs(promotions)
    except (BuildError, OSError, zipfile.BadZipFile) as error:
        print("caesura package: %s" % error, file=sys.stderr)
        return 1
    _package_complete(produced)
    return 0


def cmd_package(args) -> int:
    targets = ["windows", "web"] if args.target == "both" else [args.target]
    if args.target == "native":
        targets = ["windows"]
    if args.target == "auto":
        targets = ["windows"] if os.name == "nt" else ["web"]
    produced = []
    offline = getattr(args, "offline", False)
    output_root = None
    try:
        selected = getattr(args, "output_root", None)
        if selected:
            root_arg = Path(selected)
            if not root_arg.is_absolute() or not root_arg.is_dir():
                raise BuildError("--output-root must be an existing absolute folder.")
            output_root = root_arg.resolve(strict=True)
            _no_output_links(output_root)
        if offline:
            find_lua(offline=True)
            if "web" in targets:
                find_node(offline=True)
        project = resolve_project(args.project)
        project_entry = pick_entry_scene(project, collect_scenes(project), getattr(args, "entry", None))
        # --out is a container for named game/ZIP leaves. Resolve this parent
        # once so an alias retarget cannot redirect later preparation/promotion.
        out_dir = (Path(args.out) if args.out else (output_root or ROOT / "dist")).resolve()
        if output_root and not out_dir.is_relative_to(output_root):
            raise BuildError("The export must stay in the selected output root: %s" % output_root)
    except (BuildError, OSError) as e:
        print("caesura package: %s" % e, file=sys.stderr)
        return 1
    if len(targets) > 1 and "web" in targets:
        # Match the Web tool's existing destination boundary before publishing
        # any Native artifact in a combined request.
        web_out = out_dir / ("%s-web" % project.name)
        try:
            _no_output_links(web_out)
            allowed = output_root or ROOT.resolve()
            if not web_out.is_relative_to(allowed) or web_out == allowed:
                raise BuildError("Web output must stay inside its allowed root: %s" % web_out)
        except (BuildError, OSError) as error:
            print("caesura package: %s" % error, file=sys.stderr)
            return 1
        return _package_both(args, project, out_dir, output_root)

    for target in targets:
        if target == "windows":
            # Stage outside the delivery parent, on its volume. Even a killed
            # copy/ZIP process leaves the previous public directory untouched.
            destination = out_dir / ("%s-game" % project.name)
            tag = "win64" if os.name == "nt" else platform.system().lower()
            zip_path = out_dir / ("%s-%s.zip" % (project.name, tag))
            try:
                previous = _prepare_out(destination)
                previous_zip, previous_receipt = _prepare_zip(zip_path)
                stage_parent = out_dir if output_root and out_dir == output_root else out_dir.parent
                stage_parent.mkdir(parents=True, exist_ok=True)
                with tempfile.TemporaryDirectory(prefix="." + out_dir.name + ".package-", dir=stage_parent) as temporary:
                    stage = Path(temporary) / destination.name
                    build_args = type("A", (), {
                        "project": str(project), "out": str(stage),
                        "engine": getattr(args, "engine", None),
                        "config": getattr(args, "config", None),
                        "entry": getattr(args, "entry", None),
                        "skip_check": args.skip_check,
                        "with_shared_assets": args.with_shared_assets,
                        "dev": args.dev, "_defer_complete": True,
                    })()
                    rc = cmd_build(build_args)
                    if rc != 0:
                        return rc
                    archive = Path(temporary) / zip_path.name
                    size = _zip_dir(stage, archive)
                    receipt = _zip_receipt(archive)
                    receipt.write_text(json.dumps({"kind": "caesura-archive", "schema": 1,
                                                  "file": zip_path.name, "sha256": _file_sha256(archive)}) + "\n", encoding="utf-8")
                    _prepare_out(stage)
                    _publish_outputs([(archive, zip_path, previous_zip),
                                      (receipt, _zip_receipt(zip_path), previous_receipt),
                                      (stage, destination, previous)])
            except (BuildError, OSError, zipfile.BadZipFile) as error:
                print("caesura package: %s" % error, file=sys.stderr)
                return 1
            produced.append((zip_path, size))
            print("[package] %s game-only ZIP: %s (%d bytes)" % (tag, zip_path, size))
        elif target == "web":
            # Carry the same selected project inputs into the Web pipeline.
            web_out = out_dir / ("%s-web" % project.name)
            zip_path = out_dir / ("%s-web.zip" % project.name)
            try:
                node = find_node(offline=offline)
            except BuildError as error:
                print("caesura package: %s" % error, file=sys.stderr)
                return 1
            cmd = [node, "scripts/package_game.mjs", _rel(project),
                   "--out", _rel(web_out), "--zip", _rel(zip_path),
                   "--entry", project_entry.relative_to(project).as_posix(),
                   "--defer-complete"]
            if output_root:
                cmd.extend(["--output-root", str(output_root)])
            if offline:
                cmd.extend(["--offline", "--python", str(Path(sys.executable).resolve())])
            if (project / "assets").is_dir():
                cmd.extend(["--assets", str(project / "assets")])
            if args.skip_check: cmd.append("--skip-check")
            # flush: the child writes straight to the inherited handles, so an
            # unflushed announcement would print AFTER its own output.
            print("[package] web: %s" % " ".join(cmd), flush=True)
            res = subprocess.run(cmd, cwd=str(ROOT))
            if res.returncode != 0:
                print("caesura package: web packaging failed (scripts/package_game.mjs "
                      "exited %d -- see its output above)." % res.returncode, file=sys.stderr)
                return res.returncode
            if zip_path.exists():
                produced.append((zip_path, zip_path.stat().st_size))
        else:
            print("caesura package: unknown target '%s' (windows|web|both|auto)" % target,
                  file=sys.stderr)
            return 1

    if not getattr(args, "_defer_complete", False):
        _package_complete(produced)
    return 0
