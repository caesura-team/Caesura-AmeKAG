# KAG3 作品迁移指南（kag3-migration）

本指南针对有权转换的吉里吉里 KAG3 工程。若原作已经在 Caesura 中运行，只是剧本还采用 `.ks` 后缀，请在 Studio 打开旧工程，或执行 `python scripts/caesura.py import-ks MyGame`。工具在同级目录生成 `MyGame-Ksn`，原件保留。旧档处理见第 5 节。

## 0. 准备工程

- 用[归档工具](./xp3-compat.md)和[图像转换工具](./tlg-compat.md)处理可读取的素材，保留原件及相对路径。
- 将新剧本写入 `assets/script/`，统一使用 `.Ksn`。入口脚本可以放在根目录，如 `story.Ksn`。请核对 `caesura.project.json` 的 `entry`。
- 背景、角色、声音和视频使用相对游戏根目录的路径。若源目录已按 `image/`、`sound/` 分组，可以保留层级并放在 `assets/migrated/` 下。

## 1. 迁移路径总览

```
KAG3 作品（game.xp3 及拼接进 exe 的归档，含 .ks + .tlg/.jpg + .ogg/.wav/.mp3 + 配置）
  │  ① 解包 XP3，保留路径
  ▼
解包目录树（保留归档内相对路径：scenario/ image/ sound/ video/ …）
  │  ② 将 TLG 转为 PNG
  ▼
引擎可解码图片（.png，RGBA；tlg 的 alpha 合成到透明通道）
  │  ③ 音频格式映射（ogg/wav/mp3/flac 直用；其余转码）
  ▼
assets/migrated/…（按引擎目录规范重排，或原样搬入后重写路径）
  │  ④ .ks 转 .Ksn  [kag3_import --strict -o assets/script]
  ▼
assets/script/*.Ksn（KAG Neo 格式）
  │  ⑤ 核对并修正素材路径（见第 4 节）
  ▼
assets/script/*.Ksn（素材路径指向 assets/migrated/…）
  │  ⑥ 验证（ks_check 静态门禁 + 引擎播放/headless 冒烟）
  ▼
可运行的 Caesura 项目（可再经 carc_pack 打包为 CARC）
```

## 2. 分步说明：输入 / 输出 / 工具 / 已知限制

### 步骤 ①　解包 XP3

| | |
|---|---|
| **输入** | `game.xp3`（可能为多归档：`arc1.xp3`/`voice.xp3`…，或拼接进游戏 exe 的归档） |
| **输出** | 解包目录树，**保留归档内相对路径**（KAG3 的 `storage=` 按这些相对路径引用资产） |
| **工具** | [XP3 工具与适用范围](./xp3-compat.md) |
| **限制** | ① 加密插件作品无密钥不可解——如实报告，不假装成功；② xp3 索引按**路径哈希**存储（kag3_import 的 `--carc` 模式已处理同类问题：调用者须知道场景相对路径）；③ 文件名编码常为 Shift-JIS，解包时建议转 UTF-8（Windows 本地化差异）；④ 拼接进 exe 的归档先剥离 exe 再解；⑤ 解包树内 `.tjs` 脚本与 `.ks` 并存，`[iscript]` 块的 TJS 依赖链需在 ④ 报告后人工评估 |

### 步骤 ②　将 TLG 转为 PNG

| | |
|---|---|
| **输入** | `.tlg`（TLG5.0/5.1/6.0 等变体；自带 alpha 通道） |
| **输出** | `.png`（RGBA，透明通道 = tlg alpha；尺寸/命名保持，扩展名 `.tlg`→`.png`） |
| **工具** | [TLG 转换工具](./tlg-compat.md)，格式支持详见[素材管线](./asset-pipeline.md) |
| **限制** | ① tlg 变体压缩算法不同，解码器需逐变体覆盖并报告未知变体；② alpha 合成（tlg 的 4 层 alpha）须正确折叠进 RGBA，转错会导致透明边缘发黑/发白；③ jpg 背景无需转（引擎原生支持）；④ 质量无损目标，禁用有损二次压缩 |

### 步骤 ③　检查音频格式

| | |
|---|---|
| **输入** | KAG3 音频 `.ogg` / `.wav` / `.mp3`（常见）及罕见格式 |
| **输出** | 同格式直用，或转码 `.wav`（无损）/`.ogg`（有损） |
| **工具** | 无（引擎 SoLoud 原生支持 WAV/FLAC/MP3/OGG，见 asset-pipeline.md） |
| **限制** | ① **ogg/wav/mp3/flac 零转换直用**——这是 KAG3 与引擎的天然重合点；② `.mid`（KAG3 可播 MIDI）引擎不支持，转 wav/ogg；③ 其他专有格式需先转码；④ 引擎 3 总线（BGM 1 / Voice 1 / SE 多），迁移时按用途归位（`audio/bgm|voice|se`） |

