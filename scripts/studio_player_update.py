#!/usr/bin/env python3
"""Offline, versioned distribution plans and byte-exact signed updates.

A delta addresses raw compressed ZIP members and the intervening header
bytes. Rebuilding a release never repacks its scripts, assets or signatures.
Only a fresh output name is published. No installed files, profiles or
existing releases are edited. Signing and all trust inputs are external.
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import struct
import subprocess
import sys
import zipfile

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))

import studio_player_distribution as distribution
import studio_export
from caesura_build import BuildError, _reserve_output_directory
from package_verification import _sha256_file


DOMAIN = b"Caesura.Player.Update/1\0"
VERIFIER = Path(__file__).resolve().with_name("studio_player_signature.mjs")
VERIFIER_SHA256 = "f07cdb032a10a01814712de16359ca9302fa95584c70fa791ef2c66895487f23"
BLOCK = 1024 * 1024
MAX_ARCHIVE = 8 * 1024**3
MAX_MANIFEST = 32 * 1024**2
MAX_BLOCKS = 120000
DIGEST = re.compile("[0-9a-f]{64}")


class UpdateError(RuntimeError):
    def __init__(self, code, message):
        self.code = code
        super().__init__(message)


def _need(condition, code="INVALID_MANIFEST", message="更新清单损坏或格式不受支持。"):
    if not condition:
        raise UpdateError(code, message)


def _encoded(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False,
                      separators=(",", ":")).encode("utf-8")


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _hex(value):
    return isinstance(value, str) and DIGEST.fullmatch(value) is not None


def _parse(raw, code="INVALID_MANIFEST"):
    def unique(pairs):
        data = dict(pairs)
        if len(data) != len(pairs):
            raise ValueError("duplicate")
        return data

    try:
        value = json.loads(raw.decode("utf-8"), object_pairs_hook=unique)
        if not isinstance(value, dict) or type(value.get("schema")) is not int or value["schema"] != 1:
            raise ValueError("schema")
        return value
    except (ValueError, RecursionError) as error:
        raise UpdateError(code, "签名、策略或更新清单不是可识别的 JSON 数据。") from error


def _locked(path, digest, code, limit=MAX_ARCHIVE):
    try:
        file = distribution._file(path, limit=limit)
        if _hex(digest) and _sha256_file(file) == digest:
            return file
    except (OSError, RuntimeError, TypeError):
        pass
    raise UpdateError(code, "输入文件或摘要已变更，请从已确认的版本重新开始。")


def _version(text):
    # Old projects allow arbitrary display strings. Only an unambiguous
    # numeric version (with an optional SemVer prerelease) orders updates.
    match = re.fullmatch(r"v?([0-9]+(?:\.[0-9]+){0,3})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?"
                         r"(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?", text or "")
    _need(match and len(text) <= 64, "VERSION_REJECTED", "更新需要明确的数字版本，例如 1.2.0 或 1.2.0-rc.1。")
    pieces = match[1].split(".")
    tags = match[2].split(".") if match[2] else []
    _need(all(not (x.isdigit() and x.startswith("0") and len(x) > 1) for x in pieces + tags),
          "VERSION_REJECTED", "数字版本不能使用不明确的前导零。")
    core = tuple(map(int, pieces)) + (0,) * (4 - len(pieces))
    return core, not tags, tuple((0, int(t)) if t.isdigit() else (1, t) for t in tags)


def _source(archive, digest, work):
    return distribution.prepare_source(archive, digest, work)


def _describe(package, archive):
    return {"version": package.identity["version"], "sha256": package.sha256, "bytes": archive.stat().st_size,
            "name": package.identity["name"], "inventory": package.preparation["inventory"]["sha256"]}


def _changes(left, right):
    return {"added": sorted(right.keys() - left.keys()), "removed": sorted(left.keys() - right.keys()),
            "modified": sorted(name for name in left.keys() & right.keys() if left[name] != right[name])}


def _pair(before, after):
    _need(before.identity["gameId"] == after.identity["gameId"], "WRONG_GAME", "更新不能跨作品身份。")
    _need((before.host, before.arch) == (after.host, after.arch), "TARGET_MISMATCH", "新旧平台或架构不一致。")
    _need(_version(before.identity["version"]) < _version(after.identity["version"]),
          "VERSION_REJECTED", "目标必须是更高版本。需要恢复旧版时请选择已核对的完整旧包。")


def _pieces(archive):
    """Split at compressed member boundaries, even when earlier file sizes shift."""
    with zipfile.ZipFile(archive) as package, archive.open("rb") as source:
        length = os.fstat(source.fileno()).st_size

        def split(start, end):
            _need(0 <= start <= end <= length)
            source.seek(start)
            while start < end:
                count = min(BLOCK, end - start)
                data = source.read(count)
                _need(len(data) == count, "SOURCE_CHANGED", "读取游戏包时文件长度变化。")
                yield start, count, _sha(data)
                start += count

        position = 0
        for entry in sorted(package.infolist(), key=lambda record: record.header_offset):
            _need(position <= entry.header_offset <= length - 30)
            source.seek(entry.header_offset)
            header = source.read(30)
            _need(header.startswith(b"PK\x03\x04") and len(header) == 30)
            name, extra = struct.unpack_from("<HH", header, 26)
            start = entry.header_offset + 30 + name + extra
            end = start + entry.compress_size
            yield from split(position, start)
            yield from split(start, end)
            position = end
        yield from split(position, length)


def _save_manifest(work, data):
    raw = _encoded(data)
    _need(len(raw) <= MAX_MANIFEST, "TOO_LARGE", "清单过大，请使用完整安装包。")
    distribution._write(work / "manifest.json", raw)
    return raw


def _write_delta(path, raw, additions, target):
    with zipfile.ZipFile(path, "x", compression=zipfile.ZIP_STORED) as package, target.open("rb") as source:
        package.writestr(zipfile.ZipInfo("manifest.json"), raw)
        for digest, (offset, count) in sorted(additions.items()):
            source.seek(offset)
            data = source.read(count)
            _need(len(data) == count and _sha(data) == digest, "SOURCE_CHANGED", "新版游戏在构建过程中已变化。")
            package.writestr(zipfile.ZipInfo("blocks/" + digest), data)


def _artifact(path, sha):
    return {"name": path.name, "size": path.stat().st_size, "sha256": sha}


def _task(work, output, run):
    """Never recycle an interrupted working directory or an existing output."""
    report = {"schema": 1, "ok": False, "sent": False, "artifacts": []}
    created = False
    try:
        work = distribution._fresh(work, "WORK_EXISTS")
        if output is not None:
            output = distribution._fresh(output, "OUTPUT_EXISTS")
            _need(output != work, "INVALID_PATH", "输出文件不能与临时目录重名。")
        work.mkdir(mode=0o700)
        created = True
        report.update(run(work, output))
        report["ok"] = True
        return report
    except (UpdateError, distribution.DistributionError, OSError, ValueError, KeyError, TypeError,
            zipfile.BadZipFile, RuntimeError, OverflowError, subprocess.SubprocessError) as error:
        if isinstance(error, UpdateError):
            problem = error
        elif isinstance(error, distribution.DistributionError):
            problem = UpdateError(error.code, str(error))
        elif isinstance(error, OSError) and error.errno == 28:
            problem = UpdateError("NO_SPACE", "空间不足，已保留完整旧包，请释放空间再重试。")
        else:
            problem = UpdateError("UPDATE_FAILED", "无法核对或生成更新，请保留旧包并检查本次输入和权限。")
        report.update(code=problem.code, message=str(problem))
        if problem is error:
            raise
        raise problem from error
    finally:
        if created:
            try:
                distribution._write(work / "update.json", _encoded(report) + b"\n")
            except OSError:
                report["receiptSaved"] = False


def _plan(base, base_sha256, target, target_sha256, work, output):
    base = _locked(base, base_sha256, "BASE_MISMATCH")
    target = _locked(target, target_sha256, "TARGET_MISMATCH")
    old = _source(base, base_sha256, work / "old")
    new = _source(target, target_sha256, work / "new")
    _pair(old, new)
    offsets = {(count, digest): offset for offset, count, digest in _pieces(base)}
    entries, additions, reused = [], {}, 0
    for position, count, digest in _pieces(target):
        offset = offsets.get((count, digest))
        if offset is None:
            additions.setdefault(digest, (position, count))
        else:
            reused += count
        entries.append([count, digest, offset])
    _need(1 <= len(entries) <= MAX_BLOCKS, "TOO_LARGE", "变更过多，请使用完整安装包。")
    manifest = dict(schema=1, kind="caesura-player-delta", gameId=old.identity["gameId"], host=old.host,
                    arch=old.arch, base=_describe(old, base), target=_describe(new, target),
                    changes=_changes(old.files, new.files), blocks=entries)
    raw = _save_manifest(work, manifest)
    result = dict(gameId=manifest["gameId"], base=manifest["base"], target=manifest["target"],
                  changes=manifest["changes"], reusedBytes=reused, newBlocks=len(additions),
                  manifestSha256=_sha(raw), signingMessageHex=(DOMAIN + hashlib.sha256(raw).digest()).hex(),
                  signed=False, phase="planned")

    def stable():
        old.verify_stable()
        new.verify_stable()

    if output is not None:
        staged = work / "delta.zip"
        _write_delta(staged, raw, additions, target)
        digest = _sha256_file(staged)
        with zipfile.ZipFile(staged) as check:
            _need(check.testzip() is None and check.read("manifest.json") == raw)
        distribution._publish(staged, output, digest, stable)
        result.update(phase="awaiting_signature", artifacts=[_artifact(output, digest)])
    else:
        stable()
    return result


def plan_update(*, base, base_sha256, target, target_sha256, work):
    return _task(work, None, lambda scratch, out: _plan(base, base_sha256, target, target_sha256, scratch, out))


def build_delta(*, base, base_sha256, target, target_sha256, work, output):
    return _task(work, output, lambda scratch, out: _plan(base, base_sha256, target, target_sha256, scratch, out))


def _manifest(raw):
    data = _parse(raw)
    _need(len(raw) <= MAX_MANIFEST and raw == _encoded(data))
    _need(set(data) == {"schema", "kind", "gameId", "host", "arch", "base", "target", "changes", "blocks"} and
          data["kind"] == "caesura-player-delta")
    for key in ("base", "target"):
        item = data[key]
        _need(isinstance(item, dict) and set(item) == {"name", "version", "bytes", "sha256", "inventory"} and
              _hex(item["sha256"]) and _hex(item["inventory"]) and type(item["bytes"]) is int and
              0 < item["bytes"] <= MAX_ARCHIVE)
    _need(_version(data["target"]["version"]) > _version(data["base"]["version"]),
          "VERSION_REJECTED", "更新清单必须描述正向升级。")
    _need(isinstance(data["blocks"], list) and 0 < len(data["blocks"]) <= MAX_BLOCKS)
    total = 0
    for record in data["blocks"]:
        _need(isinstance(record, list) and len(record) == 3)
        count, digest, offset = record
        _need(type(count) is int and 0 < count <= BLOCK and _hex(digest))
        _need(offset is None or (type(offset) is int and 0 <= offset <= data["base"]["bytes"] - count))
        total += count
    _need(total == data["target"]["bytes"])
    return data


def _patch_manifest(package):
    entries = {}
    for member in package.infolist():
        key = member.filename
        limit = MAX_MANIFEST if key == "manifest.json" else BLOCK
        _need(member.orig_filename == key and key not in entries and
              (key == "manifest.json" or re.fullmatch("blocks/[0-9a-f]{64}", key)) and
              member.compress_type == zipfile.ZIP_STORED and not member.flag_bits & 1 and
              0 < member.file_size == member.compress_size <= limit and
              stat.S_IFMT(member.external_attr >> 16) in (0, stat.S_IFREG))
        entries[key] = member
    _need("manifest.json" in entries and len(entries) <= MAX_BLOCKS + 1)
    raw = package.read("manifest.json")
    data = _manifest(raw)
    files = {"blocks/" + digest: count for count, digest, offset in data["blocks"] if offset is None}
    _need(set(entries) == {"manifest.json", *files} and
          all(entries[key].file_size == count for key, count in files.items()))
    return data, raw


@dataclass(frozen=True)
class Trust:
    authority: Path
    authority_sha256: str
    signature: Path
    node: Path
    node_sha256: str
    verifier: Path = VERIFIER
    signature_sha256: str | None = None


def _authorize(data, raw, trust, work, selection):
    # The pinned policy, detached approval, executable and verifier come from
    # the host, never from the patch manifest or the game's install tree.
    policy_file = _locked(trust.authority, trust.authority_sha256, "TRUST_CHANGED", 1024 * 1024)
    policy_bytes = policy_file.read_bytes()
    _need(_sha(policy_bytes) == trust.authority_sha256, "TRUST_CHANGED", "发布者策略已变化，请重新核对。")
    authority = _parse(policy_bytes, "INVALID_TRUST")
    _need(set(authority) == {"schema", "gameId", "keys", "minimumVersion", "revoked"} and
          authority["gameId"] == data["gameId"] and isinstance(authority["keys"], dict) and
          isinstance(authority["revoked"], list) and all(_hex(k) for k in authority["revoked"]),
          "INVALID_TRUST", "外部发布者策略无效或不属于当前作品。")
    _need(_version(data[selection]["version"]) >= _version(authority["minimumVersion"]),
          "VERSION_REJECTED", "目标版本低于当前外部发布策略允许的最低版本。")
    signature_file = distribution._file(trust.signature, limit=8192, code="SIGNATURE_REQUIRED")
    signature_bytes = signature_file.read_bytes()
    _need(trust.signature_sha256 is None or trust.signature_sha256 == _sha(signature_bytes),
          "SIGNATURE_INVALID", "签名文件已变化，请重新选择。")
    approval = _parse(signature_bytes, "SIGNATURE_INVALID")
    invalid = ("SIGNATURE_INVALID", "更新签名无效或与清单不一致，已保留旧版。")
    _need(set(approval) == {"schema", "keyId", "signature", "manifestSha256"} and
          approval["manifestSha256"] == _sha(raw) and _hex(approval["keyId"]) and
          isinstance(approval["signature"], str) and re.fullmatch("[0-9a-f]{128}", approval["signature"]), *invalid)
    key_id = approval["keyId"]
    _need(key_id not in authority["revoked"], "KEY_REVOKED", "签名密钥已撤销，已保留原安装和存档。")
    key = authority["keys"].get(key_id)
    _need(_hex(key) and _sha(bytes.fromhex(key)) == key_id and key != "0" * 64, "UNTRUSTED_KEY",
          "未找到当前作品允许使用的签名公钥。")
    node = _locked(trust.node, trust.node_sha256, "TOOL_MISMATCH", 512 * 1024**2)
    helper = distribution._file(trust.verifier, limit=8192, code="TOOL_MISMATCH")
    source = helper.read_bytes()
    canonical = source.replace(b"\r\n", b"\n")
    _need(_sha(canonical) == VERIFIER_SHA256, "TOOL_MISMATCH", "校验脚本与工具清单不一致。")
    verifier = work / "verify.mjs"
    distribution._write(verifier, canonical)
    payload = bytes.fromhex(key + approval["signature"] + approval["manifestSha256"])
    env = {k: os.environ[k] for k in ("SystemRoot", "WINDIR") if k in os.environ}
    env.update({"HOME": str(work), "TMPDIR": str(work), "TEMP": str(work), "TMP": str(work)})
    check = subprocess.run([node, "--no-addons", "--no-global-search-paths", verifier], cwd=work, env=env,
                           input=payload, capture_output=True, timeout=20,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    _need(check.returncode == 0 and check.stdout == b"verified\n", *invalid)

    def stable():
        _locked(policy_file, trust.authority_sha256, "TRUST_CHANGED")
        _locked(signature_file, _sha(signature_bytes), "SIGNATURE_INVALID")
        _locked(helper, _sha(source), "TOOL_MISMATCH")
        _locked(verifier, VERIFIER_SHA256, "TOOL_MISMATCH")
        _locked(node, trust.node_sha256, "TOOL_MISMATCH")

    stable()
    return key_id, stable


def _emit_block(stream, data):
    if stream.write(data) != len(data):
        raise UpdateError("WRITE_FAILED", "无法写入临时更新文件，请检查空间及权限。")


def _rebuild(base, package, data, staged):
    with base.open("rb") as original, staged.open("xb") as writer:
        for count, digest, offset in data["blocks"]:
            if offset is None:
                block = package.read("blocks/" + digest)
            else:
                original.seek(offset)
                block = original.read(count)
            _need(len(block) == count and _sha(block) == digest, "BLOCK_MISMATCH",
                  "补丁内容或原始数据块不匹配，请重新获取完整版本。")
            _emit_block(writer, block)
        writer.flush()
        os.fsync(writer.fileno())
    _locked(staged, data["target"]["sha256"], "TARGET_MISMATCH")


def _match(data, old, new, base, target):
    _pair(old, new)
    _need(old.host == data["host"] and old.arch == data["arch"] and old.identity["gameId"] == data["gameId"],
          "WRONG_GAME", "核对到不同的作品或运行平台，未写入。")
    _need(data["base"] == _describe(old, base), "BASE_MISMATCH", "现有版本与补丁要求不一致。")
    _need(data["target"] == _describe(new, target) and data["changes"] == _changes(old.files, new.files),
          "TARGET_MISMATCH", "新版作品或文件清单与审批版本不一致。")


def _deliver(base, base_sha256, patch, patch_sha256, trust, work, output):
    _need(output.suffix.lower() == ".zip", "INVALID_PATH", "请指定新的 ZIP 文件名。")
    patch = _locked(patch, patch_sha256, "PATCH_CHANGED", MAX_ARCHIVE + MAX_MANIFEST)
    base = _locked(base, base_sha256, "BASE_MISMATCH")
    with zipfile.ZipFile(patch) as package:
        data, raw = _patch_manifest(package)
        _need(data["base"]["sha256"] == base_sha256, "BASE_MISMATCH", "此补丁需要另一份原始游戏包。")
        signer, stable_authority = _authorize(data, raw, trust, work, "target")
        old = _source(base, base_sha256, work / "old")
        staged = work / "next.zip"
        _rebuild(base, package, data, staged)
    target_sha = data["target"]["sha256"]
    new = _source(staged, target_sha, work / "new")
    _match(data, old, new, base, staged)

    def stable():
        old.verify_stable()
        new.verify_stable()
        _locked(patch, patch_sha256, "PATCH_CHANGED", MAX_ARCHIVE + MAX_MANIFEST)
        stable_authority()

    distribution._publish(staged, output, target_sha, stable)
    return dict(phase="rebuilt", gameId=data["gameId"], signer=signer, manifestSha256=_sha(raw),
                version=new.identity["version"], artifacts=[_artifact(output, target_sha)])


def apply_delta(*, base, base_sha256, patch, patch_sha256, work, output, authority, authority_sha256,
                signature, node, node_sha256, verifier=VERIFIER, signature_sha256=None):
    trust = Trust(authority, authority_sha256, signature, node, node_sha256, verifier, signature_sha256)
    return _task(work, output, lambda scratch, out: _deliver(base, base_sha256, patch, patch_sha256, trust,
                                                            scratch, out))


def rollback(*, current, current_sha256, previous, previous_sha256, manifest, work, output, authority,
             authority_sha256, signature, node, node_sha256, verifier=VERIFIER, signature_sha256=None,
             manifest_sha256=None):
    """Explicit reverse selection. Requires the old complete archive, never a reverse patch."""
    trust = Trust(authority, authority_sha256, signature, node, node_sha256, verifier, signature_sha256)

    def restore(scratch, out):
        _need(out.suffix.lower() == ".zip", "INVALID_PATH", "请指定新的 ZIP 文件名。")
        record = distribution._file(manifest, limit=MAX_MANIFEST)
        raw = record.read_bytes()
        _need(manifest_sha256 is None or manifest_sha256 == _sha(raw),
              "INVALID_MANIFEST", "更新清单已变化，请重新选择。")
        data = _manifest(raw)
        signer, stable_authority = _authorize(data, raw, trust, scratch, "base")
        old_file = _locked(previous, previous_sha256, "BASE_MISMATCH")
        current_file = _locked(current, current_sha256, "TARGET_MISMATCH")
        old = _source(old_file, previous_sha256, scratch / "previous")
        new = _source(current_file, current_sha256, scratch / "current")
        _match(data, old, new, old_file, current_file)

        def stable():
            old.verify_stable()
            new.verify_stable()
            _locked(record, _sha(raw), "INVALID_MANIFEST")
            stable_authority()

        distribution._publish(old_file, out, previous_sha256, stable)
        return dict(phase="rolled_back", gameId=data["gameId"], signer=signer, manifestSha256=_sha(raw),
                    version=old.identity["version"], artifacts=[_artifact(out, previous_sha256)])

    return _task(work, output, restore)


def prepare_snapshot(*, archive, sha256, confirmed_sha256, confirmed_game_id, work, output=None):
    """Produce only an isolated local input. No URL, transport or credential is accepted."""
    def stage(scratch, path):
        _need(_hex(sha256) and sha256 == confirmed_sha256, "CONFIRMATION_REQUIRED", "请确认本次游戏快照摘要。")
        package = _source(archive, sha256, scratch / "review")
        _need(package.identity["gameId"] == confirmed_game_id, "CONFIRMATION_REQUIRED", "快照属于另一作品，请重新确认。")
        if path is None:
            snapshot = scratch / "snapshot"
            snapshot.mkdir(mode=0o700)
            path = snapshot / Path(archive).name
        _need(path.suffix.lower() == ".zip", "INVALID_PATH", "请指定新的 ZIP 文件名。")
        distribution._publish(Path(archive), path, sha256, package.verify_stable)
        return dict(phase="local_snapshot", gameId=confirmed_game_id, artifacts=[_artifact(path, sha256)])
    return _task(work, output, stage)


_STUDIO_INPUTS = {
    "plan": ("base", "target"), "build": ("base", "target"),
    "apply": ("base", "patch", "authority", "signature"),
    "rollback": ("base", "target", "manifest", "authority", "signature"),
    "snapshot": ("target",),
}


def _studio_run(request, stage):
    """The host supplies picker-owned inputs only. Never include a path in the IPC report."""
    action = request["action"]
    inputs = request["inputs"]
    game_id = request["gameId"]
    _need(isinstance(inputs, dict) and set(inputs) == set(_STUDIO_INPUTS[action]) and
          all(isinstance(item, dict) and set(item) == {"path", "sha256"} and _hex(item["sha256"])
              for item in inputs.values()), "INVALID_REQUEST", "请重新选择本次更新需要的文件。")
    work = Path(request["work"])
    paths = {key: Path(item["path"]) for key, item in inputs.items()}
    hashes = {key: item["sha256"] for key, item in inputs.items()}
    if action in ("plan", "build"):
        pair = dict(base=paths["base"], base_sha256=hashes["base"], target=paths["target"],
                    target_sha256=hashes["target"], work=work)
        if action == "plan":
            result = plan_update(**pair)
        else:
            result = build_delta(**pair, output=stage / "update.patch")
            _need(result["manifestSha256"] == request["planSha256"], "PLAN_CHANGED",
                  "本次差分与已核对的变更不一致，请重新比较。")
            manifest = (work / "manifest.json").read_bytes()
            _need(_sha(manifest) == result["manifestSha256"])
            signing = dict(schema=1, gameId=game_id, algorithm="Ed25519", manifestSha256=_sha(manifest),
                           signingMessageHex=result["signingMessageHex"])
            for name, data in (("manifest.json", manifest), ("signing-request.json", _encoded(signing) + b"\n")):
                distribution._write(stage / name, data)
                result["artifacts"].append(_artifact(stage / name, _sha(data)))
        # A large project can have tens of thousands of changed names. Keep
        # the complete list in the manifest, bound the preview in the UI.
        changes = result.pop("changes")
        result["changeCounts"] = {key: len(value) for key, value in changes.items()}
        result["examples"] = {key: [name[:256] for name in value[:8]] for key, value in changes.items()}
    elif action == "snapshot":
        result = prepare_snapshot(archive=paths["target"], sha256=hashes["target"],
                                  confirmed_sha256=request["confirmedSha256"], confirmed_game_id=game_id,
                                  work=work, output=stage / "player.zip")
    else:
        _need(request["authoritySha256"] == hashes["authority"], "TRUST_CHANGED",
              "所选公钥策略与独立核对的摘要不一致，请重新选择。")
        trust = dict(authority=paths["authority"], authority_sha256=request["authoritySha256"],
                     signature=paths["signature"], signature_sha256=hashes["signature"],
                     node=Path(request["node"]), node_sha256=request["nodeSha256"], work=work,
                     output=stage / "player.zip")
        if action == "apply":
            result = apply_delta(base=paths["base"], base_sha256=hashes["base"],
                                 patch=paths["patch"], patch_sha256=hashes["patch"], **trust)
        else:
            result = rollback(previous=paths["base"], previous_sha256=hashes["base"],
                              current=paths["target"], current_sha256=hashes["target"],
                              manifest=paths["manifest"], manifest_sha256=hashes["manifest"], **trust)
    _need(result["gameId"] == game_id, "WRONG_GAME", "游戏包不属于当前工程，请核对作品 ID。")
    return result


def _studio_delivery(request):
    """Release a complete set of reviewed files in one no-replace rename."""
    action = request.get("action")
    fields = {"schema", "action", "gameId", "inputs", "work"}
    if action != "plan":
        fields.update(("destination", "parentId"))
    if action == "build":
        fields.add("planSha256")
    elif action == "snapshot":
        fields.add("confirmedSha256")
    elif action in ("apply", "rollback"):
        fields.update(("authoritySha256", "node", "nodeSha256"))
    _need(isinstance(action, str) and action in _STUDIO_INPUTS and set(request) == fields,
          "INVALID_REQUEST", "请通过构建中心重新选择本次操作和文件。")
    if action == "plan":
        return _studio_run(request, None)
    destination = distribution._fresh(request["destination"], "OUTPUT_EXISTS")
    parent = destination.parent
    _need(_hex(request["parentId"]), "LOCATION_CHANGED", "请重新选择输出位置。")
    studio_export._expect_folder(parent.stat(), request["parentId"])
    prefix = ".caesura-update-"
    stage = _reserve_output_directory(parent, prefix)
    owner = stage.stat()
    try:
        result = _studio_run(request, stage)
        files = result["artifacts"]
        _need({p.name for p in stage.iterdir()} == {item["name"] for item in files})
        for item in files:
            _locked(stage / item["name"], item["sha256"], "VERIFY_FAILED", MAX_ARCHIVE + MAX_MANIFEST)
        for role, item in request["inputs"].items():
            _locked(item["path"], item["sha256"], "TRUST_CHANGED" if role == "authority" else "INPUT_CHANGED",
                    MAX_ARCHIVE + MAX_MANIFEST)
        studio_export._expect_folder(parent.stat(), request["parentId"])
        _need(os.path.samestat(owner, stage.lstat()), "LOCATION_CHANGED", "暂存位置已变化，请重新生成。")
        distribution._fresh(destination, "OUTPUT_EXISTS")
        studio_export._publish_project(stage, destination)
        return result
    except BaseException:
        studio_export.remove_stage(stage, parent, (owner.st_dev, owner.st_ino), prefix)
        raise


def _studio_command():
    try:
        raw = sys.stdin.buffer.read(256 * 1024 + 1)
        _need(len(raw) <= 256 * 1024, "INVALID_REQUEST", "输入路径过长。")
        return _studio_delivery(_parse(raw, "INVALID_REQUEST"))
    except distribution.DistributionError as error:
        raise UpdateError(error.code, str(error)) from error
    except studio_export.ProjectError as error:
        raise UpdateError(error.code, "请重新选择支持无覆盖写入的本机文件夹。") from error
    except (BuildError, OSError, KeyError, TypeError, ValueError, OverflowError) as error:
        raise UpdateError("UPDATE_FAILED", "无法生成更新，请核对所选文件、权限与可用空间。") from error


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(required=True)
    commands.add_parser("studio", help="Process one host-approved operation from stdin").set_defaults(handler=_studio_command)
    for verb, handler, fields in (
        ("plan", plan_update, "base base_sha256 target target_sha256"),
        ("build", build_delta, "base base_sha256 target target_sha256 output"),
        ("apply", apply_delta, "base base_sha256 patch patch_sha256 output"),
        ("rollback", rollback, "current current_sha256 previous previous_sha256 manifest output"),
        ("snapshot", prepare_snapshot, "archive sha256 confirmed_sha256 confirmed_game_id"),
    ):
        command = commands.add_parser(verb)
        command.set_defaults(handler=handler)
        if verb in ("apply", "rollback"):
            fields += " authority authority_sha256 signature node node_sha256"
            command.add_argument("--verifier", type=Path, default=VERIFIER)
        for name in ("work " + fields).split():
            kind = str if name.endswith("sha256") or name == "confirmed_game_id" else Path
            command.add_argument("--" + name.replace("_", "-"), type=kind, required=True)
    options = vars(parser.parse_args(argv))
    action = options.pop("handler")
    try:
        result = action(**options)
    except UpdateError as error:
        result = {"ok": False, "sent": False, "code": error.code, "message": str(error)}
    sys.stdout.buffer.write(_encoded(result) + b"\n")
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
