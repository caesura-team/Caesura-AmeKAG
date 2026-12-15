# Studio 产品化执行记录 · S01 与 S02

2026-12-15 开工。以已发布 Engine v1.2.1 对应的 `e8eaaecad77a7ce31a9e7e7e5b00a223cf72de80` 和 Studio 计划工作树 `5681ec2e36a42eed5a55ef0da6ec5c4dbd2ff42d` 为基线。实施分支为 `codex/studio-production-plan`。本记录描述本地验证，正式版本号、GitHub 标签与发行文件都未改变。

[任务与依赖](2026-12-14-002-studio-delivery-backlog.md) · [验收手册](2026-12-14-003-studio-engineering-acceptance.md) · [单项复现入口](../guides/studio-focused-checks.md) · [AI 开发监控器](../../tools/iteration_console/README.md)

## 执行范围

主 Agent 负责集成、窗口、引擎及最终验收。表中的名称均为执行 Agent。本文只记录已取得的证据。后续若提交、环境或产物变化，应先判断哪部分需要复测。下方日志路径均相对仓库外 `studio-s01-qa/`，不随源码分发。

| 任务 | 实施 / 复核 | 已落地内容 | 实物与证据 |
|---|---|---|---|
| S01-1 | 主 Agent / s01_review | Windows 旧包和同源基线走查。保留坏清单、空目录和错误输出的第一处失败 | `old-03/`、`baseline-01/` 的 events.jsonl 与 01–10 截图 |
| S01-2 | 主 Agent / s01_review | `a69f295c`、`bb28dbc3` 中文恢复入口、原目标重试、空目录保护、目录拒写 | `s01-2-red.log` 的 7 个失败经修复通过。工具缺失与无日志另测。实包 `faults2/` |
| S01-3 | fixture_check、主 Agent / s01_review | `a0923503` 补齐三模板、预览、KAG 必需文件与 Lua 摘要。校验之后才执行包内 Node | `inputs/` 独立副本拒绝 18 项，另有纯原生包预览脚本缺失回归。产品清单见下文 |
| S01-4 | fixture_check / 主 Agent | 复核托管 Windows 夹具超时原件，保留时限和原实现 | [原始故障及 80 次真实目录联接检查](2026-12-15-002-studio-windows-fixture.md) |
| S01-5 | echo_fixtures / 主 Agent、s01_review | `8f7d2651` 冻结短篇、兼容工程及损坏副本。输入在 Windows 和 WSL 中逐字节一致 | `samples/frozen/`、`s01-linux-samples2.log`、`echo-final/` |
| S02-1 | 主 Agent、fixture_check / s01_review | `4e0d8322`、`6e088a80` 支持两版对照、重读、取消和非覆盖副本。副本不能抢占入口或根 entry.lua | `conflict3/`、`workspace-v4.log`。保存全部定位首个冲突，重新读取已有标签确实发出读请求 |
| S02-2 | 主 Agent / s01_review | `d8ae9f03` 保护输入法选词、延迟返回、切工程。按工程、文稿和已确认修订恢复选区 | `ime1.log` → `ime3.log`、`ranges-red.log` → `ranges-green.log`、`ses-race-green.log` |
| S02-3 | fixture_check、主 Agent / s01_review | `51be0f8f`、`eeed2034`、`4e0d8322` 限定启动脚本来源、关闭玩家窗口、隐藏正式游戏诊断横幅、拒绝无效显式入口 | `boot/`、`workspace/`、`player-red.log`、`cpp-player-1.log` → `cpp-player-2.log` |
| S02-4 | echo_fixtures、主 Agent / s01_review | `a39a9b6b`、`49153fdf` 单目标构建与 29 场景独立检查。强制完整场景、退出码、脚本标记和实际 RPC 回应 | `negative-green.log` 20/20。真实引擎见 `single-win-release-v4/`、`linux-build4.log` |
| S02-5 | 主 Agent、fixture_check / s01_review | `bb28dbc3` 修复只读导出阻塞，复验素材、玩家、旧稿、冲突和历史故障 | `export-stage/`、`faults1/`、`faults2/`、`s02-rc1-01/`，最终判定见下文 |