### 步骤 ④　把 KAG3 的 `.ks` 转为 `.Ksn`

将源剧本转为 UTF-8，建立输出目录，再用随引擎构建的 `lua` 执行转换。先运行不带 `-o` 的检查命令可以查看报告。具体规则见[导入器指南](./kag3-import.md)。

```bash
lua scripts/kag3_import.lua --strict -o assets/script scenario/start.ks scenario/chapter1.ks
```

成功后会生成 `assets/script/start.Ksn` 和 `assets/script/chapter1.Ksn`。同批文件名重复、目标已存在、输入解析出错时，先解决报告中的问题，再导入到空目录。严格模式下若有不支持的标签或 `[iscript]` 块，导入器会返回 2，整批不写入。需要手工移植时可去掉 `--strict`，检查输出副本中的提示及脚本块。

- `[jump]`、`[call]`、`[link]` 从 `assets/script/` 解析章节。例如 `[call storage="chapter1.ks" target="*door"]` 会把目标改为 `chapter1.Ksn::*door`。
- `[sel]` 和 `[button]` 的跨章选项使用完整项目相对路径，如 `assets/script/chapter1.Ksn::*door`。文件名和标签名需要精确匹配。
- 同一批次按文件名写出。若引用了子目录，请按原目录结构分批选择输出位置，并核对脚本中的相对引用。对动态拼接的路径需要实际走一遍对应分支。

### 步骤 ⑤　核对素材

剧本引用和素材引用分开处理。导入器会改写跳转目标及 `[preload type=scene]` 的字面路径。图片、音频、视频等素材的路径仍保留原值。若素材换了目录或扩展名，请在新工程中更新相应命令。

### 步骤 ⑥　验证

| | |
|---|---|
| **ks_check 静态门禁** | `lua scripts/ks_check.lua assets/script/start.Ksn assets/script/chapter1.Ksn` → 检查参数类型、必填项和枚举，并逐条复核跨章警告 |
| **file 型参数存在性** | `[bg]/[fg]/[playbgm]` 等 `storage` 声明为 schema `file` 类型，**运行时**校验路径存在（`kag/schema.lua` `file` 分支：拒绝空/穿越/绝对路径 + `ctx.resolve_file` 存在性检查）；ks_check 本身不提供 resolve_file，所以资产缺失在**运行/编辑器**时暴露 |
| **引擎播放冒烟** | 参照 `scripts/verify_sample_game.sh` + `tests/scripts/sample_game_headless.lua` 模式（mock callable 绑定：`is_voice_playing`/`is_bgm_playing` 必须 false 防 [playvoice]/[playbgm] 死等）逐场景跑到 DONE |
| **三总线音频** | `playbgm`/`playvoice`/`playse` 各发一条，确认解码/总线路由正常 |
| **CARC 打包（可选）** | 验证通过后可用 `carc_pack` 打包素材。导入器的 `--carc` 选项用于读取旧 `.ks` 成员 |

## 3. 示例工程《胧夜馆》

> 以下作品《胧夜馆》为**虚构样例**，目录/文件名仅为演示 KAG3 常见布局
> （`scenario/`、`image/`、`sound/`、`voice/`）。

### 3.1 源作品布局（xp3 归档内）

```
mirage.xp3
├── scenario/start.ks            ; 开场场景
├── scenario/chapter1.ks
├── image/bg/courtyard.tlg       ; 背景（tlg）
├── image/char/jeanne_n.tlg      ; 立绘（tlg，带 alpha）
├── image/char/jeanne_s.tlg
├── image/ui/dialog_frame.png    ; UI 已是 png，直用
├── sound/bgm/memory_of_mirage.ogg
├── sound/se/door_creak.wav
├── voice/jeanne_0001.ogg
└── system.ks                    ; KAG3 启动/配置场景
```

### 3.2 迁移清单（按步骤）

| # | 动作 | 命令 | 预期输出 / 关注点 |
|---|---|---|---|
| ① | 解包 | `python tools/xp3_tool.py extract-all mirage.xp3 --use-names --out unpacked` | 核对 `unpacked/` 下各素材目录的相对路径；`system.ks` 一并解出 |
| ② | 转码 | `python tools/tlg2png.py unpacked/image/bg/courtyard.tlg`，其余图像逐个处理 | `courtyard.png`、`jeanne_n.png`、`jeanne_s.png`；记录 tlg 变体清单 |
| ③ | 音频 | 无需转换 | `memory_of_mirage.ogg` / `door_creak.wav` / `jeanne_0001.ogg` 直用 |
| ④ | .ks 转换 | `lua scripts/kag3_import.lua --strict -o assets/script/ unpacked/scenario/start.ks unpacked/scenario/chapter1.ks` | 处理报告中的阻断项后得到 `start.Ksn` 与 `chapter1.Ksn` |
| ⑤ | 路径重写 | 在新工程修正素材路径 | `[bg storage="image/bg/courtyard.tlg"]` → `[bg storage="assets/migrated/image/bg/courtyard.png"]`；见 §4 |
| ⑥a | ks_check | `lua scripts/ks_check.lua assets/script/start.Ksn assets/script/chapter1.Ksn` | 0 violations；`[palette]` 冲突提示（advisory）人工过目 |
| ⑥b | 播放冒烟 | headless runner 逐场景 DONE | `[unlock type=cg]`/`[save slot]` 等阻塞交互按 headless 契约 mock |

