# Caesura Studio and the browser editor

[Studio author guide](../docs/guides/studio-getting-started.md) · [Engine setup](../docs/guides/getting-started.md) · [Candidate validation](../docs/plans/README.md)

Desktop Studio runs its own React and Monaco workbench in Electron. It provides KAG language tools, a native player debugger, a linked visual stage, authoring tools, Git controls and a local terminal in the same window. You can open and debug a project without installing VS Code or running a separate HTTP server.

The same renderer build also serves a browser IDE for an engine started with `--editor`. The desktop preload supplies `window.caesuraStudio`. Without that bridge, `src/main.tsx` selects the browser IDE.

## Run desktop Studio from source

Run the commands below from the repository root. The shell examples use Bash and absolute paths. Use Node 22.22.2+ on the 22.x line or Node 24.15+ on the 24.x line with npm, Python 3.12 and a native [engine build](../docs/guides/getting-started.md). On Linux, install the compiler, make, Python and matching Node headers required by `node-pty`. Git is needed for the source control view and its tests.

Set `ENGINE_BUILD` to a configured desktop CMake build directory and `STUDIO_ENGINE_ROOT` to a fresh install location outside the author project. Use a Release build for the distributable. Include the engine executable, SDL, Lua CLI, scripts, project templates, fonts and other installed resources together in the same tree. On macOS, use the flat desktop engine install. The Apple game player bundle is a separate target.

```bash
cmake --build "$ENGINE_BUILD" --config Release
cmake --install "$ENGINE_BUILD" --config Release --prefix "$STUDIO_ENGINE_ROOT"

npm --prefix editor ci
npm --prefix editor run typecheck
npm --prefix editor test
export CAESURA_TEST_ENGINE="$STUDIO_ENGINE_ROOT"
npm --prefix editor run test:electron
```

Set the following variables to **executables**. The example assumes macOS or Linux. On Windows, use the absolute paths to `CaesuraAmeKAG.exe`, `python.exe` and `node.exe`.

```bash
export CAESURA_ENGINE_EXE="$STUDIO_ENGINE_ROOT/CaesuraAmeKAG"
export CAESURA_STUDIO_PYTHON="$(command -v python3)"
export CAESURA_NODE="$(command -v node)"
npm --prefix editor run electron:dev
```

`electron:dev` builds `editor/dist` and launches Electron. To reopen the current build against a selected folder, close Studio and run `npm --prefix editor run electron -- --project "$PROJECT_ROOT"` with an absolute project path. The packaged application resolves its own engine and tools from its resources directory. Test offline Web export with the complete package below.

## Work on a project

The [author guide](../docs/guides/studio-getting-started.md) includes two runnable KAG debugging exercises. It also ships as `engine/Studio-Guide.txt`, opened by **帮助**. On macOS, the Studio commands below also accept Command for Control and Option for Alt. The command palette gives access to actions when a system shortcut takes precedence.

