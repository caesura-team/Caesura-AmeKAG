# Studio 作者试用候选与验收记录

当前任务沿[执行手册](2026-11-20-002-studio-development-playbook.md)推进。Windows 与 Linux 已有本地试用包。下表记录实际验证过的候选及证据边界。

| 项目 | 观察结果 |
|---|---|
| Windows 基础门禁 | 固定提交 `62298895` 的 Windows Debug 证据收集通过。C++ 1,634 项全过，CTest 77 项零失败，AI 探针按既有条件跳过。 |
| Windows 作者试用包 | 从 `d603c3c0` 生成的 NSIS 候选通过安装器实际载荷复验。加入预览优化后的 `73f8c9e1` 未签名安装器 SHA-256 为 `3ab209252b34d574912e9fde53ae2cc429632e845dcbf86171cf0a088b835f2a2`。构建输出复验通过独立工程打开、保存重开、图形分支、图片与音频、拖动立绘、素材重命名及问题定位。 |
| Linux 作者试用包 | 加入预览优化后的 `73f8c9e1` AppImage，SHA-256 为 `30692c07b529ab700308e2b1ea36aa760f3aa0f3c57d732cb0e629898c8ce740`。在 Ubuntu WSL 的 Xvfb 会话以非管理员用户从 AppImage 载荷启动，桌面作者流程通过。 |
| 工程版本兼容 | 较早的 Windows Studio 候选编辑并保存仓外工程，新候选使用同一工程和独立用户配置重开，再切回旧候选读取。三个阶段的存盘内容一致。 |
| 同宿主游戏与冷恢复 | Windows 和 Linux 使用包内工具导出同系统游戏。在独立玩家目录启动并写入存档，冷启动从同一存档进入第二条路线。两条路线的实际原生画面可复验。 |
| 诊断、取消和协作 | 作者包可定位缺失素材。取消导出后核对旧 ZIP 摘要保持一致。素材批改前显示引用和版本，失败回滚与旧版本拒写有原生文件证据。 |
| 离线 Web 与翻译 | 私有工具在空 PATH 下打出 Web 归档。选定译文实际出现在 Windows 原生画面和真实 Chrome 根路径与子路径中。浏览器同轮存读档及离线重载通过。 |
| 预览性能 | 固定 Windows 工程的 30 次台词更新，完整构建加截图时 P95 为 4,762.92 毫秒，仅复用预览目录时为 2,399.22 毫秒。复用停在安全位置的原生进程后，30 次独立截图均显示更新版本，P95 为 1,060.54 毫秒，低于 2,000 毫秒目标。改变背景路径触发完整构建。 |
| Web 吞吐门禁 | Node 22.23.2、重新烘焙后的全套检查在 `ad6398c2` 通过 786 项。千行合成剧本的 Windows 吞吐 1.82 帧/毫秒，原门槛是 2。同机定向对照为 v1.1.0 的 1.06 与 `68303a04` 的 1.68，门槛保持原值。 |
| Apple Silicon | `a5e8931a` 在 Expo 完成未签名 DMG 构建、校验、只读挂载及 Studio 保存重开。下载 DMG 的 SHA-256 为 `c6941934f7b152b4bff48b70fbbd738f30d1d6bbf3f12cca07ec0a72f08dc743`，与 worker 记录一致。扩展作者链路使用由 v1.1.0 基线复原的 Git bundle。签名、公证和默认系统策略下的安装须由配置环境完成。[已通过的 Expo 运行](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a20765-4eab-7479-8659-430ccd01e6e8) |
| 首次创作试用 | 用户当前暂时无法安排五位试用者。试用脚本和耗时记录表已准备，结果留待实际作者完成。 |

`ad6398c2` 的三份离线试用包已重新构建并验证。Windows 安装器摘要为 `3ca0b3959b83b631edf8bc49cdc15fb32cfd8efd8b698773d41fea149d374299`，Linux AppImage 为 `81d09c2d99988f23de916908900f80610b3ed785a2c465073d0779737ae15d71`，macOS DMG 为 `81bde50967b7e8f9154726cd4547859273f3d64717004dfa6165e118e5acaa8b`。macOS 从只读挂载卷完成了图形创作、素材操作、同宿主导出与冷启动两条路线。[macOS 完整验收](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a20774-4cee-7fa5-87a8-b5d60ffc9898)

工程交接提交 `68303a04` 提供“复制工程”。复制以存盘内容为准，旧会话的草稿保留，已有目标拒绝覆盖。新目录打开的 Studio 译文按已验证的相对场景键定位。复制事务、翻译和界面回归均已通过。

## RPC 修复后的候选

生产源码为 `f0da017d`。之后的 `806ad712` 更新了测试端的协议就绪判断。前一个 Windows 全量运行在 `ad6398c2` 捕获到工作线程日志和 JSON-RPC 应答混写，导致 `CaesuraFixedStepCli` 失败。定向脚本在旧二进制上通过 18/23 项。修复把 stdio 输出分流移到启动引擎工作线程之前，新二进制通过 23/23 项，Debug 的 7 项 RPC、工作区及固定步长 CTest 定向检查全部通过。

| 平台 | 候选及已验收范围 |
|---|---|
| Windows x64 | Release NSIS 安装器 SHA-256 为 `0e0503bac01f043ba84a2a81dcf8602133e3a421555edc08ce44ea604b9ff78c`。从安装器解出的应用和引擎与构建输出摘要一致，引擎未链接 Debug CRT。实际载荷验证通过保存重开、两个图形结局、图片与音频流、原生画布拖动、素材重命名与缺失诊断，以及原生预览、ZIP 导出、存档与冷启动加载。独立干净 Windows 主机上的安装与试玩仍待验收。 |
| Linux x86_64 | AppImage SHA-256 为 `55246cb9d77fd6d2edcbd193579eb2f725af76a4cc1cdc3dfbfa40827d2b6c0a`。在 Ubuntu WSL 的 Xvfb 会话以非管理员身份启动实际 AppImage，通过同一套桌面创作与原生导出、冷启动复验。 |
| macOS arm64 | 未签名 DMG SHA-256 为 `0278aa66dcf791044c86f98c04e3ce99f24f5f1b96a96f82bfac990acbb92cda`。Expo 校验并只读挂载这个版本，实际桌面和原生导出测试通过。Apple Silicon 定向运行也通过千行合成脚本吞吐门槛。下载并核对本地 DMG 与 worker 摘要一致。[Expo 运行](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a208fa-1fcc-77d2-ad31-e31032d99aba) |

## 图形预览修复及复验

复查图像时发现 Windows 原生预览在两个不同的结局停点返回了相同的空画面。用慢速逐字显示扩大复现窗口并要求两张截图不同，旧代码触发回归。生产提交 `5b52b0b8` 在同一次状态请求中读取并完成台词显示，检查截图前后的剧情位置和显示状态，只缓存已稳定的画面。使用同一台 Windows 和同一份 Release 引擎复验，脚本通过，并人工确认两张图分别显示完整的「森林里的结局」和「城市的结局」。

| 平台 | 最新候选包 SHA-256 | 复验范围 |
|---|---|---|
| Windows x64 | `7f910d25b58f4fae99ca02f3049de38f9604a821f20197465f4d7418723b801b` | 未签名 NSIS 的实际载荷通过桌面作者操作、相邻候选交替重开同一工程、原生双结局截图、导出与冷启动读档。安装器中的预览模块与源码一致，原生 Release 二进制与 RPC 修复的候选一致。 |
| Linux x86_64 | `c50673a5e8cfe8e4599698c86a5ebd423f16e2b5d4b9f81cebc4111e109da9bc` | 以非管理员在 WSL/Xvfb 中从实际 AppImage 启动，完成桌面编辑、导出、冷启动读档及两张不同的原生结局截图。 |
| macOS arm64 | `c50968dc08638eb9655bbf5ed8bba56b8361d1c322e1c6ec27bccb247fe72e22` | 只读挂载未签名 DMG，通过桌面编辑、原生双结局截图、导出和读档。已将下载件与 worker 摘要比对，独立运行的 Web 千行吞吐门槛也通过。[Expo 运行](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a2090c-aaf0-7ad5-a580-da021d599400) |

使用 Windows 最新候选包内的工具重跑 `scripts/studio_preview_benchmark.mjs`。固定工程连续修改 30 次台词，复用 30 次，生成 30 张不同的原生截图，P95 为 683.90 毫秒。修改背景引用时走完整构建。

用候选包内的 Python 校验 Windows 导出 ZIP 的 CRC，再解压到新的玩家目录并启动解压出的引擎。首轮走到森林路线并写入存档，退出后冷启动读档，实际跑到城市路线。ZIP 摘要为 `9ee3f4fd20e011f2be1a8e40c042e979f75af14ba03c21585afe3454c122bdf5`。试验运行在本机，独立干净 Windows 电脑的安装、声音和交付验收仍待完成。

