# 让 AI 开发工具连接 Caesura

引擎内置一个本机 MCP 服务器。一个进程打开一个工程，使用标准输入输出与 Agent 通信，不启动 HTTP 服务。你可以先让 Agent 看剧情、找台词、检查工程和演练分支，需要改稿时再单独启用写入。引擎不需要模型密钥。

## 连接已有工程

在 Studio 中先打开工程。用命令面板搜索 **MCP**，选择客户端并复制配置。在客户端已有的配置中合并 `caesura` 这一项，保留其他服务器设置。切换工程或移动文件夹后要重新生成配置并重连。

如果使用独立 SDK，在 SDK 根目录运行以下命令。示例以 PowerShell 为例。把工程位置改成自己工程的根目录，它应当包含 `story.Ksn` 或带入口的 `caesura.project.json`。

```powershell
$project = (Resolve-Path -LiteralPath '.\my_vn').Path
python scripts/caesura.py mcp --project "$project" --config codex
```

从源码树运行时可另传 `--engine build/Debug/CaesuraAmeKAG.exe`。生成器只打印配置，不修改客户端设置。Linux 和 macOS 使用当前系统的 Python 和原生可执行文件。路径有空格或中文时，保留输出中的引号和转义。

| 客户端 | `--config` 的值 | 合并位置 |
|---|---|---|
| Codex | `codex` | TOML 的 `[mcp_servers.caesura]` |
| VS Code | `vscode` | MCP 配置的 `servers.caesura` |
| Cursor、Claude Code、Gemini CLI | `cursor`、`claude`、`gemini` | JSON 的 `mcpServers.caesura` |
| Cline、Roo Code、Windsurf | `cline`、`roo`、`windsurf` | JSON 的 `mcpServers.caesura` |
| OpenCode v2 | `opencode` | JSON 的 `mcp.servers.caesura` |
| OpenCode v1 | `opencode-v1` | JSON 的 `mcp.caesura` |
| 其他支持本地 stdio 的工具 | `json` | 分别取出 `command` 和 `args` |

使用不同 Agent 时，可把同一工程的只读配置分别交给它们。客户端是否展示资源和预设提示取决于它支持的 MCP 能力。客户端要求确认工具权限时，请先核对可执行文件和工程路径。

## 第一次核对

发给 Agent 的第一条请求可以这样写。

> 先读取当前工程，列出开头章节和前两个选项。运行 Web 检查并演练分支，给出值得我手动确认的剧本路径、行号和理由。不要改文件。

服务器提供下列操作。

| 工具 | 结果与用途 |
|---|---|
| `project_info` | 工程名、入口、剧本相对路径和当前写入开关 |
| `scene_read` | 读取已保存的 UTF-8 原文和版本标识 `revision`，也可按行分段读取 |
| `scene_search` | 查找含有原文片段的行，可限单个文件，每页最多 100 行 |
| `scene_outline` | 按源码顺序列出 KAG 星号标签和行号，每页最多 1,000 个 |
| `scene_references` | 查找哪些命令指向某个章节或标签，动态目标单列，两类合计每页最多 100 条 |
| `asset_list` | 枚举背景、人物、音乐、音效和语音的相对路径 |
| `asset_references` | 按素材路径查找已保存剧本里的明确引用，另列待核实位置，两组合计每页最多 100 条 |
| `project_check` | 检查已保存的工程，`target` 可为 `web` 或 `native`，每页最多 200 条诊断 |
| `route_explore` | 从入口演练可达分支，报告实际抵达的位置、未覆盖部分与停止原因 |

`caesura://project/info` 和 `caesura://project/guide` 提供工程概览和剧本用法。支持提示模板的客户端还可选择 `review_story`。

演练沿用 Studio 的隔离运行环境，只读取剧本，不执行作者的 `entry.lua`。每次最多检查 64 个状态和 12 层选择，时间预算为 5 秒。每条路线默认最多执行 500 条 KAG 指令。

### 长路线没有走到结局时

先用空参数 `{}` 调用 `route_explore`。如果某条路线返回 `status: "budget"` 且 `reason: "tokens"`，可以用 `{"maxTokens": 1000}` 从工程入口重新演练。这个值表示每条路线的 KAG 指令上限，接受 1 到 2,000 的整数，只对本次调用生效。

查看 `results` 中各路线的 `stepCount`、`choices` 和 `where`，核对实际记录的步数、选择和停止位置。`unvisitedCount` 是已解析但未访问的位置总数，不受内部示例清单 200 项的限制。未解析的文件会单独列在 `unparsed` 中。遇到时间限制、外部功能或动态脚本时，仍需在 Studio 预览确认。即使演练抵达结局，也需要在播放器里核对画面和声音。

## 分页核对工程诊断

