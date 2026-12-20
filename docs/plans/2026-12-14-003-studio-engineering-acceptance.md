# Studio 工程合同与验收手册

[产品路线](2026-12-14-001-studio-production-roadmap.md) · [任务与依赖](2026-12-14-002-studio-delivery-backlog.md) · [当前仓库约束](../../AGENTS.md) · [桌面构建指南](../../editor/README.md)

本文用于落实 S01–S10 及后续工作包。路径指向 v1.2.1 可复用的实现。下文的接口草案、性能预算和样本均为拟议设计，只有附上实际执行记录后才能作为通过证据。

## 1. 代码归属与集成顺序

| 责任范围 | 已有入口 | 本轮修改边界 |
|---|---|---|
| 创作窗口 | [StudioApp](../../editor/src/studio/StudioApp.tsx)、[工作区](../../editor/src/studio/workspace.ts)、[分栏](../../editor/src/studio/EditorGroups.tsx)、[布局](../../editor/src/studio/WorkbenchLayout.tsx) | Electron + React + TypeScript + Monaco。先从现有面板提取可单测的动作，避免把业务写入布局组件。旧布局键可重置，保留焦点、选区、IME 和预览生命周期 |
| 会话与文件 | [Bridge](../../editor/src/studio/bridge.ts)、[preload](../../editor/electron/preload.cjs)、[工程宿主](../../editor/electron/projects.cjs)、[工作区进程](../../editor/electron/workspace.cjs)、[StudioWorkspace](../../src/rpc/services/StudioWorkspace.cpp) | 由主进程确认项目根和会话。前端只提交项目相对路径与修订，文件写入归属一个受控入口。打开工程不运行目录内脚本 |
| 语言与源映射 | [KAG 语言服务](../../editor/professional/kag-service.lua)、[场景提取](../../scripts/studio_scene_outline.lua)、[命令契约](../../docs/api/command-contracts.md)、[文本转换](../../editor/src/studio/sourceText.ts)、[区间编辑](../../editor/src/studio/positionedEdits.ts) | 用已有 Lua 解析结果生成轻量语义模型和可编辑区间。先验证现有令牌是否足够，再逐项补充保留注释、引号和空白的语法节点 |
| 图与演出 | [剧情图](../../editor/src/studio/storyGraph.ts)、[编排器](../../editor/src/studio/SceneComposer.tsx)、[时间线](../../editor/src/studio/timeline.ts)、[原生帧](../../editor/src/studio/EngineFrameView.tsx)、[调试舞台](../../editor/src/studio/debug/Stage.tsx) | 复用同一来源修订与动作提案。舞台只绘制编辑辅助层，渲染结果以原生引擎和实际导出玩家为准 |
| 调试 | [调试会话](../../editor/professional/debug-session.lua)、[历史](../../editor/professional/debug-history.lua)、[快照](../../scripts/kag/snapshot.lua)、[调试 UI](../../editor/src/studio/debug/useKagDebugger.ts)、[可选扩展](../../editor/workbench-extension/extension.cjs) | 语言、断点、变量和运行期映射放在共享实现。桌面直接调用，扩展只适配外部宿主。先做状态差异，再扩大可回退边界 |
| 资源与翻译 | [引用分析](../../scripts/studio_asset_references.lua)、[素材预览](../../editor/electron/asset-preview.cjs)、[译文导入](../../scripts/studio_localization.py)、[游戏依赖](../../scripts/kag/asset_dependencies.lua) | 来源文件为真值，索引和缩略图可删除重建。动态引用阻止自动清理。稳定的角色、素材、台词标识各自独立 |
| 预览与导出 | [本机任务](../../editor/electron/game-tasks.cjs)、[导出状态](../../editor/electron/export-jobs.cjs)、[输入冻结](../../scripts/studio_export.py)、[原生构建](../../scripts/caesura_build.py)、[Web 打包](../../scripts/package_game.mjs) | 继续用现有 Python 和 Node 工具。所有输出经过检查、暂存、校验和受控替换。打包任务不能用文件名猜测最新产物 |
| 引擎与玩家 | [组合根](../../src/main.cpp)、[引擎](../../src/entry/Engine.cpp)、[资源读取](../../src/resource/api/IAssetReader.h)、[存档](../../src/storage/api/ISaveManager.h)、[Web 渲染](../../web/dom-renderer.js) | C++20、Lua、SDL3、bgfx、SoLoud 与 Web 适配器保留。新增跨模块访问先改纯接口、全部实现、BackendRegistry 与组合根，按仓库规定复验 |
| 交付 | [Studio 打包](../../scripts/package_studio.py)、[Finder 包](../../scripts/macos_finder_bundle.py)、[安装后启动](../../scripts/macos_app_smoke.py)、[输入策略](../../scripts/release_input_policy.json) | 作者软件、引擎示例 DMG、作者游戏分别立验收合同。当前引擎六个发行文件的清单不能顺带加入 Studio 或用户作品 |

