#!/usr/bin/env python3
"""Offline, unsigned APK/AAB assembly for a pinned Studio Android project.

Each tool is explicitly selected. No Gradle project code, credential files,
signers, device commands or upload clients run in this path.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
import zipfile

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))

import studio_mobile_project as mobile
import studio_player_distribution as distribution
from android_elf import verify_apk_offsets, verify_arm64_pages
from package_verification import _name, _sha256_file
from studio_export import _publish_project


# The same public Google 1.17.1 bundletool release pinned by ci_android_package.py.
BUNDLETOOL_SHA256 = "45881ead13388872d82c4255b195488b7fc33f2cac5a9a977b0afc5e92367592"
ANDROID_NS = "http://schemas.android.com/apk/res/android"
ANDROID = "{" + ANDROID_NS + "}"
MAX_PACKAGE = 4 * 1024**3


class AndroidBuildError(RuntimeError):
    def __init__(self, code, message):
        self.code = code
        super().__init__(message)


def _need(condition, code="VERIFY_FAILED", message="Android 未签名产物与本次核验的工程不一致。"):
    if not condition:
        raise AndroidBuildError(code, message)


def _sha(raw):
    return hashlib.sha256(raw).hexdigest()


def _tools(sdk, jdk, bundletool):
    sdk, jdk = Path(sdk), Path(jdk)
    build = sdk / "build-tools/34.0.0"
    exe = ".exe" if os.name == "nt" else ""
    vm = {"win32": "bin/server/jvm.dll", "darwin": "lib/server/libjvm.dylib"}.get(sys.platform, "lib/server/libjvm.so")
    paths = {
        "android": sdk / "platforms/android-35/android.jar", "aapt2": build / ("aapt2" + exe),
        "zipalign": build / ("zipalign" + exe), "d8": build / "lib/d8.jar",
        "java": jdk / "bin" / ("java" + exe), "javac": jdk / "bin" / ("javac" + exe),
        "jvm": jdk / vm, "modules": jdk / "lib/modules", "bundletool": Path(bundletool),
    }
    try:
        hashes = {name: _sha256_file(distribution._file(path)) for name, path in paths.items()}
    except (OSError, RuntimeError) as error:
        raise AndroidBuildError("TOOLS_NOT_FOUND", "需要 JDK 17、SDK 35、Build Tools 34.0.0 和 bundletool 1.17.1。") from error
    _need(hashes["bundletool"] == BUNDLETOOL_SHA256, "TOOL_MISMATCH", "bundletool 与已锁定的版本不符。")
    return paths, hashes


def tool_digest(sdk, jdk, bundletool):
    """Canonical file digest for a host's independently reviewed tool selection."""
    return _sha(mobile._canonical(_tools(sdk, jdk, bundletool)[1]))


def _verify_resource_table(archive):
    """Reject AAPT2's optional source pool, including paths on unfamiliar hosts."""
    table = archive.getinfo("base/resources.pb")
    # This exporter generates only the fixed icon and app-name resources.
    _need(0 < table.file_size <= 4 * 1024**2)
    data = archive.read(table)
    offset = 0
    while offset < len(data):
        # The pinned ResourceTable schema has four length-delimited fields.
        # Accept packages, overlayables and tool fingerprints. Field 1 is the
        # source pool. Skip whole nested objects, never scan user-facing text.
        _need(data[offset] in (0x12, 0x1a, 0x22), "RESOURCE_SOURCE",
              "应用资源表可能包含构建机路径，未发布。请核对本地 Android 构建工具。")
        offset += 1
        size = 0
        for shift in (0, 7, 14, 21):
            _need(offset < len(data))
            byte = data[offset]
            offset += 1
            size |= (byte & 0x7f) << shift
            if byte < 0x80:
                break
        else:
            _need(False)
        offset += size
        _need(offset <= len(data))


