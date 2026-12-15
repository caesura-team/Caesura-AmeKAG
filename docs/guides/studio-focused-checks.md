# Studio 小改动的本地检查

先选与改动直接相关的一组。全部命令从源码根目录执行，使用 Python 3.12 和[编辑器指南](../../editor/README.md)对应的 Node、锁定依赖及原生工具链。新建一份独立的证据目录。不要将真实作者的工程、应用配置或日常日志作为测试输入。

| 改动位置 | 首选检查 | 仍需单独复验 |
|---|---|---|
| Studio 文稿、工程会话 | 文本往返与 Electron 工作区单测 | 实际桌面窗口保存、关闭与冷重开 |
| Windows / Linux 启动与资源定位 | `packaged-startup` 对真实引擎执行无窗口启动 | 完整交付目录、动态库闭包、GPU、声音及安装体验 |
| macOS Finder 启动 | 仅生成 DMG，再挂载、迁移并通过 Launch Services 启动 | 作者软件和游戏各自的签名、公证与升级 |
| Web 存档、选项、离线清单 | Wasmoon + jsdom 存档回归和离线清单单测 | 实物 ZIP 在真实浏览器的根路径、子路径及离线冷重开 |

## Windows / Linux 引擎启动

[单项工具](../../tools/studio_check.py)调用[原生启动测试](../../tests/scripts/test_packaged_startup_cli.py)。它用临时目录模拟开发输出、已安装工具包和游戏目录，覆盖中文路径、空目录、启动目录里有同名诱饵脚本、模板缺失、显式资源根以及损坏后恢复。缺少必要脚本时，拒绝启动才符合预期。先看每例的 `passed`，再看进程退出码。

Windows PowerShell 中，`STUDIO_ENGINE_ROOT` 指向可信的引擎安装目录，`ENGINE_BUILD` 指向已配置好的本次检出对应的原生 CMake 构建目录。已有可执行文件时，第一条检查不调用编译器。

```powershell
$qa = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid().ToString('N')))
$engine = Join-Path $env:STUDIO_ENGINE_ROOT 'CaesuraAmeKAG.exe'
python -I -B tools/studio_check.py packaged-startup --engine "$engine" --output "$qa/boot"
if ($LASTEXITCODE) { throw "查看 $qa/boot/commands 和 $qa/boot/startup" }
```

修改 C++ 后，改用下面的入口。等待同一构建目录的其他作业结束。仅构建 `CaesuraAmeKAG` 目标及其依赖，不运行全量测试、CPack 或远端 CI。配置可选 `Debug` 或 `Release`，必须与生成器和构建缓存相符。编译失败立即停止，不会试用磁盘上旧的可执行文件。

```powershell
python -I -B tools/studio_check.py packaged-startup --build-dir "$env:ENGINE_BUILD" --config Debug --output "$qa/boot-debug"
if ($LASTEXITCODE) { throw "查看 $qa/boot-debug/commands" }
```

Linux 使用同一工具。下例选择已安装的引擎，按实际位置设置 `STUDIO_ENGINE_ROOT`。

```bash
qa="$(mktemp -d)"
python3 -I -B tools/studio_check.py packaged-startup \
  --engine "$STUDIO_ENGINE_ROOT/CaesuraAmeKAG" --output "$qa/boot"
```

输出目录须为仓库外的新路径，父目录已存在且不通过链接。复验请选择另一个新路径。命令退出非零时，保留现有目录与首个失败。构建上限 900 秒，启动脚本上限 120 秒，每次引擎启动上限 20 秒。单例超时会停止后续场景，报告分别显示已报告数与应有数。检查器按场景核对原始输出、入口标记、RPC 回复和退出码。缺件场景须按约定报告路径并返回 1，意外崩溃或缺少场景均无法通过。

| 证据 | 用途 |
|---|---|
| `diagnostic.json` | 本地结果、目标、平台、命令耗时、退出码、测试脚本与引擎 SHA-256、各场景状态。Git 检出时还记录当前 HEAD 和是否有未提交改动。已有二进制的来源不能由当前 HEAD 推定 |
| `commands/` | 每步精确命令及原始 `*.stdout.log`、`*.stderr.log`。报告生成前就失败时先看这里 |
| `startup/report.json` 及 `startup/<场景>/` | 驱动逐例的命令、启动目录、原始输出与错误。驱动提前退出时可能只有部分原件 |
| `diagnostics.zip` | 仅含去掉本机路径的 `diagnostic.json` 与 `streams.sha256`。只对命令和已报告场景的指定输出流取摘要。遇到目录联接、符号链接或硬链接使本次检查失败，不递归收集其他文件 |