**建议实施顺序**　先写可失败的真实场景，再对齐请求和返回样例，然后下层服务、主进程及 preload、工作台、真实窗口、实际交付包。变更公共接口先枚举现有调用者和替身，破坏性变更要有迁移版本与回退。并行开发时指定唯一的共享文件维护人和构建负责人。

## 2. 工程与编辑事务

### 2.1 工程身份

| 身份 | 存放位置和生命周期 | 必须保持的约束 |
|---|---|---|
| 作者工程 | 沿用 `caesura.project.json`、入口、脚本、素材和可选配置 | 打开旧工程不自动写回。显式入口无效时明确提示。改目录结构须有预演、备份和恢复 |
| 会话 | 宿主拥有 `sessionId`，每次切换失效 | 废弃会话的保存、预览、Git 和终端响应不能写回当前项目。取消只回收本任务拥有的资源 |
| 文稿 | 同一会话和相对路径共享 Monaco 模型 | 文稿版本区分未保存编辑，磁盘修订区分外部写入。区间必须指向生成时对应的文本 |
| 作品 | 拟新增持久化 `gameId` 与独立版本字段，按清单格式演进 | 显示名、绝对路径和会话 ID 都不能作为存档唯一键。复制备份保留身份，另建作品生成新身份 |
| 预览与玩家 | 作者缓存和玩家数据分离 | 游戏升级保留同一存档命名空间。两个同名作品在同一账号、同一 Web 来源仍彼此隔离 |
| 引擎选择 | 工程记录兼容范围。本机记录实际已验证工具版本与摘要 | 缺少匹配引擎时提示只读或显式切换。不能写入不可移植的机器绝对路径，也不能自动执行工程附带二进制 |

#### 两类不能混用的标识

- [桌面工程服务](../../editor/electron/projects.cjs)用规范路径摘要生成 projectId，最近项目和草稿索引与之关联。重定位要让作者确认原工程和目标，逐份比较草稿 baseRevision。若原路径被另一工程占用，必须提示并保留双方，不能直接套用旧稿。
- [Web 存档](../../web/bridge.js)的默认键为 `caesura.save.<slot>`，[玩家设置](../../web/player-settings.js)的默认键为 `caesura.player-settings`。[离线缓存](../../web/sw.js)已经按注册作用域分隔。S08-3 先用同一来源的 `/a/` 与 `/b/` 给同一槽写不同内容，分别刷新、离线启动、读档和删除。保留现有缓存隔离，另给存档和设置加入可验证的作品 ID。
- 旧键若没有可信来源，先备份并让玩家选择一次性导入对象。取消时不写入，不自动给多款作品继承同一旧槽。迁移须幂等；遇到目标已存在、配额不足和新版本读回不一致时保留旧值并报告。

### 2.2 从图形操作到源码

在 S05 把语言服务、节点和舞台的位置约定写成测试。在 S06 扩展为可审核的事务。以下是**候选 TypeScript 数据合同**，不表示仓库已经暴露这些类型。