把下面的参数交给 `project_check`，每次查看 50 条 Web 诊断。检查当前桌面平台时将 `target` 改为 `native`。省略参数时默认检查 Web，每页最多 200 条。

```json
{"target":"web","limit":50}
```

- `diagnostics` 是当前页。各页的 `passed`、`errors` 和 `totalDiagnostics` 都描述完整检查结果，汇总时只取一次。
- `truncated` 为 `true` 时，把 `nextArguments` 的内容原样传给下一次 `project_check`。最后一页没有 `nextArguments`。例如，217 条诊断按默认页长分成 200 条和 17 条。
- 每次翻页都会重新检查。修改剧本、工程清单，或新增素材使诊断变化后，旧游标会返回 `REVISION_CONFLICT`。丢弃先前各页，从不带 `cursor` 的请求重新检查。切换目标平台、工程或页长时也要从头开始。

## 查看剧本提纲

调用 `scene_outline`，例如传入 `{"path":"story.Ksn","limit":20}`。提纲使用引擎内置的 KAG 分词器，识别命令后面的标签及同一行里的多个标签。对白、注释、内嵌脚本和宏定义体中的星号不会被当作章节入口。`[label name=…]` 形式的命令和运行时宏展开产生的标签不在这份星号提纲中。

- 星号标签的名称以英文字母或下划线开头，后面可以使用英文字母、数字和下划线。例如用 `*chapter_1` 标记第一章，中文章名放在对白或注释中。`*第一章` 不能作为跳转标签。
- 行号从 1 开始。即使指定 `startLine`，引擎也会从头识别语法上下文。翻页时原样使用 `nextArguments`，其中可能包含 `startInLine`，用于定位同一行中的下一个标签。文件变更后应重新获取提纲。
- `OUTLINE_INCOMPLETE` 表示无法完整提取标签，请用 `scene_read` 核对语法、对白引号和脚本或宏的结束标记。`OUTLINE_LIMIT` 表示分析超过资源限制，仍可分段读取或按原文搜索。提纲提取不依赖外部解释器，不执行工程里的 Lua。

## 两种引用查询的可见范围

`scene_references` 和 `asset_references` 只分析当前工程内已保存的可见剧本。普通清单仍可能列出带系统隐藏属性的文件。两种查询都额外排除 Windows 隐藏属性和 macOS `UF_HIDDEN` 标记的文件、目录及其内容，包括剧本、素材目标和作者 Lua 计数。检查从所选工程根目录的下一层开始。

目标不可见时返回 `INVALID_PATH`。显式入口剧本被系统隐藏时，仍可查询其他可见目标。工程清单 `caesura.project.json` 本身被系统隐藏时，两种查询都会拒绝请求。查询中途改变可见性或续页时来源清单已变化，应丢弃旧页重新开始。

## 改章节或标签前查找引用

先从 `project_info.documents` 复制完整路径。要查哪些地方明确指定了码头这一章，用 `scene_references` 传入 `{"path":"assets/script/dock.Ksn"}`。要只查其中的 `*arrival`，再加上 `label`。两种写法 `arrival` 和 `*arrival` 等效。

```json
{"path":"assets/script/dock.Ksn","label":"arrival","limit":20}
```

例如，其他章节中的 `[call target="dock.Ksn::*arrival"]` 会出现在两次查询中。码头章节内的 `[jump target=*arrival]` 只出现在标签查询中。其他文件的同名本地标签不匹配。查询依据已保存的剧本，不执行作者 Lua 或展开宏。

- `references` 列出明确指向目标的命令，含来源路径 `path`、从 1 开始的命令行号 `line`、命令名 `command` 和目标值 `target`。用 `scene_read` 打开来源位置核对。
- `targetState` 描述所查目标，每条引用另有 `state`。`resolved` 表示能定位，`missing` 表示未找到标签，`ambiguous` 表示有同名定义。`unreadable` 表示无法可靠判断，例如剧本编码错误、语法残缺或宏内定义了标签。
- `dynamic` 列出全工程需要人工检查的动态目标，例如 `[jump target="&f.route"]`。它们可能指向其他章节，不计入 `totalReferences`。`totalDynamic` 是动态目标总数。`unanalysedFiles` 是未能完整分析的文件数。动态目标或分析缺口存在时，不能凭零条明确引用判断删除安全。
- 先返回明确引用，再返回动态目标。`limit` 可取 1 到 100，默认 100。只要 `truncated` 为 `true`，即使 `references` 已空，也要把 `nextArguments` 原样传回。遇到 `REVISION_CONFLICT`，丢弃旧页并从头重查。遇到 `REFERENCE_LIMIT`，可先缩小页长。单份剧本最多 2 MiB，一次最多分析 1,024 份、合计 12 MiB。

## 核对素材用在哪里

先调用 `asset_list`，从 `assets` 数组复制一项的 `path`。例如，要在换掉码头背景前查明哪些地方用到了它，把下面的参数交给 `asset_references`。