| Action | Desktop behavior |
|---|---|
| **新建工程 / 打开工程** | The compact launcher accepts Control+N and Control+O. It remembers window bounds separately from the editing workspace for the current session. The desktop interface follows the OS appearance, including Monaco and active terminals. |
| **导入 .ks 剧本** | Select one legacy script in the launcher or command palette. Studio opens a sibling project named after the file with `-Ksn` appended. For a story with several chapters or assets, use **打开工程** on the whole project. |
| **最近工程** | Search by folder or name. Opening a legacy project from the list, a folder or `--project` converts its saved files into a separate `-Ksn` project. Original files and drafts remain in place. Use **查看原工程草稿** to inspect retained drafts. Reopening the unchanged source reuses the matching edited copy. Name collisions and changed sources stop the import. |
| **复制工程** | A copy of a legacy project is converted directly in the chosen new folder. Relocation checks the entry, directory identity and draft base revisions before changing recent records. |
| **工作区布局** | Writing, staging and debugging presets leave documents and breakpoints intact. Reset returns to a single editor group. Narrow screens switch between panels without losing an unfinished form. |
| **工具体检** | In packaged Studio, inspect writing, native preview and export, Web export, debugging, terminal and optional host Git. Export a new JSON file containing only platform, versions and enumerated issues. |
| **剧本** | `Ctrl+N` creates a chapter, blank script or Lua module. `Ctrl+P` opens files, `Ctrl+G` goes to a line and column, and `Ctrl+Shift+P` opens commands. |
| Editor groups | Use `Ctrl+\` to split or merge the view and `Ctrl+1` or `Ctrl+2` to focus a group. Open another file from the second group to compare two chapters. Views of the same file share undo and drafts. The command palette accepts built-in editor actions by their English label or command ID. |
| **搜索** | `Ctrl+Shift+F` searches opened buffers and other saved scripts. `Ctrl+Shift+H` previews literal replacements. Selected edits go to Monaco for review and undo. Use `Ctrl+Shift+S` to save all. |
| KAG Neo in `.Ksn` | Use bracket and space completions, command hover, `F12` definitions, `Shift+F12` references and `F2` rename. Rename covers unambiguous static labels in one script. A static chapter target can open a project file under `assets/script/`. |
| **问题** and **问题检查** | `Ctrl+Shift+M` opens the bottom panel with source filters. `Ctrl+Shift+B` checks the saved native project. The command palette offers **检查工程 · 本机游戏** and **检查工程 · Web 游戏**. Rerun the check after saving changes to refresh its report. |
| **调试** | `F9` toggles a breakpoint. `Shift+F9` edits conditions, hit counts and logs. Place the cursor on a command's opening bracket and use `Alt+F9` or `Alt+Shift+F9` for an inline breakpoint on a multi-command line. `F5` starts at the project entry or continues, `F6` pauses and `Shift+F5` stops. `Ctrl+F5` runs the standalone preview. |
| **运行和调试** | `F10` steps over, `F11` steps in and `Shift+F11` steps out. `Alt+F10` steps back and `Alt+F5` reverses to a previous stop when a checkpoint is available. Select a stack frame to inspect variables, watches and console expressions. |
| **调试舞台** | Select graph nodes, timeline events and actors to navigate source. While paused, adjust an editable actor. Review position changes before stopping and applying them as an undoable editor edit. Save explicitly. |
| **版本** | `Ctrl+Shift+G` opens local Git status, diff, stage, unstage and reviewed local commits for `.Ksn` and `.lua`. The project must be the root of an ordinary Git repository. Resolve hidden staged files, custom hooks, signing and unsupported layouts in an external Git client. |
| **终端** | Toggle the panel with Control and backtick. Starting a shell requires confirmation in a native dialog. It runs with the author's account in the project directory. Paste requires a separate preview and confirmation. Hiding the panel keeps the session, switching projects closes it. |

## Build a standalone offline package

Build on the target host. Use a relocatable CPython distribution with its license and a Node distribution with its `LICENSE`, both for that architecture. `STUDIO_PYTHON_ROOT` and `STUDIO_NODE_ROOT` name **distribution directories**. Choose a fresh `STUDIO_BUILD_DIR`. The following produces an unsigned test artifact. On Windows, add `.exe` to the Lua path.

```bash
npm --prefix web ci
"$STUDIO_ENGINE_ROOT/external/lua/lua" scripts/ks_bake.lua --dir demo --web cache/story
npm --prefix web run build
python3 -I scripts/package_studio.py --engine "$STUDIO_ENGINE_ROOT" \
  --python "$STUDIO_PYTHON_ROOT" --node "$STUDIO_NODE_ROOT" \
  --web-dist web/dist --out "$STUDIO_BUILD_DIR" --unsigned