```ts
type TextPatch = {
  path: string
  diskRevision: string
  modelVersion: number
  textDigest: string
  startByte: number
  endByte: number
  expected: string
  replacement: string
}
type EditProposal = {
  sessionId: string
  requestId: string
  reason: 'rename' | 'retarget' | 'transform' | 'timeline'
  edits: TextPatch[]
  unresolved: { path: string, reason: string }[]
}
```

1. 首次读取记录原始字节及磁盘修订。把展示文本规范为无 BOM、LF。语义服务的区间以**与该次请求相同的展示文本**的 UTF-8 字节偏移计，左闭右开，起点为零。原文摘要与展示文本摘要分开记录。
2. 每份文件独立排序并拒绝重叠、越界、截断多字节字符、相同期望位置的含糊插入。用 `positionedEdits.ts` 映射 Monaco 的 UTF-16 偏移，检查旧片段和模型版本，全部通过后才应用到文稿。
3. 以展示文本 `甲🙂B` 为例，B 的字节范围为 `[7,8)`，Monaco 范围为 `[3,4)`。若原始文件有 BOM 或 CRLF，应由 `sourceText.ts` 映回原文，不能用 UI 行列直接切原始字节。
4. 预览必须展示受影响的全部文件和未解析引用。默认拒绝不完整的“全工程重命名”。用户仍可定位动态位置，决定是否单独修改静态项。Lua、自定义宏和未知命令的非目标片段逐字节保留。
5. 应用后形成一个撤销组。**写入文稿不会隐式保存**。跨文件撤销前同样核验所有版本。调试写回先停在可编辑状态，应用前结束相应调试会话，旧帧不得修改新源。
6. 再提取语义模型，检查变更仅限预期目标及边。若有任一不一致，回滚整个文稿操作，保留用户原有未保存内容及诊断。

### 2.3 多文件保存和恢复

多文件写入有中间状态。目标是**中断后可判定、可恢复且不覆盖他人修改**。以下是拟议流程，不能把多次单文件替换当作文件系统级原子事务。

| 阶段 | 进入下一阶段前要完成 | 失败处理 |
|---|---|---|
| 预检 | 确认会话、普通文件与根目录身份、所有磁盘修订、原文摘要、编码、空间及权限，按规范路径排序避免锁顺序不一致 | 任一失败则零写入。只读、路径跳转和冲突给出各自原因 |
| 准备 | 每个目标同目录独占暂存并校验新摘要。保留原件与摘要，持久化含事务号、目标、旧值、新值和阶段的恢复日志 | 清理本次拥有的临时文件。原件或日志状态不明确时保留证据 |
| 提交 | 每次替换前重查父目录、文件身份和修订。按顺序替换并持久化进度，禁止在此阶段谎报取消成功 | 比较当前字节与新旧摘要，尝试恢复已改项。第三种内容可能来自外部编辑，停写并提示合并 |
| 复核 | 从磁盘独立重读所有文件并校验。成功后切换修订并按保留策略清理备份 | 任一摘要不符则停用自动保存，仍保留可导出的草稿和恢复入口 |
| 重开 | 枚举本工程未完成日志。仅旧值、仅新值、混合值、未知值各走独立路径 | 只接受完整旧版或完整新版。来源不明、断链、不可恢复时保持只读，给出恢复副本和差异 |

**故障注入**　同一会话切换工程、同一项目双窗口、只读安装、磁盘写满、断电模拟、占用、父目录在预检后替换成链接、第二个文件改写、恢复过程再次中断。输出每个文件前后 SHA-256 和恢复动作。Windows 目录联接与 POSIX 符号链接分别测。优先复用现有工作区替换逻辑与[输出事务测试](../../tests/scripts/test_package_output_transactions.py)的失败保护思想。

## 3. 可视化、运行时与工具的设计约定

### 3.1 索引、图与资源