def verify_unsigned(path, expected):
    """Check the immutable dex, JNI and asset entries in a final APK or AAB."""
    try:
        file = distribution._file(path, limit=MAX_PACKAGE)
        _need(file.suffix in (".apk", ".aab"))
        bundle = file.suffix == ".aab"
        with zipfile.ZipFile(file) as archive:
            rows = archive.infolist()
            names = {item.filename for item in rows}
            _need(len(rows) == len(names) and len(names) <= 51000)
            _need(sum(item.file_size for item in rows) <= MAX_PACKAGE)
            for item in rows:
                name = item.filename
                _need(_name(name) == name and item.orig_filename == name and not item.flag_bits & 1 and
                      stat.S_IFMT(item.external_attr >> 16) in (0, stat.S_IFREG) and
                      not name.upper().startswith("META-INF/"))
            if bundle:
                _need({"BundleConfig.pb", "base/manifest/AndroidManifest.xml", "base/resources.pb"} <= names)
                _verify_resource_table(archive)
                protected = {"base/dex/classes.dex" if key == "classes.dex" else "base/" + key: digest
                             for key, digest in expected.items()}
            else:
                _need({"AndroidManifest.xml", "resources.arsc"} <= names)
                _need(archive.start_dir >= 16)
                with file.open("rb") as stream:
                    stream.seek(archive.start_dir - 16)
                    _need(stream.read(16) != b"APK Sig Block 42")
                protected = expected
            observed = {name for name in names if name.startswith(("lib/", "assets/", "base/lib/", "base/assets/"))
                        or name.lower().endswith((".dex", ".so", ".jar", ".class", ".exe"))}
            _need(set(protected) == observed)
            for name, digest in protected.items():
                with archive.open(name) as stream:
                    _need(hashlib.file_digest(stream, "sha256").hexdigest() == digest)
            _need(archive.testzip() is None)
        return {"name": file.name, "sha256": _sha256_file(file), "size": file.stat().st_size, "signed": False}
    except (ValueError, OSError, RuntimeError, zipfile.BadZipFile) as error:
        if isinstance(error, AndroidBuildError):
            raise
        raise AndroidBuildError("VERIFY_FAILED", "无法读取完整的 Android 未签名产物。") from error


def _project(project, digest, work):
    root = distribution._tool_folder(project)
    manifest = distribution._file(root / "CaesuraMobile.json", limit=32 * 1024**2)
    _need(_sha256_file(manifest) == digest, "PROJECT_CHANGED", "项目清单与导出回执不一致。")
    meta = distribution._json(manifest, 32 * 1024**2)
    _need(meta["schema"] == 1 and meta["platform"] == "android" and meta["runtimeReady"] is True,
          "RUNTIME_REQUIRED", "请使用带有已验证 arm64-v8a 运行时的 Android 工程。")
    _need(distribution.validate_identity(meta, required=True) and
          meta["applicationId"] == "com.caesura.game.g" + meta["gameId"].replace("-", "") and
          type(meta["buildNumber"]) is int and 1 <= meta["buildNumber"] <= 2100000000)
    prefix = "app/src/main/"
    files = {key[len(prefix):]: value for key, value in meta["files"].items() if key.startswith(prefix)}
    _need(all(_name(name) == name and re.fullmatch("[a-f0-9]{64}", value) for name, value in files.items()))
    main = root / prefix
    staged = work / "inputs"
    _need(distribution._file_map(main) == files, "PROJECT_CHANGED", "工程文件在导出后发生变化，请重新导出。")
    for name, value in files.items():
        distribution._copy(main / name, staged / name, value)
    _need((staged / "AndroidManifest.xml").read_text(encoding="utf-8") == mobile.ANDROID_MANIFEST)
    _need(mobile.runtime_digest(staged / "jniLibs/arm64-v8a") == meta["runtimeSha256"])
    index = distribution._json(staged / "assets/game/index.json", 16 * 1024**2)
    _need(all(index[f] == meta[f] for f in ("sourceSha256", "gameId", "entry", "boot")))
    expected = {key: value for key, value in files.items() if key.startswith("assets/")}
    for name in mobile.JNI:
        key = "arm64-v8a/" + name
        expected["lib/" + key] = files["jniLibs/" + key]

    def stable():
        _need(_sha256_file(manifest) == digest and distribution._file_map(main) == files and
              distribution._file_map(staged) == files, "PROJECT_CHANGED", "构建期间工程已变化，未发布。")

    return meta, staged, expected, stable


def _verify_release_pages(main):
    # Use the staged bytes even if the project claims a successful earlier check.
    for name in mobile.JNI:
        path = distribution._file(main / "jniLibs/arm64-v8a" / name)
        try:
            verify_arm64_pages(path)
        except ValueError as error:
            raise AndroidBuildError(
                "ANDROID_PAGE_ALIGNMENT",
                f"{name} 未通过 16 KiB 页面检查，请使用兼容的 ARM64 运行库重新导出工程。") from error