只有 `result=ok` 且命令返回 0 才表明本次单项通过。原始日志留在本机，可能含机器路径，外发前另行检查。`release_eligible` 固定为 `false`。需要复验这个工具本身时，运行 `python -B tests/scripts/test_studio_check.py`。

## Studio 文稿和工作区

下列 Windows 命令沿用上面的 `$qa`。首次在新检出中使用时按锁文件安装 `editor` 依赖。第一项验证文本边界，第二项使用受控的工作区进程和临时工程。若修改了界面，另用 `npm --prefix editor test -- src/studio/StudioApp.test.tsx`，随后在实际安装包中走查。

```powershell
npm --prefix editor test -- src/studio/sourceText.test.ts --no-cache 1> "$qa/text.out.log" 2> "$qa/text.err.log"
if ($LASTEXITCODE) { throw '文稿测试失败' }
node --test editor/electron/workspace.node-tests.cjs 1> "$qa/workspace.out.log" 2> "$qa/workspace.err.log"
if ($LASTEXITCODE) { throw '工作区测试失败' }
```

## Web 存档与离线清单

按锁文件安装 `web` 依赖。下列两个文件使用受控场景和离线资源样本。此范围内没有真实浏览器输入、设备播放或成品包安装证明。

```powershell
npm --prefix web test -- save-choice-regression.integration.test.js offline-manifest.test.js --no-cache 1> "$qa/web.out.log" 2> "$qa/web.err.log"
if ($LASTEXITCODE) { throw 'Web 专项失败' }
```

## macOS Finder 与磁盘映像

在有图形会话的 Apple Silicon Mac 上，按[现有 Finder 单项](../../.github/workflows/macos-finder-check.yml)配置 Release 构建、编辑器依赖和系统工具。以下命令只针对引擎示例应用。在同一次检出的仓库根目录用 Bash 执行，`ENGINE_BUILD` 为绝对路径。保留新建的 `$qa`，失败时先看失败步骤的日志。不要对挂载点、`Applications` 拖放链接或整个 CPack 暂存目录做递归归档。

```bash
set -euo pipefail
test -e .git
sha="$(git rev-parse HEAD)"
qa="$(cd "$(mktemp -d)" && pwd -P)"
echo "$qa"
cmake --build "$ENGINE_BUILD" --config Release --target CaesuraAmeKAG lua_cli >"$qa/build.log" 2>&1
npm --prefix editor run build >"$qa/editor.log" 2>&1
cpack --config "$ENGINE_BUILD/CPackConfig.cmake" -C Release -G DragNDrop -B "$qa/outputs" >"$qa/cpack.log" 2>&1
req="$ENGINE_BUILD/package-requirements-Release.json"
name="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["artifacts"]["dmg"])' "$req")"
dmg="$qa/outputs/$name"
python3 -B scripts/run_package_validation.py --diagnostic --platform macos --configuration Release \
  --source-sha "$sha" --input "$dmg" --sha256 "$(shasum -a 256 "$dmg" | cut -d' ' -f1)" \
  --attempt "$qa/validate-dmg" --container-format dmg --payload-relative-path Caesura.app \
  --requirements "$req" --requirements-sha256 "$(shasum -a 256 "$req" | cut -d' ' -f1)" \
  --python "$(command -v python3)" --hdiutil /usr/bin/hdiutil --audio-output software >"$qa/validate.log" 2>&1
python3 -B scripts/macos_app_smoke.py \
  --app "$qa/validate-dmg/app-launch/Applications/试用 Caesura.app" \
  --attempt "$qa/launch-services" >"$qa/launch.log" 2>&1
```

核对 `validate-dmg/package-run.json`、`validate-dmg/app-launch/app-launch.json` 和 `launch-services/launch-services.json`。只有直接启动通过且应用未变，才可继续系统启动检查。上述命令全部仅用于定位问题。合并与发布仍按[工程与验收手册](../plans/2026-12-14-003-studio-engineering-acceptance.md)核对同一版本的完整验证和最终产物。
