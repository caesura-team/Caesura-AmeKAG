#!/usr/bin/env python3
"""Build a standalone unsigned Android or iOS author project, never an app-store upload."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import struct
import sys
import tempfile
from xml.sax.saxutils import escape
import zipfile
import zlib

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))

import studio_player_distribution as distribution
from android_elf import verify_arm64_pages
from package_verification import _sha256_file
from studio_player_icons import PlayerIcon, PNG, _chunk, _scaled


ROOT = Path(__file__).resolve().parents[1]
TEMPLATES = ROOT / "scripts/mobile_templates"
SDL_SOURCE = ROOT / "android/app/src/main/java/org/libsdl/app"
SDL_JAVA = ("HIDDevice.java", "HIDDeviceBLESteamController.java", "HIDDeviceManager.java", "HIDDeviceUSB.java",
            "SDL.java", "SDLActivity.java", "SDLAudioManager.java", "SDLControllerManager.java",
            "SDLDummyEdit.java", "SDLInputConnection.java", "SDLSurface.java")
JNI = ("libCaesuraAmeKAG.so", "libSDL3.so")


class MobileError(RuntimeError):
    def __init__(self, code, message):
        self.code = code
        super().__init__(message)


def _need(ok, code="INVALID_PROJECT", message="移动项目不完整，请重新导出。"):
    if not ok:
        raise MobileError(code, message)


def _canonical(data):
    return json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def _write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    distribution._write(path, data.encode("utf-8") if isinstance(data, str) else data)


def _json(path, value):
    _write(path, _canonical(value) + b"\n")


def _runtime_files(root):
    try:
        home = distribution._tool_folder(root)
        pairs = {}
        for name in JNI:
            file = distribution._file(home / name, code="INVALID_RUNTIME")
            with file.open("rb") as stream:
                header = stream.read(64)
            _need(len(header) == 64 and header.startswith(b"\x7fELF\x02\x01") and
                  struct.unpack_from("<HH", header, 16) == (3, 183),
                  "INVALID_RUNTIME", "Android 运行时须同时提供 arm64-v8a 引擎和 SDL3 动态库。")
            pairs[name] = _sha256_file(file)
        return pairs
    except (distribution.DistributionError, OSError) as error:
        raise MobileError("INVALID_RUNTIME", "缺少独立的 Android arm64-v8a 运行时文件。") from error


def runtime_digest(root):
    """Digest of the two explicitly selected ARM64 libraries, never of a user's SDK tree."""
    return hashlib.sha256(_canonical(_runtime_files(root))).hexdigest()


def _build_info(metadata):
    android = metadata["platform"] == "android"
    return _canonical(dict(
        schema=1, kind="caesura-mobile-game", dev_mode=False, build_number=metadata["buildNumber"],
        applicationId=metadata["applicationId"], sourceSha256=metadata["sourceSha256"],
        identity={key: metadata[key] for key in ("gameId", "name", "version")},
        entry_scene=metadata["entry"], boot_script=metadata["boot"],
        engine_binary="libCaesuraAmeKAG.so" if android else "CaesuraAmeKAG",
        host={"os": "Android" if android else "iOS", "machine": "arm64-v8a" if android else "arm64"},
    )) + b"\n"


def _mobile_file(package, metadata, row, destination):
    if row["path"] == "BUILD-INFO.json":
        _write(destination, _build_info(metadata))
        _need(_sha256_file(destination) == row["sha256"])
    else:
        distribution._copy(package.root / row["path"], destination, row["sha256"])


