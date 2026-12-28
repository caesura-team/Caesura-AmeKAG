#!/usr/bin/env python3
"""Build one native player distribution from an independently pinned author ZIP.

The caller owns --work and the publication parent. Only a fresh output name
is accepted. No checkout binary, game program or project build hook is run.
Package assembly and actual installed-player acceptance are separate results.
"""
from __future__ import annotations

import argparse
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import stat
import struct
import subprocess
import sys
import tempfile
import unicodedata
import zipfile
import zlib

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from caesura_build import (BuildError, _lua_str, _no_output_links, _player_module,
                           _check_player_file, player_file_allowed, _publish_outputs)
from package_verification import (PackageVerificationError, _name, _sha256_file, inspect_inventory,
                                  prepare_package, verify_stable)
from studio_game_identity import validate_identity
from studio_player_icons import PlayerIcon


ROOT = Path(__file__).resolve().parents[1]
FORMATS = {
    "windows-installer": ("win32", "Windows", ".exe"),
    "linux-appimage": ("linux", "Linux", ".AppImage"),
    "macos-dmg": ("darwin", "Darwin", ".dmg"),
}
# Derived from the editor lock's electron-builder tool archives. The pins
# cover all compiler support files (stubs, includes, plugins), not just the
# launcher. Nothing is downloaded and there is no fallback to a PATH tool.
# nsis-3.0.4.1.7z sha256 9877df902530f96357d13a7a31ae2b9df67f48b11ffc9a1700a7c961574ec5fa
NSIS_TREE = "ad7c01ba23a464c82c94d854694fe1c9ed7b22366219009d97c0e868b8b0d171"
NSIS_SYSTEM = "3eb38ae99653a7dbc724132ee240f6e5c4af4bfe7c01d31d23faf373f9f2eaca"
NSIS_FILES = {
    "Bin/makensis.exe": "e277b7378931b74392015f5ad6b1d744dcd8a347baa4480350a75ebeab8d8e3d",
    "Bin/zlib1.dll": "c78eab41b346598736be1196eb949660b710356ad83204f6ef5bf9585c94731e",
    "Plugins/x86-unicode/System.dll": NSIS_SYSTEM,
    "Stubs/zlib-x86-unicode": "aed7cb7405345d69121485184cf59b608686e144a19f5cf579b1adf5d97f7328",
    "Stubs/zlib-x86-ansi": "f0825315e149c26ae69245ffb50858c53290f0dd44204c5a590079b3babab0fc",
    "Stubs/uninst": "ba82bb5d90262417a18cec6631bbd8b880020eb159b45f264a9145196dfb8f3a",
    "COPYING": "3c8de989f6504d52f5f8dfafedb6668cd47201f5d01f1319570727c091425dd6",
}
NSIS_MINIMAL_TREE = "f75eeca3e2803fc1a26328b7338a1eea9618e723e3d893041b6d020f134674f1"
# nsis-resources-3.4.1.7z, plugins/x86-unicode/StdUtils.dll
STDUTILS = "b72e9013a6204e9f01076dc38dabbf30870d44dfc66962adbf73619d4331601e"
# appimage-12.0.1.7z sha256 d12ff7eb8f1d1ec4652ca5237a7fbdca33acc0c758045636feca62dc6ecb8ec4
APPIMAGE = {
    "x64": ("716ffd8fd6fe7137bde1d497f000204df34ebf9b4497b3cae60a9f67cdb54143",
            "24da8e0e149b7211cbfb00a545189a1101cb18d1f27d4cfc1895837d2c30bc30"),
    "arm64": ("c3c91194bdcf4a1ae578274537a9efa58a0da6c86aea32ac1e81f940e288c1e0",
              "207f8955500cfe8dd5b824ca7514787c023975e083b0269fc14600c380111d85"),
}
LAYOUT = "71da274debf97fde2a18d50baf3634160d3bd16f3c87dfd94775b82a2f43a8f5"


class DistributionError(RuntimeError):
    def __init__(self, code, message):
        self.code = code
        super().__init__(message)


def _need(ok, code="INVALID_PLAYER", message="作者 ZIP 不完整或内容与生成清单不符，请重新导出正式游戏。"):
    if not ok:
        raise DistributionError(code, message)


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _json(path, limit=8 * 1024 * 1024):
    def unique(pairs):
        obj = dict(pairs)
        _need(len(obj) == len(pairs))
        return obj

    _need(0 < path.stat().st_size <= limit)
    data = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique)
    _need(isinstance(data, dict))
    return data


def _file(path, *, limit=None, code="INVALID_PATH"):
    path = Path(path)
    try:
        _need(path.is_absolute() and ".." not in path.parts, code, "请使用绝对路径，不能跳转到上层目录。")
        _no_output_links(path)
        info = path.lstat()
        _need(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and 0 < info.st_size and
              (limit is None or info.st_size <= limit), code, "输入文件为空、过大、已重定向或并非独立普通文件。")
    except (OSError, BuildError) as error:
        raise DistributionError(code, "无法安全读取输入文件，请检查位置、链接和权限。") from error
    return path


def _fresh(path, code):
    path = Path(path)
    try:
        _need(path.is_absolute() and path.name and ".." not in path.parts and path.parent.is_dir(),
              "INVALID_PATH", "请指定一个现有本地目录下的全新绝对路径。")
        _no_output_links(path.parent)
        _need(not os.path.lexists(path), code, "目标已存在，请选择未使用的新位置。")
    except (OSError, BuildError) as error:
        raise DistributionError("INVALID_PATH", "无法核对输出目录，请检查权限和链接。") from error
    return path


