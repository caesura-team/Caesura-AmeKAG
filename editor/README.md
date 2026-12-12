# Caesura Editor — Web IDE for the Caesura (AmeKAG) engine

VS Code-style web IDE for the engine, built with Vite + React + TypeScript
and **Monaco Editor** (the VS Code editor core). It combines a powerful
code editor with visual editing (live frame preview, Live2D model loading)
against the engine's HTTP RPC server (`127.0.0.1:9876`, 36 routes — 34 `/api/*` + `GET /` and `GET /index.html` static).

> Roadmap: market-analysis P2-7 (visual editor front-end). The RPC backend
> was already complete; this front-end adds the IDE shell around it.

## Features

- **Workbench layout** (VS Code model): activity bar → sidebar
  (Explorer / Run-and-Debug / Visual Preview) → editor area with tabs →
  output panel → status bar
- **Monaco editor** with a custom **KAG Neo-Genesis** language definition
  (`.ks`): tag/param/comment/label highlighting, bracket matching,
  auto-closing pairs
- **Explorer**: live asset tree (scripts / images / audio) from
  `/api/assets`; double-click a `.ks` to open it in the editor
- **Run and Debug**: run Lua snippets, stop, KAG breakpoints
  (`/api/debug/*`), live scene/token/paused state, Continue
- **Visual Preview**: periodic frame capture (`/api/debug/getFrame`) and
  Live2D model listing/loading (`/api/live2d/*`)
- **Output panel**: engine log tail (polled `/api/logs`)
- **Status bar**: engine connection, current scene, token index, pause state

## Usage

### Desktop Studio with the Code-OSS workbench

The **专业工作区** action opens the saved Studio project in a dedicated VSCodium
window with its own profile and extension directory. The built-in
`caesura.studio-workbench` extension contributes KAG language support, an
Explorer view, native KAG debugging, native and Web checks, preview and export commands. Studio
uses the selected workspace session, and VSCodium asks the user to decide
whether to trust the project. See the [author guide](../docs/guides/studio-getting-started.md).