def _portable_files(package, metadata):
    # Leave every host executable, library, desktop launcher and compiled
    # desktop script cache in the source ZIP. Never convert their extensions.
    _need(not any(name.startswith("shaders/") for name in package.files), "TARGET_UNSUPPORTED",
          "移动版没有与桌面着色器匹配的运行时，请使用不依赖该功能的导出目标。")
    rows = []
    for name, digest in sorted(package.files.items()):
        if not (name in ("caesura.game.json", "BUILD-INFO.json") or
                name.startswith(("scripts/", "projects/", "assets/"))):
            continue
        _need(not name.casefold().endswith((".ksc", ".luac", ".carc")),
              "TARGET_UNSUPPORTED", "移动工程需要原始脚本和平台无关资源，不能直接复用桌面缓存或归档。")
        if name == "BUILD-INFO.json":
            provenance = _build_info(metadata)
            rows.append({"path": name, "size": len(provenance), "sha256": hashlib.sha256(provenance).hexdigest()})
        else:
            rows.append({"path": name, "size": (package.root / name).stat().st_size, "sha256": digest})
    return rows


def _icon(icon, size, *, opaque=False):
    raw = icon._pixels(512) if size <= 512 else icon._pixels(1024)
    pixels = _scaled(raw, 512 if size <= 512 else 1024, size) if size not in (512, 1024) else raw
    if opaque:
        # App Store icons cannot carry transparency. Flatten only the
        # exported copy over white, without changing the author's original.
        rgb = bytearray()
        for i in range(0, len(pixels), 4):
            alpha = pixels[i + 3]
            rgb.extend(((channel * alpha + 255 * (255 - alpha) + 127) // 255
                        for channel in pixels[i:i + 3]))
        pixels = bytes(rgb)
    count = size * (3 if opaque else 4)
    scan = b"".join(b"\0" + pixels[i:i + count] for i in range(0, len(pixels), count))
    return (PNG + _chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2 if opaque else 6, 0, 0, 0)) +
            _chunk(b"IDAT", zlib.compress(scan)) + _chunk(b"IEND", b""))


ANDROID_MANIFEST = """<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-feature android:glEsVersion="0x00030000" android:required="true" />
    <uses-feature android:name="android.hardware.touchscreen" android:required="false" />
    <uses-permission android:name="android.permission.VIBRATE" />
    <application android:label="@string/app_name" android:icon="@mipmap/ic_launcher"
        android:allowBackup="false" android:hardwareAccelerated="true"
        android:theme="@android:style/Theme.NoTitleBar.Fullscreen">
        <activity android:name="com.caesura.app.MainActivity" android:exported="true"
            android:screenOrientation="landscape" android:launchMode="singleInstance"
            android:configChanges="layoutDirection|locale|fontScale|fontWeightAdjustment|orientation|uiMode|screenLayout|screenSize|smallestScreenSize|keyboard|keyboardHidden|navigation">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
"""

APP_GRADLE = """plugins { id 'com.android.application' }

android {
    namespace "com.caesura.app"
    compileSdk 35
    ndkVersion "27.3.13750724"
    buildToolsVersion "34.0.0"
    defaultConfig {
        applicationId "@@APPLICATION_ID@@"
        minSdk 24
        targetSdk 35
        versionCode @@BUILD@@
        versionName "@@VERSION@@"
        ndk { abiFilters 'arm64-v8a' }
    }
    packaging { jniLibs { keepDebugSymbols += ['**/*.so'] } }
    buildTypes {
        debug { signingConfig null }
        release {
            signingConfig null
            minifyEnabled false
        }
    }
    bundle {
        language { enableSplit = false }
        density { enableSplit = false }
        abi { enableSplit = false }
    }
}

// Project-only exports can be inspected without a native SDK. Never create
// an apparently successful Android package that has no working JNI engine.
tasks.register('verifyCaesuraGame') {
    doLast {
        def manifest = new groovy.json.JsonSlurper().parse(rootProject.file('CaesuraMobile.json'))
        if (!manifest.runtimeReady) throw new GradleException('Re-export using an approved Android runtime.')
        def source = rootProject.file('app/src/main').canonicalFile
        def expected = manifest.files.findAll { name, digest -> name.startsWith('app/src/main/') }
        def staged = fileTree(source).files.collect { rootProject.relativePath(it).replace('\\\\', '/') } as Set
        if (staged != expected.keySet()) throw new GradleException('Player files differ from the export inventory.')
        expected.each { name, digest ->
            def input = rootProject.file(name).canonicalFile
            if (!input.toPath().startsWith(source.toPath())) throw new GradleException('Invalid game path.')
            def hash = java.security.MessageDigest.getInstance('SHA-256')
            input.eachByte(65536) { data, count -> hash.update(data, 0, count) }
            if (hash.digest().encodeHex().toString() != digest) throw new GradleException('Re-export changed game files.')
        }
    }
}
tasks.named('preBuild').configure { dependsOn('verifyCaesuraGame') }

// Keep older runtimes usable for debug builds. Release exports require both
// reviewed libraries and the exact project inventory checked above.
tasks.register('verifyCaesuraReleaseRuntime') {
    dependsOn('verifyCaesuraGame')
    doLast {
        def manifest = new groovy.json.JsonSlurper().parse(rootProject.file('CaesuraMobile.json'))
        def approved = @@RELEASE_LIBRARIES@@
        def nativeFiles = manifest.files.findAll { name, digest -> name.startsWith('app/src/main/jniLibs/') }
        if (manifest.runtime16KiB != true || approved.size() != 2 || nativeFiles != approved) {
            throw new GradleException('Re-export with a 16 KiB aligned ARM64 engine and SDL3 runtime.')
        }
    }
}
tasks.matching { it.name == 'preReleaseBuild' }.configureEach {
    dependsOn('verifyCaesuraReleaseRuntime')
}
"""