```json
{"path":"assets/bg/dock.png","limit":20}
```

- `references` 给出来源剧本 `path`、行号 `line`、列号 `column` 和命令 `command`。行列都从 1 开始，列按编辑器使用的 UTF-16 单元计算。带引号的普通参数从引号开始定位。一个预加载列表中同一素材出现两次，就列两条。普通对白或注释里的文件名不算引用。
- `unproven` 是需要另行判断的位置。查看 `reason` 及可用的行号和命令名。动态路径、宏和内嵌代码可能指向任何素材。大小写或 Unicode 拼写相近的路径只提示核实。同一命令因同一原因只提醒一次。
- `totalReferences` 和 `totalUnproven` 是各自的总数。`unanalysedFiles` 是因编码或语法错误无法解析的剧本数。`authorLuaFiles` 是可见作者 Lua 文件数。工具只统计这类文件的数量，不读取它们。不要仅凭明确引用为零就删除素材。
- 先返回明确引用，再返回待核实项。`limit` 可取 1 到 100，默认 100。`truncated` 为 `true` 时原样传回 `nextArguments`。出现 `REVISION_CONFLICT` 时丢弃旧页并从头查询。出现 `INVALID_PATH` 时重新核对清单中的精确拼写和文件是否为链接。

查询只检查清单中的背景、人物、音乐、音效和语音，不读取媒体正文。来源限于 `project_info.documents` 中已保存的可见剧本，点开头的文件和目录、`node_modules` 内的剧本不参与，结果可能与 Studio 本地素材审查不同。即使启用 `--write`，此工具也不支持重命名或替换素材。

## 长剧本与重复台词

假设想改掉 `story.Ksn` 里第二次出现的「明天见」。先调用 `scene_search`，传入下面的参数。

```json
{"path":"story.Ksn","query":"明天见","limit":10}
```

结果中每个匹配行都有 `path`、`line`、`revision` 和一段上下文。行号从 1 开始，同一行出现多次只列一次。搜索整个工程时省略 `path`。要从特定文件继续往后搜索，用 `startPath`，它与 `path` 不能同时使用。

假如目标在第 82 行，可以把匹配结果的 `revision` 填入 `expectedRevision`，调用 `scene_read` 核对前后各两行。

```json
{"path":"story.Ksn","startLine":80,"limit":5,"expectedRevision":"填入匹配行的版本标识"}
```

- **读取范围。** 不传 `startLine` 和 `limit` 时仍返回整份原文。只传起始行时默认读取 100 行，每次最多 500 行。分段读取会标明实际的起止行、`totalLines` 和 `partial`。保留 BOM 和原有行尾，文件末尾的换行符不会多算一行。空文件按一行处理。
- **继续翻页。** 读取、搜索和提纲都可把结果中的 `nextArguments` 原样传给同一个工具，直到该字段消失。搜索每次最多检查 32 MiB 的剧本。即使这页没有匹配，也要查看是否有下一页。若满页后遇到无效 UTF-8 或超过 2 MiB 的文件，`blocked` 会给出路径和原因。此时引擎还未读到该文件的版本，`nextArguments` 不含 `expectedRevision`。先修复文件，再用这组参数从该文件开头继续。
- **版本变化。** 翻页时会校验继续读取的那份文件的版本。跨文件搜索按当前磁盘内容进行。如果工程中途增删文件或其他章节已修改，需要从头重查。遇到 `REVISION_CONFLICT`，重新定位目标行。

## 允许改稿

先在 Studio 保存或处理未保存的草稿。将 `--write` 加到配置生成命令并替换对应服务器配置，重新连接后检查 `project_info.writable`。建议先提交一个可恢复的 Git 版本。

- `scene_create` 只新建以 `.Ksn` 结尾的文件。已有文件不能被覆盖。
- `scene_replace` 默认要求 `oldText` 在文件中恰好出现一次。要只改第 82 行，传入 `line` 后只在该行内检查唯一性。行内替换不能包含换行符，也不能把独立的 CR 和 LF 合并成一个行尾。找不到或匹配多次时文件保持原样。
- `scene_save` 替换整份剧本。只能在核对完整文件后使用，保留文件头和换行。不能把 `partial: true` 的片段当作完整文件保存。

核对第 82 行后，可用 `scene_replace` 只改这一处。

```json
{"path":"story.Ksn","line":82,"oldText":"明天见","newText":"明早码头见","expectedRevision":"填入刚读取的版本标识"}
```

替换和整份保存都要求将上次读取的 `revision` 作为 `expectedRevision` 传回。其他 Agent 或编辑器先保存时，调用可能返回 `REVISION_CONFLICT`。应重新读取、比对并确认需要合并的改动，不能直接拿新版本号覆盖。工程目录被替换后需要重新连接。文件路径使用正斜线，不接受绝对文件路径、越界路径或链接。