## 首次创作实测

Windows 11 x64，测试机 Ryzen 7 5800H、约 31.4 GiB 内存、RTX 3060 Laptop GPU。用新配置启动从 NSIS 提取的完整载荷，安装根设为拒绝写入且在同一账户实际试写，作者工程、预览缓存和导出目录分开。子进程不带开发环境 PATH。用浏览器调试协议对 Electron 渲染器发送用户操作，通过进程专属的 Windows 文件选择框选择测试位置。另用实际 Chrome 连接鉴权开启的本地浏览器编辑器，验证没有桌面桥接、未授权状态请求被拒绝、正常连接成功，见 `editor-browser1.log`。没有修改日常 Studio 配置。

| 步骤 | Windows 基线 | S02 内部候选 |
|---|---:|---:|
| 新配置进程启动至首页可操作 | 1.031 秒 | 1.093 秒 |
| 选择入门短篇，保存到中文目录，等 Monaco 出现 | 1.735 秒 | 1.953 秒 |
| 通过剧情制作面板导入改名的背景，等待解码并核对摘要 | 0.953 秒 | 0.937 秒 |
| 在源码中输入自定义首句与双结局，保存并比对原件 | 0.265 秒 | 0.235 秒 |
| 运行预览至 Studio 收到原生剧情启动确认 | 3.453 秒 | 3.438 秒 |
| 新进程启动，再从最近工程打开至首句出现 | 0.937 + 0.375 秒 | 0.953 + 0.390 秒 |
| 选择正常目录后完成 Windows 导出 | 7.297 秒 | 7.906 秒 |
| 选择正常目录后完成 Web 导出 | 8.813 秒 | 8.407 秒 |

每格是该次走查的一次观测，包含驱动与选择器开销。上述运行预览是启动独立进程。热预览的计时范围是连续修改对白并采集画面。两者都不能代替首次作者的计时。实际创作路线包含源码输入，尚未声明完全由可视化向导完成。

### 影响交付的前三项

1. **启动了其他目录的脚本。** 旧 Windows 发行包和玩家副本从工作目录启动时，错误的同名脚本可以被执行。原始 24 项仅 4 项符合预期。新候选副本 24/24，另有 19 个缺标志对照、13 个 Unicode／脚本损坏等对照。显式参数和环境变量保留优先级。安装标志全部丢失时仍按开发目录查找。Apple 专用入口保持原行为。
2. **稿件可能被误存或错用。** 输入法合成期间快捷键会把 `yue` 写入目标与草稿。修复后选词期间不写，确认后双栏同时显示“月台”。两个独立配置编辑同一文件，窗口乙连续两次修改，窗口甲取消比较、拒绝同名、重读、另存、采用磁盘稿并重开。原文与副本均保持 BOM、CRLF、中文和表情。原文 SHA-256 为 `7ce652236e0aa11143192b73b2a2bed1b462b265385604800948155dae6e0380`，副本为 `2ea2f3e66e3915e546584ff30de26b3983e370005ab9b9f23fea3fc3488483a1`。
3. **用户不清楚如何修复错误，拒写时还会卡住。** 原清单报错为 `caesura.project.json must contain a JSON object.`。原生目录拒写实测 71.5 秒后仍在重试，已终止该测试进程。修复后同类 ACL 拒绝在 1.797 秒显示中文原因与重选按钮，同一次操作换目录后累计 8.156 秒导出成功。哨兵文件和原稿未变。暂存与替换备份仅对真实重名作最多 8 次尝试。

另外，实测玩家在结局甲收到关窗消息后 5 秒仍未退出。修复初版让语音完成用例少一次更新，完整 Release 首次为 1643/1644。将系统关闭与主动帧末退出分开后完整 Release 为 1644/1644。重新启动玩家后存档与选择画面可独立核对。