- **索引**先全量生成正确结果作为对照。按文稿修订和契约版本缓存解析分片，维护正反向边。编辑时合并打开的缓冲区与未打开的磁盘快照。用会话及请求代次拒绝旧结果，取消不留后台写入。
- **图**沿用 BFS 和迭代 Kosaraju，在压缩后的强连通分量图上检查是否存在到出口的路径。一个环可以有合法出口。运行时变量、宏或 Lua 可能引入的边赋予“未知”状态。只有静态证据充分时才发确定错误。
- **持久 ID**在首次需要时写入受版本控制的工程元数据或显式映射。一次会话的行号、令牌序号或当前路径不可永久标识角色与台词。首阶段未迁移的项目使用只读推导标识，歧义要求确认。
- **台词身份迁移**由 G19-1 先交付。[当前提取器](../../scripts/studio_localization.lua)与[运行时](../../scripts/i18n.lua)使用场景名和原文哈希，包含桌面与 Web 的场景别名。先按原文、上下文和来源核对旧键，只有唯一匹配才自动迁移。同章同句但上下文不同的两行要可分别翻译。原文改动后标为待审，移动保留 ID，复制产生新 ID，旧字典仍能读取。用真正导出的两端游戏核对字幕与配音，再开放 G19-2 批量配对。
- **素材导入**先复制到工程内受控暂存区，校验格式和摘要，再登记。相同摘要只能建议复用。删除前先预览影响、列出动态引用并保留恢复方式。缓存命中条件包含源摘要、解码版本和缩略图规格。
- **规模决策**先测压力 C。若内存索引重开和查询已达标，保留当前方案。只有真实瓶颈被归因后，才选择工作线程、可重建 SQLite FTS5、空间索引或额外图布局依赖。到时必须实测中文查询、安装体积与断网重建。

### 3.2 舞台与时间轴

- 以帧返回的逻辑宽高为准，1920×1080 是默认值。把 CSS 指针坐标转成同一坐标系。令 `s = min(视区宽 / 逻辑宽, 视区高 / 逻辑高)`，居中偏移是各轴剩余空间的一半。先扣除视区原点与偏移，再除以 s。黑边起点不命中，拖动过程按现有规则夹取。高 DPI 只换算一次。
- 逻辑帧 1920×1080 放入 1000×1000 视区时，实际画面高 562.5，上方留白 218.75。中心点映到 (960, 540)，(500, 100) 处于黑边。把这两点作为正反例。
- 按实际绘制次序逆向拾取。先包围盒，再按需逆变换到图内采样透明度。没有可用遮罩时提供层级列表，不伪造像素精度。拖动期间只画辅助层，释放时校验 `frameId + revision + tokenIndex` 以及锚点来源并提交一次差异。
- 时间轴按局部演出片段管理。等待输入、选择、调用、未知脚本和不可预知副作用都是边界。静态连续段可编排。拖动播放头先恢复到可信快照，再按固定步长重放。音频寻址和重新播放分开处理。
- 片段时间使用整数毫秒。同一对象、属性和时刻的写入需明确顺序或拒绝冲突，零时长写入直接落到目标值。曲线先验证起点、终点和单调时间映射，再开放编辑器控制柄。截图比较按预先定义的区域和容差，不能事后改变阈值。

### 3.3 调试与自动路线

- 保留 `debug-history.lua` 对不可捕获指令的限制。先为可恢复状态建立隔离快照，再记录输入、变量写入、随机种子、引擎版本、脚本摘要和加载资源身份。历史预算按字节和数量限制，超出时按完整检查点淘汰。
- 把磁盘写入、外部 Lua、网络请求、平台成就和不可重放的音频或视频状态列为屏障。只允许在明确隔离且具备恢复合同的环境中跨越。否则标出最早可回退点。
- 自动跑图的搜索键至少含章节和当前位置、决定分支的变量、调用栈和随机状态。遇到不能证明等价的状态，保留未知分支。初始探索预算建议单路线 2,000 条指令、全任务 5 分钟或 500 个分支状态，先到先停并报告未完成项。
- 分别报告实际经过的节点、静态可达边中的已执行边、实际完成的结局、不可达的静态证据、动态未知和因预算停止的项目。若分母无法确定，显示计数与原因。路线覆盖率与 C++、Lua、TypeScript 代码覆盖率分开。

### 3.4 三类包与 Mac 回归