def _android(project, package, metadata, files, icon, runtime, runtime_sha256):
    main = project / "app/src/main"
    # AAPT2 is resolved by the app, separately from the buildscript plugin.
    _write(project / "settings.gradle", """dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
    }
}
rootProject.name = "CaesuraGame"
include ":app"
""")
    _write(project / "build.gradle", """buildscript {
    repositories { google(); mavenCentral() }
    dependencies { classpath 'com.android.tools.build:gradle:8.7.3' }
}
""")
    _write(project / "gradle.properties", """android.useAndroidX=false
android.overridePathCheck=true
org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8
""")
    _write(main / "AndroidManifest.xml", ANDROID_MANIFEST)
    name = escape(metadata["name"].replace("\\", "\\\\").replace('"', '\\"').replace("'", "\\'"))
    _write(main / "res/values/strings.xml", '<?xml version="1.0" encoding="utf-8"?>\n'
           f'<resources><string name="app_name" formatted="false">"{name}"</string></resources>\n')
    for density, size in (("mdpi", 48), ("hdpi", 72), ("xhdpi", 96), ("xxhdpi", 144), ("xxxhdpi", 192)):
        _write(main / f"res/mipmap-{density}/ic_launcher.png", _icon(icon, size))
    # Content-addressed asset names avoid AAPT filename filtering and keep
    # authored Unicode paths intact in both APK and AAB.
    media = main / "assets/game"
    for digest, row in {row["sha256"]: row for row in files}.items():
        _mobile_file(package, metadata, row, media / "data" / digest)
    index = media / "index.json"
    _json(index, dict(schema=1, gameId=metadata["gameId"], sourceSha256=metadata["sourceSha256"],
                      entry=package.entry, boot=package.boot, files=files))
    _need(index.stat().st_size <= 16 * 1024 * 1024, "TOO_LARGE", "资源清单超出安卓播放器的限制。")
    for filename in SDL_JAVA:
        source = distribution._file(SDL_SOURCE / filename, code="TEMPLATE_MISSING")
        distribution._copy(source, main / "java/org/libsdl/app" / filename, _sha256_file(source))
    template = distribution._file(TEMPLATES / "android/MainActivity.java", code="TEMPLATE_MISSING")
    activity = template.read_text(encoding="utf-8").replace("@@INDEX_SHA256@@", _sha256_file(index))
    _write(main / "java/com/caesura/app/MainActivity.java", activity.replace("@@GAME_ID@@", metadata["gameId"]))
    metadata["runtime16KiB"] = False
    approved = "[:]"
    if runtime:
        pairs = _runtime_files(runtime)
        _need(hashlib.sha256(_canonical(pairs)).hexdigest() == runtime_sha256,
              "RUNTIME_CHANGED", "Android 运行库摘要不符，请重新进行工具体检。")
        for name, digest in pairs.items():
            distribution._copy(Path(runtime) / name, main / "jniLibs/arm64-v8a" / name, digest)
        metadata["runtimeReady"] = True
        metadata["runtimeSha256"] = runtime_sha256
        try:
            for name in JNI:
                verify_arm64_pages(main / "jniLibs/arm64-v8a" / name)
        except ValueError:
            pass  # A legacy runtime may still be exported for debug builds.
        else:
            metadata["runtime16KiB"] = True
            # Bind the release check to the exact pair this exporter inspected.
            # Only constant JNI names and computed hex digests enter the script.
            approved = "[" + ", ".join(f"'app/src/main/jniLibs/arm64-v8a/{key}':'{pairs[key]}'"
                                        for key in JNI) + "]"
    _write(project / "app/build.gradle", APP_GRADLE.replace("@@APPLICATION_ID@@", metadata["applicationId"])
           .replace("@@VERSION@@", metadata["version"]).replace("@@BUILD@@", str(metadata["buildNumber"]))
           .replace("@@RELEASE_LIBRARIES@@", approved))
    if runtime:
        note = ("\n工程已包含 arm64-v8a 的 libCaesuraAmeKAG.so 与 libSDL3.so。\n"
                "请对照可信来源核对两份运行库的组合 SHA-256。\n\n    " + runtime_sha256 + "\n")
        tasks = ":app:assembleDebug"
        if metadata["runtime16KiB"]:
            tasks += " :app:assembleRelease :app:bundleRelease"
        else:
            note += "\n当前运行库未通过 16 KiB 页面检查。仅可尝试 Debug 构建，生成 Release 前请更换运行库并重新导出。\n"
        note += f"""
首次构建需要从 Google Maven 和 Maven Central 获取 Android 构建插件、AAPT2 等依赖。
在此目录执行以下命令。

    gradle --no-daemon {tasks}

依赖已缓存后，可离线构建。

    gradle --offline --no-daemon {tasks}
"""
    else:
        note = """
此包只含工程源码和资源。请在 Studio 的移动工程区点击“选择 Android 运行库”，
选择含 libCaesuraAmeKAG.so 和 libSDL3.so 的 arm64-v8a 目录。
按可信来源核对 SHA-256，确认后重新生成工程。直接向 jniLibs 添加文件会导致工程清单校验失败。

使用命令行时，在原来的 studio_mobile_project.py 导出命令中同时提供
--android-runtime 和 --runtime-sha256。前者指向上述目录，后者是可信发行方提供的两库组合摘要。
请指定新的工作目录与输出文件，保留之前的工程。
"""
    _write(project / "README.md", """# Android 玩家工程

使用 JDK 17、Gradle 8.9、Android Gradle Plugin 8.7.3、Android SDK 35 和 Build Tools 34.0.0。
工程只面向 arm64-v8a，最低 API 24。""" + note + """
产物位于 app/build/outputs。此工程没有加载签名配置。请在自己的发布环境完成正式签名，
再在目标设备上验证安装、横屏、声音、触控、恢复以及存档升级。新建独立作品需要新的作品 ID。
""")