## 交付物清单

内部候选编号 S02-rc1。功能源码对应 `bb28dbc36c804279fea037455b6aa51663e0e40c`。Windows 以 Visual Studio 2022 MSVC 14.44 x64、CMake 4.3.3、Ninja Multi-Config，Node 24.16.0 与 Python 3.12.9 构建。未启用 FFmpeg、Cubism 和 Steam。工作台为 Electron 43.4.0、React 18 和 Monaco 0.56。以下标识不代表新标签已发布。

| 产品 | 文件、入口和依赖 | 可写位置 | 身份和范围 |
|---|---|---|---|
| 已发布引擎开发包 | [v1.2.1](https://github.com/caesura-team/Caesura-AmeKAG/releases/tag/v1.2.1) 的 `CaesuraAmeKAG-1.2.1-Windows-AMD64.zip`。根目录 EXE、SDL3、CRT、Lua、资产和模板，默认 `demo/entry.lua` | 旧版从解压根启动，用户数据按各自宿主约定保存 | 实际下载 SHA-256 `c866ddb976c35bb5564d2c9bffd856170b98831cde8f70abde039493155162d4`。EXE 无 Authenticode 签名。旧行为只作对照 |
| Windows 作者软件 | `Caesura-Studio-0.1.0-Windows-x64.exe`，NSIS。载荷入口 `Caesura Studio.exe`。随附引擎、模板、PTY、Python 3.12.16、Node 22.23.2、Lua 和 Web 构建 | 工程内存剧本与素材。Electron 用户目录存草稿、最近工程、预览数据和本地设置 | 安装器 SHA-256 `51966a57c67a1112b5874970f5c310ac10df5f8601a96375eddb760f6222f1d4`。未签名，实测从安装器解包运行，未在日常账户安装 |
| 作者交付给玩家的作品 | `回声月台-win64.zip` 中的 `CaesuraAmeKAG.exe`，入口 `projects/回声月台/story.ks`。另有 `回声月台-web.zip`，由 HTTP 服务托管 `index.html` | Windows 在解压后的游戏目录写入 saves、settings、logs。浏览器保存在当前来源，测试两份作品时必须隔离来源 | 实包 SHA-256 分别为 `4f5651922b100858d0cf5ee5b671dc4ddfc528e55a0b20b50db5e2f95f2b57a5` 和 `031222f51d0fb276732ab5ce9e87cea26c5820c7cdec6376830d8384e33fa7f5`。仅测试交付 |

- Windows 作者包 `resources/engine/STUDIO-TOOLCHAIN.json` 摘要为 `2094a5c5820e954ffde7f44e6e2509e87b6100a8af574da80229bf420d083cc7`，`app.asar` 为 `17094d3ec4895faedd6e44882ecbb3e76c0ed6996a7f48f0864ffede68dcb10b`。作者包与导出游戏使用相同引擎 EXE，摘要为 `4a609ac2cb0a5e1f618a2c6bac9fe85cd1cbcaa02fe38645237b9e16d6fd4cad`。随包工具在打包阶段校验，运行时工具体检列入 S03。
- 对照组包括 `5af251a4` 的 Windows 试用资料 ZIP（摘要 `4273a1c01f2c783085e17a83c0c66c15e3b516a24e012a93d55078c691d492a5`）与实际运行的 `a8bf4705` 工作台解包载荷。后者便携包摘要为 `64fb90d9d0c8617554709f8a7875279948cbba2526f665ef5391ccc6ee8bdd46`。
- 预览与正式导出使用各自的临时目录。Windows 读写权限测试的安装根和拒写目录均为本轮创建的独立副本，测试结束已撤销该临时限制。

## 可重复的验收作品

在仓库根下用下列命令。目标必须不存在且位于自己的临时目录。生成后只改工作副本。B 的损坏文件和未知命令用于拒绝测试，不可当成可发布内容。

```powershell
$qa = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N'))
python -I -B tests/fixtures/studio/studio_samples.py --output "$qa"
python -I -B tests/fixtures/studio/studio_samples.py --verify "$qa"
$env:CAESURA_LUA = Join-Path $env:STUDIO_ENGINE_ROOT 'external/lua/lua.exe'
python -B tests/scripts/test_studio_samples.py -v
```

- Windows Python 3.12.9 与 WSL Linux Python 3.12.3 各 7/7。14 项输入清单 SHA-256 为 `bf9d03c8136103db031a350187b125c3898c5350f98e117ac2e52af7af879d54`。Lua 路线测试调用真实调度、选项命中和 KAG 状态恢复，设备与存档 I/O 使用测试替身。
- 短篇 A 有 32 页共同剧情、两处背景、透明立绘、背景音乐、音效与语音通道测试音。一次完整交付使用全新游戏目录。走到二选一会自动保存至槽 73。点击“交还车票”后读到“结局甲 · 河岸留灯”。关闭游戏，重开同一份目录，自动读档后点击“保留车票”，读到“结局乙 · 请在下一站等我”。
- Windows 的 `echo-native-final/` 记录来自上表 ZIP。用实际 SDL 窗口和 Direct3D 11，通过窗口定向输入命中两行文字。先后两次启动的选择画面像素摘要均为 `8442b6d6e5212d0d9d85b59327e5d1afc609c48c513170444b7bb717e7dcf760`，存档摘要均为 `98cf9d0c2a431ee757d4e997705845c87a726ab7056d0b90bc351ff80ed6c9e2`。两次关闭均返回 0。以软件混音运行，未验证物理声音。早期驱动误用固定坐标重复命中第一项，保留 `nativeplay2.log`，之后通过实际绘制的两行定位。
- 兼容 B 保留旧稿、BOM、CRLF、宏、Lua、动态目标与注释。校验按预期指出第 22 行未知命令、第 24 行重复标签。损坏副本打开时报告 UTF-8 读取失败，未创建空文稿或覆盖原件。

## 集成与剩余边界

- 成品 Web ZIP 由独立本地 HTTP 服务分别部署在 `/` 与 `/echo/`。两次使用隔离浏览器资料。Chrome 158 在各自路径中先点第一项，退出进程后离线重启并验证存档内容、实际画面、第二选项与结局乙。见 `echo-web-final.log`。未使用在线资源代替缺失资产。
- WSL Linux Debug 在 `linux-build4.log` 记录 1619 项 C++ 全过，0 跳过。9 个定向 CTest 通过。单项启动选择真实 CMake 目标，Windows Release 与 Linux Debug 均 29/29。两套 Python 的拒写回归均 5/5。Windows 打包驱动 16 项中 13 项通过、3 项 POSIX 专用，Linux 16/16。
- 故障处置遵循同一原则。先保留现场，不在原件上试修。需要回退时先保存或另存作者工作副本，再切回旧安装并核对旧工程。若入口或输出被拒绝，修复原因后从新目录重新导出。不能混用本地候选与旧标签的文件。版本号仍为 Studio 0.1.0 和 Engine 1.2.1。
- X1 仍缺首次作者。X2 仍缺独立的干净 Windows 主机与物理声音证据。X3 仍缺 Apple 签名公证和独立安装验收。X4 已有自制占位素材和摘要，语音轨为合成报时音，真人授权录音和外部作品未纳入。WSL 是另一软件环境，使用同一台物理机器。
- 本次发现的错误脚本选择、系统关窗无效、输入未确认即保存以及目录拒写卡住都影响用户。**建议进入 v1.2.2 候选评审**，按引擎与 Studio 分别验收。当前没有推送、创建标签或发布。后续从 [S03 的启动中心与工具兼容检查](2026-12-14-002-studio-delivery-backlog.md#s03) 接续。正式交付仍需审核同一候选的全平台输出、真实安装与回退。

现有测试和原件用于说明具体行为。未运行覆盖率工具，不能从用例数量推断覆盖率。