def _architecture(path, host):
    with path.open("rb") as stream:
        header = stream.read(64)
        _need(len(header) == 64)
        if host == "Windows":
            offset = int.from_bytes(header[60:64], "little")
            _need(header.startswith(b"MZ") and 0 < offset < 1024 * 1024)
            stream.seek(offset)
            signature = stream.read(6)
            _need(signature.startswith(b"PE\0\0"))
            machine = {0x8664: "x64", 0xaa64: "arm64"}.get(int.from_bytes(signature[4:6], "little"))
        elif host == "Linux":
            _need(header[:6] == b"\x7fELF\x02\x01")
            machine = {62: "x64", 183: "arm64"}.get(int.from_bytes(header[18:20], "little"))
        else:
            _need(host == "Darwin" and header.startswith(b"\xcf\xfa\xed\xfe"))
            machine = {0x01000007: "x64", 0x0100000c: "arm64"}.get(int.from_bytes(header[4:8], "little"))
    _need(machine, "TARGET_UNSUPPORTED", "目前支持对应平台的 x64 和 arm64 单架构玩家。")
    return machine


@dataclass(frozen=True)
class PlayerSource:
    root: Path
    sha256: str
    host: str
    arch: str
    identity: dict
    engine: str
    libraries: tuple[str, ...]
    entry: str
    boot: str
    files: dict[str, str]
    preparation: dict

    def verify_stable(self):
        try:
            verify_stable(self.preparation)
        except (PackageVerificationError, OSError) as error:
            raise DistributionError("SOURCE_CHANGED", "构建中原 ZIP 或已校验的暂存游戏发生变化，未发布。") from error


def _allowed(name, project, top):
    if name in top:
        return True
    path = Path(name)
    if path.parts[0] == "scripts":
        return player_file_allowed(path) and _player_module(path.relative_to("scripts"))
    if path.parts[0] == "cache":
        return path.parent == Path("cache/ksc") and path.suffix == ".ksc"
    if path.parts[0] == "shaders":
        return path.suffix.lower() in {".metallib", ".metal", ".bin", ".glsl", ".frag", ".vert"}
    if path.parts[0] == "projects":
        return (len(path.parts) >= 3 and path.parts[1] == project and
                player_file_allowed(Path(*path.parts[2:])))
    return path.parts[0] == "assets" and player_file_allowed(path)


def _validate(root, fingerprint, prepared):
    inventory = inspect_inventory(root)["entries"]
    _need(all(record["type"] in ("directory", "file") for record in inventory))
    files = {r["path"]: r["sha256"] for r in inventory if r["type"] == "file"}
    ledger = _json(root / ".caesura-output.json", 32 * 1024 * 1024)
    _need(set(ledger) == {"schema", "kind", "files", "directories"} and
          type(ledger["schema"]) is int and ledger["schema"] == 1 and
          ledger["kind"] == "caesura-native-output" and ledger["files"] ==
          {name: value for name, value in files.items() if name != ".caesura-output.json"})
    # The native ZIP intentionally omits empty directories. Never turn an
    # untrusted ledger-only name into a new folder.
    folders = ledger["directories"]
    _need(isinstance(folders, list) and all(_name(n) == n for n in folders) and len(folders) == len(set(folders)))
    _need({r["path"] for r in inventory if r["type"] == "directory"} <= set(folders))
    info = _json(root / "BUILD-INFO.json")
    _need(info["kind"] == "caesura-game-only" and type(info["schema"]) is int and info["schema"] == 1
          and info["dev_mode"] is False)
    host = info["host"]["os"]
    engine = info["engine_binary"]
    _need(host in ("Linux", "Windows", "Darwin") and engine ==
          ("CaesuraAmeKAG.exe" if host == "Windows" else "CaesuraAmeKAG"))
    identity = validate_identity(info["identity"], required=True)
    profile = _json(root / "caesura.game.json", 16384)
    _need(type(profile.get("schema")) is int and info["identity"] == identity and
          profile == {"schema": 1, **identity}, "INVALID_IDENTITY", "作品身份与构建记录不一致。")
    project = info["game"]
    _need(_name(project) == project and "/" not in project)
    entry, boot = info["entry_scene"], info["boot_script"]
    base = "projects/" + project + "/"
    _need(boot == base + "caesura-boot.lua" and _name(entry) == entry and entry.startswith(base) and
          entry.lower().endswith((".ksn", ".ks")) and entry in files and boot in files)
    project_info = _json(root / base / "caesura.project.json", 2 * 1024 * 1024)
    _need(validate_identity(project_info, required=True) == identity, "INVALID_IDENTITY", "项目身份与玩家身份不一致。")
    _need(isinstance(info["runtime_libs"], list))
    libraries = tuple(info["runtime_libs"])
    ext = {"Windows": r"\.dll", "Linux": r"\.so(?:\.[0-9]+)*", "Darwin": r"\.dylib"}[host]
    _need(len(libraries) == len(set(libraries)) and all(
        re.fullmatch(r"[a-zA-Z0-9_.+-]+" + ext, lib, re.I) and lib in files for lib in libraries))
    top = {engine, *libraries, "BUILD-INFO.json", "HOW-TO-PLAY.txt", "caesura.game.json", ".caesura-output.json"}
    required = top | {"scripts/config.lua", "scripts/kag/init.lua", "assets/fonts/NotoSansCJKsc-Regular.otf"}
    _need(required.issubset(files) and all((root / name).stat().st_size for name in required | {entry, boot}))
    for name in files:
        _need(_allowed(name, project, top), "UNEXPECTED_FILE",
              "包中含未获准的开发工具、私有文件或未知格式，请重新导出游戏。")
        if name.startswith(("projects/", "assets/", "scripts/")):
            _check_player_file(root / name, name)
    capabilities = info["capabilities"]
    _need(capabilities["passed"] is True and capabilities["profile"]["binary_sha256"] == files[engine])
    config = (root / "scripts/config.lua").read_text(encoding="utf-8")
    shim = (root / boot).read_text(encoding="utf-8")
    _need(re.findall(r"(?m)^config\.dev_mode\s*=\s*(\w+)", config) == ["false"])
    _need(re.findall(r'(?m)^config\.entry_script\s*=\s*("[^"\n]+")', config) == [_lua_str("../" + boot)])
    _need(re.findall(r'(?m)^local STORY_PATH\s*=\s*("[^"\n]+")', shim) == [_lua_str(entry)])
    _need(re.findall(r'(?m)^local GAME_ROOT\s*=\s*("[^"\n]+")', shim) == [_lua_str(base[:-1])])
    return PlayerSource(root, fingerprint, host, _architecture(root / engine, host), identity, engine,
                        libraries, entry, boot, files, prepared)