| 交付物 | 身份和用途 | 应有证据 |
|---|---|---|
| Engine / SDK | 引擎示例、开发工具和命令行 | 保留 CLI 工程启动、显式资源根、Mac 应用资源与只读卷检查。当前入口见[发布流程](../guides/release-process.md) |
| Studio | Electron 作者软件，工具和运行时随包。可选外部编辑器 | 新用户安装、离线创作、升级回退、受限终端、签名和正式候选摘要。禁止将开发目录或解包运行当作安装器已验收 |
| 作者作品 | 用户选择的入口、图标、作品 ID、版本和最小运行集 | 冷启动真实作品、旧档升级、新建作品隔离、无编辑服务和作者工具。Windows、Linux、macOS、Web 分项证明 |

G18-1 开工时先拆分示例包与作品包的元数据。现有 `macos_finder_bundle.py` 和 `ApplePlayerPaths.h` 对示例入口、字体及包身份有专用约束，作者工程必须由独立构建清单指定入口与资源。保留示例包的原检查，作品包另测非默认入口、两个作品、同 ID 升级和重名显示名。

工作流需覆盖 CPack 多组件导致的额外目录、被重定向的包内路径、失效的动态库引用和诊断遍历 `Applications` 链接。挂载原件并验证布局与签名后，复制到带中文和空格的路径，推出镜像，从陌生工作目录直接运行，再用系统服务启动。两次都需要剧情和正常结束记录，另留可见窗口与音频信号证据。临时签名不能替代 Developer ID 与公证。

<a id="gates"></a>
## 4. 验收矩阵与通过门槛

**先建立可比较的基线。** 现有试用表与热预览脚本已定义的数值保留。下表其他数字为建议目标，S01 用实际设备核定，之后调整必须留有原因和前后数据。任何性能结论附主机、系统、CPU/GPU、内存、磁盘、版本、素材规模、样本、冷热条件和失败记录。

