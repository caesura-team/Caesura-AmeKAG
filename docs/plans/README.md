# 当前迭代计划

## Studio 产品化 · 2026-12-15 开始实施

基于已发布的 Engine v1.2.1，围绕“自己的首句 → 双结局短篇 → 独立玩家 → 第二位作者接手”推进下一阶段。先读[迭代总计划](2026-12-14-001-studio-production-roadmap.md)，按[任务表](2026-12-14-002-studio-delivery-backlog.md)选卡，使用[工程与验收手册](2026-12-14-003-studio-engineering-acceptance.md)核对证据。首段估算为 10 轮。任务由 Agent 实施，人日估算仅作范围参考，进度以实测证据为准。

[S03–S04 启动、升级与首次创作](2026-12-15-003-studio-launch-center-execution.md) · [S01–S02 执行记录](2026-12-15-001-studio-production-execution.md) · [Windows 联接超时复核](2026-12-15-002-studio-windows-fixture.md) · [本地单项检查](../guides/studio-focused-checks.md)

[2026-12-20 本机交付复核](2026-12-20-001-studio-delivery-verification.md) 记录 Studio 0.2.0 与 Engine 1.3.0 的桌面候选版本、两个示例、四组构建和测试结果。独立设备、首次作者试用、素材授权、签名与公证仍待外部验收。

用 [AI 开发监控器](../../tools/iteration_console/README.md) 自动观察本仓库的 Codex 主线程、子 Agent、工具调用、补丁和验证。Windows 可双击 [start.cmd](../../tools/iteration_console/start.cmd)。无需手工填报。点击 Agent 或执行轮次查看实际操作，按调用失败筛选重试记录。路线与验收按下方计划核对，轮次结束和工具成功不代表产品验收通过。

本计划承接 11 月作者流程与 12 月桌面工作台。下方按日期保存各轮事实，历史排期和状态以其记录时点为限。运行时可靠性、原生构建与发布约束继续适用。任何开发和发布均以当次授权为准。

## 已有实现与历史记录

2026-12-12 桌面 Studio 已将 KAG 语言服务、源码调试、演出检查与工程操作接入同一窗口。详见[实现与复验范围](2026-12-12-001-studio-native-workbench.md)、[作者指南](../guides/studio-getting-started.md)和[构建与验收命令](../../editor/README.md)。

2026-11-20 开始实施桌面 Studio。以 v1.1.0 为基线，按工程读写、常用剧情可视化、离线导出和真实作者验收推进。[迭代目标](2026-11-20-001-authoring-workflow.md) · [执行手册](2026-11-20-002-studio-development-playbook.md)

2026-11-21 Windows 作者候选已实测桌面保存和重开、图形编剧、工程内图片和音频、原生预览及离线导出。[实测记录与剩余工单](2026-11-21-001-studio-windows-evidence.md)

2026-11-23 记录 Windows 与 Linux 本地试用包、原生冷恢复、译文在两类玩家端的运行结果，以及尚待完成的验收。[试用候选与验收记录](2026-11-23-001-studio-pilot-evidence.md)

2026-11-25 刷新三个桌面试用包。Windows 离线运行库和 RPC 启动诊断修复已复验。Web 性能、干净 Windows 主机、macOS 签名公证及首次作者试用仍待验收。[最新试用候选与验收记录](2026-11-23-001-studio-pilot-evidence.md)

2026-11-26 Windows 原生门禁核验通过，Windows Web 串行测试 793 项全过。Windows 和 Linux 实际包通过只读导出，Linux 的 Chrome 根路径和子路径完成离线复验。托管 macOS Web 主路线性能仍低于门槛，正式发布的外部验收仍待完成。[实物包及验收记录](2026-11-23-001-studio-pilot-evidence.md)

2026-11-27 Windows 和 Linux 试用包刷新，实际玩家复验了入门对白框和存档。两端完整原生门禁已核验，Windows Web 793 项全过，两端的实际 Web ZIP 通过真实 Chrome 离线复验。另补录 v1.1.0 的中文工程 IDE 基线。[最新试用包证据](2026-11-23-001-studio-pilot-evidence.md) · [旧 IDE 基线](2026-11-21-001-studio-windows-evidence.md)