def _ios(project, package, metadata, files, icon):
    _need("$" not in metadata["name"], "INVALID_IDENTITY", "请在 iOS 作品名中移除构建变量。")
    resources = project / "Resources"
    for row in files:
        name = row["path"]
        _need(not re.search(r"[;:$#\\]", name), "UNSAFE_FILENAME", "请移除 iOS 资源名称中的构建保留字符。")
        _mobile_file(package, metadata, row, resources / "CaesuraGame" / name)
    info, launch = distribution.apple_metadata(package)
    _json(resources / "CaesuraPlayer.json", launch)
    info.pop("CFBundleIconFile", None)
    info.pop("LSApplicationCategoryType", None)
    info.update(CFBundleIdentifier=metadata["applicationId"], CFBundleExecutable="$(EXECUTABLE_NAME)",
                CFBundleVersion=str(metadata["buildNumber"]), LSRequiresIPhoneOS=True,
                UIApplicationSupportsIndirectInputEvents=True, UILaunchScreen={}, UIStatusBarHidden=True,
                UISupportedInterfaceOrientations=["UIInterfaceOrientationLandscapeLeft",
                                                   "UIInterfaceOrientationLandscapeRight"])
    _write(project / "Info.plist", plistlib.dumps(info))
    catalog = project / "Assets.xcassets"
    content = {"author": "xcode", "version": 1}
    _json(catalog / "Contents.json", {"info": content})
    items, emitted = [], set()
    for idiom, points, scales in (("iphone", (20, 29, 40, 60), (2, 3)),
                                  ("ipad", (20, 29, 40, 76), (1, 2)), ("ipad", (83.5,), (2,)),
                                  ("ios-marketing", (1024,), (1,))):
        for size in points:
            for scale in scales:
                pixels = int(size * scale)
                filename = f"Icon-{pixels}.png"
                if pixels not in emitted:
                    _write(catalog / "AppIcon.appiconset" / filename, _icon(icon, pixels, opaque=True))
                    emitted.add(pixels)
                items.append(dict(idiom=idiom, size=f"{size}x{size}", scale=f"{scale}x", filename=filename))
    _json(catalog / "AppIcon.appiconset/Contents.json", {"images": items, "info": content})
    template = distribution._file(TEMPLATES / "ios/CMakeLists.txt", code="TEMPLATE_MISSING")
    distribution._copy(template, project / "CMakeLists.txt", _sha256_file(template))
    _write(project / "README.md", """# iOS 玩家工程

在 Mac 上使用 Xcode、CMake 3.25 或更新版、可信的 Caesura 引擎源码及 arm64 真机版 SDL3、OpenSSL。
将下方三个变量指向本地目录。最低系统版本默认为 14.0，若工具链要求更高，
请统一设置 CAESURA_IOS_MINIMUM 与依赖库的最低版本。

    cmake -S . -B build -G Xcode -DCAESURA_ENGINE_SOURCE="$ENGINE" -DSDL3_DIR="$SDL3" -DOPENSSL_ROOT_DIR="$OPENSSL"
    cmake --build build --config Release --target CaesuraGame

可打开 build/CaesuraGameProject.xcodeproj 进行构建。生成的应用位于 build/player/Release-iphoneos。
默认关闭签名，工程不包含任何证书或配置描述文件。上架前需要由自己的发布环境完成签名，
并在 iPhone 与 iPad 真机验证安装、横屏、音频、中断恢复和旧档兼容性。
""")