def prepare_source(archive, sha256, work):
    archive = _file(archive, code="INVALID_ARCHIVE")
    work = _fresh(work, "WORK_EXISTS")
    try:
        _need(archive.suffix.casefold() == ".zip" and isinstance(sha256, str) and
              re.fullmatch("[0-9a-f]{64}", sha256) and _sha256_file(archive) == sha256,
              "SOURCE_CHANGED", "ZIP 的 SHA-256 与本次构建回执不符。")
        with zipfile.ZipFile(archive) as package:
            members = package.infolist()
            _need(1 <= len(members) <= 50000 and sum(m.file_size for m in members) <= 8 * 1024**3)
            # Users can rename a download. Keep the single verified internal
            # root as its identity rather than relying on the ZIP basename.
            top = members[0].filename.partition("/")[0]
            _need(_name(top) == top)
            for member in members:
                mode = member.external_attr >> 16
                _need(member.orig_filename == member.filename and not member.is_dir() and
                      stat.S_IFMT(mode) in (0, stat.S_IFREG) and not member.flag_bits & 1 and
                      member.filename.startswith(top + "/") and _name(member.filename) == member.filename)
        prepared = prepare_package(archive, work, expected_sha256=sha256)
        root = Path(prepared["package_path"]) / top
        return _validate(root, sha256, prepared)
    except (BuildError, OSError, RuntimeError, ValueError, KeyError, TypeError, OverflowError, zipfile.BadZipFile) as error:
        if isinstance(error, DistributionError):
            raise
        raise DistributionError("INVALID_PLAYER", "请使用包含作品身份、启动脚本和完整清单的原生玩家 ZIP。") from error


def _display_file(identity):
    stem = re.sub(r'[\\/:*?"<>|$]', "_", identity["name"])[:42].strip(" .")
    return (stem or "Game") + " (" + identity["gameId"][:8] + ")"


def _nsis_string(value):
    # Reject preprocessor syntax even inside quotes. No project value is
    # ever used for a source filename, command, macro, label or include.
    _need(len(value.encode("utf-16le")) <= 360 and not re.search(r'[$"\x00-\x1f\x7f]', value),
          "UNSAFE_FILENAME", "安装路径太长或包含 NSIS 特殊字符，请缩短文件名并移除美元符号。")
    return value


def _win_guard(folder, fail, create=False):
    lines = []
    if create:
        lines.extend(['ClearErrors', f'CreateDirectory "{folder}"', f'IfErrors {fail}'])
    return lines + [
        f'StrCpy $0 "{folder}"',
        "System::Call 'kernel32::GetFileAttributesW(w r0) i.r1'",
        'IntOp $1 $1 & 0x410',  # directory and not a reparse point
        'IntCmp $1 0x10 +2', f'Goto {fail}',
    ]


def _win_digest(file):
    return ['Push "SHA2-256"', f'Push "{file}"', 'StdUtils::HashFile /NOUNLOAD', 'Pop $2']