2026-11-28 WSL Linux Web 全量 793 项通过，真实 Chrome 主路线达到原吞吐门槛。macOS 候选执行入口已接入导出 ZIP 的实际浏览器验收与原 Web 全量门禁，等待 Apple Silicon 复验。[复验记录](2026-11-23-001-studio-pilot-evidence.md)

2026-11-29 已核对 Windows 实物包工程交接。独立 Studio 配置接手中文路径副本，导入素材、保存新路线并导出。实际 Windows ZIP 通过双结局和冷读档，Web ZIP 通过 Chrome 根／子路径和离线重载。[交接记录](2026-11-23-001-studio-pilot-evidence.md)

2026-11-29 修复相邻选项顶边命中。更新后的 Windows 与 Linux 试用包在实际导出玩家中复验两条路线和冷读档。已备好带声 Windows 主机验收样例，并在本机确认玩家进程的设备音频信号。[实物复验记录](2026-11-23-001-studio-pilot-evidence.md)

2026-11-30 Windows 与 WSL Linux 完整原生门禁收据核验通过，同一候选的两端 Web 各通过 793 项。最新 Windows 包 30 次热预览的 P95 为 349.27 毫秒。两端实物包的译文 ZIP 通过真实 Chrome 根路径、子路径与离线重载。[完整本地复验](2026-11-23-001-studio-pilot-evidence.md)

2026-11-30 Apple Silicon 候选流程已准备旧 DMG 升级复验和浏览器原始报告留存。源码和旧包通过 Expo CLI 本地归档预检，等待 Apple Silicon 实际运行。[macOS 复验准备](2026-11-23-001-studio-pilot-evidence.md)

2026-12-03 Apple Silicon 未签名候选通过只读安装、旧包保存、新包重开、旧包回读和原生作者流程。译文 Web ZIP 静态检查通过，Chrome 首次导航超时，已保留失败报告。[macOS 实物包与验收记录](2026-11-23-001-studio-pilot-evidence.md)

2026-12-03 修复 Chrome 启动环境后，Apple Silicon 实物候选的译文 Web ZIP 通过根路径、部署子路径与离线重载。相同候选的 Web 全量为 792/793 项，主路线性能仍低于原门槛。[最新 macOS 候选证据](2026-11-23-001-studio-pilot-evidence.md)

2026-12-03 `f7b8a3d6` 的 Apple Silicon 未签名实物候选通过桌面、原生和译文 ZIP，macOS 有窗口、Windows 及独立 Ubuntu 无窗口 Web 均通过 797 项。保留 WSL 的两项性能失败。正式作者版待 macOS 签名公证、独立干净 Windows 主机播放和首次作者试用。[候选验收与原始作业](2026-11-23-001-studio-pilot-evidence.md)

2026-12-03 当前三平台安装包、入门资料和记录表已打成各自的 0.1.0 作者试用 ZIP，实际玩家的独立 Windows 验收包也已归入交接。[试用交接校验记录](2026-11-23-001-studio-pilot-evidence.md)

2026-12-07 随包中文字体修复后刷新三平台作者试用 ZIP。Linux 独立网络环境通过图形导出与实际字形验证，Windows 实包通过原生和 Web 验收，Apple Silicon 实包与 Web 797 项复验通过。[字体修订后的试用交接](2026-11-23-001-studio-pilot-evidence.md)

2026-12-07 macOS 正式 DMG 新增签名、公证、装订与核验的生产入口。Apple Silicon 实测在提交前拒绝 ad-hoc 签名应用，已保留只读挂载和卸载证据。[正式 DMG 生产验收](2026-11-23-001-studio-pilot-evidence.md)

