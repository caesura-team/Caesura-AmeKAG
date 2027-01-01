# KAG3 脚本导入器（kag3_import）

KAG Neo 剧本使用 **`.Ksn`** 后缀，首字母 `K` 大写。选择工具时，先区分原作使用的脚本语言。

| 来源 | 操作 | 结果 |
|---|---|---|
| 已有的 Caesura `.ks` 工程 | 在 Studio 中打开，或运行 `python scripts/caesura.py import-ks MyGame` | 打开或创建同级的 `MyGame-Ksn` 副本，保留原工程 |
| 单份 Caesura 剧本 | `python scripts/caesura.py import-ks scene.ks` | 生成包含 `scene.Ksn` 的 `scene-Ksn` 工程 |
| 吉里吉里 KAG3 剧本 | 使用下方的 `kag3_import.lua` | 按 KAG3 语法转换所选文件，并报告需要人工处理的命令 |

完整工程包含素材和其他章节时，请选择工程目录。单文件导入只复制所选剧本。重复打开来源未变的旧工程会复用已验证的副本，保留你在副本上的编辑。如果原件后来有变更、目标目录无法核对，或两个脚本改名后同名，导入会停止。可用 `--out` 指定另一个空闲名称。

## 先预检已有的 Caesura 工程

在引擎根目录执行以下命令。单个剧本可以把 `MyGame` 换成文件路径。

```powershell
python scripts/caesura.py import-ks MyGame --dry-run
```

预检与正式导入共用路径映射、正文改写和副本核对流程。它向标准输出写一份 UTF-8 JSON，不创建工程、临时目录或回执，也不修改已有副本。检查通过时退出码为 0。

| `action` | 预检结果 | 如何处理 |
| --- | --- | --- |
| `create` | 会在 `destination` 新建副本，`entry` 给出入口 | 核对文件清单后去掉 `--dry-run` 执行 |
| `reuse` | 识别到同一来源的已有副本，保留其中的编辑。两份待处理清单均为空 | 可直接打开该副本 |
| `blocked` | 检查未通过，`ok` 为 `false`，退出码为 1 | 查看 `code` 和 `message`。转换后重名时，`conflicts` 列出首先发现的冲突路径 |

`scenes` 列出每份剧本在来源和副本中的相对路径，如 `{"source":"story.ks","target":"story.Ksn"}`。`rewrites` 只列出正文实际变化的剧本和 Lua 文件在副本中的路径。仅改后缀、原样复制的素材以及自动生成的工程清单与回执都不计入正文改写。动态拼接的路径、无法确认的跨章引用和不完整语句仍需人工检查。

`--out` 的相对路径以当前工作目录为准，报告中的 `destination` 给出绝对路径。请选择一个已存在的父目录。完整工程的副本须放在原工程之外，不能占用原工程本身或它的上级目录。`--fresh` 要求目标尚不存在。

```powershell
python scripts/caesura.py import-ks MyGame --out MyGame-review --fresh --dry-run
```

核对报告后，去掉 `--dry-run` 即可正式导入。成功时命令行只打印副本路径，本例为 `MyGame-review`。使用 `--fresh` 时，目标已存在会返回 `PROJECT_EXISTS`。不带 `--fresh` 再次导入时，如果原件自上次导入后有变动，会返回 `PROJECT_CHANGED`。请保留已有编辑，另选目录导入后再比较。

`writeAccessChecked` 固定为 `false`。预检只读取文件，无法保证目标有写权限、剩余空间足够或文件在正式导入前保持不变。正式导入时会重新检查。

### 只执行核对过的计划

如果审核和导入分两次进行，预检时加上 `--with-plan-id`。下面的 PowerShell 命令把报告保存在当前会话，便于查看入口、目标、剧本映射和正文改写。

```powershell
$plan = python scripts/caesura.py import-ks MyGame --out MyGame-review --fresh --dry-run --with-plan-id | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or -not $plan.ok -or -not $plan.planId) { throw "预检失败，请检查报告。" }
$plan | ConvertTo-Json -Depth 5
```

确认报告后，在同一个 PowerShell 窗口单独执行下面的命令。保持来源、目标和 `--fresh` 选择一致。

```powershell
python scripts/caesura.py import-ks MyGame --out MyGame-review --fresh --expect-plan $plan.planId
```

只有成功的带标识预检才返回 `planId`，由 64 个小写十六进制字符组成。标识用于核对版本，不授予读写权限。导入器不保存标识，普通 `--dry-run` 和不带标识的正式导入仍按原方式工作。

