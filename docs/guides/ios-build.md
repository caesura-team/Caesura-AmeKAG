# 在 Mac、iPhone 和 iPad 上运行 Caesura

从仓库根目录执行下列命令。Mac 需要完整 Xcode、CMake 3.25 以上、Python 3.12 和项目测试依赖。先用 `xcodebuild -version` 和 `xcrun --sdk iphoneos --show-sdk-path` 确认已选中带 iOS SDK 的 Xcode。

## macOS 本地播放器

```sh
brew install cmake sdl3 freetype zstd openssl@3 pkg-config lua python@3.12 ninja node@22
export PATH="$(brew --prefix node@22)/bin:$(dirname "$(xcrun --find git)"):$PATH"
python3.12 -m venv build/apple-python
. build/apple-python/bin/activate
python -m pip install PyYAML==6.0.3
cmake --preset macos-foundation -DBX_CONFIG_DEBUG=1 \
  -DCAESURA_NODE_PROGRAM="$(command -v node)" \
  -DCMAKE_PREFIX_PATH="$(brew --prefix openssl@3);$(brew --prefix sdl3)" \
  -DPython3_EXECUTABLE="$(command -v python)"
cmake --build --preset macos-foundation --parallel 4
mac="$PWD/build/presets/macos-foundation"
app="$mac/CaesuraPlayer.app"
python scripts/verify_apple_player.py --platform macos "$app"
(cd "$(mktemp -d)" && "$app/Contents/MacOS/CaesuraPlayer" --backend metal --frames 60)
ctest --test-dir "$mac" -C Debug --output-on-failure
```

Web 测试使用 Node 22。将 `xcrun --find git` 指向的实际工具目录放在系统分派程序前面，便于测试核对工具身份。若本机没有本地 AI 服务，CTest 会按验证配置跳过 `CaesuraHeadlessAiSmoke`。macOS 的 TGZ 构建从同一暂存目录打包，使用系统 `tar` 禁用 AppleDouble 元数据，CPack 按最终文件计算 SHA-256。

双击 `CaesuraPlayer.app` 可持续运行示例。仅重建播放器可用 `cmake --build "$mac" --target CaesuraPlayer`。本地开发包依赖本机的 SDL3 和 OpenSSL 动态库，可用 `otool -L "$app/Contents/MacOS/CaesuraPlayer"` 核对。`CaesuraAmeKAG` 命令行和 CPack 安装布局独立于这个开发包。

## 构建本地独立 Mac 播放器

若要在没有 Homebrew 动态库的 Mac 上测试，可从源码构建静态 SDL3，并使用静态 OpenSSL。下面的命令沿用上面的 Python 环境。此开发版本没有公证或分发签名。

```sh
macwork="$(cd "$(mktemp -d)" && pwd -P)"
git clone --depth 1 --branch release-3.2.0 https://github.com/libsdl-org/SDL.git "$macwork/SDL"
cmake -S "$macwork/SDL" -B "$macwork/sdl-build" -G Ninja \
  -DCMAKE_BUILD_TYPE=Release -DSDL_SHARED=OFF -DSDL_STATIC=ON \
  -DSDL_TESTS=OFF -DSDL_EXAMPLES=OFF -DCMAKE_INSTALL_PREFIX="$macwork/sdl"
cmake --build "$macwork/sdl-build" --parallel 4
cmake --install "$macwork/sdl-build"
cmake -S . -B "$macwork/player" -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DCAESURA_ENABLE_FFMPEG=OFF -DCAESURA_LIVE2D=OFF -DCAESURA_HAS_STEAM=OFF \
  -DCAESURA_REQUIRE_TEST_PREREQUISITES=ON -DPython3_EXECUTABLE="$(command -v python)" \
  -DOPENSSL_USE_STATIC_LIBS=TRUE -DOPENSSL_ROOT_DIR="$(brew --prefix openssl@3)" \
  -DSDL3_DIR="$macwork/sdl/lib/cmake/SDL3"
cmake --build "$macwork/player" --target CaesuraPlayer --parallel 4
app="$macwork/player/CaesuraPlayer.app"
python scripts/verify_apple_player.py --platform macos "$app"
otool -L "$app/Contents/MacOS/CaesuraPlayer"
codesign --force --sign - "$app"
codesign --verify --strict "$app"
```

检查 `otool` 列出的依赖均在 `/System/Library/` 或 `/usr/lib/` 下。上面的临时签名仅用于本机开发。若要制作仓库原有的命令行 TGZ，按 [macOS Release 工作流](../../.github/workflows/validate-engine.yml) 构建共享 SDL3，并用 `otool -D` 核对其标识为 `@rpath/libSDL3.0.dylib`。带 Homebrew 绝对路径的 SDL3 会被安装检查拒绝。