### 3.3 迁移后的 `start.Ksn` 片段

```ks
*start
[bg storage="assets/migrated/image/bg/courtyard.png"]
[fg storage="assets/migrated/image/char/jeanne_n.png" layer="fg"]
[playbgm storage="assets/migrated/sound/bgm/memory_of_mirage.ogg" loop="true"]
[ch name="JEANNE" text="欢迎来到胧夜馆。%f.turn% 夜目の客…"]
; KAG3 时代的 [chara_show name="jeanne" storage="image/char/jeanne_n.tlg"]
; 已在 ④ 报告为 UNSUPPORTED，人工改写为上方 [fg storage=…] +（可选）[sprite_fade]
[playvoice storage="assets/migrated/voice/jeanne_0001.ogg"]
[jump target="chapter1.Ksn::*chapter1"]
```

> 注意其中两处典型的"人工复核"点：① `chara_show → [fg]` 改写；② 文本里
> 的 `&f.turn` 已被 ④ 自动转为 `%f.turn%`。若原作在 `system.ks` 里用
> `[macro]` 定义了大量全局宏，确认 ④ 输出的宏体参数转换（`&N`→`%N%`）后，
> 宏跨场景共享是 KAG3 兼容语义（round 99 裁决），无需额外处理。

## 4. 素材路径核对

把转换后的图像放入新工程，再检查背景、立绘和预加载命令。下表区分几种外观相似的写法。

| 原命令 | 迁移处理 |
|---|---|
| `[jump storage="chapter1.ks"]` | 导入器将剧本名改为 `chapter1.Ksn` |
| `[bg storage="image/bg/courtyard.tlg"]` | 手动改成 `assets/migrated/image/bg/courtyard.png`，确认图像存在 |
| `[preload type=scene path="assets/script/chapter1.ks"]` | 导入器将预加载路径改成 `assets/script/chapter1.Ksn` |
| `[preload type=texture path="image/bg/courtyard.tlg"]` | 手动改成与背景命令相同的 PNG 路径 |

`kag3_import.lua` 没有 `--asset-prefix` 选项。批量处理时请按具体命令和素材类型检查，避免误改注释、对白、变量、标签或已有目录前缀。

## 5. 配置与存档迁移（一次性说明）

- **KAG3 配置**（`system.ks` / 存档目录内的 ini）：`system.ks` 按第 ④ 步
  作为普通场景转换；KAG3 的窗口尺寸/字体等写在 TJS 常量里，引擎用
  `config.lua` 管理，需人工对齐（通常 1280×720 + 默认字体即可起步）。
- **原版 KAG3 存档**使用不同格式。旧剧本转换不会把这些存档转换为 Caesura 槽位。
- **旧 Caesura 存档**仍需通过原有的游戏身份、场景和位置校验。对于使用 `.Ksn` 入口的游戏，若保存的 `.ks` 仍存在，优先读取它。缺失时尝试同路径的 `.Ksn`。默认副本还会把 `projects/MyGame/` 对应到 `projects/MyGame-Ksn/`。其他工程的同名文件不会作为候选。
- **实际核对**时，用一份旧存档检查当前页、选择记录、回看、读过的章节和子程序返回点。迁移只在准备读档时调整场景路径，不改原存档。如果脚本本身重排或删除了指令，仍需检查该位置能否恢复。
- **按键/操作设置**：KAG3 的 `config.ks` 按键绑定由引擎 input 模块
  （固定映射）取代，无需迁移。

## 6. 工具与文档索引

| 工具/文档 | 位置 | 状态 |
|---|---|---|
| xp3 解包器 | `tools/xp3_tool.py`（R111-A） | [适用范围](./xp3-compat.md) |
| tlg 解码器 | `tools/tlg2png.py`（R111-B） | [适用范围](./tlg-compat.md) |
| 剧本转换器 | `scripts/kag3_import.lua` | 从 `.ks` 导入 `.Ksn` |
| 静态校验 | `scripts/ks_check.lua` | 可用（CI 门禁） |
| 资源格式 | `docs/guides/asset-pipeline.md` | 权威 |
| 播放验证模式 | `scripts/verify_sample_game.sh` + `tests/scripts/sample_game_headless.lua` | 可用范例 |
| 打包 | `docs/guides/carc-packaging.md` + `tools/carc_pack` | 可用 |