def _runner(work):
    private = work / "private"
    private.mkdir(mode=0o700)
    env = {name: os.environ[name] for name in ("SystemRoot", "WINDIR") if name in os.environ}
    env.update({k: str(private) for k in ("HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA",
                                          "ANDROID_USER_HOME", "TMP", "TEMP", "TMPDIR")})
    env["PATH"] = str(Path(env["SystemRoot"]) / "System32") if os.name == "nt" else "/usr/bin:/bin"
    env["LANG"] = "C.UTF-8"

    def run(label, *args):
        out = work / (label + ".stdout")
        err = work / (label + ".stderr")
        command = [str(arg) for arg in args]
        if Path(command[0]).stem in ("java", "javac"):
            option = "-J-D" if Path(command[0]).stem == "javac" else "-D"
            command[1:1] = [option + "user.home=" + str(private), option + "java.io.tmpdir=" + str(private),
                            option + "file.encoding=UTF-8"]
        with out.open("xb") as stdout, err.open("xb") as stderr:
            process = subprocess.run(command, cwd=work, stdin=subprocess.DEVNULL, stdout=stdout, stderr=stderr,
                                     env=env, timeout=360, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        _need(process.returncode == 0, "TOOL_FAILED", f"Android 构建步骤 {label} 失败，请查看 {err.name}。")
        return out.read_text(encoding="utf-8", errors="replace")

    return run


def _compile(work, main, metadata, tools, mode, run):
    android = tools["android"]
    ET.register_namespace("android", ANDROID_NS)
    manifest = ET.parse(main / "AndroidManifest.xml")
    root = manifest.getroot()
    root.set("package", metadata["applicationId"])
    app = root.find("application")
    app.set(ANDROID + "debuggable", "true" if mode == "debug" else "false")
    app.set(ANDROID + "extractNativeLibs", "true")
    generated = work / "AndroidManifest.xml"
    manifest.write(generated, encoding="utf-8", xml_declaration=True)
    resources = work / "resources.zip"
    run("compile-resources", tools["aapt2"], "compile", "--dir", main / "res", "-o", resources)
    for kind in ("apk", "proto"):
        run("link-" + kind, tools["aapt2"], "link", "-I", android, "--manifest", generated,
            "--min-sdk-version", "24", "--target-sdk-version", "35", "--version-code", metadata["buildNumber"],
            "--version-name", metadata["version"], "-A", main / "assets",
            *(["--proto-format", "--exclude-sources"] if kind == "proto" else []),
            "-o", work / (kind + ".zip"), resources)
    classes = work / "classes"
    classes.mkdir()
    sources = sorted((main / "java").rglob("*.java"))
    _need(len(sources) == len(mobile.SDL_JAVA) + 1)
    run("javac", tools["javac"], "-proc:none", "-encoding", "UTF-8", "--release", "8",
        "-g" if mode == "debug" else "-g:none", "-classpath", android, "-d", classes, *sources)
    jar = work / "classes.jar"
    with zipfile.ZipFile(jar, "x", zipfile.ZIP_STORED) as archive:
        for file in sorted(classes.rglob("*.class")):
            archive.write(file, file.relative_to(classes).as_posix())
    dex = work / "dex"
    dex.mkdir()
    run("d8", tools["java"], "-cp", tools["d8"], "com.android.tools.r8.D8", "--" + mode,
        "--lib", android, "--min-api", "24", "--output", dex, jar)
    _need([p.name for p in dex.iterdir()] == ["classes.dex"])
    return dex / "classes.dex"


def _pack(work, main, dex, tools, stage, stem, run):
    for name, source in (("unaligned.apk", "apk.zip"), ("base.zip", "proto.zip")):
        bundle = name == "base.zip"
        with zipfile.ZipFile(work / source) as linked, zipfile.ZipFile(work / name, "x") as out:
            for member in linked.infolist():
                destination = member.filename
                _need(not member.is_dir() and _name(destination) == destination)
                if bundle and destination == "AndroidManifest.xml":
                    destination = "manifest/" + destination
                info = zipfile.ZipInfo(destination)
                info.compress_type = member.compress_type
                with linked.open(member) as reader, out.open(info, "w") as writer:
                    shutil.copyfileobj(reader, writer)
            out.write(dex, "dex/classes.dex" if bundle else "classes.dex", compress_type=zipfile.ZIP_DEFLATED)
            for lib in mobile.JNI:
                key = "arm64-v8a/" + lib
                out.write(main / "jniLibs" / key, "lib/" + key, compress_type=zipfile.ZIP_DEFLATED)
    apk = stage / (stem + ".apk")
    aab = stage / (stem + ".aab")
    run("align", tools["zipalign"], "4", work / "unaligned.apk", apk)
    run("aligned", tools["zipalign"], "-c", "4", apk)
    jar = tools["bundletool"]
    run("build-bundle", tools["java"], "-jar", jar, "build-bundle", "--modules=" + str(work / "base.zip"),
        "--output=" + str(aab))
    run("validate-bundle", tools["java"], "-jar", jar, "validate", "--bundle=" + str(aab))
    return apk, aab


def _verify_identity(apk, aab, metadata, tools, run, mode):
    package = metadata["applicationId"]
    number = str(metadata["buildNumber"])
    version = metadata["version"]
    text = run("apk-badging", tools["aapt2"], "dump", "badging", apk)
    _need(f"package: name='{package}' versionCode='{number}' versionName='{version}'" in text and
          "sdkVersion:'24'" in text and "targetSdkVersion:'35'" in text and
          "launchable-activity: name='com.caesura.app.MainActivity'" in text and
          ("application-debuggable" in text) == (mode == "debug"))
    xml = run("bundle-manifest", tools["java"], "-jar", tools["bundletool"], "dump", "manifest",
              "--module=base", "--bundle=" + str(aab))
    root = ET.fromstring(xml)
    _need(root.get("package") == package and root.get(ANDROID + "versionCode") == number and
          root.get(ANDROID + "versionName") == version)
    app = root.find("application")
    _need(app is not None and app.get(ANDROID + "debuggable", "false") == ("true" if mode == "debug" else "false"))
    _need(any(activity.get(ANDROID + "name") == "com.caesura.app.MainActivity" for activity in app.findall("activity")))


def assemble_unsigned(*, project, project_sha256, mode, sdk, jdk, bundletool, tools_sha256, work, output):
    """Generate two unsigned packages and retain separate tool logs in --work."""
    _need(mode in ("release", "debug"), "INVALID_MODE", "请明确选择 Debug 或 Release。")
    try:
        work = distribution._fresh(work, "WORK_EXISTS")
        output = distribution._fresh(output, "OUTPUT_EXISTS")
        _need(work != output, "INVALID_PATH", "工作目录与输出目录不能相同。")
        work.mkdir(mode=0o700)
        metadata, main, expected, stable = _project(project, project_sha256, work)
        if mode == "release":
            _verify_release_pages(main)
        tools, hashes = _tools(sdk, jdk, bundletool)
        _need(_sha(mobile._canonical(hashes)) == tools_sha256, "TOOL_MISMATCH", "Android 工具摘要不一致。")
        run = _runner(work)
        dex = _compile(work, main, metadata, tools, mode, run)
        expected["classes.dex"] = _sha256_file(dex)
        stable()
        stage = Path(tempfile.mkdtemp(prefix=".caesura-unsigned-", dir=output.parent))
        owner = stage.lstat()
        try:
            stem = f"game-{metadata['gameId']}-{metadata['buildNumber']}-{mode}-unsigned"
            apk, aab = _pack(work, main, dex, tools, stage, stem, run)
            artifacts = [verify_unsigned(file, expected) for file in (apk, aab)]
            if mode == "release":
                verify_apk_offsets(apk)
            _verify_identity(apk, aab, metadata, tools, run, mode)
            stable()
            _need(tool_digest(sdk, jdk, bundletool) == tools_sha256, "TOOL_MISMATCH", "Android 工具在构建期间有变化。")
            _need(os.path.samestat(owner, stage.lstat()) and
                  distribution._file_map(stage) == {a["name"]: a["sha256"] for a in artifacts})
            report = dict(schema=1, ok=True, platform="android", mode=mode, signed=False,
                          projectSha256=project_sha256, toolsSha256=tools_sha256, tools=hashes,
                          applicationId=metadata["applicationId"], buildNumber=metadata["buildNumber"],
                          gameId=metadata["gameId"], version=metadata["version"], artifacts=artifacts,
                          checks=dict(assets="verified", jni="verified", dex="verified", identity="verified",
                                      elf16KiB="verified" if mode == "release" else "not_run",
                                      bundletool="verified", device="not_run", store="not_run"))
            mobile._json(stage / "unsigned-build.json", report)
            _publish_project(stage, output)
            return report
        finally:
            if os.path.lexists(stage) and os.path.samestat(owner, stage.lstat()):
                shutil.rmtree(stage)
    except distribution.DistributionError as error:
        raise AndroidBuildError(error.code, str(error)) from error
    except AndroidBuildError:
        raise
    except (KeyError, ValueError, OSError, TypeError, RuntimeError, ET.ParseError,
            subprocess.SubprocessError, zipfile.BadZipFile) as error:
        raise AndroidBuildError("BUILD_FAILED", "Android 离线构建失败，请查看独立工作目录内的工具输出。") from error


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("project", "work", "output", "jdk", "sdk", "bundletool"):
        parser.add_argument("--" + key, type=Path, required=True)
    parser.add_argument("--project-sha256", required=True)
    parser.add_argument("--tools-sha256", required=True)
    parser.add_argument("--mode", choices=("debug", "release"), required=True)
    try:
        result = assemble_unsigned(**vars(parser.parse_args()))
    except AndroidBuildError as error:
        result = {"ok": False, "code": error.code, "message": str(error)}
    sys.stdout.buffer.write(mobile._canonical(result) + b"\n")
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