| 用例 | 输入与动作 | 预期结果 | 最小证据 |
|---|---|---|---|
| T01 安装 | 新用户、无开发工具、只读安装目录、网络断开，完整作者包首次打开 | 可进入首页和新建，缺组件时能解释。目标冷启动 P95 ≤5 秒 | 安装文件摘要、宿主信息、首次启动日志 |
| T02 首句 | [首次试用表](../guides/studio-first-project-trial.md)，计时起点为打开安装包 | 至少 5 位首次作者中至少 80% 同时在 10 分钟内看到自写首句、30 分钟内交出实际可玩的双分支桌面 ZIP | 每人匿名记录、产物摘要、原始失败或求助点 |
| T03 保存恢复 | A 与 B 混合换行、双栏、另一个窗口写入、切工程、强制结束后重开 | 已成功保存内容零丢失，未保存草稿的建议恢复窗口 ≤10 秒。不覆盖外部变化 | 前后哈希、原始字节差异、恢复日志 |
| T04 大工程 | 冷开 C，修改一章，查全工程引用，删除索引再重建 | 建议可编辑首屏 P95 ≤5 秒。稳定索引后常用精确搜索 P95 ≤500 毫秒。单章保存 P95 ≤500 毫秒 | 初次与增量样本、索引命中对照、峰值内存 |
| T05 热预览 | 预热 3 次后，连续 30 次保存不同对白并采集真实引擎帧。另做一次换背景 | 当前脚本预算 P95 ≤2 秒，建议优化目标 ≤1 秒。30 帧均反映新版本。媒体更换强制重建 | `preview-benchmark.json`、首尾帧、媒体替换记录 |
| T06 跨章 | 声明与两处静态引用、同名异章、动态跳转、宏和 Lua，另开一窗口修改其中一章 | 安全项可批量编辑并整组撤销。歧义和过期计划不写。无关字节一致 | 定位表、提案与实际 diff、失败后所有文件摘要 |
| T07 舞台 | 锚点、遮挡、黑边、高 DPI、暂停编辑与继续后旧事件 | 静态锚点偏差 ≤1 逻辑像素。建议 60 Hz 参考机拖动阶段 95% 帧间隔 ≤20 毫秒。单独记录真实渲染延迟 | 屏幕变换输入、锚点、各端原生帧、帧间隔序列 |
| T08 调试 | 同行双断点、嵌套调用、监视、错误重试、节点切换后立即单步、回退与边界 | 源码、栈、变量、图、轨道和角色显示同一停点。无法重放时给出明确原因，继续和停止后无悬挂子进程 | 指令位置、状态差异、进程身份与清理记录 |
| T09 两条路线 | A 的每个承诺目标用实际点击完成两结局，选择前存档、完全退出、重开、选另一项 | 文字、角色、分支、存档与预期一致。检查上下边沿、第二选项、触控和实际声音 | 输入记录、结局文本、前后存档、独立人员的播放记录 |
| T10 导出失败 | 换入缺图、损坏脚本、只读目标、构建中改源、取消和改名。同时运行两个游戏 | 旧包、用户目录、另一作品存档不受影响。成功后目标哈希与清单一致。导出游戏不启动编辑服务 | 阶段日志、两次目录树摘要、独立启动结果 |
| T11 Web | 同一 ZIP 部署在根路径和子路径，用真实浏览器启动、刷新、离线重开和冷读档 | 不回退到开发服务器或旧版缓存。音频由用户手势解锁，按钮命中、对白、译文和结局正确 | 浏览器版本、URL 范围、离线记录、画面和交互证据 |
| T12 Mac | 引擎应用、Studio 与作者游戏分别执行只读卷、拷贝改名、推出、启动、升级、回退 | 无缺字、空窗和旧路径依赖。签名、公证、隔离属性下首次打开分别验。CLI 包独立测试 | 安装包与应用清单、动态库闭包、启动日志、系统窗口、信任结果 |
| T13 交接 | 将 A 或 D 交给未参与制作的人，换路径改文本和图片，重打包。单独测试 B 升级 | 无机器路径或作者缓存依赖。另一结局不变，旧工程可回读或恢复到备份 | 源码改动、工程和产物摘要、接手人记录 |
| T14 长篇 | D 的 3 条路线、5 个结局、不同语言、长时间运行、回滚和故意失败条件 | 每个宣称可达的结局有实跑轨迹。未知动态位置、未覆盖路径、资源峰值和异常单列 | 路线矩阵、失败重放包、内存与帧时间样本 |

**测量方法**　T01 的冷启动从进程启动计至首页可交互，T02 从打开安装包计时，二者不能互换。首次作者按同一人同时达标计数，人数 N 的最低合格数为向上取整的 0.8N。放弃者计入分母。主持人代操作的记录不能计为独立成功。T04 按操作分别取样，首屏可编辑和后台完成索引分别计时。性能建议每组取 30 个有效样本，用升序第 29 个作 P95。冷启动先明确定义“全新进程”或“冷系统缓存”，样本不足只列实测值。超时与中断也进入报告，不挑选有利样本。物理声音和软件 PCM、截图相似度和实际指针输入需要各自的证据。

### 4.1 哪些任务跑哪些检查

| 改动 | 优先验证 | 不能遗漏的边界 |
|---|---|---|
| S01–S02 故障与恢复 | T01、T03、T10、T12 | Windows 特殊路径、断电恢复、缺模板、错误挂载、旧包保留 |
| S03–S04 安装与首用 | T01、T02、T03、T05 | 无外部开发工具、离线、中文输入、旧包升级、手动回退 |
| S05–S06 语义与编辑 | T03、T04、T06、T08 | BOM、表情符号、动态目标、批量写入失败、双窗口 |
| S07 / G14–G15 创作 | T05、T06、T07、T08、T09 | 操作中切换帧、真实玩家、音频和输入等待边界 |
| S08 / G18 导出 | T09–T13 | 游戏 ID、非默认入口、只读安装、资源包与安装包分离 |
| S09–S10 正式评审 | 首段已承诺范围内的 T01–T13 | 首次用户、硬件与身份验证必须单列。T14 随长篇完善 |
| G16–G17 / G19–G20 | T03、T04、T07–T14 | 主题、语言、存档恢复、外部副作用、插件拒绝与团队交接 |

