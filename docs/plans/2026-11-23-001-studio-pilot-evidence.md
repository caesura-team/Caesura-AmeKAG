# Studio 作者试用候选与验收记录

当前任务沿[执行手册](2026-11-20-002-studio-development-playbook.md)推进。Windows 与 Linux 已有本地试用包。下表记录实际验证过的候选及证据边界。

| 项目 | 观察结果 |
|---|---|
| Windows 基础门禁 | 固定提交 `62298895` 的 Windows Debug 证据收集通过。C++ 1,634 项全过，CTest 77 项零失败，AI 探针按既有条件跳过。 |
| Windows 作者试用包 | 从 `d603c3c0` 生成未签名 NSIS 候选，SHA-256 为 `916ba09251f3365d3e6f30e1923e51c41384b3854f02f95ab71a61842e270779`。提取安装器内实际载荷，验证了独立工程打开、保存重开、图形分支、照片与音频、拖动立绘、素材重命名及问题定位。 |
| Linux 作者试用包 | 使用 `6aa8c6b2` 构建 AppImage，SHA-256 为 `bec671228f3d158e59b9f30dff1a83c1501c738d16d9f9f9d94b5a6b6ae406aa`。在 Ubuntu WSL 的 Xvfb 会话以非管理员用户从 AppImage 载荷启动，桌面作者流程通过。 |
| 同宿主游戏与冷恢复 | Windows 和 Linux 使用包内工具导出同系统游戏。在独立玩家目录启动并写入存档，冷启动从同一存档进入第二条路线。两条路线的实际原生画面可复验。 |
| 诊断、取消和协作 | 作者包可定位缺失素材。取消导出后核对旧 ZIP 摘要保持一致。素材批改前显示引用和版本，失败回滚与旧版本拒写有原生文件证据。 |
| 离线 Web 与翻译 | 私有工具在空 PATH 下打出 Web 归档。选定译文实际出现在 Windows 原生画面和真实 Chrome 根路径与子路径中。浏览器同轮存读档及离线重载通过。 |
| 预览性能 | 固定 Windows 工程的 30 次台词更新，完整构建加截图时 P95 为 4,762.92 毫秒，仅复用预览目录时为 2,399.22 毫秒。复用停在安全位置的原生进程后，30 次独立截图均显示更新版本，P95 为 1,060.54 毫秒，低于 2,000 毫秒目标。改变背景路径触发完整构建。 |
| Apple Silicon | 已提交 Expo 的未签名候选验证流程。第一次因候选脚本未随归档出现在工作目录而停止，后续改为从已校验的源码归档提取脚本。签名、公证、默认系统策略下的安装仍需真实记录。 |
| 首次创作试用 | 用户当前暂时无法安排五位试用者。试用脚本和耗时记录表已准备，结果留待实际作者完成。 |

复验入口包括 `scripts/studio_desktop_smoke.mjs --visual --canvas --assets`、`scripts/studio_game_tasks_smoke.mjs --frame`、`scripts/studio_export_smoke.mjs` 和 `scripts/studio_translation_smoke.mjs`。作者可从[试用任务](../guides/studio-first-project-trial.md)开始。