Windows Debug `806ad712` 全量构建及 C++ 1,634 项通过，Lua 主套件 154 项与独立套件 60 项全部通过。单独的 Windows Job 验证过程测试出现并发夹具读到空 JSON 的错误，`7102180b` 在写完后原子发布夹具数据，所有 15 项 Windows 过程测试通过。CTest 的路径测试仍从旧通道查找 Lua 启动标记。测试提交 `3c6ae258` 改为从 stderr 读取该标记，同一 Debug 二进制下，含空格、补充平面字符和从子目录启动的三个场景全部通过。

同一生产源码的 Apple Silicon 前端验证通过 675 项。首轮 Web 全套有 785 项通过，两项缺少真实 Lua 或测试所需的 Python。首轮 Electron 的两项失败来自断言未对齐 macOS 的临时目录别名。测试提交 `f35d7c95` 仍以原路径打开工程，断言改为比较引擎实际使用的规范路径，Linux 别名夹具下 Electron 12 项全过。[首轮 Web 与编辑器验证](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a20905-6572-7d21-8571-ef30d9108626)

补齐 Python、原生 Lua 与经过签名核验的 Chrome 之后，`3c6ae258` 在 Apple Silicon 通过编辑器 675 项及 Electron 12 项。Web 通过 786/787 项。真实 Chrome 完整跑完 `story.ks` 的固定路线，三次均报告 5,846 个脚本帧和 171 个渲染帧，中位吞吐 0.526 帧/毫秒，低于 0.8 的既有门槛。原门槛与失败日志保留。[完整 Web 与编辑器复验](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a210e9-f584-73e8-b868-ae3d93b10b98)

Ubuntu WSL 使用发布工作流的 Chrome 153.0.8010.52 与 Node 22.23.2，保留 Chrome 沙箱。全套通过 785/787 项，`story.ks` 为 0.0646 token/毫秒，门槛 0.08，合成千行场景为 1.983 帧/毫秒，门槛 2。相同宿主的定向对照中，v1.1.0 与候选均低于两项门槛。v1.1.0 分别为 0.0689 和 1.721，候选分别为 0.0602 和 1.422。该对照与原生打包并行，候选差值的原因仍需隔离测量。

## Windows 离线依赖