2026-10-26 计划续排：[交付闭环优先的下一轮迭代（I8–I10 / U30–U38）](2026-09-05-001-refactor-runtime-foundation-plan.md)。PR #27 在 `e4e40be2` 上的 [CI run 37195162558](https://github.com/caesura-team/Caesura-AmeKAG/actions/runs/37195162558) 十二项全部成功（三桌面 Debug 与 Release&Package、Web Final Package、iOS 探针、Android 静态与编译包探针、release-input 聚合），合并 `b994cfe6` 后 master CI 亦成功；PR #28 仅文档，合并 `01c52fad`。赞助文档提交触及仓库根 README 与 .github/FUNDING.yml 后平台矩阵有效证据 HEAD 变为 `c440f5ed`，已同步 YAML 锚点并重生成 `platform-status.md`（`f065fec1`）。原 CPU INCONCLUSIVE、Linux sanitizer strict FAIL、EAS/设备/Steam/物理音频与 hosted tag dry-run 保留；U1–U29 未闭合项不变，Studio 暂停。续排按 I8 交付闭环 → I9 已知红点 → I10 外部条件验证推进，任务见计划 §5.1、U30–U38 与[当前待办](2026-09-05-003-runtime-foundation-todo.md)。

2026-10-26 计划执行（I8–I10）：[U31 候选范围验收](2026-10-26-002-i8-candidate-scope-acceptance.md) 绑定 PR #27 的 12/12 运行、30 artifact 与六配置执行计数（release_ready=false）；U32 按该记录同步 [平台声明](../design/platform-support-matrix.md) 并关闭旧草稿 PR #25；[U33 发布准备](2026-10-26-004-i8-release-1.1.0-prep.md) 给出 1.1.0/1.0.2 选项与 tag dry-run 前提（G1/G2 未决，未 tag）；[U34 sanitizer strict 复现](2026-10-26-006-i9-u34-sanitizer-strict.md) 仍 FAIL（第三方 Mesa/libgallium 240 B/3，第一方零诊断，待 G5）；[U35 CPU 正式配对测量](2026-10-26-007-i9-u35-cpu-baseline.md) validation PASS、measurement INCONCLUSIVE（未放宽阈值、未重采样挑绿）；[U36 能力闭包残余](2026-10-26-001-i9-u36-capability-closure-residuals.md) 修复扫描器嵌套函数切片并重生成矩阵（UNWIRED 7→0、PARTIAL 5→2、CLOSED 131→141，quickmenu 两命令与 live2d 两命令保留）；[U37/U38 外部条件 lane](2026-10-26-005-i10-platform-condition-lanes.md) 记录 Android/iOS/Metal/Steam/物理音频 NOT_RUN/NOT_MEASURED。032 facts 与 platform anchor 已同步；U1–U29 未闭合项和外部条件保持原状。