- **新建副本** 会核对来源路径和身份、导入范围内的文件名与内容、入口、转换结果、目标路径及父目录身份。即使文件大小和修改时间没变，正文或素材发生变化也会使计划失效。单文件导入只检查选中的剧本。
- **复用副本** 时，两条命令都去掉 `--fresh`。工具核对来源、同一副本目录的身份及导入回执，不扫描副本正文。预检后在副本中继续编辑的内容会保留，标识不保证这些编辑未变。新建计划不能用于复用，复用计划也不能用于重建。
- **暂存前**，正式导入会重新核对计划。标识格式或选项组合有误时返回 `KSN_PLAN_INVALID`，计划不符时返回 `KSN_PLAN_CHANGED`。来源与已有副本不符、目标已占用或文件名冲突时，仍可能返回 `PROJECT_CHANGED`、`PROJECT_EXISTS` 或 `KSN_CONFLICT`。这一阶段检查失败不会创建临时目录。
- **开始暂存后**，工具会核对已写入临时目录的文件，并在发布前复查原工程和目录身份。发现内容或目录有变时，可能返回 `KSN_PLAN_CHANGED` 或 `PROJECT_CHANGED`。如果目标被其他进程抢先创建，则可能返回 `PROJECT_EXISTS`。此时工具会停止发布并尝试清理本次暂存目录，不覆盖原工程或已有目标。

以上检查失败时退出码为 1。请先核对变更、解决冲突，再重新预检。

## 为什么需要导入器

Caesura 的 tokenizer 是 KAG3 语法的超集，运行时也有兼容别名层（`[bgm]`/
`[se]`/`[delay]`/`[select]` 等），但存量 KAG3 脚本直接运行仍有三个坑：

1. **`&var` 文本嵌入**：KAG3 文本中的 `&f.hp` 直接嵌入变量值；引擎的
   schema 插值只认 `$f.hp` / `%f.hp%` / `${expr}`，`&f.hp` 会原样显示。
2. **TJS 表达式**：`[if exp="f.hp > 10 && f.flag != 0"]` 的 `&&`/`||`/`!`/
   `!=`/三目运算需要运行时翻译层；导入器静态翻译为 Lua 语义
   （`and`/`or`/`not`/`~=`），输出脚本不依赖运行时翻译。
3. **不支持的 KAG3 命令**：`[chara_show]`/`[motion]`/`[btndef]` 等引擎
   没有等价物，scheduler 会把未知命令**静默渲染成对话文本**——导入器
   逐条报告（带行号 + 建议），绝不静默。

## 使用 KAG3 导入器

以下命令在工程源码根目录执行。`lua` 指随引擎构建的命令行解释器，例如 Windows 上的 `build/lua/Release/lua.exe`。写入新剧本需要它提供的独占创建能力。请提前建好输出目录，输入文件使用 UTF-8。

```bash
# 只检查，输出逐文件报告
lua scripts/kag3_import.lua scenario/start.ks scenario/chapter1.ks

# 转换并写出 out/start.Ksn 和 out/chapter1.Ksn
lua scripts/kag3_import.lua --strict -o out scenario/start.ks scenario/chapter1.ks

# 用实际生成的文件检查参数和静态跳转
lua scripts/ks_check.lua out/start.Ksn out/chapter1.Ksn
```

`-o` 按输入文件的文件名输出，目录层级需要按工程结构另行安排。原文件保持不变。整批写入前会检查输入、同名目标和严格模式下的阻断项。写入时只创建新文件，即使另一进程抢先生成同名文件也会拒绝覆盖。遇到磁盘写入错误时，先检查已生成的章节，再选空目录重新导入。

也可以从 CARC 读取一份旧剧本。保证 `bin/Debug`、`bin/Release` 或 `bin` 中有本机的 `carc_pack` 可执行文件，再运行 `lua scripts/kag3_import.lua --carc game.carc --path assets/script/main.ks -o out`。输出文件是 `out/main.Ksn`，归档保持原样。

| 退出码 | 含义 |
|---|---|
| 0 | 检查或写入完成。请继续查看报告中的建议 |
| 1 | 读取、解析或写入失败，包括同名冲突 |
| 2 | `--strict` 检测到不支持的命令或 `[iscript]` 块，本批不写入 |

## 输出示例

下例的 `storage` 与 `target` 指向同一段跨章调用，因此会改写两个场景参数。对白中的 `chapter1.ks` 保持不变。

```kag
*start
[ch text="chapter1.ks"]
[call storage="chapter1.ks" target=*door]
[add var="f.total" value="2"]
[end]
```

```text
=== scenario/start.ks ===
tokens: 5 (0 text, 1 labels, 0 iscript)
converted scene references: 2
```

## 转换规则

