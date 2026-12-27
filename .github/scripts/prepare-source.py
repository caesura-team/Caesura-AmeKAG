"""Bind the caller's explicit checkout before CI fans out to the hosted runners."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess


def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()


def source_outputs(caller):
    env = os.environ
    source = env["SOURCE_SHA"]
    workflow = ".github/workflows/" + caller
    if not env["GITHUB_WORKFLOW_REF"].startswith(f"{env['GITHUB_REPOSITORY']}/{workflow}@"):
        raise ValueError("Unexpected caller workflow")
    if not re.fullmatch("[0-9a-f]{40}", source) or not Path(".git").exists() or git("rev-parse", "HEAD") != source:
        raise ValueError("Wrong checkout or invalid source SHA")

    outputs = {"source_sha": source}
    if env["GITHUB_EVENT_NAME"] == "pull_request":
        if caller != "ci.yml":
            raise ValueError("Only ordinary CI accepts pull requests")
        # Development guards pin the two tracked definitions. Only full runs
        # create a frozen release policy and select hosted release inputs.
        for key, filename in (("profile_sha256", "validation_profiles.json"),
                              ("policy_sha256", "release_input_policy.json")):
            path = Path("scripts") / filename
            if path.is_symlink() or not path.is_file() or path.resolve().parent != Path.cwd() / "scripts":
                raise ValueError(f"Unexpected validation input: {filename}")
            outputs[key] = hashlib.sha256(path.read_bytes()).hexdigest()
        return outputs

    if caller == "release.yml":
        tag = env["RELEASE_TAG"]
        if not re.fullmatch(r"v[0-9]+(?:\.[0-9]+){2,3}", tag):
            raise ValueError("Explicit numeric release tag required")
        if git("rev-parse", "--verify", f"refs/tags/{tag}^{{commit}}") != source:
            raise ValueError("Run from the selected existing tag")
        outputs["tag"] = tag

    expected = dict(schema_version=1, repository=env["GITHUB_REPOSITORY"],
                    repository_id=int(env["GITHUB_REPOSITORY_ID"]), source_sha=source, trigger_head_sha=source,
                    run_id=int(env["GITHUB_RUN_ID"]), run_attempt=int(env["GITHUB_RUN_ATTEMPT"]),
                    source_mode="head", workflow_path=workflow, workflow_ref=env["GITHUB_WORKFLOW_REF"],
                    workflow_sha=env["GITHUB_WORKFLOW_SHA"], called_workflow_path=".github/workflows/validate-engine.yml",
                    called_workflow_sha=env["GITHUB_WORKFLOW_SHA"])
    outputs["expected_json"] = json.dumps(expected, separators=(",", ":"))
    return outputs


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("caller", choices=("ci.yml", "release.yml", "deploy-web.yml"))
    values = source_outputs(parser.parse_args().caller)
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8", newline="\n") as target:
        for name, value in values.items():
            target.write(f"{name}={value}\n")