2026-10-04 GitHub 接续：[PR #27 的 Windows Release 性能门禁与最终验收](2026-10-04-001-github-ci-finalization.md)。图层快照、固定数值规则和ASCII backlog传输完成有界优化；Lua153+60及完整Web770/770通过，原吞吐门槛和恢复工作量保持。新的托管CI与合并结果以PR最终提交的检查为准。

2026-10-03 GitHub 接续：[PR #27 的 CI 修复与真实浏览器性能基准](2026-10-03-002-github-ci-integration.md)。macOS 的反证测试时序、平台矩阵代码锚点和 Windows Node/jsdom 计时宿主问题已分别修正；本地完整 Web 711/711 通过，吞吐原阈值保持。最终托管复验与合并状态以 PR 最新 head 的检查为准，旧失败原件保留。

2026-10-03 命令审计结果：[182 个命令名的原生合同审计结果与验收边界](2026-10-03-001-command-native-audit-results.md)。176 个选定应用/状态/宿主观察、5 个明确拒绝、1 个离线回退已逐名列证据；当前完整 Windows profile 通过，C++ 1630/1630、Lua 153+60、CTest 74 通过与 1 预声明可选跳过。完整 Web 671/672，原吞吐性能门槛仍失败，不能宣布全部门禁通过或合并发布。

2026-10-03 最新命令审计接续：[SMA 透明度、Live2D 着色器与呈现故障](2026-10-02-001-command-contract-validation-followup.md#2026-10-03-继续sma-透明度与-live2d-实际故障)。SMA 真实 CPU/GPU 透明度回归通过；Live2D 次生 DLL 卸载访问违例已修复，补齐 SDK shader 后不再 HUNG，MAIN 视图修复后 Haru 显示、手动嘴型、隐藏与卸载像素通过。缺失/损坏 shader 拒绝控制及当前候选完整门禁仍待闭合，全命令和 U1–U29 未全完成。

2026-10-02 最新接续：[重启后的硬件计算基线检查](2026-10-02-002-gpu-reboot-diagnostic.md)。普通用户目录下的独立硬件计算已通过，回切 E 盘隔离目录再次超时；当前定位为环境敏感故障。用户已批准本轮原生验收使用普通目录环境；真实 SMA 维护 GPU 七项已通过，完整门禁继续。未修改驱动或系统设置。

2026-10-02 先前检查点：[命令合同修复与验证边界](2026-10-02-001-command-contract-validation-followup.md)。公开182名称与145声明分开统计；CLI、Doc、camera、菜单与视频各自按真实原件接受。SDKON构建0但Haru执行DeviceHung／frame5截图失败，停止物理GPU新测等待用户重启；SMA硬件compute与当前完整门禁未闭合，U1–U29未完成。

2026-10-01 当前追加：[全命令原生绑定审计与回归](2026-10-01-005-command-native-contract-audit.md)。用户报告的转场中断已在真实 Lua/C++ 绑定复现；当前发现还包括混合、伸缩／仿射绘制、SMA 和音频参数链问题。此前分项验收不证明所有命令真实可用，本轮保留完整 182 个公开声明／控制／兼容名称的审计范围（原181遗漏sel，历史记录保留），修复与完整门禁进行中。


2026-10-01 最新接续：[b533最终包、托管终态与作者恢复](2026-10-01-004-b533-final-package-validation.md)。b533的12项GitHub CI成功，10producer／11role dry-run闭合，release_ready仍false；EAS因实际CI/CD额度在worker前拒绝，三lane未执行。Native33当前操作加2历史create已获限定独审及root接受；Web当前8项步骤及最终Web限定独审／root范围接受均已完成。长127／短107对照仅属环境诊断。SAN strictFAIL、CPU INCONCLUSIVE、设备限定及U1–U29未全完成保留；hosted tag仍NOT_RUN，不追加为当前dry-run门禁。

2026-10-01 最新接续：[候选失败原件、UI 读档与验证入口修复](2026-10-01-003-candidate-validation-repair-followup.md)。SMA真实保存字节修复已接受，但LSan与整体FAIL保留；f2cf托管CI及EAS完整运行失败，iOS device仅未签名编译范围接受。UI读档已取得真实Chrome限定GREEN与完整Web644通过；uuid、collector修复已本地提交，owner可信通知修复及本地87项验证已限定接受，整合代码锚为 `0c473bf19220aa820391672431d450f78a560f2e`。原Web作者12步与失败均保留，新最终包双模板cold及完整U1–U29继续。

2026-10-01 最新接续：[c41 候选分项验收与验证入口修复](2026-10-01-002-c41-candidate-and-validation-repairs.md)。c41 的12项托管 CI、完整 Release、一小时长跑、原生35步作者/恢复和选定效果矩阵已接受；CPU 保持 INCONCLUSIVE。Web author12通过，cold2因探针语法错误待修复后继续。Linux sanitizer 严格失败及 EAS 三 lane 原失败保留，sanitizer已有具体限制与替代验证记录；SMA改内容保存回归和整合修复后的必要验证继续，完整 U1–U29 尚未完成。

2026-10-01 最新接续：[c68 运行时、验证夹具修复与当前证据接续](2026-10-01-001-candidate-runtime-fixture-validation.md)。locale 错误域、首条 callee save、CRT 与 clean-checkout/CrossFS 夹具修复已取得分项真实证据；当前 SDK-ON Debug 完整11项与 strict 已通过，Linux CrossFS30、Windows27、Web642及AE4分别按源绑定接受。当前 CI 因平台文档 freshness 失败，P6、当前 Release/long、最终包与作者恢复验收继续；本次仅同步文档锚，不提升能力行或宣布 U1–U29 完成。

2026-09-30 最新接续：[托管 JDK 输入隔离与来源闭包](2026-09-30-004-controlled-jdk-inputs.md)。已实测拒绝项是指向根外系统信任库的 cacerts 链接；新输入准备器保持严格路径和签名规则，单独锁定明确依赖并生成普通文件镜像。输出目录约束采用真实验证的普通读取句柄方案；当前完整复验与新版独审均通过，真实 hosted 链继续，旧候选失败不改记。

2026-09-30 最新接续：[托管 Android 工具路径前置诊断与 Windows 回执编码回归](2026-09-30-003-hosted-android-toolchain-preflight.md)。d880 的 Android 原生编译通过，但严格工具路径清点拒绝未定位链接；本地完整 Release 因测试默认编码读取 UTF-8 回执失败。隔离增量保留全部拒绝规则，增加前置精确诊断并修正两处测试读取；真实 CP936 完整驱动／包套件 88/88。实际托管路径仍待取证，完整目标不变。

2026-09-30 最新接续：[Android 必需门禁与最终包输入、观测修复](2026-09-30-002-android-gate-package-inputs.md)。Android CI 与聚合策略同步改为必需，复用既有严格签名和包合同；AppImage 移动来源改为日期与摘要锁定；Windows 模块失效取得真实复现与有界恢复回归，旧包失败不改记。两部分增量独审均已通过，新候选实际托管执行待完成，b7 两项最终包失败保留，完整 U1–U29 目标不变。

2026-09-30 最新接续：[被调用场景选择跳转修复与 3a3 验收记录](2026-09-30-001-called-scene-choice-validation.md)。3a3 一小时长跑、AE5 有界真实音频、四组密钥对照和坏包后旧包回退已分别复核；最终包 AE3 在读档前因 callee 本地选择被旧场景切换标记丢弃而失败。当前最小 Lua 修复取得真实红绿、完整 Lua 和单文件原生替换诊断，仍待新候选完整门禁／最终包，不表示 U1–U29 完成。

当前唯一有效的后续迭代计划是 [运行时可靠性与交付闭环迭代计划](2026-09-05-001-refactor-runtime-foundation-plan.md)。

进度显示：[当前待办清单](2026-09-05-003-runtime-foundation-todo.md)。详细证据见 [执行记录](2026-09-05-002-runtime-foundation-execution.md)。

2026-09-28 最新接续：[U27 语音接纳观测修复与 8d3 候选终态](2026-09-28-003-u27-voice-admission-validation.md)。8d3 的完整 Windows Release 和 12 项托管 CI 通过；本地长跑因短语音接纳后的播放状态断言而失败。7b565767 探针修复已取得真实 C++ 红绿（GREEN 4 用例/108 断言）及 trace49项通过；c6cf2e10 修正 Android slices 上传路径。新候选完整门禁、实际上传与一小时长跑待验，原失败和完整 U1–U29 目标保留。

2026-09-28 U27 内存观测接续：[原长跑失败、单次分配栈诊断与真实 GC 红绿回归](2026-09-28-002-u27-memory-observation-validation.md)。修复提交 908e 已通过完整 Foundation Windows Debug 严格门禁；原托管运行因两项确定的文档过期而取消，随后同步文档。新文档候选的托管门禁、Release、最终包和匹配探针的一小时长跑待验。固定 64 MiB 预算未变，原长跑 FAIL 与 CPU INCONCLUSIVE 保留，完整目标仍为 U1–U29。

2026-09-28 U26 原生语音口型接续：[当前 Windows SDK/设备诊断记录](2026-09-28-001-u26-voice-lipsync-validation.md) 绑定未提交源码指纹，覆盖真实 Haru/KAG、WinMM 输出路径、完整 Windows Debug 与 Web 测试；物理可听性、Steam 账号、非 Windows SDK 及最终 U29 候选仍未由该记录验收。完整目标继续为 U1–U29。

2026-09-27 恢复后当前接续：完整目标仍为 U1–U29，底层优先、Studio 暂停。当前代码 `a4fdaab98181aad3acaf0ab470d9208ef29c1dfd`（`codex/u29-click-load-owner`）修复回放点击执行 `[load]` 后待提交恢复被同帧脚本结束清理丢弃的问题。真实 Lua 回归先失败后通过，主套件147、隔离套件56通过，独立审查无剩余可行动问题；单文件 Lua 替换的真实原生正确/错误密钥对照通过，但不是重建候选或最终包验收。新候选完整 Debug、跨平台 CI 和完整加密矩阵仍待执行。 前候选 a6 的12项托管CI、Windows完整门禁、当前一小时长跑、四条普通跨候选冷读和四条坏包拒绝后旧包回退已分别核验；原加密正确密钥场景实际失败，不接受为完整交付。详见[U29 最新续记](2026-09-24-017-foundation-integration-execution.md#2026-09-27-回放加载事务修复与已恢复终态)。

最新门禁续记：上述点击恢复候选 `7e3070fa` 的托管 CI `36295388396/attempt1` 已失败（6成功、3失败、3跳过），本机 Debug 在完成59项CTest后中断且缺少实际退出码。当前 `codex/u29-click-load-ci-fix` 已重新生成能力矩阵，并按真实 socket 反例修正下载测试的总截止时间前提；完整下载套件16项通过，产品下载器和返回时限未改。新候选完整门禁与最终加密矩阵继续待验。P6实际SDK探针编译链接通过，四个原生场景尚未运行。详见[失败与修正记录](2026-09-24-017-foundation-integration-execution.md#2026-09-27-候选门禁失败与下载时序前提修正)。

以下 a047、d61、ed6 及更早段落保留各自记录时点，不覆盖本段的新候选状态。

前一候选 `d61d1939c826313f4a4eeb1db7e22d115a8f7ab9` 的托管run35980952352/attempt1已终态：12个作业中8成功、3失败、1跳过。Windows Release成功；Linux Release、macOS Debug及聚合gate失败，macOS Release跳过。Linux首次C++为1508发现/1507通过/1失败/0跳过；macOS原件证明HTTP所有权错误，未证明其历史原因就是本轮本地复现的竞态。失败与后续独立执行结果保持分开，不接受为合格新候选。

恢复后ed6 Windows基础Debug、FFmpeg Debug02及Live2D SDK Debug完整11项均已取得各自根/独审终态；Live2D配置C++1525零失败零跳过、Lua147/56、CTest71通过及1项预准AI跳过，Steam/FFmpeg在该SDK配置为OFF。该证据不迁移到a047候选，也不证明Haru模型会话。首次真实Haru基线实际退出1、DIAGNOSTIC_FAILED，两次shown图相差308个RGB像素，原失败保留且仍在诊断。旧f87最终包字节及冷恢复输入已核验准备，冷恢复尚未执行。

ed6 Windows大包恢复在900秒总deadline取得14,024,704/40,922,792字节后FAILED，不续取；未验证整包或解包，不能声称恢复成功。先前eda本机完整根日志及其他已列缺失原件仍保留缺口；旧71c的恢复结果与09601的Linux定向Python144项通过是各自范围的历史证据，不拼成当前候选完整门禁。

具体原始引用、摘要和未测边界见[U29恢复后记录](2026-09-24-017-foundation-integration-execution.md)；[当前待办](2026-09-05-003-runtime-foundation-todo.md)保留全部U1–U29。U23服务端新只读确认不替代丢失的原mutation收据；U24设备、U25配额、U26真实模型/账号、U27未决性能、U28声明和U29整合/最终包/回退继续按原合同验收。平台生成锚更新到a047代码提交，历史能力仍为 `NOT_REVERIFIED`，不升级真实平台或发布声明。

2026-09-24 误删前历史接续快照（以下状态与原统计保留，当前证据可用性以上文及U29恢复记录为准）：[U22 最终包](2026-09-13-013-final-package-isolation-execution.md)已取得完整托管与 Mac 实际最终容器闭包证据；[U23 发布输入](2026-09-19-014-release-input-provenance-execution.md)的 `f87f7aa7` 完成本机完整 Debug、12 个托管作业、11 份产物聚合、AE7 摘要负控及本地全部产物字节复核。版本参数演练通过，真实旧标签与该源码不符时被拒绝；master唯一required-check已按用户批准绑定GitHub Actions App15368，REST/GraphQL读回及独立复核确认其他保护不变；正向匹配标签入口和最终验收仍未闭合。[U29 隔离整合](2026-09-24-017-foundation-integration-execution.md)已保留 U23/U24/U26/U27 增量；bbabd49d完整Windows Debug已通过（C++1517、Lua147/56、CTest70通过及1既定可选AI跳过）。c25 分支完整 Debug/Release、冷恢复、故障对照、短跑及3647.27秒连续长跑已独立复核；当前正式CPU保留180个测量样本，三个指标均因超限噪声为INCONCLUSIVE，原结果保留。U29原a3d补齐SDL后的执行出现process.json读取失败，随后中断，未留下完整终态；原失败保留。真实共享锁回归修复后原生打包运行套件72/72通过；bbab后续Release在CTest第35项启动后中断，未留下完整验证收据，不算通过。真实sanitizer子进程诊断及彩色输出漏判已修复为干净c01b2aa9，五套验证脚本22/12/37/78/57通过；持久目录中的实际运行库控制已重开复核，随后完整Linux sanitizer被拒绝：C++1501功能通过但LSan泄漏，CTest64通过/6失败/1既定AI跳过。Lua析构及SoLoud重初始化泄漏已有真实定向红绿修复，基准传输回归31/31；新候选e0c01935完整Windows Debug已通过（C++1521、Lua147/56、CTest70通过及1既定可选AI跳过），自身完整Linux sanitizer已结束为FAIL：C++1505零失败/零跳过且无诊断，CTest68通过/2失败/1既定AI跳过，保留五份各240字节的诊断。Windows Release首轮中断记录保留；新attempt02已完整通过并根复核（C++1521零失败/零跳过、Lua147/56、CTest70通过/1既定可选AI跳过），普通GCC Linux Debug也已完整通过及独立复核（C++1505、Lua147/56、CTest70通过/1既定AI跳过），Linux Release尚未执行。e0 Windows最终ZIP第二次静态通过，但60帧默认演示未检出非零PCM，原门禁保留FAIL；同字节包的单次600帧诊断观察到真实BGM/非零PCM，仅用于定位固定帧数与实时等待的时序不匹配，固定模拟步长修复已提交为干净eda98b22：新增C++主循环3项/266断言、真实CLI23项、原生打包运行73项通过；真实D3D11/SoLoud的60帧16毫秒正控有52514非零样本，1毫秒不足时长负控仍被拒绝。这些是提交前定向证据；eda自身完整Windows Debug已通过并根复核：C++1524/451156断言零失败零跳过、Lua147/56、Python22/12/78/57，CTest71通过/1既定可选AI跳过；14:00启动自身完整Release，尚无终态。文档同步候选71c9732d已推送独立分支，并在13:41启动现有CI35961032218/attempt1；源码身份已由GitHub读回。托管Linux Debug和移动端探测作业报告成功，但macOS Debug严格门禁失败，原诊断已保留；Windows及后续Linux/Web最终包仍执行中，聚合尚未验收。独立EGL绘制已复现同一Mesa库三个调用点的240字节泄漏，原Linux完整门禁仍保留失败，新候选完整验收继续。完整状态见[当前待办](2026-09-05-003-runtime-foundation-todo.md)；真实设备和账号范围及 U28/U29 继续完成。下方日期段落均是历史进展，不能覆盖这一接续状态，也不能将不同源码的通过相加成整合候选通过。

2026-09-09：U12、[U13语言等价语料](2026-09-08-002-u13-language-parity-execution.md)、[U14缓存兼容](2026-09-08-004-u14-cache-compatibility-execution.md)和[U15截图/帧生命周期](2026-09-08-005-u15-screenshot-lifecycle-execution.md)已交付；PR18合并后的masterCI10/10成功。[U16原生图像回归](2026-09-09-007-native-render-effects-execution.md)首个完整D3D11/OpenGL矩阵为3/18、整体FAIL，正在按固定像素合同修复。[Expo Apple三lane](2026-09-08-003-u2-expo-apple-validation.md)在记录源码上通过，第七次因配额未执行；用户要求继续其余开发。[U27共同Web成本修复](2026-09-09-006-u27-web-cost-execution.md)已有完整Web511/511；其多进程Release基线/长跑以及U17–U29仍须继续完成。

2026-09-12：[U16实际图像回归](2026-09-09-007-native-render-effects-execution.md)已通过两后端18场景、82张图、完整原生门禁和候选CI，PR #19已合并074f5f7c。[U17输入/音频生命周期](2026-09-12-008-input-audio-lifecycle-execution.md)完整原生门禁与最终CI通过后，PR #20已合并0c7e2e86；设备未测与本地Web性能边界保留。当前继续[U18运行错误与RPC退出/超时](2026-09-12-009-runtime-errors-rpc-execution.md)；U19–U29及其他未验收项保留。

2026-09-13：U18 PR #21已合并9b269ab7，[U19目标能力](2026-09-12-010-target-capabilities-execution.md) PR #22已合并98aa63c0；U19合并后Windows性能失败另有记录。[U20 Web音频](2026-09-13-011-web-audio-execution.md)已在PR #23合并c7471141，master CI34724868950十项全部成功。[U21作者路径](2026-09-13-012-cli-author-journey-execution.md)两模板真实原生/Web冷恢复、根/子路径与离线、CLI107/107、严格原生门禁（1404 C++、Lua147/56、CTest32通过/1可选跳过）及完整Web608/608通过；最终候选CI七项执行成功，PR #24已合并65e5b425，合并后CI34734686509十项全部成功，早期Android产物上传DNS失败保留。[U22最终包隔离](2026-09-13-013-final-package-isolation-execution.md)在独立工作区推进，已取得Windows最终ZIP的诊断性实际运行结果；U22–U29和其他未完成项继续保留。

2026-09-19：U22 两模板最终 Web ZIP 已通过真实 Chrome 根/子路径、UI 存读档与首次安装后的离线重载，完整 Web 第二轮626/626通过；候选00944056已提交至草稿PR #25。完整本地Debug构建、C++1404及Lua147/56通过，但CTest45项中HTTP意外跳过被严格验证器拒绝。首次托管CI35441973534也失败于生成文档、事务夹具缺图标与macOS路径/进程身份差异；原失败保留，正修复复验，U22尚未合并。U23–U29与其他未验收项不变。

2026-09-20：U22干净候选effc6b2a完整Windows门禁通过（C++1414、Lua147/56、CTest45通过/1可选跳过），托管run35455884122为7成功/4最终包失败。正在整合Mac映像观察、Linux SDL安装、Web WASM引用和Windows Unicode启动修复；各项真实回归及原失败见[U22执行记录](2026-09-13-013-final-package-isolation-execution.md)。新增配置实际发现48项CTest，新候选完整门禁与托管最终包仍待验，U22尚未合并，其他未完成项继续保留。

2026-09-05 用户要求重新制定后续计划，抛弃原有排期，仅保留两项方向约束：**底层优先、Studio 暂停**。

## 历史计划的地位

本目录及 audit/ 中此前的冲刺计划、路线图、总任务书、交接待办和 Studio 方案，均已失去当前排期与执行授权地位。包括旧文档自称的“当前计划”“权威规划”“下一优先级”和“已放行”，都只表示当时的历史情况。

历史文件保留用于查找已发生的决策、实现背景和测试证据；其中的旧 Phase、round、t 编号、feature 冻结、平台排除及自动启动任务规则不再沿用。较旧的文档索引或项目记忆不能重新激活这些规则。

## 使用方式

- 从新计划的证据起点、迭代安排和 U1–U29 进入后续工作。
- 新计划是待实施的交付方案，不表示其中任务已经完成，也不自动授权发布、商店上传或恢复 Studio。
- 真实进度按提交和带日期的执行记录追踪；实现后只记录实际测试结果，不把计划验收条件改写成已通过证据。
- 若后续明确采用另一份新计划，在本入口更新唯一当前链接；不要仅凭文件日期或排序恢复旧计划。