## 两章练习「雨夜寄存处」

下面两份剧本里都有红伞。先检查谁会跳到第二章，再只改第二把伞的取件人。把文件保存为 UTF-8，行号按下面的内容计算，不要额外插入空行。

第一个文件在 `雨夜寄存处/story.ks`。

```text
*start
[ch text="末班车开走后，寄存处只剩下两把红伞。"][p]
[jump target="umbrella.ks::*claim"]
```

第二个文件在 `雨夜寄存处/assets/script/umbrella.ks`。

```text
*claim
[ch text="第一把伞的取件人是林夏。"][p]
[ch text="第二把伞的取件人是林夏。"][p]
[end]
```

在 SDK 根目录运行以下命令，把工程路径替换成自己的路径。先预检，再执行正式导入。

```powershell
$old = (Resolve-Path -LiteralPath '.\雨夜寄存处').Path
python scripts/caesura.py import-ks $old --dry-run
```

首次预检应得到 `action` 为 `create`，`scenes` 列出两章，`rewrites` 仅列出 `story.Ksn`。第二章只改扩展名，第一章还要更新跳转。预检不创建副本，也不验证写权限。遇到 `blocked` 时先排除冲突。如果是 `reuse`，请先查看已有副本，避免重复修改。

```powershell
python scripts/caesura.py import-ks $old
if ($LASTEXITCODE -ne 0) { throw '请检查导入提示' }
$copy = (Resolve-Path -LiteralPath "$($old)-Ksn").Path
python scripts/caesura.py mcp --project $copy --config codex
```

将输出中的 `caesura` 服务合并到客户端配置并重连。让助手调用 `scene_references`。

```json
{"path":"assets/script/umbrella.Ksn","label":"claim"}
```

应找到一处已解析的引用，来自 `story.Ksn` 第 3 行。剧本里的 `jump` 从 `assets/script/` 查找章节，MCP 参数则使用相对工程根目录的完整路径。

按上文开启写入，重新生成配置并重连。用 `scene_read` 读取 `assets/script/umbrella.Ksn`，确认第 2、3 行都提到林夏。把刚读到的版本标识填入下面的参数，调用 `scene_replace`。

```json
{"path":"assets/script/umbrella.Ksn","line":3,"oldText":"林夏","newText":"十年后的我","expectedRevision":"填入刚读到的 revision"}
```

再次读取。第 2 行仍是「林夏」，第 3 行变成「十年后的我」。用 `route_explore` 演练，应在第二章第 4 行抵达结局。两份旧 `.ks` 原稿保持不变，再次预检会报告 `reuse`。

## 旧工程与排错

- 如果要在同一台机器上稍后执行已审核的转换，可在预检时加 `--with-plan-id`，把确认过的 `planId` 交给 `--expect-plan`。详见[只执行核对过的计划](kag3-import.md#只执行核对过的计划)。复用副本时仍会保留作者的修改。
- 遇到宏体里的 `%dest%` 等参数时，请一起核对宏定义、调用位置和实际传参。[流程图中的宏参数](creator-toolchain-and-i18n.md#宏参数决定的目标)需要在展开后确认目的地。清理章节前请在播放器里验证相关路线。

- 旧工程可先运行 `python scripts/caesura.py import-ks "旧工程" --dry-run` 查看计划。确认后在 Studio 打开，或运行 `python scripts/caesura.py import-ks "旧工程"`，然后把服务器指向生成的 `旧工程-Ksn`。原工程保留。MCP 读取的是磁盘文件，不能看到 Studio 尚未保存的编辑。
- 客户端能直接启动引擎时，程序为 `CaesuraAmeKAG`（Windows 为 `CaesuraAmeKAG.exe`），参数分开填写 `--mcp` 和工程绝对路径。手动执行后等待输入是正常现象，关闭输入流即可退出。
- 引用查询、工程检查和演练需要随包的 Lua 与 Python 作者工具。Studio 使用自带工具链。独立 SDK 需要可用的 Python 3，必要时在启动环境中将 `CAESURA_PYTHON` 和 `CAESURA_LUA` 指向绝对可执行文件。使用游戏玩家包无法替代 SDK。
- MCP 的标准输出仅含逐行 JSON-RPC。调试日志看标准错误。支持逐请求声明版本的 2026-07-28 协议，以及使用初始化握手的 2025-11-25、2025-06-18、2025-03-26、2024-11-05 版本。

协议和客户端设置可参阅 [MCP 版本协商](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning)、[Codex](https://developers.openai.com/codex/mcp/)、[Claude Code](https://code.claude.com/docs/en/mcp)、[Gemini CLI](https://geminicli.com/docs/tools/mcp-server/) 与 [OpenCode](https://opencode.ai/docs/mcp-servers/)。
