"""Exercise parsing and redaction without contacting GitHub or changing a checkout."""

from datetime import datetime
from http.client import IncompleteRead
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import feeds


SHA = "a" * 40
WHEN = "2026-12-14T00:17:21Z"
API = "https://api.github.com/repos/caesura-team/Caesura-AmeKAG/"
SITE = "https://github.com/caesura-team/Caesura-AmeKAG"


class FeedTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="进度测试 ")
        self.addCleanup(temp.cleanup)
        self.repo = Path(temp.name)

    def test_non_checkout_never_reads_parent_git(self):
        with patch("feeds.subprocess.run") as process:
            result = feeds.git_snapshot(self.repo)
        self.assertTrue(result["error"])
        self.assertEqual(result["commits"], [])
        process.assert_not_called()

    def test_worktree_commit_fields_preserve_unicode_and_delimiters(self):
        (self.repo / ".git").touch()
        subject = "feat: S01-1 台词 | 标题\t第一章"
        raw = "\0".join([SHA, WHEN, subject, "b" * 40, WHEN, "earlier", ""]).encode()
        with patch("feeds.subprocess.run") as process:
            process.side_effect = [
                subprocess.CompletedProcess([], 0, b"codex/workbench\n"),
                subprocess.CompletedProcess([], 0, raw),
            ]
            result = feeds.git_snapshot(self.repo)
        self.assertEqual(result["branch"], "codex/workbench")
        self.assertEqual(result["head"], SHA)
        self.assertEqual(result["commits"][0], dict(sha=SHA, title=subject, at=WHEN))
        self.assertEqual(len(result["commits"]), 2)
        self.assertFalse(result["error"])
        self.assertIn("-25", process.call_args.args[0])

    def test_local_error_never_returns_stderr_or_command(self):
        (self.repo / ".git").mkdir()
        with patch("feeds.subprocess.run", side_effect=OSError("private-key")):
            result = feeds.git_snapshot(self.repo)
        self.assertTrue(result["error"])
        self.assertNotIn("private-key", str(result))

    @staticmethod
    def fixture(path):
        if path == "actions/runs?per_page=7":
            return {
                "workflow_runs": [
                    dict(
                        id=n,
                        name="CI",
                        head_branch="master",
                        head_sha=SHA,
                        updated_at=WHEN,
                        html_url="https://untrusted.invalid",
                        status="completed",
                        conclusion="failure",
                    )
                    for n in range(1, 10)
                ]
            }
        if path == "actions/runs/1/jobs?per_page=100":
            return {
                "jobs": [
                    dict(id=12, name="Windows", status="completed", conclusion="failure"),
                    dict(id=13, name="Mac", status="in_progress", conclusion=None),
                ]
            }
        if path == "releases/latest":
            return dict(name="Title", tag_name="v1.2.1", published_at=WHEN, draft=False, prerelease=False)
        raise AssertionError(path)

    def test_latest_job_conclusions_and_fixed_repository_links(self):
        with patch("feeds._get", side_effect=lambda _, path: self.fixture(path)) as request:
            result = feeds.remote_snapshot(self.repo)
        self.assertFalse(result["error"])
        datetime.fromisoformat(result["checkedAt"])
        self.assertEqual(len(result["runs"]), 7)
        self.assertEqual(request.call_count, 3)
        run = result["runs"][0]
        self.assertEqual(run["status"], "failure")
        self.assertEqual(run["url"], SITE + "/actions/runs/1")
        self.assertEqual(run["sha"], SHA)
        self.assertEqual([j["status"] for j in run["jobs"]], ["failure", "in_progress"])
        self.assertEqual(run["jobs"][1]["url"], SITE + "/actions/runs/1/job/13")
        self.assertEqual(result["runs"][1]["jobs"], [])
        self.assertEqual(result["release"], dict(name="v1.2.1", at=WHEN, url=SITE + "/releases/tag/v1.2.1"))
        self.assertNotIn("untrusted", str(result))

    def test_offline_and_partial_results_never_become_success(self):
        with patch("feeds._get", side_effect=OSError("proxy secret")):
            result = feeds.remote_snapshot(self.repo)
        self.assertTrue(result["error"])
        self.assertNotIn("secret", str(result))
        self.assertEqual(result["runs"], [])
        self.assertIsNone(result["release"])

        def malformed(_, path):
            if "/jobs" in path:
                return {"jobs": [{"id": "../../private"}]}
            return self.fixture(path)

        with patch("feeds._get", side_effect=malformed):
            result = feeds.remote_snapshot(self.repo)
        self.assertTrue(result["error"])
        self.assertEqual(result["runs"][0]["jobs"], [])
        self.assertNotIn("private", str(result))
        self.assertEqual(result["release"]["name"], "v1.2.1")

    def test_no_ci_and_prerelease_are_not_fabricated(self):
        with patch(
            "feeds._get", side_effect=lambda _, p: dict(self.fixture(p), workflow_runs=[], prerelease=True)
        ):
            result = feeds.remote_snapshot(self.repo)
        self.assertEqual(result["runs"], [])
        self.assertIsNone(result["release"])

    def test_truncated_public_response_and_invalid_clock_are_unavailable(self):
        def damaged(_, path):
            if path == "releases/latest":
                raise IncompleteRead(b"private partial response")
            value = self.fixture(path)
            if "workflow_runs" in value:
                value["workflow_runs"][0]["updated_at"] = "not a timestamp"
            return value

        with patch("feeds._get", side_effect=damaged):
            result = feeds.remote_snapshot(self.repo)
        self.assertTrue(result["error"])
        self.assertEqual(result["runs"], [])
        self.assertIsNone(result["release"])
        self.assertNotIn("private", str(result))

    def test_partial_job_list_cannot_report_passed_checks(self):
        def truncated(_, path):
            data = self.fixture(path)
            if "jobs" in data:
                data["total_count"] = 101
            return data

        with patch("feeds._get", side_effect=truncated):
            result = feeds.remote_snapshot(self.repo)
        self.assertTrue(result["error"])
        self.assertEqual(result["runs"][0]["jobs"], [])

    def test_fallback_uses_only_public_api(self):
        with patch("feeds.subprocess.run", side_effect=FileNotFoundError()), patch(
            "feeds.urlopen"
        ) as fetch:
            fetch.return_value.__enter__.return_value.read.return_value = json.dumps({"id": 99}).encode()
            self.assertEqual(feeds._get(self.repo, "releases/latest"), {"id": 99})
        request = fetch.call_args.args[0]
        self.assertEqual(request.full_url, API + "releases/latest")
        self.assertEqual(request.get_method(), "GET")
        self.assertFalse(request.has_header("Authorization"))
        self.assertGreater(fetch.call_args.kwargs["timeout"], 0)


if __name__ == "__main__":
    unittest.main()