```

The packaging driver builds the renderer, checks the Web player's source inventory, stages the KAG services and platform-specific PTY binaries, and checks the installed resources against `engine/STUDIO-TOOLCHAIN.json`. Keep the installed scripts and the Web player on the same source revision. Supply `--node` and `--web-dist` together for the Web player and local terminal. Use `--unpacked` to build just the launchable directory or `--electron-dist` to use an existing Electron distribution.

To make the Build Center usable offline through installer creation, include the installer tools when packaging Studio. The files come from the corresponding electron-builder archives. Supply extracted directories on the target host.

| Host | Additional arguments |
|---|---|
| Windows x64 | `--player-tools "<nsis-3.0.4.1>" --nsis-plugin "<nsis-resources-3.4.1>/plugins/x86-unicode/StdUtils.dll"` |
| Linux x64 | `--player-tools "<appimage-12.0.1>"` with `linux-x64/mksquashfs` and `runtime-x64` |
| macOS arm64 | Use the system DMG tools on macOS. |

The driver stages only the files pinned by `studio_player_distribution.py`, then verifies the packaged inventory under `resources/toolchain/player`. Without these optional arguments, ZIP export remains available. The author can select compatible tools later in the Build Center.

The package pins the inventory digest and expected engine version inside `app.asar`. First-party templates and scripts are compared with the source before sealing. The current engine identifies `Caesura.Studio.Workspace/1` in `--help`. Unknown versions are rejected. An older S02 development binary needs the complete legacy feature markers. Recheck before invoking bundled tools. These checks help diagnose incomplete or incompatible installations. Platform signing and notarization are separate release steps.

| Host | Artifact | Studio resources relative to the unpacked app |
|---|---|---|
| Windows x64 | NSIS installer | `resources` next to `Caesura Studio.exe` |
| Linux x86_64 | AppImage | `resources` next to `caesura-editor` |
| macOS arm64 | DMG | `Caesura Studio.app/Contents/Resources` |

An unsigned build is suitable for controlled development checks. Record signing, notarization, clean-machine playback and first-author trials separately. Current acceptance records are in the [project plan index](../docs/plans/README.md).

## Verify the packaged desktop

Use the matching checkout and a graphical session. Set `STUDIO_EXE` to the installed or unpacked **application executable**, `STUDIO_RESOURCES` to its resources directory, and `QA` to an existing absolute directory. Each test creates its own named subdirectory, so choose new names on each run. Set `PACKAGED_PYTHON` and `PACKAGED_NODE` to the executables under `toolchain/python` and `toolchain/node`. On Unix these end in `bin/python3` and `bin/node`, on Windows in `python.exe` and `node.exe`.

```bash
R="$STUDIO_RESOURCES"
node scripts/studio_desktop_smoke.mjs "$STUDIO_EXE" "$QA/editor" --workbench
node scripts/studio_desktop_smoke.mjs "$STUDIO_EXE" "$QA/authoring" --tasks --split --authoring
node scripts/studio_desktop_smoke.mjs "$STUDIO_EXE" "$QA/inline" --inline
node scripts/studio_desktop_smoke.mjs "$STUDIO_EXE" "$QA/debug-ui" --language --integrated
node scripts/studio_desktop_smoke.mjs "$STUDIO_EXE" "$QA/visual" --visual --canvas --assets --timeline --graph
node scripts/studio_desktop_smoke.mjs "$STUDIO_EXE" "$QA/recovery" --recovery
node scripts/studio_desktop_smoke.mjs "$STUDIO_EXE" "$QA/composition" --composition
node scripts/studio_desktop_smoke.mjs "$STUDIO_EXE" "$QA/launch-center" --launcher
node scripts/studio_desktop_smoke.mjs "$STUDIO_EXE" "$QA/upgrade" --upgrade-from "$OLDER_STUDIO_EXE" --recovery
node scripts/studio_debug_smoke.mjs "$R/engine" "$PACKAGED_PYTHON" "$PACKAGED_NODE" "$QA/debug-service" "$R/professional"
node scripts/studio_terminal_smoke.mjs "$R" "$QA/terminal"
node scripts/studio_game_tasks_smoke.mjs "$R/engine" "$PACKAGED_PYTHON" "$QA/preview" --frame
node scripts/studio_translation_smoke.mjs "$R/engine" "$PACKAGED_PYTHON" "$PACKAGED_NODE" "$QA/translation"
```

For upgrade testing use two retained application payloads and an empty evidence directory name. The old executable saves the fixture. The test backs up its generated settings with SHA-256 digests, interrupts the new process, restores settings into a separate directory and verifies that both applications can reopen the unchanged work. Use the extracted Linux executable for forced-exit tests because the AppImage wrapper has a separate process lifetime. Also start the original AppImage in a separate normal run. Track operating system installation, uninstall and signing tests independently.

The desktop tests drive the actual Electron window. `--workbench` checks navigation and layout. `--tasks` checks native and Web diagnostics and the preview controls. `--split` verifies that two editor groups share undo for a single file and keep different files independent. `--composition` sends Chromium IME composition events into a split editor, checks the saved bytes and replaces the restored selection after restarting Studio. `--authoring` creates a chapter, reviews replacements and makes a local commit in a temporary Git repository. `--inline` binds two breakpoints on a single line. `--language` exercises Monaco providers. `--integrated` exercises native stops, nested calls, watches, the stage and reviewed source edits.

The separate service tests load the JavaScript drivers from the checkout and use the supplied package resources. The terminal service test supplies a fixture-only authorization callback and launches the real packaged worker and system shell. On Windows, run the desktop test with `--win-terminal` to exercise both choices of the native permission dialog for the newly created fixture. None of these commands runs the application's installer.

On Windows, also exercise Windows and Web archive export, cancellation and output protection with the platform-specific driver.

```bash
node scripts/studio_export_smoke.mjs "$R/engine" "$PACKAGED_PYTHON" "$PACKAGED_NODE" "$QA/export"
```

## Optional VSCodium integration

For an external Code-OSS window, add `--workbench-dist "$VSCODIUM_ARCHIVE"` to the packaging command. Use the matching [VSCodium 1.143.17232 archive](https://github.com/VSCodium/vscodium/releases/tag/1.143.17232). The staging script pins a SHA-256 digest for each target. Windows x64 and macOS arm64 use ZIP, Linux x64 uses tar.gz. To stage just the optional host for development, set the target to `windows-x64`, `linux-x64` or `macos-arm64` and supply a fresh absolute destination.

```bash
export CAESURA_STUDIO_WORKBENCH_ROOT="$WORKBENCH_DESTINATION"
python3 -I scripts/stage_studio_workbench.py --archive "$VSCODIUM_ARCHIVE" \
  --target "$STUDIO_TARGET" --out "$CAESURA_STUDIO_WORKBENCH_ROOT"
