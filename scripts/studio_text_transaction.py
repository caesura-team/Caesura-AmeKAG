"""Bounded Studio text batches. The host supplies one private request over stdin.

A transaction is not a filesystem-wide atomic edit. A private, signed journal is
durable before any target changes. Each target exchanges names with a complete
sibling; the displaced file remains available until *all* targets are checked.
Recovery decides from actual bytes, never a progress counter or a project script.
"""

from contextlib import ExitStack
import ctypes
import errno
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import stat
import sys
import unicodedata


MARKER = ".caesura-studio-transaction"
PREFIX = ".caesura-studio-tx-"
JOURNAL = "journal.json"
PROGRESS = "progress.log"
MAX_FILES = 50
MAX_FILE = 2 * 1024 * 1024
MAX_BATCH = 32 * 1024 * 1024
MAX_WIRE = 64 * 1024 * 1024
MAX_JOURNAL = 1024 * 1024
HEX = re.compile("[0-9a-f]{64}")
RESERVED = re.compile(r"(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *", re.I)
WINDOWS = os.name == "nt"
BINARY = getattr(os, "O_BINARY", 0)
NO_FOLLOW = getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)

MESSAGES = {
    "INVALID_REQUEST": "请重新选择 1 至 50 份不重复的文本文件，并核对文稿修订。",
    "INVALID_PATH": "只能保存工程内的普通 .Ksn、.ks 或 .lua 文件，不能使用链接、别名或保留路径。",
    "INVALID_UTF8": "文件不是有效的 UTF-8 文本，请检查编码后重试。",
    "TOO_LARGE": "每份文稿最多 2 MiB，本次新文本总计最多 32 MiB。",
    "READ_ONLY": "文件或目录只读，请检查写入权限。",
    "NOT_FOUND": "找不到原文件。请先保留本地稿并核对文件位置。",
    "NO_SPACE": "磁盘剩余空间不足，请释放空间后重试。",
    "UNSUPPORTED_FILESYSTEM": "当前磁盘不支持安全交换文稿。请将整个工程复制到本机支持的文件系统后重试。",
    "REVISION_CONFLICT": "磁盘修订已变化。请比较并合并修改后重新保存。",
    "PROJECT_CHANGED": "工程位置发生变化，请先备份文稿并重新打开工程。",
    "WRITE_FAILED": "未能写入整组文稿。请检查权限、磁盘空间及文件占用情况，再重新保存。",
    "TEXT_TRANSACTION_BUSY": "另一个窗口正在处理此工程的文稿，请等待操作结束再重试。",
    "TEXT_RECOVERY_REQUIRED": (
        "多文件保存尚待核对，请暂停写入，先将整个工程复制到安全位置。"
        "对照 .caesura-studio-transaction/journal.json 的文件顺序检查 01.old、01.new 等副本。"
        "保留外部修改，将全部目标恢复至一致的旧版或新版，再重新打开工程。"
        "日志不完整或来自其他设备时，请用原 Studio 用户配置核对，切勿直接删除备份。"
    ),
}


class Failure(Exception):
    def __init__(self, code, path=None):
        self.code = code
        self.path = path
        super().__init__((path + " · " if path else "") + MESSAGES[code])


def need(condition, code="INVALID_REQUEST", path=None):
    if not condition:
        raise Failure(code, path)


def _error(error):
    if isinstance(error, Failure):
        return error
    if error.errno in (errno.ENOSPC, getattr(errno, "EDQUOT", -1)) or getattr(error, "winerror", 0) == 112:
        return Failure("NO_SPACE")
    return Failure("WRITE_FAILED")


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _folder_id(info):
    # Node's fs.stat({ bigint: true }) uses the volume serial/file index
    # on Windows. Python exposes the wider volume and file identifiers.
    dev, ino = info.st_dev, info.st_ino
    if WINDOWS:
        dev &= 0xffffffff
        ino &= 0xffffffffffffffff
    return _sha(f"{dev}:{ino}".encode("ascii"))