### 4.2 CI 与构建策略

- **本地与单项**。先复现单个行为，目标是秒级定位或 5–15 分钟内得到目标平台诊断。现成的 Mac 单项只验证该工作流明确列出的范围。Windows 安装、Studio、Web 的独立工作流是提案，先复用现有本机入口。
- **合并前**。按 [AGENTS.md](../../AGENTS.md) 运行完整 Debug 构建、全量 CaesuraTests、Lua 主套件和独立套件、CTest 及受影响的前端、Web 与真机路径。禁止关闭测试、降低发现门槛或通过随机重跑获取一次绿灯。远端合并按当时的保护设置与授权处理。
- **发布前**。复用 [CI 入口](../../.github/workflows/ci.yml)、[平台作业](../../.github/workflows/validate-engine.yml)、[标签入口](../../.github/workflows/release.yml)和[聚合验证](../../.github/workflows/verify-release-inputs.yml)。完整核对来源、配置、工作流、作业、产物 ID、清单和 SHA-256。正式包与内部试用包分开。完整输入验证通过后仍须有该次发布授权。
- **CI 提速**。先记录每个作业的排队、依赖、编译、测试、压缩和上传分项。再评估编译缓存、按平台键控的依赖缓存、只上传受控证据以及并行调度。缓存键至少含 OS、架构、配置、锁文件、工具链和关键选项。不缓存已通过的测试结论。20–40 分钟集成和 60–100 分钟发布是容量目标，不是关停慢用例的理由。

## 5. 可复用的命令入口

下列示例从仓库根执行，按用途逐条运行并核对返回码。先核对适用规则、当前 Git 检出、进程和工具。不要把用户的实际工程用作破坏性用例。前端依赖按锁文件安装，桌面服务测试使用完整安装目录，测试命令非零时保留失败并停止后续发布。

### 编辑器和 Web

```powershell
npm --prefix editor ci
npm --prefix editor run typecheck
npm --prefix editor test
npm --prefix editor run build
# STUDIO_ENGINE_ROOT 须指向由同一源码安装的完整引擎目录
$env:CAESURA_TEST_ENGINE = $env:STUDIO_ENGINE_ROOT
npm --prefix editor run test:electron
npm --prefix web ci
npm --prefix web test
python -B tests/scripts/check_test_coverage.py
python -B scripts/count_coupling.py --ci
```

Web 需要先按[桌面指南](../../editor/README.md)用匹配的 Lua 烘焙目标数据。测试注册检查证明文件接入情况，不能替代行或分支覆盖率。终端和 Git 只用临时工程、受控授权和可清理进程。

### 真实 Studio 包

下面示例采用 PowerShell。设置 `STUDIO_EXE` 为安装后的可执行文件，`STUDIO_RESOURCES` 为随包资源目录，`QA_ROOT` 为仓库外可写目录。不同平台使用各自包内的 Python 和 Node 路径。

```powershell
$qa = Join-Path $env:QA_ROOT ([guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $qa -ErrorAction Stop
$engine = Join-Path $env:STUDIO_RESOURCES 'engine'
$py = Join-Path $env:STUDIO_RESOURCES 'toolchain/python/python.exe'
$node = Join-Path $env:STUDIO_RESOURCES 'toolchain/node/node.exe'
node scripts/studio_desktop_smoke.mjs $env:STUDIO_EXE "$qa/workbench" --workbench
node scripts/studio_desktop_smoke.mjs $env:STUDIO_EXE "$qa/authoring" --tasks --split --authoring
node scripts/studio_desktop_smoke.mjs $env:STUDIO_EXE "$qa/visual" --visual --canvas --assets --timeline --graph
node scripts/studio_desktop_smoke.mjs $env:STUDIO_EXE "$qa/debug" --language --integrated
node scripts/studio_desktop_smoke.mjs $env:STUDIO_EXE "$qa/recovery" --recovery
node scripts/studio_preview_benchmark.mjs $engine $py "$qa/preview"
node scripts/studio_export_smoke.mjs $engine $py $node "$qa/export"
```