```

When the host is available, **外部编辑器** opens the saved project in VSCodium using dedicated profile and extension directories. The `caesura.studio-workbench` extension exposes Studio commands and a `caesura-kag` debug adapter. Restricted mode retains KAG highlighting. The tools require a trusted local folder. **Studio: Open Authoring Workspace** opens a separate authoring window. Set `R="$STUDIO_RESOURCES"` in this shell to point at the package that includes the optional host.

Run the optional host tests against the package that includes VSCodium. The default run creates a temporary Git project and exercises the extension, a Node task and a debug session. Use `--kag-debug` for basic execution, `--kag-advanced` for data breakpoints, macro locations and rollback, `--kag-visual` for source and stage interactions, and `--restricted` for Workspace Trust. The host script's `--authoring` option checks the handoff to Studio and leaves an authoring window open for inspection. The desktop script's `--workbench-launch` opens a separate interactive VSCodium window.

```bash
node scripts/studio_workbench_smoke.mjs "$STUDIO_EXE" "$R" "$QA/host"
node scripts/studio_workbench_smoke.mjs "$STUDIO_EXE" "$R" "$QA/host-debug" --kag-debug
node scripts/studio_workbench_smoke.mjs "$STUDIO_EXE" "$R" "$QA/host-advanced" --kag-advanced
node scripts/studio_workbench_smoke.mjs "$STUDIO_EXE" "$R" "$QA/host-visual" --kag-visual
node scripts/studio_workbench_smoke.mjs "$STUDIO_EXE" "$R" "$QA/host-restricted" --restricted
node scripts/studio_desktop_smoke.mjs "$STUDIO_EXE" "$QA/host-launch" --workbench-launch
```

## Browser IDE and engine RPC

Use this entry point to work on the HTTP editor. Start the engine from its resource root with `--editor`. In a second shell at the repository root, start Vite.

```bash
# First shell, use CaesuraAmeKAG.exe on Windows
cd "$STUDIO_ENGINE_ROOT"
./CaesuraAmeKAG --editor
```

```bash
# Second shell, after npm --prefix editor ci
npm --prefix editor run dev
```

The dev server proxies `/api` to `127.0.0.1:9876`. Open the local Vite address, normally `http://127.0.0.1:5173/`. Enter the engine's bearer token in the connection panel and choose **Connect**. The engine generates a token by default and prints the local editor URL at startup. A process-local `CAESURA_EDITOR_TOKEN` can supply it instead. Keep the token and startup URL private. If you set `CAESURA_EDITOR_PORT` to another port, point the client or proxy to the matching API.

The browser IDE provides an asset explorer, tabbed KAG editing, Lua execution, engine debug controls, a frame viewer, Live2D controls for supported builds, logs and connection state. To serve its production build from the same engine origin, run the following from the repository root.

```bash
npm --prefix editor run build
export CAESURA_EDITOR_WEBROOT="$PWD/editor/dist"
cd "$STUDIO_ENGINE_ROOT"
./CaesuraAmeKAG --editor
```

The engine checks for `index.html` in the configured web root. Without a valid override it serves the packaged `web-editor/dist/index.html` debug panel. See the [RPC reference](../docs/api/editor-api-reference.md), [typed client](src/lib/rpc.ts) and [engine routes](../src/rpc/EditorServer.cpp).

## Where changes belong

| Path under `editor/` | Responsibility |
|---|---|
| `src/studio/` | Desktop project state, Monaco edits, scene authoring, search, version control, terminal, debug sidebar, visual stage and review dialogs. |
| `electron/main.cjs`, `electron/preload.cjs` | Window, trusted frame checks, dialogs, constrained IPC and per-project service lifetime. |
| `electron/projects.cjs`, `electron/workspace.cjs` | Session ownership, drafts and communication with the native `--studio-workspace` process. |
| `electron/game-tasks.cjs`, `electron/studio-tools.cjs` | Checks, previews, exports and native debug runs using `--studio-preview-stdio`. |
| `professional/` | Shared KAG language, debug session, expression, rollback and placement logic. Keep this layer independent of the `vscode` module. |
| `electron/source-control.cjs`, `electron/terminal.cjs` | Reviewed local Git operations and the authorized terminal worker. The package stages the PTY separately for its own Node executable. |
| `workbench-extension/` | Optional VSCodium commands, language and debug adapters. |
| `src/App.tsx`, `src/ide/`, `src/lib/rpc.ts` | Browser workbench, editor components and the HTTP client. |