def windows_script(package, icon_sha256=None):
    """Unicode, current-user, versioned install with per-file verification.

    Installation never recursively removes an older build. Uninstall only
    removes files with their original hashes inside this exact installation.
    """
    title = _nsis_string(_display_file(package.identity))
    game = package.identity["gameId"]
    version = package.identity["version"]
    build = package.sha256[:16]
    owner = "CaesuraGame-" + game + "-" + build
    programs = r"$LOCALAPPDATA\Programs"
    vendor = programs + r"\Caesura"
    product = vendor + "\\" + game
    destination = product + "\\" + build
    regkey = r"Software\Microsoft\Windows\CurrentVersion\Uninstall" + "\\" + owner
    shortcut = "$SMPROGRAMS\\" + title + " " + version + " " + build[:8] + ".lnk"
    files = [(name, f"payload\\{i:06}.bin", package.files[name]) for i, name in enumerate(sorted(package.files))]
    if icon_sha256:
        files.append(("player.ico", "player.ico", icon_sha256))
    lines = [
        "Unicode true", "RequestExecutionLevel user", "SetCompressor /FINAL zlib", "SetDatablockOptimize off",
        "ShowInstDetails show", "ShowUninstDetails show", 'OutFile "caesura-game.exe"', 'Icon "player.ico"',
        'UninstallIcon "player.ico"', '!addplugindir /x86-unicode "plugins"', f'Name "{title} {version}"',
        f'InstallDir "{destination}"', 'Var Stage', 'Page instfiles', 'UninstPage uninstConfirm',
        'UninstPage instfiles', 'Section "Install"', 'SetShellVarContext current', 'SetOverwrite off',
        f'StrCpy $INSTDIR "{destination}"', 'StrCpy $Stage "$INSTDIR.partial"', 'ClearErrors',
    ]
    for directory in (programs, vendor, product):
        lines.extend(_win_guard(directory, "blocked", create=True))
    lines.extend([
        'IfFileExists "$INSTDIR" blocked', f'IfFileExists "{shortcut}" blocked',
        'StrCpy $0 "$Stage"', "System::Call 'kernel32::CreateDirectoryW(w r0, p 0) i.r1'",
        'IntCmp $1 0 blocked', 'ClearErrors',
    ])
    directories = set()
    for relative, source, digest in files:
        native = _nsis_string(relative.replace("/", "\\"))
        for parent in Path(relative).parents:
            if str(parent) != ".":
                directories.add(str(parent).replace("/", "\\"))
        filename = native.rsplit("\\", 1)[-1]
        subdir = native[:-len(filename)].rstrip("\\")
        path = "$Stage" + ("\\" + subdir if subdir else "")
        lines.extend([f'SetOutPath "{path}"', 'IfErrors blocked', f'File "/oname={filename}" "{source}"',
                      'IfErrors blocked', *_win_digest("$Stage\\" + native), f'StrCmp $2 "{digest}" +2',
                      'Goto blocked'])
    lines.extend([
        r'WriteUninstaller "$Stage\Uninstall.exe"', 'IfErrors blocked', 'SetOutPath "$LOCALAPPDATA"',
        'Rename "$Stage" "$INSTDIR"', 'IfErrors blocked', 'SetOutPath "$INSTDIR"',
        f'CreateShortcut "{shortcut}" "$INSTDIR\\{package.engine}" "" "$INSTDIR\\player.ico"',
        'IfErrors blocked', f'WriteRegStr HKCU "{regkey}" "DisplayName" "{title}"',
        f'WriteRegStr HKCU "{regkey}" "DisplayVersion" "{version}"',
        f'WriteRegStr HKCU "{regkey}" "InstallLocation" "$INSTDIR"',
        f'WriteRegStr HKCU "{regkey}" "UninstallString" \'\"$INSTDIR\\Uninstall.exe\"\'',
        f'WriteRegStr HKCU "{regkey}" "DisplayIcon" "$INSTDIR\\player.ico"',
        'IfErrors blocked', 'Goto done', 'blocked:', 'SetErrorLevel 1',
        'Abort "This build already exists or could not be verified. Existing versions and saves were retained."',
        'done:', 'SectionEnd', 'Section "Uninstall"', 'SetShellVarContext current',
        f'StrCmp $INSTDIR "{destination}" +2', 'Goto unsafe',
        f'ReadRegStr $1 HKCU "{regkey}" "InstallLocation"', 'StrCmp $1 $INSTDIR +2', 'Goto unsafe',
    ])
    for directory in (programs, vendor, product, "$INSTDIR"):
        lines.extend(_win_guard(directory, "unsafe"))
    for folder in sorted(directories):
        # Check all ancestors before deleting even the first byte.
        lines.extend(_win_guard("$INSTDIR\\" + folder, "unsafe"))
    for relative, _, digest in files:
        file = "$INSTDIR\\" + relative.replace("/", "\\")
        lines.extend([*_win_digest(file), f'StrCmp $2 "{digest}" 0 +2', f'Delete "{file}"'])
    for folder in sorted(directories, reverse=True):
        lines.append(f'RMDir "$INSTDIR\\{folder}"')
    lines.extend([
        f'Delete "{shortcut}"', f'DeleteRegKey HKCU "{regkey}"', 'Delete "$INSTDIR\\Uninstall.exe"',
        'RMDir "$INSTDIR"', 'Goto removed', 'unsafe:', 'SetErrorLevel 1',
        'Abort "The selected installation changed. Files have been retained."', 'removed:', 'SectionEnd',
    ])
    return "\r\n".join(lines) + "\r\n"


def linux_desktop(package):
    title = package.identity["name"].replace("\\", "\\\\")
    identifier = "com.caesura.game." + package.identity["gameId"]
    return ("[Desktop Entry]\nType=Application\nName=" + title + "\nIcon=" + identifier +
            "\nExec=AppRun\nTerminal=false\nCategories=Game;RolePlaying;\n")


APP_RUN = b'''#!/bin/sh
PATH=/usr/bin:/bin
export PATH
APPDIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)" || exit 1
cd "$APPDIR" || exit 1
unset CAESURA_RESOURCE_ROOT LUA_INIT LUA_INIT_5_4 LUA_PATH LUA_CPATH
export LD_LIBRARY_PATH="$APPDIR"
exec "$APPDIR/CaesuraAmeKAG" --resource-root "$APPDIR" "$@"
'''


def apple_metadata(package):
    identity = package.identity
    version = re.match(r"v?([0-9]+(?:\.[0-9]+){0,2})", identity["version"])
    _need(version, "INVALID_VERSION", "macOS 版本号请以数字开头，例如 1.2.0。")
    number = version.group(1)
    info = {
        "CFBundleName": identity["name"], "CFBundleDisplayName": identity["name"],
        "CFBundleIdentifier": "com.caesura.game." + identity["gameId"],
        "CFBundleExecutable": package.engine, "CFBundleShortVersionString": number, "CFBundleVersion": number,
        "CaesuraGameVersion": identity["version"], "CFBundlePackageType": "APPL",
        "CFBundleInfoDictionaryVersion": "6.0", "NSHighResolutionCapable": True,
        "CFBundleIconFile": "Game.icns", "LSApplicationCategoryType": "public.app-category.games",
    }
    launch = dict(schema=1, gameId=identity["gameId"], entry=package.entry, boot=package.boot,
                  sourceSha256=package.sha256)
    return info, launch


