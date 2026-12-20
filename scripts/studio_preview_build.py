"""Own one unpublished Studio build until it exits or Studio closes its input pipe."""
from __future__ import annotations

from concurrent.futures import CancelledError
import os
from pathlib import Path
import sys
import threading

SCRIPTS = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS))
from validation_process import run_owned_command  # noqa: E402


def input_names(project: Path) -> str:
    """Hash just the member names selected by the same policy as a preview.

    Content hashes are verified separately against open file descriptors in
    the desktop host. No project module or path is returned or executed.
    """
    import hashlib
    import json
    import stat
    from caesura_build import BuildError, _check_media_transactions, _no_output_links, player_file_allowed

    if not project.is_absolute() or not project.is_dir():
        raise BuildError("Invalid debug input directory.")
    _no_output_links(project)
    members, pending = [], [project]
    while pending:
        directory = pending.pop()
        _no_output_links(directory)
        children = list(directory.iterdir())
        _check_media_transactions(project, directory, (p.name for p in children))
        for child in children:
            relative = child.relative_to(project)
            metadata = child.lstat()
            folder = stat.S_ISDIR(metadata.st_mode)
            if not player_file_allowed(relative, directory=folder):
                continue
            if stat.S_ISLNK(metadata.st_mode) or getattr(metadata, "st_file_attributes", 0) & 0x400:
                raise BuildError("Linked debug input.")
            if folder:
                pending.append(child)
            elif stat.S_ISREG(metadata.st_mode) and metadata.st_nlink == 1:
                members.append(relative.as_posix())
            else:
                raise BuildError("Invalid debug input.")
    # Match Array.sort() in the host, including astral and private-use names.
    members.sort(key=lambda name: name.encode("utf-16-be"))
    body = json.dumps(members, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(body).hexdigest()


def main() -> int:
    if len(sys.argv) == 3 and sys.argv[1] == "--input-names":
        print(input_names(Path(sys.argv[2])))
        return 0
    if sys.argv[1:2] != ["build"]:
        raise SystemExit("Studio preview requires a build request.")
    cancelled = threading.Event()

    def watch_owner() -> None:
        # No messages are expected. EOF covers explicit stop and host death.
        # Use the raw pipe so interpreter shutdown never waits on a buffered reader.
        try:
            os.read(0, 1)
        except OSError:
            pass
        cancelled.set()

    threading.Thread(target=watch_owner, daemon=True).start()
    try:
        return run_owned_command(
            [sys.executable, "-I", "-B", "-X", "utf8", str(SCRIPTS / "caesura.py"), *sys.argv[1:]],
            SCRIPTS.parent, sys.stdout.buffer, sys.stderr.buffer,
            timeout=sys.maxsize, cancelled=cancelled.is_set,
        )
    except CancelledError:
        return 125


if __name__ == "__main__":
    raise SystemExit(main())
