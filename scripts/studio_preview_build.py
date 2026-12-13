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


def main() -> int:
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