旧 Windows 试用包中的引擎和包内 Lua 均依赖本机已安装的 VC++ 运行库。实际导入表列出 `msvcp140.dll`、`vcruntime140.dll`、`vcruntime140_1.dll`，旧包缺少应用同目录副本。`bef67530` 从 Visual Studio 工具链定位可再分发运行库，Release 安装把库放在引擎和 Lua 各自的目录。运行库跟随引擎进入 Windows 游戏 ZIP。打包验证读取 PE 导入表，覆盖普通导入、延迟导入和随包动态库的传递依赖，拒绝缺失运行库、错误架构及 Debug CRT。Windows 和 Linux 的打包驱动测试均已通过。 [Microsoft 的应用本地部署说明](https://learn.microsoft.com/en-us/cpp/windows/determining-which-dlls-to-redistribute?view=msvc-170)

`bef67530` 的实物包 SHA-256 为 `0acfc67407b5885b917829d0406b7478f418b9a85e127cfed46e5860fccf58a5`，从安装器解出的桌面作者操作与原生导出通过。只保留 Windows 系统目录作为 PATH 时，进程模块枚举确认引擎、Lua、以及从导出 ZIP 解压的玩家引擎均实际加载可执行文件旁的三项 VC++ 运行库。

## RPC 启动诊断

`3c6ae258` 的运行时拒绝了错误签名，工作线程的启停输出与拒绝诊断混写，打碎了 Unicode 路径和诊断文本。保留旧二进制真实失败 40/41。把工作线程输出移到 stderr 后仍会与主线程在另一个 C 运行库流上的输出竞争。`9f6fc317` 保留主线程输出的线程池启停摘要和工作异常诊断，取消每条线程的启停输出。完整 Debug 构建完成后，归档 CLI 41/41 及包含它的 6 项定向 CTest 全部通过。测试端固定 UTF-8，便于保留异常时的路径。

## 2026-11-25 试用候选

三个候选均基于 `9f6fc317`。当前一轮在实际应用载荷中验证了编辑保存重开、分支制作、素材、原生预览、同宿主游戏 ZIP 导出和冷启动读档。Windows 另核对了导出 ZIP 的三个 VC++ DLL 与包内对应 DLL 字节完全一致。

| 平台 | SHA-256 | 实测入口 |
|---|---|---|
| Windows x64 | `7bcf4c51d92178d10287fb45206ca6d6052ae25a9f6a9f5801c8484eae3609cf` | 未签名 NSIS 的实际载荷，验证时 PATH 仅含 Windows 系统目录 |
| Linux x86_64 | `8a20ede5b317088ea0f830d347e09bda0987230c7ad9c60a3bdb6457a8175941` | 非管理员的 Ubuntu WSL/Xvfb，从实际 AppImage 启动 |
| macOS arm64 | `3dc3a4ac9b00af5bd502bd562f776dde20aab1a670f66d6c2953df10d84499e4` | Expo 只读挂载未签名 DMG，下载件摘要与 worker 相同。[完整包实测](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a210fb-d34f-7291-917c-b70ff9b5417f) |

`9f6fc317` 的 Windows 完整门禁已由收据收集器核验通过。C++ 1,634 项全部通过，Lua 主套件 154 项和独立套件 60 项全部通过。CTest 发现 80 项，79 项通过，`CaesuraHeadlessAiSmoke` 按配置跳过。后续的 Web、暂存权限及测试改动没有修改引擎 C++ 源文件。

## 2026-11-26 Web 性能与只读安装验收

`e2d9885d` 合并实时图层验证和快照比较，每次依然检查树结构、值及拒绝条件。使用真实 Wasmoon 验证删除节点、遍历时缩短子节点数组，以及读取属性时重入捕获。Windows 和 WSL 上的千行场景保留 64 个回滚记录和相同的已读标记。初版优化的同机配对测试中位耗时分别为 1,797.9 和 1,632.3 毫秒。

`af85f82c` 读取完整字体流并逐字节比对。只有全部字节及长度匹配才复用原缓冲区，内容变化时重新分配并解码。用项目内 16,437,364 字节的字体顺序交错测量 30 次，原读取并比较的中位耗时为 31.1 毫秒，流式匹配为 6.7 毫秒。真实 Chromium 测试仍保留原剧情、渲染帧与吞吐门槛。

- Windows 串行验证时，`af85f82c` 通过 Web 58 个文件中的 793 项。Chrome 主路线中位耗时 1,770.8 毫秒、0.1914 token/毫秒，千行场景中位耗时 1,663.9 毫秒、2.404 帧/毫秒。与原生验证并行的一轮保留了千行场景低于限制的原始失败。
- Expo 的 Apple Silicon 托管 Web 测试通过 792/793 项，桌面编辑器 675 项及 Electron 12 项全部通过。Chrome 主路线完整跑完并报告 171 个渲染帧，中位耗时 7,671.5 毫秒，吞吐仍低于既有门槛。合成千行场景通过。 [Expo 完整 Web 测试](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a21804-121a-758b-aea3-a53b67159f8d)
- `54c86270` 的 WSL Linux 完整 Web 套件通过 792/793 项。千行场景中位耗时 1,886.7 毫秒并通过。真实 Chrome 主路线正确到达终点，中位 4,410.2 毫秒、0.0769 token/毫秒，低于 0.08 门槛。独立 Linux worker 首轮缺少 CMake 与 Python venv。换用仓库工作流采用的系统 Lua 5.4 后，Expo 在启动前报告免费额度已用完，重置时间为 2026-12-01 00:00 UTC。该复验没有进程日志或测试结果。[Expo Linux 复验](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a2181e-380a-7c57-9491-6763f1ecea01)

Linux 实物包用已撤销写权限的目录复现了预览故障。旧的构建助手复制了目录的只读权限，临时脚本无法删除或重写。`bc6b3ce1` 在暂存副本补齐所有者访问位，保留原安装目录和执行位。Windows 和 Linux 构建 CLI 套件各跑过 41 项，最后一次权限调整后的定向回归也通过。额外用非管理员验证了从只能以组权限读取的目录复制，原文件保持原样，暂存文件可读写。

| 平台 | 候选包 SHA-256 | 实际验证 |
|---|---|---|
| Windows x64 | `5bce94a107766ac98506bb9276160a4c191c88ebe69de07dd018cac5e8d857ec` | 从实际 NSIS 载荷完成编辑、预览、冷启动读档。以 ACL 锁定安装根并验证写入确实被拒后，离线导出 Windows 与 Web，复验取消、源变化和输出变化。解压带静音 WAV 的游戏 ZIP，实际设备模式下观察到 BGM 启动、停止。 |
| Linux x86_64 | `f80fc9b8af314469bb50b621e42f0e50f2a25cfe24be4efe2090b7ddf02748c0` | 以非管理员从实际 AppImage 完成图形编辑、原生导出、冷启动读档。撤销安装树写权限后完成译文原生预览、Web ZIP 导出、CRC 校验、静态检查及真实 Chrome 根路径、子路径和离线重载。 |
| macOS arm64 | `e019040f62eadf61c468f075a11b06519bf68d3be97c91ea91750c02e4836869` | 只读挂载未签名 DMG，完成编辑、原生导出、冷启动读档与翻译 Web ZIP 导出。从 ZIP 解压找到 Unicode 目录下的能力表，CRC 和静态验证均通过。 [Expo 实物验证](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a21815-9e9a-7c72-9cdb-134850ba3a53) |

Windows 和 Linux 包使用生产提交 `bc6b3ce1`。Mac 包使用 `54c86270`，它将 ZIP 验证的定位依据改为解压后的能力表，保留前一轮 Mac 实际导出成功及测试目录定位失败的日志。`54c86270` 的 Windows Debug 完整门禁由收据收集器核验通过。C++ 1,634 项、Lua 主套件 154 项和独立套件 60 项均通过。CTest 发现 80 项，79 项通过，AI 探针按配置跳过。

Windows 上一候选 `af85f82c` 已从只读目录生成译文 ZIP，解压后在真实 Chrome 确认根路径与子路径中的译文和离线重载。Windows 实际 WinMM 生产设备探针观察到 80 毫秒静音语音的一次自然完成。静音测试与托管环境记录均未覆盖在另一台干净电脑上实际试听的要求。

## 2026-11-27 剧情图、时间线与交付 ZIP

- 在 Windows NSIS 实际载荷与 Linux AppImage 中，用 `9f6fc317` 保存工程，由 `bc6b3ce1` 重开，再换回前一候选复验。真实 Monaco 界面与磁盘内容一致，保留中文和补充字符。Windows 首次组合检查遇到了 DevTools 随机分配到 6665 端口，Node fetch 明确拒绝该端口。测试仅在该启动错误发生时重新启动一次，保留原日志，用注入相同启动错误后执行真实实物包操作来验证恢复。
- 两端均在实际时间线交换连续的两个背景动作，确认台词边界阻止越界移动。点击时间线回到编辑器并撤销一次即可还原两条动作。再次交换并保存后，BOM、CRLF、缩进和 Unicode 注释保持一致。引擎实际画面采样从蓝色 `[32,160,192,255]` 变为红色 `[192,64,48,255]`，重开工程仍渲染红色。
- 两端均从剧情图定位源码并修改静态跳转目标。在实际界面中核对动态目标显示「运行时确定」。保存后逐字核对，只有选中的静态目标发生变化。
- Windows 和 Linux 均使用随包 Python 校验实际导出的游戏 ZIP，再解压到独立玩家目录。在 Linux 按 ZIP 记录保留执行位。首轮启动运行森林结局并写入存档，重启从同一个槽位读档后运行城市结局。Mac 后续复验脚本已纳入这两条作者界面用例和 ZIP 解压启动。
- [入门指南](../guides/studio-getting-started.md)补充了平台打开方式、时间线与剧情图操作。已归档的候选仍包含生成时的帮助内容。
- Windows 实物包从空白配置打开了实际系统选址窗口，选定仓外中文路径并生成入门短篇、`entry.lua` 和 `story.ks`。通过图形表单写入并保存首句，再从 Studio 启动原生预览。首次运行的默认 1920×1080 画面暴露旧模板的固定 1280×720 对白框错位，英语台词落在框之外。该自动化路径没有计入五位独立作者试用。

## 2026-11-27 入门短篇对白框与试用包刷新

`7c591896` 为入门模板启用 `[textbox dock_bottom=true]`。对白框随逻辑视口对齐底部，为说话人和正文保留各自的行高。屏幕尺寸变化后的下一次对白会重新布局。测试覆盖 1280×720 与 1920×1080、短对白框、保持已有文字、回滚、旧固定坐标稿件与新旧存档读回。Windows Lua 主套件 154 项和独立套件 60 项全部通过，两端正式构建路径均成功重建 Web 玩家。

| 平台 | 试用包 SHA-256 | 实际验证 |
|---|---|---|
| Windows x64 | `7121a994e334d585eb2c4589c031fb07f3d0da79f8b8dd98ef993efae10eb87f` | 从未签名 NSIS 实际载荷核对默认模板、同配置升级和降回旧版、真实 Monaco 保存重开、时间线与剧情图。实际游戏 ZIP 解压后跑完两个结局并冷启动读档。 |
| Linux x86_64 | `ab7fd94f88514dba4b36f27fb0cb6b8ac3660f08e05a86672c18f6dd2bf21472` | 在 Ubuntu WSL/Xvfb 以非管理员运行实际 AppImage，复验默认模板、升级和降回、编辑重开、时间线与剧情图。实际游戏 ZIP 保留执行位，跑完两个结局并冷启动读档。 |

两个试用包的原生玩家均在仓外中文路径打开未修改的入门模板，完整显示首句。实际 1920×1080 画面中对白框为 `[0,880,1920,200]`，姓名和完整台词都在框内。存档快照保留底部对齐设置。macOS 当前仍使用上一节的 `54c86270` 未签名试用 DMG。新改动将在 Expo 额度恢复后复验。

两个实物包也通过了图形编剧的双结局、图片加载和项目音频流、真实渲染图层拖动与坐标保存，以及素材重命名和缺失诊断。试用资料 ZIP 已同步最新版入门指南与任务说明。练习素材、来源说明和空白记录表的字节与上一份一致。资料 ZIP 校验摘要为 `96eb2536713f251ba55c89e1a7b2f459d60a9c6f674c308aab5eea3aee15f857`。

Windows 实物包用包内工具离线导出未改写的入门短篇 Web ZIP，SHA-256 为 `7cfac5cc27a65f99fda03d52e4523ed0ba6815d6197a5af184eaa9cd06f2b94a`。解压件通过 CRC 和静态验证，实际 Chrome 在根路径和部署子路径均显示模板首句且通过离线重载。

Linux 实物包用包内工具导入译文并生成 Web ZIP，SHA-256 为 `8fa5df8447428d44ae60aecf7f934e4718a093e6fd7bfec607eedbfc4ea469f6`。解压件通过 CRC 和静态验证，实际 Chrome 在站点根路径和部署子路径均显示日文台词且通过离线重载。初次浏览器执行从 root 启动，被 Chrome 拒绝。使用非管理员重跑后两条路径均通过，保留两次执行记录。

`7c591896` 的 Windows Web 首轮通过 792/793 项。Vite 将测试配置的端口 0 回退至 5173，Windows 已保留该端口。测试提交 `72f9d9d8` 让 Vite 中间件使用系统分配的端口，继续通过真实 HTTP 校验资源响应。复验中保留了一次漏配 Lua 工具路径的失败。显式使用 Node 22.23.2、随包 Lua 5.4.7 和 Chrome 158 串行复验后，58 个文件的 793 项全部通过。真实 Chrome 主路线中位耗时 1,729.9 毫秒，千行场景中位耗时 1,799.2 毫秒，使用原性能门槛。

`54c86270` 的 Linux Debug 完整门禁也已由收据收集器核验。C++ 1,609 项以及 Lua 154＋60 项全过。CTest 发现 80 项，79 项通过，AI 探针按配置跳过。收据运行 ID 为 `bdf1a0cd-831b-4ec5-ab09-51179db6c7ff`，清单 SHA-256 为 `f9fbc4a6752fafca0fb6ff64cc7e6c864967d546a9fad7a1d4f331b39553a422`。

`72f9d9d8` 包含新版存档逻辑和测试端口修复。Windows 与 Linux 的完整 Debug 门禁均由收据收集器核验。两端 Lua 各通过 154＋60 项，CTest 各通过 79 项，唯一跳过项为配置中的可选 AI 探针。Linux 初次运行缺少 Node，导致两项打包测试失败、另外两项相关测试跳过。固定 Node 路径后重新执行完整门禁，四项均通过，保留初次运行的原始收据。

| 平台 | C++ | 收据运行 ID | 清单 SHA-256 |
|---|---|---|---|
| Windows Debug | 1,634 项全过 | `9a4c23f7-217c-4762-a1c6-6eacde030efe` | `e8780d77d226256aa2a212e986ea39d20e38d56cea71f0399f61225e3617b525` |
| Linux Debug | 1,609 项全过 | `b386e91e-2988-42cb-8a82-0492d1169c9f` | `b25881f8507cad81b31282f36a9a8a4ef36e2b2c535e9059f6b49b9433e8f6d8` |

## 2026-11-28 Linux Web 全量复验

在隔离的 WSL Linux 副本从 `aa2a553e` 重烘焙 24 个场景，并构建 Web 生产包。使用 Node 22.23.2、Lua 5.4.7 与真实 Chrome 153.0.8010.52 串行运行 Web 全量，58 个文件中的 793 项均通过。主路线三次均到达 `DONE:339:193`，每次 5,846 个调度帧和 171 个实际呈现帧。中位耗时 3,997.7 毫秒，0.0848 token/毫秒，超过原 0.08 门槛。千行场景中位耗时为 1,604.7 毫秒。保留上一轮 4,410.2 毫秒的失败证据。

浏览器报告 SHA-256 为 `a15ad56d3fc36877d57a6a9f631915e61b388fffac3c92af2f28d5d7648ebf75`，全量输出 SHA-256 为 `18b70368d1750533458ee51e9aad727f25042b8d4fa46121cd0dfbfe7d12e9e8`。另在独立副本加入只用于诊断的采样。中位样本 4,031.9 毫秒，其中 171 次等待真实呈现合计 2,918.4 毫秒，DOM 同步更新合计 27.0 毫秒。采样属于 Linux 宿主，Apple Silicon 仍需实际测量。

macOS 候选脚本现在将翻译用例发布的 ZIP 摘要和浏览器操作摘要传给现有交付验证器。使用签名核验后的 Chrome 验收根路径、部署子路径、译文和断开 HTTP 服务后的离线重载，随后串行执行原 Web 全量门禁。用同一入口验证 Linux 实物包重新导出的译文 ZIP，归档 SHA-256 为 `411f79274f77969d9eb64308646212e5c014344b08d36bf593f95c178e28fe6c`，静态、根路径、子路径与离线均通过。保留同一归档、更换预期译文后，静态仍通过，实际浏览器在指定译文断言处失败。macOS worker 尚未执行这段新流程。

候选执行记录保留浏览器操作文件、准备和运行收据、截图及子进程日志。成功和失败两份 Linux 收据均复核了保存文件的路径和摘要。macOS 脚本为 Chrome 检查应用标识、发行团队和 Apple 发证链。[Apple 代码签名要求](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements/)

## 2026-11-29 Windows 实物包工程交接

11 月 28 日用 `7c591896` 的实际 Windows 安装器载荷打开「星夜车站」，在 Studio 的系统对话框将工程复制到另一个含中文和空格的目录。复制完成时两份剧本逐字一致。退出第一个配置后，用第二份独立 Studio 配置打开副本，通过实际素材对话框导入庭院背景，在 Monaco 修改开场台词、背景引用和第二条路线。保存后，原稿及原背景的 SHA-256 与操作前一致，导入图片的字节与选定源文件一致。

从副本的 Studio 导出 Windows 和 Web ZIP。Windows ZIP 通过 CRC 校验，归档中的剧本与已保存副本逐字一致。解压后首次实际运行显示新开场和庭院背景，经过森林结局并保留槽 2 存档。冷启动读回槽 2 后走到新庭院结局，两个结局均保存实际引擎帧。Web ZIP 通过现有包验证器的静态检查及真实 Chrome 根路径、子路径和离线重载，浏览器验收了新开场台词。首轮 Web 启动也显示了新台词，短篇自己的自动存档与验收器同时占用槽 1，故保留首轮失败报告，并用独立槽 2 重新导出。

| 归档 | SHA-256 |
|---|---|
| Windows 双结局样例 | `f28eae3aaa26ded6fdcbc21fa9f8c66d1b4f5dd74e30f9f1571b85bb661311b4` |
| Web 交接样例 | `c3b5d482a68027408a293fbe85ff98d269f0cc748a3cecc2507d433199a3ba98` |

原生运行记录 SHA-256 为 `860c66a7a393f0850b6a81a10c01ecc290fd9ae87c89997d6ab99ae9f22cc36f`。Web 包验证收据 SHA-256 为 `1550baea60e846045f3412a00e8f9030d9c3eb72188fa6636e2a25e99fd57830`。这次实测在同一 Windows 宿主以独立 Studio 配置模拟接手。

## 2026-11-29 分支点击边界和 Windows 主机验收样例

在准备带声验收短篇时，点击第二行选项的实际绘制顶边进入了第一条路线。原逻辑允许第一行下方的命中余量覆盖第二行文字顶部。定向 Lua 测试在修复前失效，从 `7c591896` 安装器实际载荷导出的玩家 ZIP 也在同一边界走错分支。`73152495` 让每行从自己绘制的顶边开始接收点击。行间留白仍可点中上一行，视口横向命中范围与最后一行的底部余量继续沿用。新导出实物测试从玩家读取实际绘制坐标，直接点选顶边，再核对结局台词与冷启动读档。

| 试用交付物 | SHA-256 | 实物验证 |
|---|---|---|
| Windows x64 Studio 安装包 | `3074762b55fd9571b8a3cc9d6269bc4736bd8b11cfc1c08a00407f156c32a69a` | 实际 NSIS 载荷完成保存重开和剧情图改写。解压其真实导出游戏 ZIP 后，两行顶边均进入正确结局，冷启动读档成功。 |
| Linux x86_64 Studio AppImage | `cae6900a48571338d80bccf4be8f75841beb956771b673d938a04e3c07172d85` | 从实际 AppImage 验证保存重开、剧情图和导出。在非管理员 WSL/Xvfb 会话对解压的游戏验证了同样的两行顶边、结局和冷启动。 |
| 独立 Windows 主机验收包 | `178ecb239ad141c587b045738a0f00739008122f5589c1bc1f5aaffdfd9d8cbe` | 内含实际导出游戏 ZIP 和两轮试玩记录说明。首次启动显示写入槽 2，第二次明确显示恢复槽 2。两轮分别完成森林与庭院，存档摘要一致。 |

带声游戏 ZIP 的内部摘要为 `fc20fe471cbff9ed4ad2fc72b182a18066529bfb62a90c9e7223f9f93ed5c427`。本机只读取验证玩家进程的 Windows 音频会话峰值。播放时两轮峰值分别为 0.03868321 和 0.03867968，进入对应结局后均为 0。该结果证明本机设备链路出现实际信号，另一台干净电脑上的试听留待实测。运行记录 SHA-256 为 `8a8c37c18c327279ef9c975741d7895b07ebdc2bdd39b9fee4e0259d856699ee`。[Microsoft Core Audio 峰值计量](https://learn.microsoft.com/en-us/windows/win32/coreaudio/peak-meters)

另从验收包重新解压两层 ZIP。仅用 `--frames 60` 限定测试退出时间，两次均走普通游戏入口，以 Direct3D 11 启动并正常退出。普通入口第一次写入的槽 2 在第二次运行后摘要一致。

`b608314b` 的 WSL Linux Web 全量通过 793 项。Windows 首轮 792 项通过，千行场景中位 2,143.5 毫秒，低于原吞吐限制。新旧源码的同机隔离配对按旧／新／新／旧顺序全部过线，中位分别为 1,822.5、1,782.5、1,806.6 和 1,834.6 毫秒。Windows 隔离复验的两个吞吐用例也过线。该次复验漏建生产 `web/dist`，4 个产物检查跳过。补建后资源套件 7 项全过，保留两次原始报告。macOS Expo 候选输入已更新到 `b608314b`，用独立 Git 仓库从 v1.1.0 基线验过恢复与摘要。

## 2026-11-30 最新候选的本地复验

`b608314b` 的 Windows 与 WSL Linux Debug 收据均已核验。Windows C++ 1,634 项，Linux C++ 1,609 项，两端 Lua 各 214 项全部通过。两端 CTest 各发现 80 项，其中 79 项通过，可选 AI 探针按配置跳过。

在隔离的 Windows 源码目录补齐生产 `web/dist` 后，串行完整 Web 复验通过 58 个文件中的 793 项，包含此前跳过的 4 个产物检查。真实 Chrome 原剧情中位耗时 1,778.9 毫秒，千行合成场景中位耗时 1,684.1 毫秒，均达到原吞吐门槛。WSL Linux 对同一提交也通过 793 项，两个场景的中位耗时分别为 4,202.5 和 1,799.8 毫秒。

编辑器 675 项与 Electron 12 项在当前 Windows 工作树全部通过。使用最新 Windows 安装包内引擎和工具，对固定工程做 30 次保存后热预览，复用原生进程 30 次，产生 30 张不同的原生画面。P95 为 349.27 毫秒，低于两秒目标。更改背景路径触发完整构建。预览报告 SHA-256 为 `22b54c642c73205dd45d79f005b77289264b691c70eaca05afabca83fc0dc1ed`。Windows 完整 Web 日志 SHA-256 为 `c0984ec352e4a12de3175377438cb96a679bfe6c7a17b7e794e56cb74aa70837`。

| 平台 | 原生验证运行 ID | 已核验清单 SHA-256 |
|---|---|---|
| Windows | `9ba215db-36b1-4f1d-999d-6f4347aa2853` | `1b490d2145a719adbc47a3c5f1de182402df5eca80039239031b4fd3f52d4f4e` |
| WSL Linux | `11eb517a-59b5-4050-90f9-ccb69fcb4732` | `1f1f5a07ac5a9539a0de853dfaca2fc09aed5f14dd57c0f2d596b4cfdc00ef16` |

使用两份更新后的 Studio 实物包及包内工具生成译文 Web ZIP。Windows NSIS 载荷和 WSL Linux AppImage 载荷均验证了实际 Chrome 根路径、部署子路径及离线重载，并断言显示译文。两条实物包验证均通过静态和运行阶段。

| 实物 ZIP 来源 | 归档 SHA-256 | 验证收据 SHA-256 |
|---|---|---|
| Windows NSIS 载荷 | `1ed6e002e89b9182313bbfcaaeda57246ce05f6825ea72d7215f224ae61acbca` | `00bed7d79a4ce57dc608dabe0d1c21f289c50862e47f9f4d5ec4fbae85b24a74` |
| WSL Linux AppImage 载荷 | `696dec481f54cf5f706e9ddda02b572942264b13033ee98c6d7650306ce1e696` | `df0f51a78030bb00c91f650a7fc3b84bb1523ebeb890b651f119e52f2d2638b6` |

## 2026-11-30 Apple Silicon 升级与性能证据准备

`dc381231` 将已在 Apple Silicon 上核验过的 `54c86270` 旧 DMG 加为 macOS 候选验收输入。流程先检查旧包摘要，再只读挂载两份 DMG，由旧包保存中文路径工程、新包使用同一配置重开，最后用旧包再次验读。旧包步骤结束后卸载其挂载卷。本地核对了实际旧 DMG 的摘要，也用模拟设备观察验证了正常退出、挂载失败、挂载已建立后报错和应用验收失败时的清理路径。Apple Silicon 的实际升级与挂载结果由下一次 Expo 运行提供。

Expo CLI 23.2.0 的本地归档预检只包含三份项目配置、源码 bundle 和旧 DMG。两份归档输入均与暂存摘要一致，源档可从 v1.1.0 基线复原到 `dc381231`。源码 bundle 的 SHA-256 为 `e21616208c762e3e97fec32f2bad765c97afa88d8f46ad1cf053c279e25b2d7f`，旧 DMG 的 SHA-256 为 `e019040f62eadf61c468f075a11b06519bf68d3be97c91ea91750c02e4836869`。工作流 YAML 由 CLI 单独读取。[Expo Workflows 的本地提交方式](https://docs.expo.dev/eas/workflows/manage-workflow-runs/)

Expo 服务端已接受暂存的工作流 YAML，文件 SHA-256 为 `5a4cc84d8de571ae936a044d07beca5009f59d8c0e51354294f032805d10ed92`。CLI 23.2.0 的独立 `workflow:validate` 在本地解析动态 schema 时出现同一 `const` 错误，旧版已成功运行的工作流也能复现。复验直接调用了 `workflow:run` 用的同一服务端校验，并保留校验输出。查询最近运行时尚无新候选任务。

Web 全量继续使用原吞吐限制。候选任务会保留 Chrome 原始报告、进程收据和错误日志。在 Windows 上实测保留入口，原剧情三次均走完同一路线，每次 171 个呈现帧，中位耗时 1,855.8 毫秒。另用不存在的浏览器复现启动失败，原始失败报告及进程清理收据均保留。定向的浏览器报告测试 62 项通过。

## 2026-12-03 Apple Silicon 双源码候选运行

12 月 1 日的本地提交流程在发送大归档时中断。复核远端没有创建该作业，已成功的 `54c86270` 运行当前也不再列出其可下载制品。`641157e1` 改用同一 Apple Silicon worker 从 `54c86270` 的精确源码重建旧包，并从独立 checkout 构建新包。两份 checkout 和引擎安装目录分开，均使用作业内固定的 SDL、Node 和 Python。源码 bundle 从 v1.1.0 基线复原时确认两份提交均可达。

托管 Apple Silicon 流程从重建旧包保存中文路径工程，再由新包以同一配置重开，最后由旧包回读。两份 DMG 均只读挂载并正常卸载。新包通过 Monaco 保存重开、可视化双结局、场景坐标修改、素材改名和缺失诊断、时间线重排与撤销、剧情图跳转修正，以及 Metal 原生预览、独立存档与桌面导出。旧包的重建摘要为 `b516fc782033a05612c6ca0f8f638650c026a5e5b657dc49089eec592cb7a8bb`。新包的本地 SHA-256 为 `1184eec62c6fc2273b2245b526de2d3c9c02f85d2b2b7330e4ad316823965d1f`，与作业内清单一致。[Apple Silicon 候选作业](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a239da-532a-7f14-a07a-258efb611ee0)

只读安装生成的译文 ZIP 通过静态检查。Chrome 158.0.8127.108 启动并确认 CDP 进程身份，根路径首次加载只留下 Document 请求，未收到响应，`Page.navigate` 在 12 秒后超时。服务、浏览器和临时目录的清理均通过。子路径、离线重载和完整 Web 吞吐测试未执行。原作业以失败结束，失败原始证据已取回，归档 SHA-256 为 `fbe0e4be447f726481bad898315b310da0ee8faecc92b9d9d3394e56f459dfe2`。

同一源码在 macOS 26.5.2 上复现。两种 HOME 下直接 HTTP 均返回 200 和同样的 78 字节。启用沙箱的 Chrome 158 使用独立 HOME 时导航超时，使用 worker HOME 时完整收到 200 和响应体。两次均使用独立浏览器配置与临时目录，进程和临时目录清理通过。诊断页面只验证 HTTP 导航。该作业独立完成原 Web 全量，58 个文件中 57 个通过，793 项中 792 项通过。真实浏览器的剧情主路线三次均为 5,846 个调度帧和 171 个呈现帧，中位耗时 6,870.4 毫秒，实测 0.0493 token/毫秒，低于原 0.08 门槛。千行合成场景通过。诊断归档 SHA-256 为 `00b978071f7932b6e780d741c784eea71c1b21c71711910bf38646720e743755`。[Apple Silicon Web 诊断作业](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a239e6-9479-7fea-bcf7-fd88854ff14f)

验收控制器增加 macOS Chrome 启动环境修复。仅该浏览器进程使用系统用户 HOME，并继续使用全新浏览器配置及短路径临时目录。服务和验证探针继续使用原来的独立 HOME。回归在实际子进程中先复现传错 HOME，修复后控制器测试在 WSL Linux 通过 31 项，在 Windows 通过 27 项。macOS 译文 ZIP 仍需在修复后的实际候选上完成两项浏览器情景。

`26046d87` 的两份 DMG 均构建并通过映像摘要校验。旧包首次启动时未返回 DevTools 端口，保存尚未开始，旧卷卸载报告繁忙。已取回失败时的归档，摘要为 `7e14ca9d51e8ee758fa6062c9123ef60be93c3187a2bd5dfbf8f09d4ec37d620`。此轮未执行原生预览和 Web ZIP 验收。后续验收脚本单独记录桌面、旧卷卸载、译文 Web ZIP 和完整 Web 的退出状态，前一项失败时继续运行可达到的后续阶段，最终仍要求全部通过。[修复后候选作业](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a239f0-0089-7ddf-ba70-554a0e45b569)

配对帧诊断首轮因未创建输出目录退出。修正后在同一托管 Apple Silicon worker 顺序完成原版与诊断副本。原版三次中位耗时 6,934.8 毫秒。诊断副本共记录每个样本的 171 次实际呈现，空闲 rAF 间距中位数为 16.7 毫秒。诊断的中位样本耗时 5,477.8 毫秒，其中 4,854.9 毫秒在等待浏览器回调，67.5 毫秒在回调内提交帧，余下 555.4 毫秒。三个诊断样本的帧间隔均出现超过 160 毫秒的间断。等待回调是这次采样最大耗时项，暂未定位浏览器跳过或延后回调的层级。诊断归档 SHA-256 为 `76d2ca5c756cc74a1d1ace22c924d08e7e761d8176f1ef63918a44f207cbc7ab`。[首轮帧诊断](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a239f1-4486-73a3-aa90-3016706e13ec) · [修正后帧诊断](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a239f7-a6ce-761d-bf03-47d455b50b99)

### 续验 `4edaf3e7` 候选

托管 Apple Silicon 实物候选通过桌面创作、共享配置升级与回读、Metal 原生预览、两条路线与冷启动读档。旧包和新包均正常卸载。由只读候选直接导出的译文 Web ZIP 通过静态检查、根路径和部署子路径的真实 Chrome 运行，并在本地服务关闭后重载。两个初次加载情景均断言显示译文。Chrome 使用系统用户 HOME、独立配置目录及短路径临时目录。两个情景均保留正常的浏览器、HTTP 服务和临时目录清理收据。

候选未签名 DMG 的 SHA-256 为 `00b3d2c96c18210bc10d73ca439d15a423e7b840909dc82d5ea58610304a6e5b`。验收归档的 SHA-256 为 `2b946da3b4a37a4779058b8b6731f1acf75980fdedd7ebb3becb163b41b58985`。同一候选的 Web 全量为 792/793 项，唯一失败是主路线性能。实际主路线三次均为 5,846 个调度帧和 171 个呈现帧。中位耗时 10,902.2 毫秒，0.5362 帧/毫秒、0.0311 token/毫秒，原门槛分别为 0.8 和 0.08。千行合成场景通过。Chrome 合成器诊断另外采集，原全量门禁保持失败。[完整候选作业](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a23b5f-18c3-71b3-9708-c2ca302ce7dd) · [Chrome 合成器诊断](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a23b61-b9d7-750b-9e7c-1e48095217df)

Chrome 跟踪将长等待定位到 Viz 定时器发帧。诊断的第一个计时样本耗时 5,652.7 毫秒，其中 171 对请求与回调累计等待 5,112.6 毫秒。最长一次等待 84.3 毫秒，区间内渲染主线程任务累计约 0.53 毫秒，只有一个 Viz 帧信号抵达并推动回调。这个样本的 349 次合成器主帧节流判断均为 false。三个样本的 Viz 发帧均从 `PostNextTickTask` 到达实际剧情页面，空闲样本也出现帧间断。已匹配的一次定时任务请求 16.3 毫秒后执行，实际相邻两次任务间隔 84.7 毫秒。跟踪证明了该 worker 的定时器投递延迟，尚无操作系统或虚拟机层的归因。跟踪本身的 SHA-256 为 `d98e946ba32236baa51d60564e599af5ad6ae97bd524b69545155566e5689517`。[有窗口与无窗口对照](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a23b6f-04e9-77a9-832b-620385fd58d5) · [Chromium 的 DisplayLink 回退实现](https://chromium.googlesource.com/chromium/src/%2B/4de8d18533d5cb3e3a4512c7eb1e92c3971f6c93/components/viz/service/frame_sinks/external_begin_frame_source_mac.cc)

同一 worker 依次运行无窗口与有窗口 Chrome。两组均实际完成相同路线，各有 171 个呈现帧、5,846 个调度帧，浏览器、源文件和进程回收收据完整。唯一的诊断源码差异是移除 `--headless=new`。无窗口中位耗时 5,908.3 毫秒，有窗口为 3,206.0 毫秒，达到 1.8235 帧/毫秒和 0.1057 token/毫秒。对照归档 SHA-256 为 `656fb2ee217fdc56d08b44ca82cfa6e745e815c693982fc6abe2715d44d7e326`。后续 macOS 候选将以和用户一致的有窗口 Chrome 执行原剧情性能门禁，候选 Web ZIP 仍保留原来的无窗口沙箱运行。全量作业需要复验，历史无窗口测量继续保留。[窗口模式对照作业](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a23b6f-04e9-77a9-832b-620385fd58d5)

Windows 的历史 NSIS 文件在原位置已不存在。以 `b608314b` 重新生成未签名试用安装器，复用此前摘出的原生、Node、Python 和 Web 产物。四项实际包内摘要与此前载荷一致，新的 Electron 可执行文件与安装器拥有各自的新摘要。新 NSIS 的 SHA-256 为 `424cf9cd0ffe658a249b4702d260df75a1dafe2d703f09964eb31de1d0f81641`。从实际 NSIS 解包后，通过可视化编辑、保存重开、素材、画布、时间线和剧情图，以及实际导出玩家的双结局和冷启动读档。用实际包内工具生成的译文 Web ZIP 也通过根路径、部署子路径和离线重载。首次验证控制器的 PATH 缺了 Git，补齐控制器的 Git 命令后用同一个归档成功复验。Linux AppImage 的原摘要仍然匹配。

### 续验 `f7b8a3d6` 候选

Apple Silicon 重新构建并只读挂载新旧 DMG。桌面创作、旧包保存、新包重开、旧包回读、Metal 原生试玩、冷启动读档、两个挂载卷卸载均通过。随包工具导出的译文 Web ZIP 在启用沙箱的 Chrome 中通过根路径、子路径和离线重载。初次加载的页面操作确认显示译文，两项情景的进程和临时目录清理均通过。

同一候选的 Web 58 个文件中 797 项全部通过。剧情用真实有窗口 Chrome，保留 171 个呈现帧及 5,846 个调度帧。中位耗时 3,181.5 毫秒，1.8375 调度帧/毫秒和 0.1066 token/毫秒，原门槛分别是 0.8 和 0.08。千行合成场景中位耗时 784.8 毫秒。候选 DMG SHA-256 为 `1bc5e76ddf5d8545b9dc9d93d2d19b75a25014c466cf8aae8ff507e86399bdc5`。整个验收归档 SHA-256 为 `7b19b0795ac4a1700748c5162fc395d94ce9b482c8ad8e3d63487f31e7aee062`。[有窗口完整候选作业](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a23b76-16c4-72a8-9a66-097eab1a89d3)

Windows 从同一源码用默认无窗口 Chrome 通过 Web 全部 797 项，主路线中位 1,891.8 毫秒，千行合成场景中位 1,872.3 毫秒。完整日志 SHA-256 为 `ddda5cab813855892b54de328d88c51b234555a85bc3a6d2708c95a194ab7079`。WSL Linux 的同源码全量为 795/797 项，主路线中位 4,370.4 毫秒和 0.0776 token/毫秒，千行场景中位 2,336.8 毫秒和 1.7118 调度帧/毫秒，均低于原门槛。

独立 Linux worker 使用同一源码、同一 Chrome 二进制及原默认无窗口门槛。托管镜像提供 Node 22.23.5，首次作业在版本核对处退出。第二次校验下载的 Node 22.23.2 和 Chrome 摘要通过，随后发现镜像缺少 CMake。第三次补齐 CMake 和编译器，用签入源码构建 Lua 5.4.7，继续完整 Web 验收。[Node 版本检查](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a23b7f-fba7-7c38-80cc-d8c8d1040807) · [CMake 检查](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a23b82-caf5-7be0-b76d-2aea88f90516) · [独立 Linux 复验](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a23b85-d542-74c5-a48b-4d1b6a602cb7)

独立 Ubuntu 26.04.1 worker 的 58 个文件、797 项 Web 测试全过。原主路线中位 3,679.3 毫秒，1.5889 调度帧/毫秒和 0.0921 token/毫秒，仍包含 171 个呈现帧。千行合成场景中位 1,476.4 毫秒。已核对默认无窗口模式、浏览器二进制、源码稳定及进程回收。验收归档 SHA-256 为 `ab808a126053d5fde238034e7d50116056b1ef7702c58da8e829f041d7c1d98e`。同源码在 WSL 的两项性能失败仍保留。

正式安装还需要 Developer ID Application 签名、公证和 Gatekeeper 验证。

新增 `scripts/verify_studio_macos_distribution.py` 作为最终 DMG 的自动验收入口。它锁定最终文件摘要与预期 Team ID，在只读挂载中验证磁盘映像和 Studio 应用，保存 Developer ID、stapled ticket、hardened runtime、Gatekeeper 及卸载的检查证据。干净 Mac 上的 Finder 首次打开另行复验。

`d20a98dd` 在实际 Apple Silicon macOS 26.5.2 上完成拒绝测试。Apple `codesign` 拒绝未签名的样本 DMG，控制器确认卸载本次独立挂载。输入摘要不匹配的样本在调用 `hdiutil` 前被拒绝。原摘要不匹配记录同时误报文件变化，随后修正为比较验收前后的实际摘要。签名和公证成功路径仍待使用正式字节在配置妥当的 Mac 上验证。诊断归档 SHA-256 为 `f2f561ff9ec8365b601c4d21139691cab27160cd8d658edaefbcb4124403d14c`。[macOS 系统工具拒绝测试](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a23c87-9419-772a-9903-f48f09d70efa)

正式作者版还需在独立干净的 Windows 主机验收游戏 ZIP、实际声音和冷启动读档，以及五位未参与开发的作者的首次创作试用。

### 0.1.0 作者试用交接包

按平台整理当前实物，每份 ZIP 包含一份安装包、试用任务、入门说明、练习素材、空白记录表和内部校验清单。逐个核对了 ZIP 的成员、CRC 和 SHA-256，内附安装包与此前验收的字节一致。试用记录使用安装包摘要，交接时使用下表的 ZIP 摘要核对传输。

| 试用 ZIP | 安装包来源 | ZIP SHA-256 |
|---|---|---|
| `Caesura-Studio-0.1.0-pilot-Windows-x64.zip` | `b608314b` 重建 NSIS | `9c38b2c6d282c216c815d3358c0569a4781089c6afaaf88a3e6eb2b5345e0d6e` |
| `Caesura-Studio-0.1.0-pilot-Linux-x86_64.zip` | `b608314b` AppImage | `aa09c7f00ed246f5df0256b31b2de544c7ff6037e89075a65591137fe0961501` |
| `Caesura-Studio-0.1.0-pilot-macOS-arm64.zip` | `f7b8a3d6` 未签名 DMG | `4ea142cc370a57abc1e19b3292a36a214a2281b59d53191ba30479574f3487fa` |

独立 Windows 玩家验收包已随同交接，保持此前记录的原始归档摘要。首页已更新为作者试用候选，并指向当前创作指南和验收记录。

### Windows 安装包载荷的草稿恢复

从 SHA-256 为 `424cf9cd0ffe658a249b4702d260df75a1dafe2d703f09964eb31de1d0f81641` 的实际 NSIS 解包，使用包内 Node 22.23.2 分别执行默认桌面冒烟和 `--recovery`，两项退出码均为零。试验在仓库外的新中文路径工程和独立配置中运行。

Monaco 输入的草稿写入日志后，验收器将原稿设为只读。Studio 显示保存失败，原稿和草稿字节均保持一致。恢复文件权限并强制终止本次启动的 Studio 主进程。验收器模拟外部编辑器改稿后重启，界面同时展示外部版本和崩溃前草稿。恢复草稿后再模拟一次外部保存，首次保存触发冲突，继续保留磁盘版本。显式选择保留我的内容并再次保存后，原稿字节与崩溃前草稿一致，清除了草稿日志。再次冷启动，保存的台词、UTF-8 BOM 和 CRLF 均复核通过。用测试目录限定进程查询，未发现残留的 Studio 进程。

首次预检的普通保存曾报告无法替换文件，保留的原稿字节完整。后续验收在界面确认保存完成后再读取磁盘。常规保存、重开和恢复复验通过，首次替换失败的具体原因尚未确定。最终冲突截图 SHA-256 为 `342b622335eac7deda50913e71b547511c0e153324a2179d6ca18a4d44e16bab`，冷启动后的剧本 SHA-256 为 `4342b6e4435d229ba503b911569191347cca127b9f423acab54c3b9ec7bdee26`。

同一安装包载荷另通过受控的 Windows 文件占用复验。测试进程持有允许读写但拒绝删除共享的句柄，实际点击「保存」后，Studio 报告无法替换文件。外部版本与草稿仍可逐字核对，保存按钮保持可用。测试进程确认关闭句柄后，第二次点击保存成功，重新启动载荷后仍显示保存的草稿。结束后未发现残留的草稿日志、暂存文件或匹配本次验收的测试进程。受控失败截图 SHA-256 为 `876da197f10da1de6890b241bac63b03a77695d2a7041729e4ff40efbd44c0d7`。这为文件被占用时的失败与恢复提供了可重复证据，首次预检的具体触发条件仍未确定。

### 独立网络环境下的 Linux 离线导出

在 WSL Linux 以独立的网络和挂载命名空间复验 `b608314b` AppImage。测试命名空间只有回环接口，外部 IPv4 连接返回 `ENETUNREACH`，安装载荷通过只读绑定挂载，普通用户写入被系统拒绝。两个命名空间的身份和拒绝日志均保留。桌面程序从该 AppRun 启动并通过 Monaco 保存重开。原生及译文 Web 导出通过 Studio 的任务入口和同一只读安装中的 Node、Python、Lua 与引擎，在空 `PATH` 下完成。核对了 ASAR 中的入口、preload、工作区与导出模块，和执行源码的差异仅为 CRLF 换行。

导出的 Linux 玩家 ZIP 通过 CRC 检查。解压后的实际玩家完成两个结局并在冷启动后读回存档。译文 Web ZIP 通过 CRC 和包静态检查。Chrome 保持沙箱，在同一个独立网络命名空间完成根路径与部署子路径的译文显示和停止服务后的离线重载，两项均保存了浏览器和服务进程清理结果。

| 证据 | SHA-256 |
|---|---|
| `短篇工程-linux.zip` | `8f26a695c2ae833826503df5d8268e1f6e6e379f90f7f9e4ca1cba1742dbd006` |
| `翻译协作 作品-web.zip` | `188eec4a1d1e27a858595a0404ee1ff07004af3242e3db2c1422b57f2f1ecd78` |
| 网络与安装挂载检查 | `4bb2e63172b5c6008486d828f25d8f57024a531d1a107dd7c0bf06cace37ab3f` |
| Web 包验收收据 | `c1f617a6496513d5f8d2dcefbb9556fabcb12a04dfa52eb3d828940f6a29badf` |

### 复杂旧稿的剧情图往返

Windows 实际 NSIS 载荷和 Linux 实际 AppImage 载荷都通过 `--graph --legacy-roundtrip`。旧稿夹具含 UTF-8 BOM、21 个 CRLF、中文与补充字符注释、宏定义、Lua 块、动态跳转和未知扩展命令。被编辑的同形目标也出现在注释和 Lua 字符串中。动态边标为运行时确定，实际静态边只修改了起始场景中指定的一处目标。

从剧情图定位源码后在 Monaco 按一次撤销，确认编辑器重新显示旧目标并恢复到已保存状态。重新打开剧情图复核原连线，随后再次改目标、保存并冷启动。两个平台的最终磁盘字节完全一致，除了指定目标从 `*left` 换成 `*right`，其余字节均与输入一致。首次自动验收等待已关闭的剧情图，超时记录保留，之后修正为先验证 Monaco 撤销再重新打开剧情图。本项只验收旧稿编辑和字节保真，宏、Lua 和用户扩展的运行合同另行验证。

| 旧稿证据 | SHA-256 |
|---|---|
| 编辑前剧本 | `c255bc72a87d0d1ad3b5fd0da4d7bb9f63f295b570b174035b7855bf01555d1c` |
| Windows 与 Linux 冷启动后剧本 | `65bdc1877541575eadad54d78a463c93382ab303550ca8c794dd6feb24786a2e` |

### 断网图形导出与 Linux 界面字体

实际 AppImage 解包载荷在只有回环接口的独立网络命名空间内只读挂载，外部 IPv4 连接及安装目录写入均被系统拒绝。在独占 Xvfb 显示中，从真实 Studio 界面点击「导出 Linux 游戏」和「导出 Web 游戏」，分别通过原生 GTK 文件夹对话框确认目标目录。两轮界面均显示导出完成，界面列出的 ZIP 摘要与磁盘一致，源稿保持原始字节。早期脚本两次停在已进入目标目录的 GTK 确认框，读取独占显示截图后补齐了确认操作。

同一次验收发现旧 AppImage 在缺少系统 CJK 字体的环境显示中文方框，CDP 记录工具栏字形落到系统 DejaVu Sans。首次修正后按钮和 Monaco 可读，粗体工程标题仍由 DejaVu Sans Bold 渲染。最终实现让 CJK 字符优先选用安装包已有的 Noto Sans CJK SC，协议只映射一个固定随包资源，常用拉丁代码仍使用系统等宽字体。打包检查要求同时携带该字体和 OFL 许可证。

重建的 Linux AppImage 在相同隔离条件下复验。浏览器的实际字形清单确认工具栏、工程标题和 Monaco 中文样例使用自定义 Noto 字体，拉丁标签使用 DejaVu Sans Mono。完整编辑器 675 项和 Electron 12 项均通过。通过图形界面导出的 Linux ZIP 从实际作品入口以 OpenGL 4.3 / SDL3 启动并正常退出。该次播放器为 NullAudio。Web ZIP 在启用沙箱的 Chrome 通过根路径、子路径和离线重载，并校对了导出的台词。

| Linux 字体候选证据 | SHA-256 |
|---|---|
| 重建 AppImage | `cd8d471ff4fd42ff43145daf6a3c2ec9f746db0e7cacf38394f2712c42adc412` |
| 图形界面导出的原生 ZIP | `5fd1e26c69c1f487113214d25a96afaa61a0257b17c3ce07a998ae6f4ee63c00` |
| 图形界面导出的 Web ZIP | `6bb7d27e9bcb51aa5d0ce862a8360d0b0d6698b40aab42c7a3105fe4809644f5` |
| Web 包验收收据 | `dd725477abf1fea7cc1098d115b04007d2a1d1e1c7c2b0c3b25005d0bae0620d` |

相同字体改动也重建了 Windows NSIS，安装器 SHA-256 为 `655066c2d58f24f23c49b93221c7e2729f957f32a7ce1c4bfecf8efeb1c6e515`。从该 NSIS 解包后，复验了图形编剧、工程内图片和音频流、画布拖动、素材改名和缺失诊断、时间线撤销、旧稿剧情图以及只读保存、草稿恢复与外部改稿冲突。实际导出的原生玩家 ZIP 通过双结局和冷启动读档。包内引擎、Noto 字体、Node 和 Python 的摘要均与上一候选的实际安装载荷一致。

同一 Windows 实物包生成的译文 Web ZIP 以 `5af251a4` 绑定验收控制器。静态检查及真实 Chrome 根路径、部署子路径和离线复验全部通过，收据 SHA-256 为 `6b63e6519e801ae53702a1c02819564cb66f151326ceb0a064a681f1c7a030d3`。

Apple Silicon 从 `5af251a4` 重建未签名 DMG，固定 `54c86270` 旧包作为升级基线。真实桌面保存和升级回读、原生预览与导出、只读安装生成译文 Web ZIP 均通过。Chrome 的包运行验证通过根路径与部署子路径两个情景。有窗口 Web 全量 58 个文件、797 项通过，主路线中位耗时 3,181.9 毫秒，0.1065 token/毫秒，原门槛保持 0.08 token/毫秒。新 DMG 的 SHA-256 为 `48301ce2790631f657278576c52f59f28e5eb03bd320ed79d672982a52e4e153`，验收归档为 `7a0d4f74c0f0ae36cfb5f3ce94f652ab1fa2c8f2afc7e9386f54783aa25e8dd4`。[Apple Silicon 完整复验](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a24e13-9e7b-747d-a727-1cf4cc2fb6d3)

### 字体修订后的三平台试用交接

以 `5af251a4` 的桌面源码更新三份作者试用 ZIP。Windows 与 Linux 复用已验收的 `b608314b` 原生引擎，macOS 从同一修订构建完整候选。每份归档校验成员、CRC 和实际安装包字节，保留任务、素材、空白记录表和安装包 SHA-256。独立 Windows 玩家验收包沿用已验收字节。

| ZIP | SHA-256 |
|---|---|
| `Caesura-Studio-0.1.0-pilot-Windows-x64.zip` | `145929961bba3dbde7935115b07bc70598b96014c05a8f93b56ad28c95147fa0` |
| `Caesura-Studio-0.1.0-pilot-Linux-x86_64.zip` | `94ae2c6feef827ca9b885d1dba71f498427b2e342cf270aadcd11fc23609cd99` |
| `Caesura-Studio-0.1.0-pilot-macOS-arm64.zip` | `94cea592d0f4ab375d6365f58d85b39367f86456e524adaa7def66186b18223d` |

正式作者版仍需签名并公证的 macOS 发行件及干净 Mac 首次打开、独立干净 Windows 主机上的真实声音和冷启动读档、五位首次作者的计时试用。

执行手册 E4 还要求第二位作者在不同路径接手工程，修改台词、素材与结局，再导出作品。已有记录覆盖同一宿主的两个独立 Studio 配置，跨作者的实际记录仍待收集。主持人将这项交接验收单独记录，首次作者的 10 分钟和 30 分钟计时按原任务执行。

### macOS 正式 DMG 的生产入口

`c057069d` 增加 `scripts/finalize_studio_macos_distribution.py`。在配置了 Developer ID 和 Apple notary 钥匙串配置的 Mac 上，入口校验只读挂载中的应用签名、Team ID、嵌套代码和 Hardened Runtime。之后对摘要已验证的 DMG 副本签名，记录 Apple 提交编号，在同一份签名镜像上装订已接受的票据，复用发布核验器后再交付装订后的摘要和收据。命令证据、最终镜像复核或收据写入失败均阻止交付。[发布操作](../guides/release-process.md#studio-macos-distribution-check)

真实 Apple Silicon macOS 26.5.2 作业创建了一个完整性验证通过的 ad-hoc 签名应用及 DMG。最终器调用 Apple `codesign` 后在 Developer ID 预检处拒绝该应用，独立挂载正常卸载，原始 DMG 摘要未变。未执行外层签名、Apple 提交或交付文件创建。归档 SHA-256 为 `fd997b4ef957e06e82268d662f4d17940815094d517be7deb325238993395b71`。[Apple Silicon 预检对照](https://expo.dev/accounts/ailiasdesus-team/projects/caesura-native-validation/workflows/01a24e27-905e-7911-9c0e-900e91ba0a6e)

本地最终器 6 项、容器协议 23 项、包验收控制器 22 项通过。最终器回归使用 Apple 命令边界替身覆盖接受、拒绝、输入变化及证据失败。真实签名和公证成功路径仍需要配置妥当的 macOS 环境及正式 DMG 字节。

### 2026-12-08 主分支复验与试用指南更新

Studio 源码已由 PR #32 合并到 `master`，合并提交为 `5ff84613f33c125c3c3b9aa0faf83340736b1f1b`。该提交触发的主分支 CI 十二项全部通过。下载的汇总证据与 GitHub 上的 SHA-256 `cab9bb543a42dfc5a7606ef7a4e6173e548a618d3dd8593fdd0112c89fbbf074` 相符。收据绑定同一合并提交和第 1 次运行，核验了 11 份输入，其中包括三平台 Debug／Release 执行证据、四份目标包以及 Web 部署归档。收据状态为 `DRY_RUN_INPUTS_VERIFIED`，正式发布就绪值为 `false`。[合并记录](https://github.com/caesura-team/Caesura-AmeKAG/pull/32) · [主分支 CI](https://github.com/caesura-team/Caesura-AmeKAG/actions/runs/48048651963) · [汇总证据](https://github.com/caesura-team/Caesura-AmeKAG/actions/runs/48048651963/artifacts/16168955270)

三份试用 ZIP 更新了首次创作指南。首次创作单独计时，第二位作者在新路径修改台词、素材和结局后导出，并留下实际试玩记录。三个安装包沿用此前试用候选的字节，逐项核对了包内文件和新指南的 SHA-256。独立 Windows 玩家包沿用 `b608314b` 的原验收归档，SHA-256 仍为 `178ecb239ad141c587b045738a0f00739008122f5589c1bc1f5aaffdfd9d8cbe`。[随包试用指南](https://github.com/caesura-team/Caesura-AmeKAG/blob/61c0ebded31621d1c1c2894475ad711d0b40edf2/docs/guides/studio-first-project-trial.md)

| 更新指南后的试用 ZIP | SHA-256 |
|---|---|
| `Caesura-Studio-0.1.0-pilot-Windows-x64.zip` | `4273a1c01f2c783085e17a83c0c66c15e3b516a24e012a93d55078c691d492a5` |
| `Caesura-Studio-0.1.0-pilot-Linux-x86_64.zip` | `0922006bbb58d34e76df9269fb7c693687543546a205fa0d55ba681f542a3fc1` |
| `Caesura-Studio-0.1.0-pilot-macOS-arm64.zip` | `b5ee46539cb8f2c89c0023a6a20bcedc318a0cc2be8205d73a7ed201fb45de3c` |

正式作者版仍待四项验收。需要 macOS Developer ID 签名和公证后的干净系统首次打开记录、独立干净 Windows 主机上的实际试听和冷启动读档记录、五位首次作者的独立计时结果，以及第二位真实作者的工程接手结果。

复验入口包括 `scripts/studio_desktop_smoke.mjs --visual --canvas --assets --timeline --graph`、同脚本的 `--legacy-roundtrip` 与独立 `--recovery` 模式、`scripts/studio_game_tasks_smoke.mjs --frame`、`scripts/studio_export_smoke.mjs` 和 `scripts/studio_translation_smoke.mjs`。Linux 文件夹对话框与随包字体在独占 Xvfb 中分别用 `--linux-export-dialog` 和 `--linux-cjk-font` 复验。前者接受 `CAESURA_STUDIO_XDOTOOL` 指定的绝对可执行路径，后者需要不带系统 CJK 字体的试验环境。作者可从[试用任务](../guides/studio-first-project-trial.md)开始。