def finder_layout(app_name):
    # In this exact checked-in, one-node layout the two final Iloc records
    # are followed only by free space. Keep the allocator, node count,
    # Finder window, icon positions and native light/dark background intact.
    template = ROOT / "cmake/macos/CaesuraFinder.dsstore"
    data = _file(template, limit=65536, code="TOOLS_NOT_FOUND").read_bytes()
    _need(_sha(data) == LAYOUT, "TOOL_MISMATCH", "Finder 布局模板校验失败。")

    def location(name, x):
        text = name.encode("utf-16be")
        return (struct.pack(">I", len(text) // 2) + text + b"Ilocblob" +
                struct.pack(">IIIII", 16, x, 112, 0xffffffff, 0xffff0000))

    old = location("Applications", 404) + location("Caesura.app", 136)
    index = data.find(old)
    _need(index > 0 and not any(data[index + len(old):]), "TOOL_MISMATCH", "Finder 模板结构不符。")
    names = [("Applications", 404), (unicodedata.normalize("NFD", app_name), 136)]
    new = b"".join(location(n, x) for n, x in sorted(names, key=lambda pair: pair[0].casefold()))
    _need(index + len(new) < 12288)
    return (data[:index] + new).ljust(len(data), b"\0")


def _write(path, data, executable=False):
    with path.open("xb") as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())
    if executable:
        path.chmod(0o755)


def _copy(source, destination, digest):
    destination.parent.mkdir(exist_ok=True, parents=True)
    with source.open("rb") as reader, destination.open("xb") as writer:
        shutil.copyfileobj(reader, writer)
    _need(_sha256_file(destination) == digest, "SOURCE_CHANGED", "复制时文件摘要发生变化。")


def _tool(source, target, expected):
    source = _file(source, code="TOOLS_NOT_FOUND")
    _need(_sha256_file(source) == expected, "TOOL_MISMATCH", "安装包工具版本不匹配，请重新运行工具体检。")
    _copy(source, target, expected)
    if os.name != "nt":
        target.chmod(0o700)
    return target


def _tool_folder(root):
    _need(root is not None, "TOOLS_NOT_FOUND", "请配置已认证的本机安装包工具集。")
    root = Path(root)
    try:
        _no_output_links(root)
        _need(root.is_absolute() and ".." not in root.parts and root.is_dir(),
              "TOOLS_NOT_FOUND", "安装包工具目录不可用。")
    except (OSError, BuildError) as error:
        raise DistributionError("TOOL_MISMATCH", "工具目录发生变化或包含重定向。") from error
    return root


def _nsis_hash(root):
    inventory = inspect_inventory(root)
    _need(not any(item["type"] == "symlink" for item in inventory["entries"]),
          "TOOL_MISMATCH", "NSIS 目录包含重定向。")
    hashes = {item["path"]: item["sha256"] for item in inventory["entries"] if item["type"] == "file"}
    return _sha(json.dumps(hashes, sort_keys=True, separators=(",", ":")).encode())