def _hex(value):
    return isinstance(value, str) and HEX.fullmatch(value) is not None


def _encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def _parse(data):
    def unique(pairs):
        result = dict(pairs)
        need(len(pairs) == len(result))
        return result

    try:
        obj = json.loads(data.decode("utf-8"), object_pairs_hook=unique)
    except (ValueError, RecursionError) as exc:
        raise Failure("INVALID_REQUEST") from exc
    need(isinstance(obj, dict))
    return obj


def _path(name):
    need(isinstance(name, str), "INVALID_PATH")
    parts = name.split("/")
    need(len(parts) <= 65 and len(name.encode()) <= 4096 and name.lower().endswith((".ksn", ".ks", ".lua")),
         "INVALID_PATH")
    for part in parts:
        need(part and len(part.encode()) <= 255 and not part.startswith((".", " ")) and
             not part.endswith((" ", ".")) and not re.search(r'[\\:*?"<>|\x00-\x1f\x7f]', part)
             and part.lower() != "node_modules" and not RESERVED.fullmatch(part.split(".", 1)[0]),
             "INVALID_PATH")
    return unicodedata.normalize("NFC", name).casefold()


def _changes(rows):
    need(isinstance(rows, list) and 1 <= len(rows) <= MAX_FILES)
    seen, total, changes = set(), 0, {}
    for row in rows:
        need(isinstance(row, dict) and set(row) == {"path", "text", "expectedRevision"})
        name, text, old = row["path"], row["text"], row["expectedRevision"]
        key = _path(name)
        need(key not in seen and _hex(old) and isinstance(text, str) and "\0" not in text)
        seen.add(key)
        data = text.encode("utf-8")
        total += len(data)
        need(len(data) <= MAX_FILE and total <= MAX_BATCH, "TOO_LARGE")
        changes[name] = (old, data)
    return changes


def _plain(info):
    return not stat.S_ISLNK(info.st_mode) and not (getattr(info, "st_file_attributes", 0) & 0x400)


def _regular(info, limit):
    need(_plain(info) and stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_ino, "INVALID_PATH")
    need(info.st_size <= limit, "TOO_LARGE")


if WINDOWS:
    from ctypes import wintypes
    import msvcrt

    _kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    _kernel.CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p,
                                    wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    _kernel.CreateFileW.restype = wintypes.HANDLE
    _kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    _kernel.ReplaceFileW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD,
                                     ctypes.c_void_p, ctypes.c_void_p]
    _kernel.ReplaceFileW.restype = wintypes.BOOL
else:
    import fcntl