To include the host, obtain the appropriate [VSCodium 1.143.17232 archive](https://github.com/VSCodium/vscodium/releases/tag/1.143.17232)
for the target machine. The staging tool pins the archive digest for each
target. Windows x64 and macOS arm64 use ZIP, and Linux x64 uses tar.gz.
From the repository root, supply the flat engine installation, relocatable
Python and Node distributions and prebuilt Web player for the same build.

```bash
npm ci --prefix editor
python -I scripts/package_studio.py --engine "$STUDIO_ENGINE_ROOT" \
  --python "$STUDIO_PYTHON_ROOT" --node "$STUDIO_NODE_ROOT" \
  --web-dist "$STUDIO_WEB_DIST" --workbench-dist "$VSCODIUM_ARCHIVE" \
  --out "$STUDIO_BUILD_DIR" --unsigned
```

Use a fresh output directory. Omit `--workbench-dist` to build the lightweight
authoring app. Signing and notarization require separate platform validation.
For a development launch, stage the archive with
`python -I scripts/stage_studio_workbench.py --archive "$VSCODIUM_ARCHIVE" --target windows-x64 --out "$CAESURA_STUDIO_WORKBENCH_ROOT"`
and export the absolute staging path in the development environment.

Run the packaged host tests with absolute paths to the Studio executable,
its resources folder and a new evidence directory. The host smoke creates
its own local Git project, exercises the extension against the real engine,
and runs a Node task and debug session. Use `--kag-debug` to exercise the
inline `caesura-kag` adapter against the packaged native player. It starts
an isolated Studio preview over stdio, uses the built scene list and tokenizer
to bind breakpoints, and reads frame-specific snapshots in the extension.
The separate `--kag-advanced` run checks conditional hits, logpoints, data
breakpoints, caller edits, exception handling, macro source locations and
native rollback followed by re-execution. The restricted run retains
Workspace Trust. The desktop launch check opens a separate interactive workbench window.
Use `--kag-visual` to exercise the live scene graph, source navigation,
timeline breakpoints, temporary character transforms, actor rollback,
timed cues and consecutive automatic dialogue against the native player.
Use `--authoring` on a separate host smoke run to verify the reverse handoff
and leave its visual authoring window open for inspection.

```bash
npm run --prefix editor test:electron
node scripts/studio_workbench_smoke.mjs "$STUDIO_EXE" "$STUDIO_RESOURCES" "$QA/host"
node scripts/studio_workbench_smoke.mjs "$STUDIO_EXE" "$STUDIO_RESOURCES" "$QA/debug" --kag-debug
node scripts/studio_workbench_smoke.mjs "$STUDIO_EXE" "$STUDIO_RESOURCES" "$QA/debug-advanced" --kag-advanced
node scripts/studio_workbench_smoke.mjs "$STUDIO_EXE" "$STUDIO_RESOURCES" "$QA/debug-visual" --kag-visual
node scripts/studio_workbench_smoke.mjs "$STUDIO_EXE" "$STUDIO_RESOURCES" "$QA/restricted" --restricted
node scripts/studio_desktop_smoke.mjs "$STUDIO_EXE" "$QA/desktop" --workbench-launch --workbench
```

### 1. Start the engine in editor mode

```bash
./build/Debug/CaesuraAmeKAG.exe --editor          # HTTP on 127.0.0.1:9876 (hidden GPU window)
# optional bearer auth:
#   CAESURA_EDITOR_TOKEN=secret ./build/Debug/CaesuraAmeKAG.exe --editor
```

### 2. Run the editor front-end

```bash
cd editor
npm install
npm run dev        # http://127.0.0.1:5173  (dev proxy → engine 127.0.0.1:9876)
```

Production build:

```bash
npm run build      # static bundle in editor/dist/
npm run preview    # serve the bundle (same /api proxy in dev only;
                   # deploy behind the engine origin for same-origin API)
```

### 2b. Serve the production build from the engine

`CAESURA_EDITOR_WEBROOT` points `--editor` at a static root — the whole
multi-file SPA (index.html + assets/*.js/*.css, correct Content-Type via
httplib mount):

```bash
npm run build                                # static bundle in editor/dist/
CAESURA_EDITOR_WEBROOT=editor/dist ./build/Debug/CaesuraAmeKAG.exe --editor
# -> the IDE on http://127.0.0.1:9876/ (startup logs
#    '[EDITOR] webroot override active: editor/dist')
```

Without the env var (or when it points at a directory without `index.html`),
`--editor` falls back byte-for-byte to the packaged single-file debug panel
(`web-editor/dist/index.html`, tracked, shipped by the CMake install). The two
frontends coexist: `web-editor/` is the release-package debug panel, `editor/`
is the full React/Monaco IDE; the route count (36) is unchanged in both modes.

### 3. Connect

The header shows the engine state; enter the bearer token if the engine
was started with `CAESURA_EDITOR_TOKEN`. Double-click a `.ks` in the
Explorer to edit; use Run and Debug to drive the engine.

## Project layout

```
editor/
├── index.html
├── vite.config.ts          # /api proxy → 127.0.0.1:9876
├── package.json
└── src/
    ├── App.tsx             # workbench shell
    ├── store.ts            # zustand IDE state (tabs/views/engine)
    ├── lib/rpc.ts          # typed engine RPC client (36 routes: 34 /api/* + 2 static)
    ├── ide/
    │   ├── ActivityBar.tsx # left activity bar
    │   ├── StatusBar.tsx   # bottom status line
    │   ├── ExplorerView.tsx
    │   ├── DebugView.tsx   # run/stop/breakpoints/continue
    │   ├── VisualView.tsx  # frame preview + Live2D
    │   ├── EditorArea.tsx  # Monaco multi-tab editor
    │   ├── OutputPanel.tsx # engine log tail
    │   └── kagLanguage.ts  # KAG .ks Monaco language definition
    └── components/ConnectionPanel.tsx
```

## API contract

The front-end mirrors `docs/api/editor-api-reference.md` — see
`src/lib/rpc.ts` for the typed client and `src/rpc/EditorServer.cpp` for
the engine side.