def _zip(project, target, locked):
    with zipfile.ZipFile(target, "x", compression=zipfile.ZIP_DEFLATED) as archive:
        for name in sorted(locked):
            archive.write(project / name, name)
    with zipfile.ZipFile(target) as archive:
        _need(set(archive.namelist()) == set(locked))
        for name, digest in locked.items():
            with archive.open(name) as stream:
                _need(hashlib.file_digest(stream, "sha256").hexdigest() == digest,
                      "VERIFY_FAILED", "移动工程 ZIP 回读不一致。")


def build_mobile_project(*, archive, sha256, platform, work, output, build_number, icon=None,
                         android_runtime=None, runtime_sha256=None):
    _need(platform in ("android", "ios"), "TARGET_UNSUPPORTED", "请选择 Android 或 iOS 工程。")
    _need(type(build_number) is int and 1 <= build_number <= 2100000000,
          "INVALID_BUILD_NUMBER", "构建号应为 1 到 2100000000 之间的递增整数。")
    _need(bool(android_runtime) == bool(runtime_sha256) and (platform == "android" or not android_runtime),
          "INVALID_RUNTIME", "请同时指定 Android 运行时目录和已确认的摘要。")
    try:
        output = distribution._fresh(output, "OUTPUT_EXISTS")
        work = distribution._fresh(work, "WORK_EXISTS")
        _need(work != output, "INVALID_PATH", "临时目录与输出不能重名。")
        work.mkdir(mode=0o700)
        source = distribution.prepare_source(archive, sha256, work / "input")
        icon_path = distribution._file(icon if icon is not None else ROOT / "assets/icon-512.png",
                                       limit=8 * 1024 * 1024, code="INVALID_ICON")
        raw_icon = icon_path.read_bytes()
        try:
            player_icon = PlayerIcon(raw_icon)
        except ValueError as error:
            raise MobileError("INVALID_ICON", "请选择 16–1024 像素的正方形 RGB/RGBA PNG 图标。") from error
        app_id = "com.caesura.game.g" + source.identity["gameId"].replace("-", "")
        metadata = dict(schema=1, platform=platform, applicationId=app_id, buildNumber=build_number,
                        sourceSha256=sha256, iconSha256=hashlib.sha256(raw_icon).hexdigest(), runtimeReady=False,
                        entry=source.entry, boot=source.boot, **source.identity)
        files = _portable_files(source, metadata)
        metadata["resourceCount"] = len(files)
        project = work / "project"
        project.mkdir()
        if platform == "android":
            _android(project, source, metadata, files, player_icon, android_runtime, runtime_sha256)
        else:
            _ios(project, source, metadata, files, player_icon)
        manifest = project / "CaesuraMobile.json"
        _json(manifest, {**metadata, "files": distribution._file_map(project)})
        locked = distribution._file_map(project)

        def stable():
            source.verify_stable()
            _need(distribution._file_map(project) == locked and _sha256_file(icon_path) == metadata["iconSha256"],
                  "SOURCE_CHANGED", "生成过程中图标或移动工程发生变化。")
            if android_runtime:
                _need(runtime_digest(android_runtime) == runtime_sha256,
                      "RUNTIME_CHANGED", "Android 运行库在导出期间发生变化。")

        if output.suffix.lower() == ".zip":
            packaged = work / "mobile-project.zip"
            _zip(project, packaged, locked)
            digest = _sha256_file(packaged)
            distribution._publish(packaged, output, digest, stable)
            artifact = dict(name=output.name, size=output.stat().st_size, sha256=digest)
        else:
            from studio_export import _publish_project
            stage = Path(tempfile.mkdtemp(dir=output.parent, prefix=".caesura-mobile-"))
            owner = stage.lstat()
            try:
                for name, digest in locked.items():
                    distribution._copy(project / name, stage / name, digest)
                stable()
                _need(os.path.samestat(owner, stage.lstat()) and distribution._file_map(stage) == locked,
                      "VERIFY_FAILED", "移动工程的临时输出不一致，未发布。")
                _publish_project(stage, output)
            finally:
                if os.path.lexists(stage) and os.path.samestat(owner, stage.lstat()):
                    shutil.rmtree(stage)
            artifact = dict(name=output.name, inventorySha256=distribution.inspect_inventory(output)["sha256"])
        report = dict(ok=True, projectSha256=locked["CaesuraMobile.json"], artifacts=[artifact], **metadata,
                      checks=dict(source="verified", project="verified", native="not_built", device="not_run",
                                  signature="not_run", store="not_run"))
        try:
            _json(work / "mobile.json", report)
        except OSError:
            report["receiptSaved"] = False
        return report
    except distribution.DistributionError as error:
        raise MobileError(error.code, str(error)) from error
    except MobileError:
        raise
    except (OSError, RuntimeError, ValueError, zipfile.BadZipFile) as error:
        raise MobileError("PROJECT_FAILED", "未能生成完整移动工程，请检查模板、权限和磁盘空间。") from error


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--platform", choices=("android", "ios"), required=True)
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--build-number", type=int, required=True)
    parser.add_argument("--runtime-sha256")
    for key in ("archive", "work", "output", "icon", "android-runtime"):
        parser.add_argument("--" + key, type=Path, required=key in ("archive", "work", "output"))
    try:
        result = build_mobile_project(**vars(parser.parse_args()))
    except MobileError as error:
        result = {"ok": False, "code": error.code, "message": str(error)}
    sys.stdout.buffer.write(_canonical(result) + b"\n")
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