class Folder:
    """Keep a plain directory bound for the lifetime of the operation.

    POSIX mutations are relative to an open directory descriptor. Windows
    retains a no-delete handle on every ancestor while using native paths.
    """

    def __init__(self, path, parent=None):
        self.path = path
        self.parent = parent
        self.fd = self.handle = None
        info = path.lstat()
        need(_plain(info) and stat.S_ISDIR(info.st_mode) and info.st_ino, "INVALID_PATH")
        self.identity = _folder_id(info)
        if WINDOWS:
            # FILE_LIST_DIRECTORY is required: attribute-only access does
            # not enforce deny-delete sharing against directory renames.
            # OPEN_EXISTING, BACKUP_SEMANTICS | OPEN_REPARSE_POINT.
            handle = _kernel.CreateFileW(str(path), 0x81, 3, None, 3, 0x02200000, None)
            if handle == ctypes.c_void_p(-1).value:
                raise ctypes.WinError(ctypes.get_last_error())
            self.handle = handle
        else:
            self.fd = os.open(path.name if parent else path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW,
                              dir_fd=parent.fd if parent else None)
        try:
            if self.fd is not None:
                need(os.path.samestat(info, os.fstat(self.fd)), "PROJECT_CHANGED")
            self.check()
        except BaseException:
            self.close()
            raise

    def close(self):
        if self.handle is not None:
            _kernel.CloseHandle(self.handle)
            self.handle = None
        if self.fd is not None:
            os.close(self.fd)
            self.fd = None

    def check(self):
        if self.parent:
            self.parent.check()
        info = self.path.lstat()
        need(_plain(info) and stat.S_ISDIR(info.st_mode) and _folder_id(info) == self.identity, "PROJECT_CHANGED")
        return info

    def sync(self):
        if self.fd is not None:
            os.fsync(self.fd)

    def at(self, name):
        self.check()
        return self.path / name if WINDOWS else name

    def status(self, name):
        relative = self.at(name)
        try:
            return os.stat(relative, dir_fd=self.fd, follow_symlinks=False)
        except FileNotFoundError:
            return None

    def names(self):
        self.check()
        return set(os.listdir(self.path if WINDOWS else self.fd))

    def open(self, name, flags, mode=0o600):
        return os.open(self.at(name), flags | NO_FOLLOW | BINARY, mode, dir_fd=self.fd)

    def unlink(self, name):
        os.unlink(self.at(name), dir_fd=self.fd)
        self.sync()

    def read(self, name, limit=MAX_FILE):
        before = self.status(name)
        need(before is not None, "NOT_FOUND")
        _regular(before, limit)
        with os.fdopen(self.open(name, os.O_RDONLY), "rb") as stream:
            need(os.path.samestat(before, os.fstat(stream.fileno())), "PROJECT_CHANGED")
            data = stream.read(limit + 1)
            ended = os.fstat(stream.fileno())
        after = self.status(name)
        need(after is not None and os.path.samestat(before, after) and before.st_size == len(data) and
             ended.st_size == len(data) and before.st_mtime_ns == ended.st_mtime_ns == after.st_mtime_ns,
             "REVISION_CONFLICT")
        _regular(after, limit)
        return data, after


def _write_private(parent, name, data, mode=0o600):
    """On interruption only remove a partial file still owned by this create."""
    fd = parent.open(name, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    ident = os.fstat(fd)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            if not WINDOWS:
                os.fchmod(stream.fileno(), mode)
            os.fsync(stream.fileno())
        parent.sync()
        actual, current = parent.read(name)
        need(os.path.samestat(ident, current) and data == actual, "WRITE_FAILED")
        return _folder_id(ident)
    except BaseException:
        current = parent.status(name)
        if current and _plain(current) and os.path.samestat(ident, current):
            parent.unlink(name)
        raise


def _exchange(parent, name, source, displaced):
    """Atomic same-directory exchange. Never emulate it with delete + rename."""
    parent.check()
    if WINDOWS:
        need(parent.status(displaced) is None, "TEXT_RECOVERY_REQUIRED")
        if not _kernel.ReplaceFileW(str(parent.path / name), str(parent.path / source),
                                    str(parent.path / displaced), 0, None, None):
            number = ctypes.get_last_error()
            # ReplaceFile can fail after moving the destination aside. On
            # Windows rename refuses a new occupant: it cannot clobber it.
            if parent.status(name) is None and parent.status(displaced):
                os.rename(parent.at(displaced), parent.at(name))
            raise ctypes.WinError(number)
        return

    need(source == displaced, "WRITE_FAILED")
    symbol = {"linux": "renameat2", "darwin": "renameatx_np"}.get(sys.platform)
    swap = getattr(ctypes.CDLL(None, use_errno=True), symbol, None) if symbol else None
    if not swap:
        raise OSError(errno.ENOSYS, "atomic exchange unavailable")
    swap.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    swap.restype = ctypes.c_int
    # Both RENAME_EXCHANGE on Linux and RENAME_SWAP on Darwin use flag 2.
    if swap(parent.fd, os.fsencode(source), parent.fd, os.fsencode(name), 2):
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error))
    parent.sync()