最后一条是 Windows 作者包的 Windows 与 Web 导出演练。Mac 和 Linux 另用对应的真实宿主入口。macOS Studio 分发核查见[签名验证器](../../scripts/verify_studio_macos_distribution.py)。[macOS 单项](../../.github/workflows/macos-finder-check.yml)当前检查引擎 DMG，不检查 Studio 签名或作者作品。

### 原生完整验证

示例假设 Windows Debug 已按实际依赖配置并开启 `CAESURA_REQUIRE_TEST_PREREQUISITES=ON`，`ENGINE_BUILD` 指向现有 CMake 构建目录。下列受控入口会记录构建和测试，勿同时运行第二份共享构建。手动完整构建等价入口为 `cmake --build "$env:ENGINE_BUILD" --config Debug`，直接运行 C++ 测试须从对应的 `tests/Debug` 目录进行。

```powershell
$profileName = 'windows-debug'
$profile = 'scripts/validation_profiles.json'
$run = Join-Path $env:QA_ROOT ([guid]::NewGuid().ToString('N'))
python -B scripts/run_validation.py --profile-name $profileName --configuration Debug --build-dir $env:ENGINE_BUILD --run-dir $run
if ($LASTEXITCODE) { throw '原始执行未通过，请保留当前目录' }
$receipt = Join-Path $run 'run.json'
$r = Get-Content -Raw -LiteralPath $receipt | ConvertFrom-Json
$bundle = Join-Path $env:QA_ROOT "evidence/$($r.source_sha)/$($r.run_id)/$profileName"
python -B scripts/collect_validation_evidence.py --profile $profile --profile-name $profileName --run $receipt --output $bundle
if ($LASTEXITCODE) { throw '证据收集失败' }
python -B scripts/verify_release_candidate.py --profile $profile --profile-name $profileName --expected-run $receipt --artifacts-dir $bundle
if ($LASTEXITCODE) { throw '验证凭据未通过' }
```

Linux 与 macOS 改用 [validation_profiles.json](../../scripts/validation_profiles.json) 中同配置的实际名称和工具环境。不能把部分过滤、可选服务跳过、Null 后端、jsdom 或其他提交的成功拼成一次正式通过。

## 6. Agent 接手和交付

每张卡独立实施，记录可在已有工单或按日期命名的执行记录中维护。每轮仅更新已得到的新事实。以下字段供交接使用，不向工程写入用户机器路径或凭据。

| 字段 | 需要填写的内容 |
|---|---|
| 身份 | 任务 ID、负责人、复核者、基线及实际提交 SHA、宿主与工具版本 |
| 行为 | 作者原来在哪一步失败、正例、负例、首个失败的原始输出和最小样本 |
| 边界 | 允许改的模块及文件、调用者、依赖、变更前后协议、回退方式 |
| 交付 | 实际文件、测试与文档变动。需要安装时提供包名、最终摘要、验收设备和操作路径 |
| 验收 | T 编号、命令、发现数、通过数、失败与跳过原因、日志相对位置、关键耗时及分母 |
| 限制 | 未覆盖分支、不可重放副作用、缺少的外部证据、对应 X 编号、接续条件和下一张卡 |

**工作状态**采用待排期、可开工、进行中、待复核、待外部验证、完成、延期。进入完成前至少复核一项正常路径和一项故障路径，代码修改按项目约束完成独立审查与适用门禁。若只完成内部部分，保留可交接成果和待外部验证状态。新发现的范围变动回到产品和工程负责人确认，执行者不得自行宣布某个平台正式可用。

**一张卡的完成示例**　S06-4 的预期交付包括中断发生前的原始哈希、两文件暂存与恢复日志、正常提交、替换第二份文件前退出、恢复时遇到外部编辑这三条轨迹，以及重开后独立读取的文件内容。仅能成功批量保存一次，仍不足以通过这张卡。
