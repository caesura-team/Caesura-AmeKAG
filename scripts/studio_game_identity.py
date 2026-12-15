#!/usr/bin/env python3
"""Versioned game data belongs to a UUID. Folder identity only guards a reviewed edit."""

import argparse
from contextlib import ExitStack
import errno
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import stat
import sys
from uuid import uuid4


_MANIFEST = "caesura.project.json"
_MAX_BYTES = 2 * 1024 * 1024
_ID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
_VERSION = re.compile(r"[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}")
_DIGEST = re.compile(r"[0-9a-f]{64}")


class GameIdentityError(ValueError):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def validate_game_id(value):
    if not isinstance(value, str) or not _ID.fullmatch(value):
        raise GameIdentityError("INVALID_GAME_ID")
    return value


def validate_identity(manifest, *, required=False):
    if not isinstance(manifest, dict):
        raise GameIdentityError("INVALID_MANIFEST")
    if "gameId" not in manifest:
        if required:
            raise GameIdentityError("MISSING_GAME_ID")
        return None
    game_id = validate_game_id(manifest["gameId"])
    name, version = manifest.get("name"), manifest.get("version")
    if (not isinstance(name, str) or not 1 <= len(name) <= 128 or name.strip() != name or name.strip("\ufeff") != name
            or re.search(r"[\x00-\x1f\x7f-\x9f\ud800-\udfff]", name)):
        raise GameIdentityError("INVALID_NAME")
    if not isinstance(version, str) or not _VERSION.fullmatch(version):
        raise GameIdentityError("INVALID_VERSION")
    return {"gameId": game_id, "name": name, "version": version}


def new_identity(name, version="1.0"):
    return validate_identity({"gameId": str(uuid4()), "name": name, "version": version})


