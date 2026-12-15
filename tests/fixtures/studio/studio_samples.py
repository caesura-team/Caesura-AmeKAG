#!/usr/bin/env python3
"""Build the S01 Studio projects in a fresh directory, or check an existing copy."""

import argparse
import codecs
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile

FIXTURES = Path(__file__).resolve().parent
sys.path[:0] = [str(FIXTURES), str(FIXTURES.parents[2] / "scripts")]
from caesura_build import ROOT, BuildError, _no_output_links, _output_tree, _publish_outputs
from echo_media import assets


def encoded(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode("utf-8")


def payload():
    files = {}
    records = {}

    def add(name, data, source):
        files[name] = data
        records[name] = {"sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data), "source": source}

    # Normalise newly authored scripts before constructing exact LF/CRLF test bytes.
    # The release-v1.0.1 archive is copied unmodified (git marks it -text).
    add("A/caesura.project.json", encoded({
        "name": "回声月台", "version": "1.0", "entry": "story.ks", "language": "zh",
        "capabilities": {"optional": ["audio.play", "audio.fade"]},
    }), "tests/fixtures/studio/studio_samples.py")
    add("A/story.ks", (FIXTURES / "echo.ks").read_text(encoding="utf-8").encode("utf-8"),
        "tests/fixtures/studio/echo.ks")
    for name, media in assets().items():
        add("A/assets/" + name, media, "tests/fixtures/studio/echo_media.py")

    archive = "tests/projects/u11_legacy_release/story.ks"
    compat = (FIXTURES / "compat.ks").read_text(encoding="utf-8").replace("\n", "\r\n")
    archived = (ROOT / archive).read_bytes()
    for variant in ("B", "B-damaged"):
        add(variant + "/caesura.project.json", encoded({"name": "白沙站旧稿", "entry": "story.ks"}),
            "tests/fixtures/studio/studio_samples.py")
        add(variant + "/archive/story.ks", archived, archive)
        damage = b"\xff" if variant == "B-damaged" else b""
        add(variant + "/story.ks", codecs.BOM_UTF8 + damage + compat.encode("utf-8"),
            "tests/fixtures/studio/compat.ks")

    files["samples.json"] = encoded({
        "schema": 1, "task": "S01-5", "files": records,
        "cases": {
            "A": {
                "title": "回声月台", "entry": "story.ks", "slot": 73,
                "instructions": "仅使用独立存档目录或浏览器来源。首轮选交还，退出后重开自动回到选项，再选保留。",
                "routes": [
                    {"choice": "交还车票", "ending": "结局甲 · 河岸留灯"},
                    {"choice": "保留车票", "ending": "结局乙 · 请在下一站等我"},
                ],
                "media": "仓库自制测试素材。语音轨为合成报时音，未使用真人录音。正式分发前另行确认 X4。",
            },
            "B": {"entry": "story.ks", "expect": "保留 UTF-8 BOM、CRLF 和旧稿。重复标签和未知命令应被诊断。"},
            "B-damaged": {"entry": "story.ks", "expect": "B 入口在 BOM 后插入 0xff。应拒绝读取并保留原件。"},
        },
    })
    return files


def verify(path, files):
    _no_output_links(path)
    if not path.is_dir():
        raise BuildError(f"Expected a sample directory: {path}")
    # Compare with the checkout, never use paths or hashes from an author's copy.
    observed = _output_tree(path)["files"]
    expected = {name: hashlib.sha256(data).hexdigest() for name, data in files.items()}
    mismatch = sorted(name for name in observed.keys() | expected.keys() if observed.get(name) != expected.get(name))
    if mismatch:
        raise BuildError("Sample differs from the source: " + ", ".join(mismatch))


def generate(path, files):
    _no_output_links(path)
    if os.path.lexists(path):
        raise BuildError(f"Choose a new output directory: {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    _no_output_links(path)
    with tempfile.TemporaryDirectory(prefix=".studio-samples-", dir=path.parent) as scratch:
        staged = Path(scratch) / "samples"
        for name, data in files.items():
            target = staged / name
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open("xb") as stream:
                stream.write(data)
        verify(staged, files)
        _publish_outputs([(staged, path, None)])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--output", type=Path, help="New directory for A, B, B-damaged and samples.json")
    action.add_argument("--verify", type=Path, help="Read-only check against the original inputs")
    args = parser.parse_args()
    try:
        path = (args.output or args.verify).absolute()
        files = payload()
        if args.output:
            generate(path, files)
        else:
            verify(path, files)
        print("samples.json sha256=" + hashlib.sha256(files["samples.json"]).hexdigest())
    except (BuildError, OSError) as error:
        print("Studio samples: " + str(error), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