## 准备真机依赖

在同一个终端中使用上述 Python 环境。以下示例为 arm64 真机构建静态 SDL3 和 OpenSSL，版本与 [Apple 验证脚本](../../scripts/eas/run_apple_validation.py) 一致。选择新的工作目录可避免混用 macOS、模拟器和真机切片。可保留带括号的源码路径。请使用不带括号的 Xcode 构建目录，否则部分版本的 CMake 在生成 ZERO_CHECK 阶段的 make 命令时会漏掉路径引号。

```sh
work="$(cd "$(mktemp -d)" && pwd -P)"
minimum="$(python scripts/apple_ios_target.py iphoneos)"
git clone --depth 1 --branch release-3.2.4 https://github.com/libsdl-org/SDL.git "$work/sdl"
git clone --depth 1 --branch openssl-3.3.2 https://github.com/openssl/openssl.git "$work/ssl"
cmake -S "$work/sdl" -B "$work/sdl-build" -G Xcode \
  -DCMAKE_SYSTEM_NAME=iOS -DCMAKE_OSX_SYSROOT=iphoneos \
  -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_OSX_DEPLOYMENT_TARGET="$minimum" \
  -DSDL_STATIC=ON -DSDL_SHARED=OFF -DSDL_TEST_LIBRARY=OFF -DSDL_TESTS=OFF \
  -DSDL_DOCS=OFF -DCMAKE_XCODE_ATTRIBUTE_CODE_SIGNING_ALLOWED=NO \
  -DCMAKE_INSTALL_PREFIX="$work/sdl-ios"
cmake --build "$work/sdl-build" --config Release --parallel 4 \
  -- CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO
cmake --install "$work/sdl-build" --config Release
(
  cd "$work/ssl" && perl Configure ios64-xcrun --prefix="$work/ssl-ios" \
    --libdir=lib --target="arm64-apple-ios${minimum}" no-shared no-tests no-apps no-docs &&
    make -j4 && make install_sw
)
```

最低版本取引擎基线 14.0 和所选 SDK 支持下限中的较高者。切换 SDK 后重新选择最低版本，并用相同版本重建依赖。模拟器需要独立的 `iphonesimulator` 切片和 `-simulator` 目标三元组。

## 生成 Xcode 工程

下面的函数复用相同的依赖。无签名检查和真机安装各用一个构建目录。不要提交个人团队 ID、设备 ID、证书、描述文件、构建目录或签名日志。

```sh
configure_caesura_ios() {
  cmake -S . -G Xcode -DCMAKE_SYSTEM_NAME=iOS -DCMAKE_OSX_SYSROOT=iphoneos \
    -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_OSX_DEPLOYMENT_TARGET="$minimum" \
    -DCAESURA_LIVE2D=OFF -DCAESURA_ENABLE_FFMPEG=OFF -DCAESURA_HAS_STEAM=OFF \
    -DCAESURA_REQUIRE_TEST_PREREQUISITES=ON -DPython3_EXECUTABLE="$(command -v python)" \
    -DSDL3_DIR="$work/sdl-ios/lib/cmake/SDL3" -DOPENSSL_ROOT_DIR="$work/ssl-ios" \
    -DCMAKE_XCODE_ATTRIBUTE_PRODUCT_BUNDLE_IDENTIFIER=com.caesura.amekag "$@"
}

configure_caesura_ios -B "$work/probe"
cmake --build "$work/probe" --config Debug --parallel 4 \
  -- CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO
python scripts/verify_apple_player.py --platform ios "$work/probe/Debug-iphoneos/CaesuraAmeKAG.app"
xcrun vtool -show-build "$work/probe/Debug-iphoneos/CaesuraAmeKAG.app/CaesuraAmeKAG"
```

确认 `platform IOS` 和 `minos`。测试夹具属于 `tests/Debug-iphoneos/CaesuraTests.app`。编译成功只能证明该切片可构建，测试运行需要另行记录。

## 免费签名和真机安装

在 Xcode 设置中登录 Apple 账户，接入并解锁设备，按系统提示完成配对和开发者模式设置。为当前终端设置 `TEAM_ID`、`BUNDLE_ID`、`DEVICE_ID`。分别使用自己的开发团队标识、可用且唯一的反向域名标识和 Xcode 的 Devices and Simulators 所示设备标识（UDID）。可用 `xcrun devicectl list devices` 核对连接状态。

