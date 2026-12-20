---
title: "Windows 上修改头文件后 Ninja 复用了旧对象"
date: 2026-12-15
category: build-errors
module: entry
problem_type: build_error
tags: [MSVC, Ninja, CRT, CMake, incremental]
severity: high
---

# 排查 Windows 增量构建遗漏的头文件

本次现象是 Debug 链接器找不到旧构造函数，随后某些 CLI 可以正常响应 ping，退出时却触发 CRT 堆越界。看到启动成功或最后一行正常关闭仍须核对进程退出码。

## 诊断

1. 保存构建日志、对应对象文件、可执行文件摘要和运行日志。停止这次未完成构建产生的测试进程，不再使用它做后续运行验证。
2. 查看编译器 `/showIncludes` 的原始输出和 `CMakeFiles/rules.ninja` 的 `msvc_deps_prefix`，包括末尾空格。中文工具链在控制台和系统代码页不同的情况下可能发生重复转码。
3. 对引入多个头文件的对象运行 `ninja -t deps`。该对象显示零依赖时，单独改头文件可能不会触发编译。用 `tests/scripts/test_msvc_incremental.py` 可在隔离小工程复现和验证。
4. 这次旧 `Engine_Backends.cpp.obj` 仍为 `SaveManager` 分配 200 字节，新版需要 216 字节。用同一提交只重编分配方后，原先停在退出阶段的无窗口测试恢复正常，12 项玩家档案测试全部通过。

## 修复与复核

`cmake/CaesuraMsvcDependencies.cmake` 在 MSVC 与 Ninja 组合下以原始字节识别编译器前缀。旧对象的依赖不会自动补录。首次应用修复时换一个全新的构建目录，或在确认只含可重建产物的构建目录里先做一次完整清理和构建。用 Ninja 的依赖列表确认实际出现 `CloudSaveProvider.h` 等头文件，再跑完整 Debug 门禁。

后台验证还要检查新进程的代码页。Windows 为 `CREATE_NO_WINDOW` 启动器创建独立控制台。本次父进程的输出代码页为 65001，子进程默认变成了 936。即使主控台的头文件测试通过，后台编译仍会漏掉依赖。启动器由父进程确认加入 Job 后再继承配置阶段的输出代码页。测试在父进程配置，在真实后台启动器里编译两次，单改头文件后分别验证可执行文件的退出码和 Ninja 的依赖列表。

验证器在构建失败后仍保留所有检查项和原始失败原因。依赖该构建的 C++、Lua 与 CTest 项记录为 `blocked_by_build`，不启动残留程序。独立的源码检查继续执行。
