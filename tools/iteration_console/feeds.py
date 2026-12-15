"""Read-only activity feeds. No request includes editor data or user-supplied URLs."""

from datetime import datetime, timezone
from http.client import HTTPException
import json
import os
from pathlib import Path
import re
import subprocess
from urllib.parse import quote
from urllib.request import Request, urlopen


REPOSITORY = "caesura-team/Caesura-AmeKAG"
SITE = "https://github.com/" + REPOSITORY
MAX_BYTES = 4 * 1024 * 1024
READ_ERRORS = (OSError, HTTPException, subprocess.SubprocessError, ValueError, KeyError, TypeError)


def _run(repo, *args):
    if args[0] == "git" and not (repo / ".git").exists():
        raise ValueError("missing checkout")
    env = dict(
        os.environ,
        GH_PROMPT_DISABLED="1",
        GH_NO_UPDATE_NOTIFIER="1",
        GIT_TERMINAL_PROMPT="0",
        GIT_OPTIONAL_LOCKS="0",
    )
    for key in ("GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE"):
        env.pop(key, None)
    result = subprocess.run(
        args,
        cwd=repo,
        env=env,
        timeout=8,
        check=True,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )
    return result.stdout


def current_head(repo: Path) -> str:
    try:
        sha = _run(repo, "git", "rev-parse", "--verify", "HEAD").decode("ascii").strip()
        return sha if re.fullmatch(r"[a-f0-9]{40,64}", sha) else ""
    except READ_ERRORS:
        return ""


def git_snapshot(repo: Path) -> dict:
    try:
        branch = _run(repo, "git", "branch", "--show-current").decode("utf-8", "replace").strip()
        raw = _run(
            repo,
            "git",
            "log",
            "-25",
            "-z",
            "--no-show-signature",
            "--no-color",
            "--encoding=UTF-8",
            "--format=%H%x00%cI%x00%s",
        )
        fields = iter(raw.decode("utf-8", "replace").removesuffix("\0").split("\0"))
        commits = [
            dict(sha=sha, title=title[:512], at=_timestamp(stamp))
            for sha, stamp, title in zip(fields, fields, fields, strict=True)
        ]
        if not commits or not all(re.fullmatch(r"[a-f0-9]{40,64}", c["sha"]) for c in commits):
            raise ValueError("invalid git log")
        return dict(head=commits[0]["sha"], branch=branch or "HEAD", commits=commits, error="")
    except READ_ERRORS:
        return dict(branch="", head="", commits=[], error="无法读取当前工作区的 Git 记录")


def _get(repo, path):
    endpoint = f"repos/{REPOSITORY}/{path}"
    try:
        raw = _run(repo, "gh", "api", "--hostname", "github.com", "--method", "GET", endpoint)
    except (OSError, subprocess.SubprocessError):
        # GitHub CLI is optional. Never extract its credentials for the fallback.
        request = Request(
            "https://api.github.com/" + endpoint,
            headers={"Accept": "application/vnd.github+json", "User-Agent": "Caesura-Console"},
        )
        with urlopen(request, timeout=8) as response:
            raw = response.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise ValueError("oversized response")
    return json.loads(raw)


def _text(value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError("invalid text")
    return value[:512]


def _timestamp(value):
    if datetime.fromisoformat(_text(value)).tzinfo is None:
        raise ValueError("missing time zone")
    return value


def _id(row):
    n = row["id"]
    if type(n) is not int or n <= 0:
        raise ValueError("invalid GitHub ID")
    return n


def _status(row):
    return _text(row.get("conclusion") or row["status"])


def _run_summary(row):
    run_id = _id(row)
    sha = _text(row["head_sha"])
    if not re.fullmatch(r"[a-f0-9]{40}", sha):
        raise ValueError("invalid revision")
    return dict(
        id=run_id,
        name=_text(row["name"]),
        branch=_text(row.get("head_branch") or "HEAD"),
        sha=sha,
        at=_timestamp(row.get("updated_at") or row["created_at"]),
        status=_status(row),
        url=f"{SITE}/actions/runs/{run_id}",
        jobs=[],
    )


def remote_snapshot(repo: Path) -> dict:
    runs, release, errors, missing = [], None, [], []
    try:
        rows = _get(repo, "actions/runs?per_page=7")["workflow_runs"]
        runs = [_run_summary(row) for row in rows[:7]]
        if runs:
            latest = runs[0]
            data = _get(repo, f"actions/runs/{latest['id']}/jobs?per_page=100")
            jobs = data["jobs"]
            if len(jobs) != data.get("total_count", len(jobs)):
                raise ValueError("incomplete job list")
            latest["jobs"] = [
                dict(name=_text(j["name"]), status=_status(j), url=f"{latest['url']}/job/{_id(j)}")
                for j in jobs
            ]
    except READ_ERRORS:
        errors.append("CI 明细" if runs else "CI")
        missing.append("jobs" if runs else "runs")
    try:
        row = _get(repo, "releases/latest")
        if row["draft"] is False and row["prerelease"] is False:
            tag = _text(row["tag_name"])
            release = dict(
                name=tag,
                at=_timestamp(row["published_at"]),
                url=f"{SITE}/releases/tag/{quote(tag, safe='')}",
            )
    except READ_ERRORS:
        errors.append("发行版")
        missing.append("release")
    return dict(
        checkedAt=datetime.now(timezone.utc).isoformat(timespec="seconds"),
        runs=runs,
        release=release,
        missing=missing,
        error=f"GitHub {'、'.join(errors)} 暂不可用" if errors else "",
    )