| 输入（KAG3） | 输出（Neo-Genesis） | 说明 |
|---|---|---|
| `&f.x` / `&tf.x` / `&sf.x` / `&mp.x` / `&lf.x`（文本与 text 类参数） | `%f.x%` 等 | 逻辑 `&&` 不受影响 |
| `exp=`/`expr=`/`cond=` 参数中的 TJS 表达式 | Lua 语义 | `&&`→`and`、`\|\|`→`or`、`!`→`not`、`!=`→`~=`、三目展开；字符串字面量安全 |
| `[goto chapter.ks]` | `[jump chapter.Ksn]` | 原文件名的大小写保留 |
| `[call storage="chapter.ks" target="*door"]` | `[call storage="chapter.Ksn" target="chapter.Ksn::*door"]` | 将场景与标签合并成明确的跨章目标 |
| `[sel text="继续" target="ending.ks"]` | `[sel text="继续" target="assets/script/ending.Ksn"]` | 选项使用相对工程根目录的路径 |
| `[preload type=scene path="a.ks, b.ks"]` | `[preload type=scene path="a.Ksn, b.Ksn"]` | 仅场景预加载修改脚本后缀 |
| `[waitse]` | `[waitsound]` | 语义等价的重命名 |
| `[goto]` | `[jump]` | 严格别名（同语义跳转） |
| `&N` / `&name`（`[macro]` 体内/宏体参数引用） | `%N%` / `%name%` | 宏展开时从调用参数填充；命名空间变量（`&f.x`/  `&kag.status`）被屏蔽、不受影响 |
| 参数名别名：`[add/sub/mul/div/mod/dec var=...]` → `name=`；`[csp]/[csl] left/top=` → `x/y=` | 参数名改写 | KAG3 参数名 → 引擎契约参数名（数学命令引擎读 `name`，角色定位引擎读 `x/y`） |
| 引擎已支持的命令（schema 契约 + 流程命令 + kag 处理器） | 原样保留 | 已知命令集 = `schema.dumpContracts()`+ `FLOW_COMMANDS` 跳转/分支/宏命令 + `kag` 处理表；运行时兼容层已覆盖 |
| 名称与引擎命令相同但语义不同的 KAG3 命令（如 `[palette]`） | 通过（不阻断）+ **非阻断冲突提示** | 见下节「命名冲突提示」 |
| `[chara]`/`[chara_show]`/`[motion]`/`[btndef]` 等 | **保留原样 + 报告** | 见下节建议 |
| `[iscript]` TJS 块 | **保留原样 + 报告** | TJS 代码无法自动转换，需人工改写为 Lua |

导入器按分词器给出的字节范围重建剧本。注释、空白、内嵌脚本和对白中作为普通文字出现的 `.ks` 保持原样。动态计算的场景名、图片、音频等素材路径需要在迁移后单独核对。跨章调用与选择的寻址规则见[语言教程](./kag-language-tour.md)。

> **宏体内参数引用**：`&N` / `&name` 只在 `[macro]...` 到 `[endmacro]`
> 之间的 text token 里转换（KAG3 宏体约定）；正文中的命名空间系统变量
> （`&f.x` 等）由 `convertAmpVars` 单独处理，二者互不误伤。

### 命名冲突提示（CONFLICT_NOTES）

有些 KAG3 命令**名称与引擎命令相同但语义不同**（如 KAG3 的 `[palette]`
按索引选消息窗配色，引擎的 `[palette effect=...]` 是 LUT 色彩分级）。
这类命令按已知命令**通过（非阻断）**，但会打印一条
`conflicts (advisory, pass-through KNOWN):` 提示（带行号）告诉作者语义
已变，避免静默语义错位。导入绝不对此类命令硬失败；退出码仍只由
`--strict` 下的**不支持命令**与 **iscript 块**决定。

## 不支持命令的处理建议

导入器内置常见 KAG3 命令的建议映射（`scripts/kag3_import.lua` 的
`SUGGESTIONS` 表）：

- 立绘：`[chara_show]`/`[chara_hide]`/`[chara_modify]` → `[fg storage=]` +
  `[sprite_fade]`/`[sprite_swap]` 精灵家族
- 动作：`[motion]`/`[waitmotion]` → `[sprite_move]`/`[sprite_scale]` +
  `[wait]`
- 按钮：`[btndef]`/`[btn]` → `[button text= target=*label] ... [endbutton]`
- 存档：`[savegame]`/`[loadgame]` → `[save slot=N]`/`[load slot=N]`
- 特效：`[monocro]` → `[palette]`（自定义 LUT）或 `[flash]` 色调（脚本当前无单色命令，建议如上）
- TJS 桥：`[user]`/`[syscall]` → `[iscript]` Lua 改写
- 其余：`--strict` 下导入器以退出码 2 阻止合并，直到人工处理完毕

## 导入后的核对

1. 查看报告，处理不支持的命令与 TJS 块。严格模式通过后再执行转换。
2. 将章节放在 `assets/script/`，检查 `jump`、`call`、`link` 和选项指向的文件、标签及大小写。运行 `ks_check.lua` 并实际播放跨章路线。
3. 若迁移的是旧 Caesura 游戏，请用旧槽位的副本验证当前页、调用返回点和回看内容。原版 KAG3 存档格式不同，导入器只处理剧本。详见[作品迁移指南](./kag3-migration.md)。

## 回归覆盖

`tests/scripts/test_studio_ksn.py` 通过真实命令行核对旧 Caesura 工程的预检清单与导入结果，并检查拒绝嵌套目标、保留编辑和冲突时不写入。

`tests/scripts/test_kag3_import.lua` 检查转换与原文保留。独立套件的 `test_kag3_import_e2e.lua` 运行转换后的命令，验证带标签的跨章调用和返回。`test_carc_extract_cli.py` 使用实际命令行工具覆盖归档读取、批量冲突、严格模式和独占创建。