```sh
configure_caesura_ios -B "$work/device" \
  -DCMAKE_XCODE_ATTRIBUTE_DEVELOPMENT_TEAM="${TEAM_ID:?}" \
  -DCAESURA_APPLE_BUNDLE_ID="${BUNDLE_ID:?}"
xcodebuild -project "$work/device/CaesuraAmeKAG.xcodeproj" \
  -scheme CaesuraAmeKAG -configuration Debug -destination "platform=iOS,id=${DEVICE_ID:?}" \
  -allowProvisioningUpdates -allowProvisioningDeviceRegistration build
app="$work/device/Debug-iphoneos/CaesuraAmeKAG.app"
python scripts/verify_apple_player.py --platform ios "$app"
codesign --verify --strict "$app"
xcrun devicectl device install app --device "$DEVICE_ID" "$app"
xcrun devicectl device process launch --device "$DEVICE_ID" "$BUNDLE_ID"
```

也可打开该 Xcode 工程，选择 `CaesuraAmeKAG` 方案和已连接设备，使用 Run 查看控制台。若首次安装后 iOS 拒绝启动，先核对签名、目标设备和描述文件。若提示未信任开发者，在“设置 → 通用 → VPN 与设备管理”核对并信任自己的开发者身份。

个人团队适合本机测试，免费描述文件有效期为 7 天。到期后需重新构建并安装。TestFlight 与 App Store 分发需要 Apple Developer Program 成员资格和相应的 App Store Connect 权限。详见 [Apple 开发者账户概览](https://developer.apple.com/cn/help/account/basics/about-your-developer-account/) 和 [TestFlight](https://developer.apple.com/cn/testflight/)。

## 限帧验收

在 iPhone 上关闭正在运行的旧测试实例，解锁设备后执行以下命令。

```sh
xcrun devicectl device process launch --device "$DEVICE_ID" --console "$BUNDLE_ID" \
  -- --backend metal --frames 180
```

2026-12-12 在 Apple Silicon Mac 和 iPhone 13 mini 的本地 Debug 构建上分别运行了 60、180 帧。Xcode 27.2 对应真机包的最低系统版本为 iOS 15.0。两端均记录了渲染器、字体、背景、音乐和帧数。最后一行表示引擎已清理。设备上的 UIKit 宿主需另行停止。

```text
[BgfxRenderDevice] Renderer: Metal (non-homogeneous)
[ENGINE] [INFO] Loaded default font: assets/fonts/NotoSansCJKsc-Regular.otf (22px)
[TextureManager] Loaded: assets/bg/classroom.png -> id=1
[Audio] BGM: assets/bgm/daily.wav (handle 12292, fade 0.0s)
[ENGINE] [INFO] Frame limit reached (180 frames); exiting.
Caesura (AmeKAG) shut down cleanly.
```

以上为 iPhone 日志节选，Mac 限帧行显示 `60 frames`。另已编译 arm64 真机 Debug、Release 和模拟器 Debug，并逐文件核对 Xcode 生成的测试资源。模拟器未运行。两次结果仅用于[平台支持矩阵](../design/platform-support-matrix.md)的 Boot 级别。iPad 实机、完整剧情、发布签名和商店分发仍待独立验证。

## 运行检查

- 两个平台都应报告 `Renderer: Metal`、默认字体、`assets/bg/classroom.png` 和 `assets/bgm/daily.wav`。用实际画面核对背景和对白。音频加载日志只能确认播放请求，听感、来电打断和耳机切换要单独验证。
- `--frames 180` 仅供限帧检查。在 Xcode 中应看到帧数达到限制和引擎清理完成。用 Xcode 的停止按钮结束本次调试，再正常启动即可。
- 检查左、右横屏的安全区和触摸位置。点击画面外的黑边、从黑边滑进画面再抬手都不应推进剧情。切后台再返回后检查画面、音频和存读档。
- 构建目标包含 iPhone、iPad，声明支持间接指针事件。iPad 预留验收包括 4∶3 横屏、指针、触摸、可调整窗口、旋转和恢复。桌面 SDL 事件测试不能代替 iPad 实机。
- 播放器从应用包的 `CaesuraContent` 加载 `assets`、`scripts` 和 `demo`。存档、设置、日志和缓存写入 SDL 返回的 Application Support 目录。移动或更新应用时只刷新保留的资源链接。原有同名普通文件或目录会阻止启动，以保护已有内容。`--resource-root` 和 `CAESURA_RESOURCE_ROOT` 仍可显式选择开发目录。