def _run(work, label, command, *, cwd=None, extra=None, timeout=180):
    # Project-defined PATH, dynamic-loader and compiler environment overrides
    # never reach the trusted tools. Full logs stay in the private attempt.
    temporary = work / "temp"
    temporary.mkdir(exist_ok=True)
    env = {key: os.environ[key] for key in ("SystemRoot", "WINDIR", "COMSPEC") if key in os.environ}
    env.update({"HOME": str(temporary), "TMPDIR": str(temporary), "TEMP": str(temporary),
                "TMP": str(temporary), "LC_ALL": "C", "LANG": "C",
                "PATH": str(Path(env["SystemRoot"]) / "System32") if os.name == "nt" else "/usr/bin:/bin"})
    env.update(extra or {})
    log = work / (label + ".log")
    try:
        with log.open("xb") as stream:
            result = subprocess.run([str(arg) for arg in command], cwd=cwd or work, env=env,
                                    stdin=subprocess.DEVNULL, stdout=stream, stderr=subprocess.STDOUT,
                                    timeout=timeout, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except (OSError, subprocess.TimeoutExpired) as error:
        raise DistributionError("TOOL_FAILED", f"工具未完成，请检查 {log.name}。") from error
    _need(result.returncode == 0, "TOOL_FAILED", f"安装包工具返回错误 {result.returncode}，请检查 {log.name}。")


def verify_windows_payload(path, files, icon_digest):
    """Verify our pinned NSIS format without running an installer.

    SetDatablockOptimize is disabled and compression is non-solid zlib.
    A compiler/format change must be reviewed rather than silently passing
    an executable merely because it starts with a PE header.
    """
    def valid(condition):
        _need(condition, "VERIFY_FAILED", "NSIS 安装器结构、校验和或实际文件摘要不符。")

    try:
        size = path.stat().st_size
        with path.open("rb") as stream:
            header = stream.read(min(size, 2 * 1024 * 1024))
            valid(header.startswith(b"MZ") and files)
            start = next((offset for offset in range(512, len(header) - 27, 512)
                          if header[offset + 4:offset + 20] == b"\xef\xbe\xad\xdeNullsoftInst" and
                          struct.unpack_from("<I", header, offset + 24)[0] == size - offset), None)
            valid(start is not None)
            header_size = struct.unpack_from("<I", header, start + 20)[0]
            stream.seek(512)
            remaining = size - 516
            checksum = 0
            while remaining > 0:
                chunk = stream.read(min(remaining, 1024 * 1024))
                valid(chunk)
                checksum = zlib.crc32(chunk, checksum)
                remaining -= len(chunk)
            valid(stream.read(4) == struct.pack("<I", checksum))
            stream.seek(start + 28)
            # Two locked plugins are embedded when first referenced. The
            # icon patch and uninstaller form the final two private blocks.
            expected = [None, NSIS_SYSTEM, files[0], STDUTILS, *files[1:], icon_digest, None, None]
            for index, required in enumerate(expected):
                field = struct.unpack("<I", stream.read(4))[0]
                remaining = field & 0x7fffffff
                valid(stream.tell() + remaining <= size - 4)
                inflate = zlib.decompressobj(-15) if field & 0x80000000 else None
                digest, count = hashlib.sha256(), 0
                while remaining:
                    chunk = stream.read(min(remaining, 32768))
                    valid(chunk)
                    remaining -= len(chunk)
                    while chunk:
                        raw = inflate.decompress(chunk, 1024 * 1024) if inflate else chunk
                        chunk = inflate.unconsumed_tail if inflate else b""
                        digest.update(raw)
                        count += len(raw)
                        valid(count <= 2 * 1024**3)
                valid(not inflate or (inflate.eof and not inflate.unused_data))
                if not index:
                    valid(count == header_size)
                valid(digest.hexdigest() == required if required else count > 0)
            valid(stream.tell() == size - 4)
    except (OSError, struct.error, zlib.error) as error:
        raise DistributionError("VERIFY_FAILED", "安装器内容已截断或压缩数据无效。") from error


def _windows(package, work, icon, tools, plugin, checks):
    tools = _tool_folder(tools)
    tool_hash = _nsis_hash(tools)
    _need(tool_hash in (NSIS_TREE, NSIS_MINIMAL_TREE), "TOOL_MISMATCH", "NSIS 工具集与锁定版本不一致。")
    _need(plugin, "TOOLS_NOT_FOUND", "缺少已认证的 NSIS 文件校验插件 StdUtils.dll。")
    plugin_copy = _tool(plugin, work / "plugins/StdUtils.dll", STDUTILS)
    locked = work / "nsis"
    for name, digest in NSIS_FILES.items():
        _tool(tools / name, locked / name, digest)
    _need(_nsis_hash(locked) == NSIS_MINIMAL_TREE, "TOOL_MISMATCH", "复制 NSIS 工具集时内容发生变化。")
    image = icon.ico()
    _write(work / "player.ico", image)
    script = windows_script(package, _sha(image)).encode("utf-8-sig")
    _write(work / "installer.nsi", script)
    for i, (name, digest) in enumerate(sorted(package.files.items())):
        _copy(package.root / name, work / "payload" / f"{i:06}.bin", digest)
    package.verify_stable()
    _run(work, "makensis", [locked / "Bin/makensis.exe", "/NOCONFIG", "/V3", "/WX", "installer.nsi"],
         extra={"NSISDIR": str(locked)}, timeout=600)
    _need(_nsis_hash(locked) == NSIS_MINIMAL_TREE and _nsis_hash(tools) == tool_hash and
          _sha256_file(plugin_copy) == STDUTILS and
          (work / "installer.nsi").read_bytes() == script and (work / "player.ico").read_bytes() == image,
          "TOOL_MISMATCH", "编译期间安装工具或模板发生变化。")
    digests = [package.files[name] for name in sorted(package.files)]
    for i, digest in enumerate(digests):
        _need(_sha256_file(work / "payload" / f"{i:06}.bin") == digest, "SOURCE_CHANGED", "安装文件已变化。")
    output = _file(work / "caesura-game.exe", code="VERIFY_FAILED")
    verify_windows_payload(output, digests, _sha(image))
    checks.update(nsisTreeSha256=tool_hash, compilerTreeSha256=NSIS_MINIMAL_TREE,
                  stdUtilsSha256=STDUTILS, installerTemplateSha256=_sha(script),
                  payload="verified", embeddedFiles=len(digests), install="not_run", signature="unsigned")
    return output


def _file_map(root):
    entries = inspect_inventory(root)["entries"]
    _need(all(item["type"] in ("directory", "file") for item in entries), "VERIFY_FAILED", "安装内容中出现未知链接。")
    return {item["path"]: item["sha256"] for item in entries if item["type"] == "file"}


def _linux(package, work, icon, tools, checks):
    tools = _tool_folder(tools)
    host = {"x86_64": "x64", "aarch64": "arm64"}.get(os.uname().machine)
    _need(package.arch == host and host in APPIMAGE, "HOST_UNSUPPORTED", "AppImage 需在对应架构的 Linux 上生成。")
    mk_hash, runtime_hash = APPIMAGE[host]
    builder = _tool(tools / f"linux-{host}/mksquashfs", work / "mksquashfs", mk_hash)
    runtime = _tool(tools / f"runtime-{host}", work / "runtime", runtime_hash)
    directory = work / "AppDir"
    directory.mkdir(mode=0o700)
    for name, digest in package.files.items():
        _copy(package.root / name, directory / name, digest)
    (directory / package.engine).chmod(0o755)
    desktop = linux_desktop(package).encode("utf-8")
    identifier = "com.caesura.game." + package.identity["gameId"]
    icon_png = icon.png(256)
    for relative, data in (
            ("AppRun", APP_RUN), (identifier + ".desktop", desktop),
            (f"usr/share/applications/{identifier}.desktop", desktop),
            (identifier + ".png", icon_png), (".DirIcon", icon_png),
            (f"usr/share/icons/hicolor/256x256/apps/{identifier}.png", icon_png)):
        path = directory / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        _write(path, data, executable=relative == "AppRun")
    expected = _file_map(directory)
    _need(expected.items() >= package.files.items(), "SOURCE_CHANGED", "AppDir 与已核对的 ZIP 不一致。")
    package.verify_stable()
    squashfs = work / "player.squashfs"
    _run(work, "mksquashfs", [builder, directory, squashfs, "-noappend", "-no-progress",
                               "-no-xattrs", "-all-root", "-comp", "xz", "-processors", "1"], timeout=600)
    output = work / "player.AppImage"
    with squashfs.open("rb") as payload, runtime.open("rb") as start, output.open("xb") as writer:
        _need(payload.read(4) == b"hsqs" and start.read(11)[8:] == b"AI\x02", "VERIFY_FAILED",
              "AppImage 运行头或 SquashFS 无效。")
        payload.seek(0)
        start.seek(0)
        shutil.copyfileobj(start, writer)
        shutil.copyfileobj(payload, writer)
        writer.flush()
        os.fsync(writer.fileno())
    output.chmod(0o755)
    with output.open("rb") as stream:
        _need(_sha(stream.read(runtime.stat().st_size)) == runtime_hash and
              hashlib.file_digest(stream, "sha256").hexdigest() == _sha256_file(squashfs),
              "VERIFY_FAILED", "AppImage 合并后回读校验失败。")
    # The pinned runtime's extraction mode never starts the game's AppRun.
    before = _sha256_file(output)
    _run(work, "extract", [output, "--appimage-extract"], timeout=300)
    extracted = work / "squashfs-root"
    _need(_sha256_file(output) == before and _file_map(extracted) == expected == _file_map(directory) and
          all(os.access(extracted / leaf, os.X_OK) for leaf in ("AppRun", package.engine)),
          "VERIFY_FAILED", "AppImage 解包内容或启动权限与已验证的候选不一致。")
    _need(_sha256_file(builder) == mk_hash and _sha256_file(runtime) == runtime_hash, "TOOL_MISMATCH",
          "AppImage 工具在运行期间发生变化。")
    checks.update(mksquashfsSha256=mk_hash, runtimeSha256=runtime_hash, extraction="verified",
                  extractedFiles=len(expected), mount="not_run")
    return output


def _apple_tools():
    paths = {}
    for tool in ("codesign", "hdiutil"):
        path = Path("/usr/bin") / tool
        info = path.lstat()
        _need(stat.S_ISREG(info.st_mode) and not info.st_mode & 0o022 and info.st_uid == 0 and os.access(path, os.X_OK),
              "TOOL_MISMATCH", "缺少可信的 macOS 系统签名或镜像工具。")
        paths[tool] = path
    return paths


def _apple_app(package, work, icon):
    info, launch = apple_metadata(package)
    app_name = _display_file(package.identity) + ".app"
    volume = work / "volume"
    app = volume / app_name
    contents = app / "Contents"
    resources = contents / "Resources"
    content = resources / "CaesuraGame"
    for folder in (content, contents / "MacOS", contents / "Frameworks"):
        folder.mkdir(parents=True)
    for name, digest in package.files.items():
        if name == package.engine:
            destination = contents / "MacOS" / name
        elif name in package.libraries:
            destination = contents / "Frameworks" / name
        else:
            destination = content / name
        _copy(package.root / name, destination, digest)
        if name == package.engine or name in package.libraries:
            destination.chmod(0o755)
        if name in package.libraries:
            (contents / "MacOS" / name).symlink_to(Path("../Frameworks") / name)
    _write(contents / "Info.plist", plistlib.dumps(info))
    _write(resources / "CaesuraPlayer.json", json.dumps(launch, ensure_ascii=False).encode("utf-8"))
    _write(resources / "Game.icns", icon.icns())
    _write(volume / ".DS_Store", finder_layout(app_name))
    # Only this link points outside the volume, and it is never traversed.
    (volume / "Applications").symlink_to("/Applications", target_is_directory=True)
    return app


def _normalized_inventory(app):
    records = [{key: unicodedata.normalize("NFC", value) if key in ("path", "target") else value
                for key, value in record.items()} for record in inspect_inventory(app)["entries"]]
    return sorted(records, key=lambda record: record["path"])


def _macos(package, work, icon, checks):
    tools = _apple_tools()
    app = _apple_app(package, work, icon)
    for index, target in enumerate([*(app / "Contents/Frameworks" / lib for lib in package.libraries), app]):
        _run(work, f"adhoc-{index}", [tools["codesign"], "--force", "--sign", "-", "--timestamp=none", target])
    verify = [tools["codesign"], "--verify", "--strict", "--deep"]
    _run(work, "verify-app", [*verify, app])
    inventory = _normalized_inventory(app)
    image = work / "player.dmg"
    _run(work, "make-image", [tools["hdiutil"], "create", "-fs", "HFS+", "-format", "UDZO",
                              "-volname", _display_file(package.identity), "-srcfolder", app.parent, image], timeout=600)
    _run(work, "verify-image", [tools["hdiutil"], "verify", image])
    mount = work / "mounted"
    mount.mkdir()
    _run(work, "mount", [tools["hdiutil"], "attach", "-readonly", "-nobrowse", "-noautoopen",
                         "-mountpoint", mount, image])
    try:
        visible = {unicodedata.normalize("NFC", p.name) for p in mount.iterdir() if not p.name.startswith(".")}
        _need(visible == {unicodedata.normalize("NFC", app.name), "Applications"} and
              (mount / "Applications").is_symlink() and os.readlink(mount / "Applications") == "/Applications" and
              (mount / ".DS_Store").read_bytes() == (app.parent / ".DS_Store").read_bytes(),
              "VERIFY_FAILED", "挂载的 DMG 不是单一游戏和 Applications 拖拽目标。")
        installed = mount / app.name
        _need(_normalized_inventory(installed) == inventory, "VERIFY_FAILED", "挂载的游戏与签名后内容不同。")
        _run(work, "verify-mounted-app", [*verify, installed])
    finally:
        _run(work, "detach", [tools["hdiutil"], "detach", mount])
    checks.update(signature="ad_hoc_verified", notarization="not_run", mount="verified", launchServices="not_run")
    return image


def _publish(source, output, digest, verify):
    # The public name is created only after the private same-directory
    # candidate is durable. The no-clobber primitive handles a late arrival.
    descriptor, name = tempfile.mkstemp(prefix=".caesura-player-", dir=output.parent)
    private = Path(name)
    owner = os.fstat(descriptor)
    try:
        with os.fdopen(descriptor, "wb") as writer, source.open("rb") as reader:
            shutil.copyfileobj(reader, writer)
            writer.flush()
            os.fsync(writer.fileno())
        if os.name != "nt":
            private.chmod(0o755 if output.suffix == ".AppImage" else 0o644)
        verify()
        _need(os.path.samestat(owner, private.lstat()) and _sha256_file(private) == digest and
              _sha256_file(source) == digest, "VERIFY_FAILED", "安装包发布前回读校验失败。")
        _fresh(output, "OUTPUT_EXISTS")
        _publish_outputs([(private, output, None)], no_clobber_files=True)
    finally:
        if os.path.lexists(private) and os.path.samestat(owner, private.lstat()):
            private.unlink()


def build_distribution(*, archive, sha256, format, work, output, tool_root=None, nsis_plugin=None, icon=None):
    """Return a build receipt. A DistributionError.code is safe to expose to Studio."""
    _need(format in FORMATS, "TARGET_UNSUPPORTED", "请选择 Windows 安装器、Linux AppImage 或 macOS DMG。")
    system, host, suffix = FORMATS[format]
    output = _fresh(output, "OUTPUT_EXISTS")
    work = _fresh(work, "WORK_EXISTS")
    _need(output.suffix == suffix and work != output, "INVALID_PATH", "输出扩展名必须与目标格式一致。")
    _need(sys.platform == system, "HOST_UNSUPPORTED", "请在与目标相符的系统上构建此安装格式。")
    report = {"schema": 1, "format": format, "sourceSha256": sha256, "artifacts": [],
              "checks": {"runtime": "not_run", "signature": "not_run"}}
    try:
        work.mkdir(mode=0o700)
    except OSError as error:
        raise DistributionError("WORK_UNAVAILABLE", "无法创建专用构建目录，请检查权限。") from error
    try:
        package = prepare_source(archive, sha256, work / "input")
        _need(package.host == host, "TARGET_MISMATCH", "此 ZIP 所属平台与所选安装格式不同。")
        report.update(package.identity)
        report.update(architecture=package.arch, inventorySha256=package.preparation["inventory"]["sha256"],
                      entry=package.entry, boot=package.boot)
        checks = report["checks"]
        checks.update(source="verified", files=len(package.files))
        groups = {}
        for relative in package.files:
            folder = relative.split("/", 1)[0]
            category = ("字体" if relative.startswith("assets/fonts/") else
                        "美术与音频" if relative.startswith("assets/") or "/assets/" in relative else
                        "故事与配置" if folder == "projects" else
                        "运行脚本" if folder == "scripts" else
                        "预编译缓存" if folder == "cache" else "播放器与运行库")
            groups[category] = groups.get(category, 0) + (package.root / relative).stat().st_size
        report["sizeGroups"] = groups
        icon_path = _file(icon if icon is not None else ROOT / "assets/icon-512.png", limit=8 * 1024 * 1024,
                          code="INVALID_ICON")
        source_icon = icon_path.read_bytes()
        try:
            image = PlayerIcon(source_icon)
        except ValueError as error:
            raise DistributionError("INVALID_ICON", "请使用正方形、非隔行、8 位 RGB/RGBA PNG，"
                                                    "尺寸 16–1024 像素且不超过 8 MiB。") from error
        checks["iconSha256"] = _sha(source_icon)
        if format == "windows-installer":
            candidate = _windows(package, work, image, tool_root, nsis_plugin, checks)
        elif format == "linux-appimage":
            candidate = _linux(package, work, image, tool_root, checks)
        else:
            candidate = _macos(package, work, image, checks)
        digest = _sha256_file(_file(candidate, code="VERIFY_FAILED"))

        def verify():
            package.verify_stable()
            _need(_sha256_file(icon_path) == checks["iconSha256"], "SOURCE_CHANGED", "构建期间图标发生变化。")

        receipt = {"name": output.name, "sha256": digest, "size": candidate.stat().st_size}
        _publish(candidate, output, digest, verify)
        report["artifacts"].append(receipt)
        report["ok"] = True
    except (DistributionError, BuildError, PackageVerificationError, OSError, ValueError, subprocess.SubprocessError) as error:
        if isinstance(error, DistributionError):
            problem = error
        elif isinstance(error, OSError) and getattr(error, "errno", None) == 28:
            problem = DistributionError("NO_SPACE", "磁盘空间不足，请保留原 ZIP 并释放空间后重试。")
        else:
            problem = DistributionError("BUILD_FAILED", "安装包生成或发布失败，请检查工具、权限、空间和构建记录。")
        report.update(ok=False, code=problem.code, message=str(problem))
        if problem is error:
            raise
        raise problem from error
    finally:
        try:
            _write(work / "distribution.json", (json.dumps(report, ensure_ascii=False, indent=2) + "\n").encode())
        except OSError:
            # Never claim a published artifact was lost because the attempt
            # volume filled up while also writing a duplicate receipt.
            report["receiptSaved"] = False
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--format", choices=tuple(FORMATS), required=True)
    for key in ("work", "output", "tool-root", "nsis-plugin", "icon"):
        parser.add_argument("--" + key, type=Path, required=key in ("work", "output"))
    try:
        result = build_distribution(**vars(parser.parse_args()))
    except DistributionError as error:
        result = {"ok": False, "code": error.code, "message": str(error)}
    sys.stdout.buffer.write((json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n").encode())
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
