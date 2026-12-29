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
| `scene_outline` | 按行列出以星号开头的标签，每页最多 1,000 个 |
| `asset_list` | 枚举背景、人物、音乐、音效和语音的相对路径 |
| `project_check` | 调用 Studio 的已保存工程检查，`target` 可为 `web` 或 `native` |
| `route_explore` | 从入口演练可达分支，报告实际抵达的位置、未覆盖部分与停止原因 |

`caesura://project/info` 和 `caesura://project/guide` 提供工程概览和剧本用法。支持提示模板的客户端还可选择 `review_story`。

演练沿用 Studio 的隔离运行环境，只读取剧本，不执行作者的 `entry.lua`。每次最多检查 64 个状态和 12 层选择，时间预算为 5 秒。每条路线默认最多执行 500 条 KAG 指令。

### 长路线没有走到结局时

先用空参数 `{}` 调用 `route_explore`。如果某条路线返回 `status: "budget"` 且 `reason: "tokens"`，可以用 `{"maxTokens": 1000}` 从工程入口重新演练。这个值表示每条路线的 KAG 指令上限，接受 1 到 2,000 的整数，只对本次调用生效。

查看 `results` 中各路线的 `stepCount`、`choices` 和 `where`，核对实际记录的步数、选择和停止位置。`unvisitedCount` 是已解析但未访问的位置总数，不受内部示例清单 200 项的限制。未解析的文件会单独列在 `unparsed` 中。遇到时间限制、外部功能或动态脚本时，仍需在 Studio 预览确认。即使演练抵达结局，也需要在播放器里核对画面和声音。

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

## 旧工程与排错

- 旧工程先在 Studio 打开，或运行 `python scripts/caesura.py import-ks "旧工程"`，然后把服务器指向生成的 `旧工程-Ksn`。原工程保留。MCP 读取的是磁盘文件，不能看到 Studio 尚未保存的编辑。
- 客户端能直接启动引擎时，程序为 `CaesuraAmeKAG`（Windows 为 `CaesuraAmeKAG.exe`），参数分开填写 `--mcp` 和工程绝对路径。手动执行后等待输入是正常现象，关闭输入流即可退出。
- 工程检查和演练需要随包的 Lua 与 Python 作者工具。Studio 使用自带工具链。独立 SDK 需要可用的 Python 3，必要时在启动环境中将 `CAESURA_PYTHON` 和 `CAESURA_LUA` 指向绝对可执行文件。使用游戏玩家包无法替代 SDK。
- MCP 的标准输出仅含逐行 JSON-RPC。调试日志看标准错误。支持逐请求声明版本的 2026-07-28 协议，以及使用初始化握手的 2025-11-25、2025-06-18、2025-03-26、2024-11-05 版本。

协议和客户端设置可参阅 [MCP 版本协商](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning)、[Codex](https://developers.openai.com/codex/mcp/)、[Claude Code](https://code.claude.com/docs/en/mcp)、[Gemini CLI](https://geminicli.com/docs/tools/mcp-server/) 与 [OpenCode](https://opencode.ai/docs/mcp-servers/)。
