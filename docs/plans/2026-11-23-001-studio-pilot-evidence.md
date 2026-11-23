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

复验入口包括 `scripts/studio_desktop_smoke.mjs --visual --canvas --assets`、`scripts/studio_game_tasks_smoke.mjs --frame`、`scripts/studio_export_smoke.mjs` 和 `scripts/studio_translation_smoke.mjs`。作者可从[试用任务](../guides/studio-first-project-trial.md)开始。
