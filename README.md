<div align="center">

<img src="docs/assets/branding/caesura-engine.png" alt="Caesura engine logo" width="144" height="144">

# Caesura (AmeKAG)

**Next Generation of Visual Novel**

**现代化跨平台视觉小说引擎 · KAG Neo-Genesis 脚本 · C++20 内核**

*A modern, cross-platform visual novel engine — KAG Neo-Genesis scripting on a C++20 core.*

[![CI](https://github.com/caesura-team/Caesura-AmeKAG/actions/workflows/ci.yml/badge.svg)](https://github.com/caesura-team/Caesura-AmeKAG/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/caesura-team/Caesura-AmeKAG)](https://github.com/caesura-team/Caesura-AmeKAG/releases)
[![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](LICENSE)
![Platforms](https://img.shields.io/badge/platforms-Windows%20%7C%20Linux%20%7C%20macOS%20%7C%20Web%20%7C%20Android%20%7C%20iOS-2ea44f)

[快速开始](#快速开始) · [教程与示例](#教程与示例) · [文档](#文档) · [平台支持](#平台支持) · [参与开发](#参与开发)

</div>

---

Caesura 是面向程序员与独立团队的源码可用视觉小说引擎。剧本语言是 **KAG Neo-Genesis** —— KAG
脚本语言的现代化迭代（由 KAG3 演化而来、兼容 KAG3，旧工程可导入迁移）；从写下第一行剧本，
到把游戏打包成 Windows / Linux / macOS / Web 四个平台的成品，全部工作流在一个仓库内完成。

引擎内核为 C++20：bgfx 渲染、SDL3 窗口、SoLoud 音频、Lua 5.4 脚本 VM。模块、接口头和纯虚方法数量由[源码 API 普查](docs/api/api-stats.md)生成；这些统计不表示运行测试或覆盖率。

**[下载引擎和 Studio](https://github.com/caesura-team/Caesura-AmeKAG/releases)** · 编写剧本可直接安装 Studio 预览版，内含引擎与导出工具。使用命令行或集成到其他工具时，可单独下载引擎开发包。详见 [Studio 创作入门](docs/guides/studio-getting-started.md)和 [MCP 接入指南](docs/guides/engine-mcp.md)。

## 核心特性

**创作体验**

- **KAG Neo-Genesis 剧本语言**：声明式契约命令涵盖对白、选择支、存档/回滚/履历、NVL、参数化宏、内联文本标记、i18n 热切换（数量以[自动生成的命令参考](docs/api/command-contracts.md)为准）
- **KAG + Lua 混合脚本**：`[eval]` / `[iscript]` 在剧本内嵌 Lua，`kag.*` API 反向驱动剧情；也可以纯 Lua 直驱引擎
- **Caesura Studio（作者试用）** 提供可视化剧情编辑、素材管理、原生预览、项目诊断及离线游戏导出。[Studio 创作入门](docs/guides/studio-getting-started.md) · [首次作者试用任务](docs/guides/studio-first-project-trial.md)
- **caesura 命令行**：`doctor` 环境体检、`create` 五模板脚手架、`check` 剧本契约校验、`flow` 分支图与死分支诊断、`i18n` 本地化管线、`build` / `package` 一键出包

**引擎内核**

- **渲染**：bgfx 多后端——三层合成、GPU 粒子、视频播放、转场特效、后处理链（bloom / vignette / LUT）、FreeType CJK + Ruby 注音。D3D11/OpenGL 的已执行图像范围见[U16记录](docs/plans/2026-09-09-007-native-render-effects-execution.md)；Metal、设备与当前整合候选按各自证据验证。
- **音频与动画**：SoLoud 三总线（BGM / Voice / SE）、Live2D（Cubism SDK 可选）、SMA 骨骼动画、3D 小游戏场景
- **存档系统**：加密存档、版本迁移、回滚快照、履历回看及显式云传输。可选 Steamworks/Live2D 的 SDK ON 编译与实际账号、模型运行分层记录，见[U26边界](docs/plans/2026-09-20-016-optional-sdk-cloud-boundaries-execution.md)及[当前 Windows 语音口型诊断](docs/plans/2026-09-28-001-u26-voice-lipsync-validation.md)。
- **分发安全**：CARC 加密归档（AES-256-GCM + Ed25519 签名）；最终包按指定路径和摘要接受静态、依赖与隔离运行检查，实际通过范围见[包验证记录](docs/plans/2026-09-13-013-final-package-isolation-execution.md)。

**质量保障**

- CI 配置包含 Windows MSVC、Linux GCC、macOS Clang 及 iOS/Android 检查。工作流存在不等于本次执行成功；各源码的完整运行、可选跳过和最终产物记录见[当前待办](docs/plans/2026-09-05-003-runtime-foundation-todo.md)。
- 崩溃诊断面向玩家友好呈现（项目/场景/命令定位 + 日志目录直达），ErrorUI 零 GUI 框架依赖、崩溃时也能显示错误

## 快速开始

> 完整入门（前置依赖、三平台差异、常见问题）：**[docs/guides/getting-started.md](docs/guides/getting-started.md)**

**路径 A · 使用发布包**　从 [Releases](https://github.com/caesura-team/Caesura-AmeKAG/releases) 下载对应平台的引擎或 Studio。新版剧本以 `.Ksn` 结尾。升级前请备份工程和存档，打开旧 `.ks` 工程后在生成的副本中检查剧情与素材引用。

**Apple 芯片 Mac** 从 v1.2.1 起，打开 `Darwin-arm64.dmg`，把左侧的 `Caesura.app` 拖入右侧“应用程序”，再打开应用运行示例。要创建工程或使用命令行工具，请下载同版本的 `Darwin-arm64.tar.gz`。[安装、存档位置与旧版处理](docs/guides/getting-started.md#mac-finder)

**路径 B · 源码构建**　Windows 新检出需要完整的 SDL3 开发包。下例使用 vcpkg。也可用 `-DSDL3_DIR=<SDK>/cmake` 指定已解压的 SDK。仓库中的头文件和配置不含 Windows 二进制库。Linux 和 macOS 的步骤见[入门指南](docs/guides/getting-started.md)。

```bash
git clone --filter=blob:none https://github.com/caesura-team/Caesura-AmeKAG.git   # 部分克隆 ~25MB
cd Caesura-AmeKAG
cmake -B build -S . -G "Visual Studio 17 2022" -A x64 -DCMAKE_TOOLCHAIN_FILE="C:/vcpkg/scripts/buildsystems/vcpkg.cmake"
cmake --build build --config Debug --parallel
```

构建完成后，可通过 CLI 创建、校验并组装第一个游戏：

```powershell
python scripts/caesura.py create my_vn --template basic
python scripts/caesura.py check my_vn/story.Ksn
python scripts/caesura.py build my_vn --engine build/Debug/CaesuraAmeKAG.exe --config Debug
```

随后从生成的 `dist/my_vn-game/` 目录启动 `CaesuraAmeKAG.exe`。`caesura build` 使用已有引擎二进制组装游戏目录；需要 ZIP 时运行 `python scripts/caesura.py package my_vn --target windows --engine build/Debug/CaesuraAmeKAG.exe`。具体操作与验证边界见[开发指南](docs/team/development-guide.md)。

## 从旧工程继续创作

KAG Neo 剧本使用 `.Ksn`，新建工程的入口为 `story.Ksn`。在 Studio 中打开含有旧 `.ks` 的工程，会在旁边生成并打开 `原工程名-Ksn`。原件保留。也可以在启动中心选择 **导入 .ks 剧本**，或运行 `python scripts/caesura.py import-ks "旧工程"`。同名冲突会停止转换。KAG3 专用语法的转换范围见[导入指南](docs/guides/kag3-import.md)。

## 连接 AI 开发工具

在 Studio 的命令面板里搜索 **MCP**，或在 SDK 根目录运行以下命令，复制当前工程的只读连接配置。

```powershell
python scripts/caesura.py mcp --project my_vn --config codex
```

引擎提供本地 stdio 接口，支持搜索、场景导航、素材清单、诊断和分支演练。写入需要单独启用，并核对剧本版本。[Agent 接入指南](docs/guides/engine-mcp.md)列出了 Codex、Claude Code、VS Code、Cursor、Gemini CLI 和其他客户端的配置。

## 教程与示例

| 内容 | 位置 | 说明 |
|---|---|---|
| 16 步教程 | `demo/tutorial/` | 从 hello 到 tween，覆盖全部核心命令 |
| 示例游戏《单程回信》 | `demo/example_game/` | 三结局完整短篇（The One-Way Reply，约 15–18 分钟） |
| 项目模板 ×5 | `tools/project_templates/` | blank / basic / kag3 / live2d / showcase |
| Golden 项目 | `tests/projects/golden_vn/` | 端到端质量基准（对白/选择/回滚/履历/存读档） |

## 文档

| 主题 | 文档 |
|---|---|
| 入门：从克隆到第一个游戏 | [guides/getting-started.md](docs/guides/getting-started.md) |
| KAG3 兼容性与迁移 | [compatibility.md](docs/compatibility.md) |
| KAG 命令参考（自动生成） | [api/command-contracts.md](docs/api/command-contracts.md) |
| 表达式语言（`[if]` / `[eval]` / `${}`） | [api/kag-expression-language.md](docs/api/kag-expression-language.md) |
| Lua API 参考 | [api/lua-modules.md](docs/api/lua-modules.md) |
| 编辑器 RPC API | [api/editor-api-reference.md](docs/api/editor-api-reference.md) |
| 引擎架构拓扑 | [design/engine-architecture-topology.md](docs/design/engine-architecture-topology.md) |
| 能力矩阵（82 项） | [design/engine-capability-matrix.md](docs/design/engine-capability-matrix.md) |
| 资源管线 | [guides/asset-pipeline.md](docs/guides/asset-pipeline.md) |
| 发布流程 | [guides/release-process.md](docs/guides/release-process.md) |
| 构建、测试、CLI 与受控验证 | [team/development-guide.md](docs/team/development-guide.md) |
| Codex 项目工作流与技能 | [team/codex-workflow.md](docs/team/codex-workflow.md) |

## 平台支持

| 平台 | 已记录的范围 | 继续验证的边界 |
|---|---|---|
| Windows / Linux | 候选 `e4e40be2` 的托管 run [37195162558](https://github.com/caesura-team/Caesura-AmeKAG/actions/runs/37195162558) 记录了 Windows/Linux Debug 与 Release&Package 的门禁、执行计数和最终包运行校验；U22/U23 记录保留更早的最终包隔离与发布输入 dry-run 范围 | 新整合候选须单独验证；托管结果不推导发布、设备或商店通过 |
| Web | 同一候选 run 记录了 Web Final Package（目录/ZIP/Pages tar）及包内运行校验；更早记录保留 Chrome 根/子路径、存读档和离线恢复 | 其他浏览器、物理音频、Pages 部署及新整合候选按实际执行范围说明 |
| macOS | 同一候选 run 记录了 macOS Debug/Release&Package 与 TGZ/DMG 运行收据；更早记录保留安装、重定位、实际进程映像和包内依赖 | 窗口化 Metal 运行仍 hardware-gated；ad-hoc 签名不等于 Developer ID/公证 |
| Android | 同一候选 run 记录了编译、TEST 签名 APK/AAB 与包契约证据；K40 历史真机记录保留为独立范围 | 当前候选真机安装/运行 NOT_RUN；正式签名与商店仍为 ? |
| iOS | 同一候选 run 记录了 CMake 编译探针与 Metal shader 校验；历史 Expo 编译与模拟器记录有独立记录 | 当前候选真机 Metal、安装与签名交付仍须验证；未签名编译不等于设备通过 |

具体提交、原始证据摘要和未测条件见[当前待办](docs/plans/2026-09-05-003-runtime-foundation-todo.md)与 [I8 候选范围验收记录](docs/plans/2026-10-26-002-i8-candidate-scope-acceptance.md)；该记录给出 `release_ready=false` 以及 EAS、真机、Steam、物理音频与 hosted tag dry-run 的 NOT_RUN 条件。[平台矩阵](docs/status/platform-status.md)保留逐项历史记录；普通文档生成只检查结构和引用，不重新执行设备、日志或包验证。

## 参与开发

- **[AGENTS.md](AGENTS.md)** 是本仓库的工程宪章：模块边界、接口规范、BackendRegistry 依赖注入、耦合预算——动手前必读。
- 合并门槛：全量构建零错误 + C++ / Lua / CTest 满足当前验证要求；发现数、失败和跳过以实际运行结果报告（命令见[开发指南](docs/team/development-guide.md)，协作方式见[Codex 工作流](docs/team/codex-workflow.md)）。
- 提交信息遵循 `type(scope): description`（`feat` / `fix` / `test` / `docs` / …）。

## 赞助项目

欢迎通过 **微信支付**、**支付宝** 或 **PayPal** 支持 Caesura 的开发与维护：[查看收款码与赞助方式](docs/guides/sponsorship.md)。感谢每一份支持。

| 微信支付 | 支付宝 | PayPal |
| :---: | :---: | :---: |
| <img src="docs/assets/sponsorship/wechat.jpg" alt="微信支付收款码" width="260"> | <img src="docs/assets/sponsorship/alipay.jpg" alt="支付宝收款码" width="260"> | <img src="docs/assets/sponsorship/paypal.png" alt="PayPal 收款码" width="260"> |

## 许可证

原生发行包的 `licenses/` 目录保留 FreeType、SoLoud 和 zstd 的许可文本。
Portions of this software are copyright © 1996–2024 The FreeType Project (www.freetype.org). All rights reserved.

自 2026-12-28 起，Caesura 对有权按新条款授权的自有代码、文档、示例与素材采用 [MIT + No Capture License（MITNC-1.1）](LICENSE)，涵盖引擎、Studio、Web、移动端、扩展和工具。SPDX 标识为 `LicenseRef-MITNC-1.1`。第三方组件和素材沿用各自的许可证。

[MITNC-1.1 上游文本](https://github.com/the-shop/mitnc/blob/8dea197056e82416279401cd7223d6ff8ad0f198/LICENSE)按行为界定受排除的主体。复制或再分发时，请保留完整许可文本、版权声明、SPDX 标识和相关署名，并遵守第 2 条的限制。此次更新不改变已按 MITNC-1.0 分发的副本所附条款。

**历史许可变更声明（2026-12-21）**

2026-12-21，项目方宣布对上述自有内容仅按 [MITNC-1.0](https://github.com/caesura-team/Caesura-AmeKAG/blob/a94f1f82115ee2f7620d1acfcf9052be8205c86e/LICENSE) 授权，停止提供 MIT 许可，并在适用法律允许的范围内撤回此前的 MIT 授权。该声明取代此前的补充授权说明。

该声明涵盖当时及此前所有版本的源码和发布包，包括仅有标签的 [v1.0.0-alpha](https://github.com/caesura-team/Caesura-AmeKAG/tree/v1.0.0-alpha)、v1.0.0、v1.0.1、v1.1.0、v1.2.0、v1.2.1 和 v1.3.0。原始标签及发布包未改动，其中的 MIT 文本记录发布时的许可条款。此前授权能否撤回及撤回的效力由适用法律决定。