class Transaction:
    """A single host-authorized request. Only journal-listed files may be changed."""

    def __init__(self, handles, root, folder_id, key):
        self.handles = handles
        self.key = key
        self.lock = None
        self.marker = None
        self.docs = []
        self.parents = {}
        need(root.is_absolute() and ".." not in root.parts and root.parent != root and
             not (WINDOWS and root.drive.startswith("\\")), "INVALID_PATH")
        need(root.resolve(strict=True) == root, "PROJECT_CHANGED")
        # Pin ancestors on Windows so path-based ReplaceFileW cannot be
        # redirected between the identity check and exchange.
        parent = None
        if WINDOWS:
            for ancestor in reversed(root.parents):
                parent = self.bind(ancestor, parent)
        self.root = self.bind(root, parent)
        need(self.root.identity == folder_id, "PROJECT_CHANGED")
        self.parents[root] = self.root
        handles.callback(self.unlock)

    def bind(self, path, parent):
        folder = Folder(path, parent)
        self.handles.callback(folder.close)
        return folder

    def target(self, path):
        *parts, leaf = path.split("/")
        parent = self.root
        for part in parts:
            child = parent.path / part
            if child not in self.parents:
                need(part in parent.names(), "NOT_FOUND")
                directory = self.bind(child, parent)
                need(directory.check().st_dev == self.root.check().st_dev, "INVALID_PATH")
                self.parents[child] = directory
            parent = self.parents[child]
        return parent, leaf

    def preflight(self, changes):
        # Leave the project entirely untouched until *every* input passes.
        required = MAX_JOURNAL
        names = {}
        for path, (old, text) in sorted(changes.items()):
            try:
                parent, leaf = self.target(path)
                if parent not in names:
                    names[parent] = parent.names()
                need(leaf in names[parent], "NOT_FOUND")
                data, info = parent.read(leaf)
                try:
                    data.decode("utf-8")
                except UnicodeError as exc:
                    raise Failure("INVALID_UTF8") from exc
                need(b"\0" not in data, "INVALID_UTF8")
                need(_sha(data) == old, "REVISION_CONFLICT")
                need(info.st_mode & 0o222 and os.access(parent.path, os.W_OK) and
                     os.access(self.root.path, os.W_OK), "READ_ONLY")
                fd = parent.open(leaf, os.O_RDWR)
                try:
                    need(os.path.samestat(info, os.fstat(fd)), "REVISION_CONFLICT")
                finally:
                    os.close(fd)
                self.docs.append(dict(path=path, old=old, new=_sha(text), originalId=_folder_id(info),
                                      parentId=parent.identity, mode=info.st_mode & 0o777))
                required += len(data) + 2 * len(text) + 16 * 1024
            except Failure as exc:
                raise Failure(exc.code, path) from exc
            except PermissionError as exc:
                raise Failure("READ_ONLY", path) from exc
        need(shutil.disk_usage(self.root.path).free >= required, "NO_SPACE")

    def acquire(self, create):
        if create:
            try:
                os.mkdir(self.root.at(MARKER), 0o700, dir_fd=self.root.fd)
            except FileExistsError as exc:
                raise Failure("TEXT_TRANSACTION_BUSY") from exc
            self.root.sync()
        self.marker = self.bind(self.root.path / MARKER, self.root)
        if not create:
            progress = self.marker.status(PROGRESS)
            need(progress is not None, "TEXT_RECOVERY_REQUIRED")
            _regular(progress, MAX_JOURNAL)
        flags = os.O_RDWR | os.O_APPEND
        self.lock = self.marker.open(PROGRESS, flags | (os.O_EXCL | os.O_CREAT if create else 0))
        try:
            if WINDOWS:
                os.lseek(self.lock, 0, os.SEEK_SET)
                msvcrt.locking(self.lock, msvcrt.LK_NBLCK, 1)
            else:
                fcntl.flock(self.lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise Failure("TEXT_TRANSACTION_BUSY") from exc
        self.lock_id = _folder_id(os.fstat(self.lock))
        self.check_lock()

    def check_lock(self):
        current = self.marker.status(PROGRESS)
        need(current and _folder_id(current) == self.lock_id, "TEXT_RECOVERY_REQUIRED")
        _regular(current, MAX_JOURNAL)

    def unlock(self):
        if self.lock is not None:
            os.close(self.lock)
            self.lock = None

    def progress(self, message):
        self.check_lock()
        line = (message + "\n").encode("ascii")
        need(os.write(self.lock, line) == len(line), "WRITE_FAILED")
        os.fsync(self.lock)

    def sign(self, body):
        return hmac.new(self.key, _encode(body), "sha256").hexdigest()

    def journal(self):
        self.nonce = secrets.token_hex(16)
        body = dict(schema=1, transaction=self.nonce, folderId=self.root.identity,
                    markerId=self.marker.identity, progressId=self.lock_id, documents=self.docs)
        return _encode(dict(body, mac=self.sign(body)))

    def authenticate(self):
        # Authenticate before following even a single path in a project we
        # just opened. A copied, edited or foreign journal is not authority.
        self.check_lock()
        data, info = self.marker.read(JOURNAL, MAX_JOURNAL)
        body = _parse(data)
        mac = body.pop("mac", None)
        need(_hex(mac) and hmac.compare_digest(mac, self.sign(body)))
        need(body["schema"] == 1 and body["folderId"] == self.root.identity and
             body["markerId"] == self.marker.identity and body["progressId"] == self.lock_id)
        need(re.fullmatch("[0-9a-f]{32}", body["transaction"]) and 1 <= len(body["documents"]) <= MAX_FILES)
        paths = set()
        for doc in body["documents"]:
            key = _path(doc["path"])
            need(key not in paths and all(_hex(doc[k]) for k in ("old", "new", "parentId", "originalId")))
            paths.add(key)
        self.docs = body["documents"]
        self.nonce = body["transaction"]
        return _folder_id(info)

    def names(self, index):
        prefix = f"{PREFIX}{self.nonce}-{index:02}"
        pending = prefix + ".pending"
        return pending, prefix + ".previous" if WINDOWS else pending

    def read_target(self, doc):
        parent, leaf = self.target(doc["path"])
        need(parent.identity == doc["parentId"], "PROJECT_CHANGED", doc["path"])
        data, info = parent.read(leaf)
        return parent, leaf, data, info

    def original(self, doc):
        parent, leaf, data, info = self.read_target(doc)
        need(_folder_id(info) == doc["originalId"] and _sha(data) == doc["old"],
             "REVISION_CONFLICT", doc["path"])
        return parent, leaf, data

    def prepare(self, changes):
        staged = {}
        for index, doc in enumerate(self.docs, 1):
            parent, _, old = self.original(doc)
            text = changes[doc["path"]][1]
            _write_private(self.marker, f"{index:02}.old", old)
            _write_private(self.marker, f"{index:02}.new", text)
            pending, displaced = self.names(index)
            need(parent.status(displaced) is None, "TEXT_RECOVERY_REQUIRED", doc["path"])
            staged[index] = _write_private(parent, pending, text, doc["mode"])
        self.progress("prepared")
        return staged


    def exchange(self, index, doc, source_id, target_id, rollback=False):
        parent, leaf = self.target(doc["path"])
        need(parent.identity == doc["parentId"], "PROJECT_CHANGED", doc["path"])
        source, displaced = self.names(index)
        before, after = doc["old"], doc["new"]
        if rollback:
            source, displaced = displaced, source
            before, after = after, before
        stage, source_stat = parent.read(source)
        need(_sha(stage) == after and _folder_id(source_stat) == source_id,
             "TEXT_RECOVERY_REQUIRED", doc["path"])
        self.check_lock()
        target, target_stat = parent.read(leaf)
        need(_folder_id(target_stat) == target_id and _sha(target) == before,
             "REVISION_CONFLICT", doc["path"])
        try:
            _exchange(parent, leaf, source, displaced)
        except OSError as exc:
            if exc.errno in (errno.EXDEV, errno.EINVAL, errno.ENOSYS, getattr(errno, "ENOTSUP", -1),
                             getattr(errno, "EOPNOTSUPP", -1)):
                raise Failure("UNSUPPORTED_FILESYSTEM", doc["path"]) from exc
            raise
        # Compare the *actual displaced original*, too. Another editor may
        # have written to the destination in the final check/exchange gap.
        old_data, old_stat = parent.read(displaced)
        new_data, new_stat = parent.read(leaf)
        need(_sha(new_data) == after and _folder_id(new_stat) == source_id,
             "TEXT_RECOVERY_REQUIRED", doc["path"])
        if _sha(old_data) != before or _folder_id(old_stat) != target_id:
            _exchange(parent, leaf, displaced, source)
            raise Failure("REVISION_CONFLICT", doc["path"])
        self.progress(("restored " if rollback else "replaced ") + f"{index:02}")

    def inspect(self):
        """Validate every target and every backup *before* any rollback."""
        known = {PROGRESS, JOURNAL}
        for index in range(1, len(self.docs) + 1):
            known.update((f"{index:02}.old", f"{index:02}.new"))
        need(self.marker.names() <= known, "TEXT_RECOVERY_REQUIRED")
        rows = []
        for index, doc in enumerate(self.docs, 1):
            try:
                parent, _, data, current = self.read_target(doc)
                revision = _sha(data)
                need(revision in (doc["old"], doc["new"]))
                for kind in ("old", "new"):
                    name = f"{index:02}.{kind}"
                    if self.marker.status(name):
                        need(_sha(self.marker.read(name)[0]) == doc[kind])
                for name in set(self.names(index)):
                    if parent.status(name):
                        need(_sha(parent.read(name)[0]) in (doc["old"], doc["new"]))
                rows.append((index, doc, revision, _folder_id(current)))
            except (Failure, OSError) as exc:
                raise Failure("TEXT_RECOVERY_REQUIRED", doc["path"]) from exc
        return rows

    def rollback(self, rows):
        # A mixed state must retain its complete, checked originals. A
        # partially cleaned stable state needs no content writes at all.
        pending = []
        for index, doc, actual, identity in rows:
            parent, _ = self.target(doc["path"])
            need(self.marker.status(f"{index:02}.old") and self.marker.status(f"{index:02}.new"),
                 "TEXT_RECOVERY_REQUIRED", doc["path"])
            if actual != doc["old"]:
                source = self.names(index)[1]
                original, info = parent.read(source)
                need(_sha(original) == doc["old"] and _folder_id(info) == doc["originalId"],
                     "TEXT_RECOVERY_REQUIRED", doc["path"])
                pending.append((index, doc, identity))
        for index, doc, identity in reversed(pending):
            self.exchange(index, doc, doc["originalId"], identity, rollback=True)

    def release(self, journal_id):
        # Never recursively delete a marker. Unexpected entries, missing
        # authority or failed unlinks leave a visible recovery state.
        allowed = {PROGRESS, JOURNAL} if journal_id else {PROGRESS}
        need(self.marker.names() == allowed, "TEXT_RECOVERY_REQUIRED")
        if journal_id:
            signed, _ = self.marker.read(JOURNAL, MAX_JOURNAL)
            need(self.authenticate() == journal_id, "TEXT_RECOVERY_REQUIRED")
            self.marker.unlink(JOURNAL)
        self.check_lock()
        self.unlock()
        try:
            self.marker.unlink(PROGRESS)
        except OSError:
            # Windows scanners can deny deletion of the last file. Restore
            # the same signed authority for a later, independently verified
            # recovery only when the original progress file still exists.
            if journal_id and self.marker.names() == {PROGRESS}:
                self.check_lock()
                _write_private(self.marker, JOURNAL, signed)
            raise
        self.marker.check()
        self.marker.close()
        current = self.root.status(MARKER)
        need(current and _folder_id(current) == self.marker.identity, "TEXT_RECOVERY_REQUIRED")
        os.rmdir(self.root.at(MARKER), dir_fd=self.root.fd)
        self.root.sync()

    def verified(self, kind):
        files = []
        for doc in self.docs:
            _, _, data, _ = self.read_target(doc)
            need(_sha(data) == doc[kind], "TEXT_RECOVERY_REQUIRED", doc["path"])
            files.append({"path": doc["path"], "revision": doc[kind]})
        return files

    def settle(self):
        journal_id = self.authenticate()
        rows = self.inspect()
        if all(actual == doc["new"] for _, doc, actual, _ in rows):
            state, kind = "committed", "new"
        else:
            if not all(actual == doc["old"] for _, doc, actual, _ in rows):
                self.rollback(rows)
            state, kind = "rolled_back", "old"
        files = self.verified(kind)
        self.progress(state)
        # Verify sidecar bytes again immediately before deleting them.
        for index, doc in enumerate(self.docs, 1):
            parent, _ = self.target(doc["path"])
            for name in set(self.names(index)):
                if parent.status(name):
                    need(_sha(parent.read(name)[0]) in (doc["old"], doc["new"]),
                         "TEXT_RECOVERY_REQUIRED", doc["path"])
                    parent.unlink(name)
            for version in ("old", "new"):
                name = f"{index:02}.{version}"
                if self.marker.status(name):
                    need(_sha(self.marker.read(name)[0]) == doc[version], "TEXT_RECOVERY_REQUIRED", doc["path"])
                    self.marker.unlink(name)
        self.verified(kind)
        self.release(journal_id)
        return dict(status=state, files=files)

    def recover(self):
        if not self.root.status(MARKER):
            return dict(status="clean", files=[])
        try:
            self.acquire(False)
            return self.settle()
        except (OSError, Failure, ValueError, KeyError, TypeError) as exc:
            if isinstance(exc, Failure) and exc.code == "TEXT_TRANSACTION_BUSY":
                raise
            raise Failure("TEXT_RECOVERY_REQUIRED", getattr(exc, "path", None)) from exc

    def commit(self, changes):
        need(self.root.status(MARKER) is None, "TEXT_RECOVERY_REQUIRED")
        self.preflight(changes)
        self.acquire(True)
        try:
            self.progress("preparing")
            _write_private(self.marker, JOURNAL, self.journal())
        except (OSError, Failure):
            self.release(None)
            raise
        error = None
        try:
            staged = self.prepare(changes)
            for index, doc in enumerate(self.docs, 1):
                if doc["old"] != doc["new"]:
                    self.exchange(index, doc, staged[index], doc["originalId"])
        except (OSError, Failure) as exc:
            error = _error(exc)
        try:
            result = self.settle()
        except (OSError, Failure, ValueError, KeyError, TypeError) as exc:
            raise Failure("TEXT_RECOVERY_REQUIRED", getattr(exc, "path", None)) from exc
        if result["status"] != "committed":
            raise error or Failure("WRITE_FAILED")
        return result


def execute(request):
    base = {"schema", "op", "root", "folderId", "key"}
    op = request.get("op")
    need(op in ("commit", "recover") and set(request) == (base if op == "recover" else base | {"changes"}))
    need(type(request["schema"]) is int and request["schema"] == 1 and _hex(request["key"]) and
         _hex(request["folderId"]) and isinstance(request["root"], str))
    with ExitStack() as handles:
        tx = Transaction(handles, Path(request["root"]), request["folderId"], bytes.fromhex(request["key"]))
        if op == "recover":
            return tx.recover()
        return tx.commit(_changes(request["changes"]))


def main():
    try:
        raw = sys.stdin.buffer.read(MAX_WIRE + 1)
        need(len(raw) <= MAX_WIRE, "TOO_LARGE")
        result = dict(ok=True, **execute(_parse(raw)))
    except (OSError, Failure) as exc:
        error = _error(exc)
        result = dict(ok=False, code=error.code, message=str(error))
    except (TypeError, ValueError, OverflowError, RecursionError):
        result = dict(ok=False, code="INVALID_REQUEST", message=MESSAGES["INVALID_REQUEST"])
    sys.stdout.buffer.write(_encode(result) + b"\n")
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
