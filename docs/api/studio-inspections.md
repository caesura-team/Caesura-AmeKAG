# Studio 只读检查 API 1

[作者操作指南](../guides/studio-inspections.md)包含可直接导入的 JSON 示例。协议类型定义见 [types.ts](../../editor/src/studio/inspections/types.ts)。

## 规则格式

规则采用 UTF-8 JSON 对象，须包含下表中的全部字段。检查器使用内置解释器，不接受脚本、可执行命令、正则表达式或额外字段。

| 字段 | 约束 |
|---|---|
| `schema` | 整数 1 |
| `id` | 3–64 个 ASCII 字符，以小写英文字母开头，后续允许小写字母、数字、点和连字符。保留前缀 `builtin.` |
| `name` | 1–72 个 UTF-16 单元的单行名称 |
| `api` | `min` 必须为 1，`max` 是不小于 1 的安全整数 |
| `capabilities` | 仅允许 `["document.text.read"]` |
| `extensions` | `[".ks"]`、`[".lua"]` 或两者组成的不重复列表 |
| `check` | 下表列出三种精确格式 |
| `severity` | `info`、`warning` 或 `error` |
| `message` | 1–300 个 UTF-16 单元的单行文字，不插值 |

| 检查内容 | 格式 | 命中位置 |
|---|---|---|
| 固定文字 | `{"kind":"literal","value":"待补"}` | 区分大小写的逐行、非重叠匹配。文字最长 256 个 UTF-16 单元，不能是空白字符串 |
| 行长 | `{"kind":"lineLength","limit":36}` | 超出指定 Unicode 码点数的行尾范围。上限值为 1–10000 的整数 |
| 行尾空白 | `{"kind":"trailingSpace"}` | 行尾连续的 ASCII 空格和制表符 |

## 主机接口

Studio 自己调用 `bridge.inspections(sessionId, command)`。此桥接方法只用于 Studio 的工程会话。导入的规则数据无法自行调用它。

| `action` | 额外字段 | 作用 |
|---|---|---|
| `status` | 无 | 返回当前工程开关和规则状态 |
| `add` | `json` | 导入一条规则，不覆盖同 ID 规则 |
| `enable` | `id`、`enabled` | 单独开启或停用 |
| `remove` | `id` | 移除用户规则，不能删除内置示例 |
| `setAll` | `enabled` | 暂停或恢复整个工程的检查 |
| `run` | `path`、`text` | 检查当前工作区文稿的展示文本 |
| `cancel` | 无 | 停止当前会话的在途检查 |

成功时 `StudioResult.value.protocol` 为 `Caesura.Studio.Inspections/1`。报告包含 `sessionId`、`enabled`、`rules`、`checked`、`truncated` 和 `diagnostics`。运行结果还含 `document.path` 与 `document.textSha256`，后者对移除开头 BOM 并统一换行符为 LF 后的 UTF-8 文本求摘要。接收端在工程、文稿或文本改变后必须废弃旧的定位。

每项诊断包含 `code`（规则 ID）、`path`、`message`、`severity` 和区间 `line, column, endLine, endColumn`。行列均从 1 开始，列以 UTF-16 单元计算，结束位置不包含在内。例如 `甲🚃待补` 中的 `待补` 从第 4 列开始，到第 6 列之前结束。

## 停用语义

每条适用规则独立运行。主进程只传入匹配条件、展示文本和结果上限，并校验返回区间。单条运行期限默认 1800 毫秒，整轮达到 8 秒后不再启动下一条。结果或时间预算不足时，`truncated` 为真。正常取消不会记为故障。

`TIMEOUT`、`CRASHED` 和 `INVALID_REPLY` 会暂停相应规则，允许手动恢复。`CAPABILITY`、`INCOMPATIBLE` 和 `UNSUPPORTED_RULE` 会阻止运行，需要移除后导入兼容版本。宿主通过会话和目录身份隔离本机配置，文稿正文不写入该配置。
