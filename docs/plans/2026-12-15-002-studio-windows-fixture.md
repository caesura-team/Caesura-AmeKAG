# S01-4 · Windows 目录联接超时复核

**2026-12-15　本机复核完成**　执行 Agent 为 `fixture_check`，由主 Agent 复核历史首错、联接负例及样本摘要。工作树 `codex/studio-production-plan`，基线 `5681ec2e36a42eed5a55ef0da6ec5c4dbd2ff42d`。本次只检查 Windows 测试夹具和 macOS 单项入口。

**结论**　历史超时发生在测试准备阶段。本机未复现超时，保留 [测试脚本](../../tests/scripts/test_fixture_sync.py) 的 15 秒联接创建和 30 秒 CMake 调用上限，保留 [CTest](../../tests/CMakeLists.txt) 的 180 秒上限。没有修改代码、重试策略或测试发现范围。无法从这次本机测量判定托管环境变慢的原因。

## 失败原件

[发布预检 49226085335](https://github.com/caesura-team/Caesura-AmeKAG/actions/runs/49226085335) 的 [Windows Release 作业](https://github.com/caesura-team/Caesura-AmeKAG/actions/runs/49226085335/job/151459325428) 运行在 `e8eaaecad77a7ce31a9e7e7e5b00a223cf72de80`。测试脚本、[同步器](../../tests/SyncTestAssets.cmake) 和 CTest 配置与本次基线一致。

- [原始附件 16726593703](https://github.com/caesura-team/Caesura-AmeKAG/actions/runs/49226085335/artifacts/16726593703) 的 ZIP SHA-256 为 `75dc9d5acfbbced5ddcbcb93fa29cbfd889e4cb9e104de8918ec287dfd784f99`。已比对 GitHub 清单及本地留存文件。
- `Testing/Temporary/LastTest.log` 第 42366–42404 行记录 `CaesuraFixtureSync`，Python 3.12.10，24 项中 1 项出错，耗时 37.162 秒。首个错误在第 42375 行。下方用 `<tmp>` 代替测试临时根目录。
- 调用链为 `test_destination_bracket_directory_cannot_hide_redirect` → `assert_named_redirect_rejected` → `redirect` 第 68 行。子进程等待超时，尚未进入本例的 CMake 检查。日志不能区分进程启动、PowerShell 初始化或文件操作耗时。

```text
ERROR: test_destination_bracket_directory_cannot_hide_redirect (__main__.FixtureSyncTests.test_destination_bracket_directory_cannot_hide_redirect)
subprocess.TimeoutExpired: Command '['powershell', '-NoProfile', '-Command', "New-Item -ItemType Junction -Path '<tmp>\\source\\build\\Debug\\assets\\[literal]\\redirect' -Target '<tmp>\\outside' | Out-Null"]' timed out after 15 seconds
```

## 本机复核

Windows 11 Pro 26200 x64、Ryzen 7 5800H、约 31.4 GiB 内存、RTX 3060 Laptop GPU、NTFS NVMe SSD。使用 Python 3.12.9、Windows PowerShell 5.1.26100.10248、CMake 4.3.3。每次在独立临时目录建最小树，不读写作者工程。仓库根执行命令如下。

```powershell
# 单独复现历史用例
python -B tests/scripts/test_fixture_sync.py -v FixtureSyncTests.test_destination_bracket_directory_cannot_hide_redirect
# 完整执行 Windows 夹具文件
python -B tests/scripts/test_fixture_sync.py -v
```

原始脚本完整执行 **24/24 通过，0 失败、0 跳过，5.095 秒**。另按首条命令单独复现历史用例，1/1 通过，用时 0.590 秒。普通目录增删镜像、方括号原名复制与外部联接拒绝均通过。

### 配对测量

固定目标 `source/build/Debug/assets/[literal]/redirect`，指向同一临时树中输出目录外的 `outside`。预先创建父目录与外部哨兵。原始路径调用 `FixtureSyncTests.redirect(link, target)`，独立对照调用 `_winapi.CreateJunction(str(target), str(link))`。两者各使用全新的夹具，奇偶轮交替顺序，串行 30 对。用 `perf_counter_ns` 分别计创建操作和真实 `FixtureSyncTests.invoke()` 的墙钟时间。每次 PowerShell 都是新进程，未清系统缓存。P95 取 30 个样本的升序第 29 个。单位均为毫秒。

| 操作 | 样本 | 最小 | 中位数 | P95 | 最大 |
|---|---:|---:|---:|---:|---:|
| 原始 PowerShell 创建 | 30 | 291.968 | 362.269 | 1080.172 | 1214.153 |
| 原始创建后的 CMake 检查 | 30 | 99.196 | 121.312 | 558.045 | 690.376 |
| CPython 原生创建对照 | 30 | 0.511 | 0.900 | 1.185 | 4.198 |
| 原生创建后的 CMake 检查 | 30 | 100.670 | 127.536 | 288.367 | 912.384 |

另对 `[literal]`、`a;part`、`trailing;`、已有同名兄弟目录的 `sibling;` 以及 `中文 [test];一`，分别在源端和目标端用两种方法创建，共 20 次。合计 80 次均先确认真实目录联接及指向，再检查 CMake 非零退出。64 次命中 `refusing redirected path`，16 次命中 `ambiguous directory entry`。每次验证外部哨兵摘要和目录内容不变、两个输出内的已有脚本、程序和存档不变，清理后无遗留夹具。

原生对照避免了额外进程，使用的是 CPython 私有 API。当前没有跨解释器兼容性或托管慢启动复现证据。若后续再次失败，保留同次运行的命令、首错和阶段耗时，先在同类 runner 用同组负控评估，再决定是否更换创建入口。

## 证据及范围

仓库外 `studio-s01-qa/fixture/` 保存 `environment.txt`、`machine.json`、`baseline.log`、`baseline-run.txt`、`single.log`、`last-test-16726593703-42366-42404.log`、独立对照脚本 `paired.py` 与 `paired.log`。逐次样本 `paired.jsonl` SHA-256 为 `832eb038e23b7367f8c173616e180fc1abbdfc4aa73e00dff61cdf1512d9e037`。

已核对 [macOS 单项入口](../../.github/workflows/macos-finder-check.yml) 仅构建引擎 DMG，执行挂载、改名移动与 Launch Services 验证。此次未触发该作业、未运行迭代全量构建或发布检查。Studio 签名、玩家安装与真实设备结果须单独验收。