def _object(data, error="INVALID_MANIFEST"):
    def unique(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ValueError
        return result

    try:
        value = json.loads(data.decode("utf-8-sig"), object_pairs_hook=unique)
        if not isinstance(value, dict):
            raise ValueError
        # Reject escaped surrogate code points and non-finite numbers before
        # presenting an edit that could not be written as interoperable JSON.
        json.dumps(value, ensure_ascii=False, allow_nan=False).encode("utf-8")
        return value
    except (ValueError, RecursionError) as exc:
        raise GameIdentityError(error) from exc


def _linked(info):
    return stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400


def _project_id(root):
    try:
        for part in [*reversed(root.parents), root]:
            info = part.lstat()
            if _linked(info) or not stat.S_ISDIR(info.st_mode):
                raise GameIdentityError("UNSAFE_PATH")
    except OSError as exc:
        raise GameIdentityError("LOCATION_CHANGED") from exc
    dev, ino = info.st_dev, info.st_ino
    if not ino:
        raise GameIdentityError("UNSAFE_PATH")
    if os.name == "nt":
        dev, ino = dev & 0xffffffff, ino & 0xffffffffffffffff
    return sha256(f"{dev}:{ino}".encode("ascii")).hexdigest()


def _read(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    if _linked(info) or not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise GameIdentityError("UNSAFE_PATH")
    with path.open("rb") as stream:
        if not os.path.samestat(info, os.fstat(stream.fileno())):
            raise GameIdentityError("INPUT_CHANGED")
        data = stream.read(_MAX_BYTES + 1)
        if len(data) > _MAX_BYTES:
            raise GameIdentityError("INVALID_MANIFEST")
        current = path.lstat()
        if (not os.path.samestat(info, current) or current.st_mtime_ns != info.st_mtime_ns
                or current.st_size != len(data)):
            raise GameIdentityError("INPUT_CHANGED")
        return data


def _snapshot(project):
    root = Path(os.path.abspath(project))
    if root == root.parent or ".." in Path(project).parts or (os.name == "nt" and root.drive.startswith("\\")):
        raise GameIdentityError("UNSAFE_PATH")
    folder = _project_id(root)
    try:
        if any(name != _MANIFEST and name.rstrip(" .").casefold() == _MANIFEST for name in os.listdir(root)):
            raise GameIdentityError("UNSAFE_PATH")
        data = _read(root / _MANIFEST)
    except OSError as exc:
        raise GameIdentityError("INVALID_MANIFEST") from exc
    return root, folder, data, _object(data) if data is not None else {}


def read_identity(project, *, required=False):
    return validate_identity(_snapshot(project)[3], required=required)


def _digest(data):
    return sha256(data).hexdigest() if data is not None else None


def _plan_digest(plan):
    return _digest(json.dumps(plan, sort_keys=True, separators=(",", ":")).encode("ascii"))


def _check_transactions(root, owned=None):
    # Do not claim a project whose author edits are still under recovery.
    # A completed .caesura-project-<digest>.bak is intentionally retained.
    pending = [root]
    try:
        while pending:
            directory = pending.pop()
            with os.scandir(directory) as children:
                for entry in children:
                    if directory == root and entry.name == owned:
                        continue
                    name = entry.name.casefold()
                    if (name == ".caesura-studio-transaction" or name.startswith(".caesura-studio-tx-")
                            or (name.startswith(".caesura-identity-") and name.endswith(".bak"))):
                        raise GameIdentityError("TRANSACTION_PENDING")
                    if (name not in {".git", ".svn", "__pycache__", "node_modules"}
                            and entry.is_dir(follow_symlinks=False) and not _linked(entry.stat(follow_symlinks=False))):
                        pending.append(Path(entry.path))
    except OSError as exc:
        raise GameIdentityError("INPUT_CHANGED") from exc


def plan_identity_change(project, *, independent=False, name=None, version=None):
    if type(independent) is not bool:
        raise GameIdentityError("INVALID_REQUEST")
    root, folder, data, manifest = _snapshot(project)
    _check_transactions(root)
    before = validate_identity(manifest)
    name = manifest.get("name") if name is None else name
    version = manifest.get("version", "1.0") if version is None else version
    if before and not independent:
        action = "update"
        after = validate_identity({**before, "name": name, "version": version})
    else:
        action = "independent" if independent else "upgrade"
        after = new_identity(name, version)
    plan = {"schema": 1, "action": action, "projectId": folder, "baseSha256": _digest(data),
            "before": before, "after": after}
    return {**plan, "planSha256": _plan_digest(plan)}


def _check_plan(plan):
    try:
        if not isinstance(plan, dict):
            raise ValueError
        fields = dict(plan)
        checksum = fields.pop("planSha256")
        if (set(fields) != {"schema", "action", "projectId", "baseSha256", "before", "after"}
                or type(fields["schema"]) is not int or fields["schema"] != 1
                or checksum != _plan_digest(fields) or not _DIGEST.fullmatch(fields["projectId"])
                or (fields["baseSha256"] is not None and not _DIGEST.fullmatch(fields["baseSha256"]))):
            raise ValueError
        before, after, action = fields["before"], fields["after"], fields["action"]
        if before is not None and before != validate_identity(before, required=True):
            raise ValueError
        if after != validate_identity(after, required=True):
            raise ValueError
        if (action not in ("upgrade", "independent", "update") or (action == "upgrade" and before is not None)
                or (action == "update" and (before is None or after["gameId"] != before["gameId"]))
                or (action == "independent" and before is not None and after["gameId"] == before["gameId"])):
            raise ValueError
    except (KeyError, ValueError, TypeError, RecursionError) as exc:
        raise GameIdentityError("INVALID_PLAN") from exc


def _publish(tx, folder, data, backup, payload):
    mode = 0o600
    if backup:
        previous, original = folder.read(_MANIFEST)
        if previous != data:
            raise GameIdentityError("INPUT_CHANGED")
        mode = original.st_mode & 0o777
        if not mode & 0o222:
            raise GameIdentityError("NOT_WRITABLE")
        if folder.status(backup) is None:
            tx._write_private(folder, backup, data)
        if folder.read(backup)[0] != data:
            raise GameIdentityError("BACKUP_CONFLICT")

    prefix = ".caesura-identity-" + uuid4().hex
    stage = prefix + ".bak"
    displaced = prefix + ".previous.bak" if os.name == "nt" else stage
    staged_id = tx._write_private(folder, stage, payload, mode)
    try:
        _check_transactions(folder.path, stage)
        staged, info = folder.read(stage)
        if staged != payload or tx._folder_id(info) != staged_id:
            raise GameIdentityError("INPUT_CHANGED")
        if backup:
            current, info = folder.read(_MANIFEST)
            if current != data or not os.path.samestat(info, original):
                raise GameIdentityError("INPUT_CHANGED")
            if folder.read(backup)[0] != data:
                raise GameIdentityError("BACKUP_CONFLICT")
            try:
                tx._exchange(folder, _MANIFEST, stage, displaced)
            except OSError as exc:
                if exc.errno in {errno.EINVAL, errno.ENOSYS, errno.ENOTSUP}:
                    raise GameIdentityError("UNSUPPORTED_EXCHANGE") from exc
                raise
        elif os.name == "nt":
            os.rename(folder.at(stage), folder.at(_MANIFEST))
        else:
            os.link(stage, _MANIFEST, src_dir_fd=folder.fd, dst_dir_fd=folder.fd, follow_symlinks=False)
            folder.unlink(stage)

        actual, info = folder.read(_MANIFEST)
        if actual != payload or tx._folder_id(info) != staged_id:
            raise GameIdentityError("VERIFY_FAILED")
        if backup:
            # Inspect the actual file displaced by the atomic exchange, not
            # only the bytes observed just before the syscall. Restore an edit
            # that won that final race while the new file is still ours.
            old, moved = folder.read(displaced)
            if old != data or not os.path.samestat(moved, original):
                current, info = folder.read(_MANIFEST)
                if current != payload or tx._folder_id(info) != staged_id:
                    raise GameIdentityError("VERIFY_FAILED")
                tx._exchange(folder, _MANIFEST, displaced, stage)
                if folder.read(_MANIFEST)[0] != old:
                    raise GameIdentityError("VERIFY_FAILED")
                raise GameIdentityError("INPUT_CHANGED")
            if folder.read(backup)[0] != data:
                raise GameIdentityError("BACKUP_CONFLICT")
            folder.unlink(displaced)
    finally:
        remaining = folder.status(stage)
        if remaining and tx._folder_id(remaining) == staged_id and folder.read(stage)[0] == payload:
            folder.unlink(stage)


def _commit(root, expected, data, backup, payload):
    # Creation, read and validation stay usable as standalone build helpers.
    # Only confirmed edits need the Studio file transaction primitives.
    tools = str(Path(__file__).resolve().parent)
    if tools not in sys.path:
        sys.path.insert(0, tools)
    import studio_text_transaction as tx
    try:
        with ExitStack() as handles:
            folder = None
            for directory in ([*reversed(root.parents), root] if os.name == "nt" else [root]):
                folder = tx.Folder(directory, folder)
                handles.callback(folder.close)
            if folder.identity != expected:
                raise GameIdentityError("LOCATION_CHANGED")
            _publish(tx, folder, data, backup, payload)
    except tx.Failure as exc:
        code = {"INVALID_PATH": "UNSAFE_PATH", "PROJECT_CHANGED": "LOCATION_CHANGED",
                "NOT_FOUND": "INPUT_CHANGED", "REVISION_CONFLICT": "INPUT_CHANGED",
                "TEXT_RECOVERY_REQUIRED": "TRANSACTION_PENDING"}.get(exc.code, "WRITE_FAILED")
        raise GameIdentityError(code) from exc


def _apply(project, plan):
    root, folder, data, manifest = _snapshot(project)
    if folder != plan["projectId"]:
        raise GameIdentityError("LOCATION_CHANGED")
    _check_transactions(root)
    after, base = plan["after"], plan["baseSha256"]
    current = validate_identity(manifest)
    backup = ".caesura-project-" + base + ".bak" if base else None
    result = {"identity": after, "changed": False, "backup": None}
    if _digest(data) != base:
        # Only an exact replay of the published bytes is idempotent. Comparing
        # just gameId would hide an unrelated edit to capabilities or entry.
        if current == after:
            original = _read(root / backup) if backup else None
            if _digest(original) == base and _encode(_object(original) if original else {}, after) == data:
                return {**result, "backup": backup}
        raise GameIdentityError("INPUT_CHANGED")
    if current != plan["before"]:
        raise GameIdentityError("INVALID_PLAN")
    if current == after:
        return result
    payload = _encode(manifest, after)
    _commit(root, folder, data, backup, payload)
    return {**result, "backup": backup, "changed": True}


def _encode(manifest, identity):
    payload = (json.dumps({**manifest, **identity}, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    if len(payload) > _MAX_BYTES:
        raise GameIdentityError("INVALID_MANIFEST")
    return payload


def apply_identity_change(project, plan, *, confirmed=False):
    if confirmed is not True:
        raise GameIdentityError("CONFIRMATION_REQUIRED")
    _check_plan(plan)
    try:
        return _apply(project, plan)
    except PermissionError as exc:
        raise GameIdentityError("NOT_WRITABLE") from exc
    except FileExistsError as exc:
        raise GameIdentityError("INPUT_CHANGED") from exc
    except OSError as exc:
        raise GameIdentityError("WRITE_FAILED") from exc


def _command(args):
    if not args.project.is_absolute() or ".." in args.project.parts:
        raise GameIdentityError("UNSAFE_PATH")
    if args.operation == "read":
        return read_identity(args.project)
    raw = sys.stdin.buffer.read(65537)
    if len(raw) > 65536:
        raise GameIdentityError("INVALID_REQUEST")
    request = _object(raw, "INVALID_REQUEST")
    if args.operation == "plan" and request.keys() <= {"independent", "name", "version"}:
        return plan_identity_change(args.project, **request)
    if args.operation == "apply" and request.keys() == {"plan", "confirmed"}:
        return apply_identity_change(args.project, **request)
    raise GameIdentityError("INVALID_REQUEST")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("read", "plan", "apply"))
    parser.add_argument("--project", type=Path, required=True)
    try:
        result = _command(parser.parse_args())
    except GameIdentityError as exc:
        print(json.dumps({"ok": False, "error": exc.code}))
        return 2
    print(json.dumps({"ok": True, "result": result}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
