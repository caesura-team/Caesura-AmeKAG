# Changelog

All notable changes to **Caesura (AmeKAG)** visual novel engine will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

## [1.4.0]

### Upgrading

- Back up your project and saves before upgrading. Studio 0.2.1 Preview opens a legacy project in a sibling `-Ksn` folder. Check dynamically constructed paths and custom Lua in the copy. Keep the game ID when updating a published game.
- Open **MCP** in the Studio command palette to generate a read-only configuration for the current project. Regenerate it after moving the project or the engine.

### Added

- Studio creates KAG Neo scripts with the exact `.Ksn` suffix. Opening a legacy `.ks` project creates a separate converted copy and preserves the original. The CLI supports `import-ks` for a project or one file.
- The engine serves a local MCP workspace with `--mcp`. Agents can inspect saved scripts and assets, check a project and explore routes. Revision-checked edits require `--write`.
- MCP clients can page through scene text, search hits and labels. Use a line number to revise one occurrence of repeated dialogue while preserving the original line endings.
- Route exploration reports the steps recorded per path. Long stories can opt into up to 2,000 KAG instructions per route. The default remains 500.
- Desktop and mobile game exports carry the engine license in `assets/licenses/Caesura.txt`.
- Preview legacy imports with `import-ks --dry-run`. The JSON plan identifies scene destinations, rewrites and existing or conflicting copies without creating a staging directory.
- Use `import-ks --dry-run --with-plan-id` to review a conversion. Pass its `planId` to `--expect-plan` to catch changed inputs before importing. Reusing the same converted folder keeps the author's edits.
- Ask `scene_references` which saved chapters point to a file or label. The tool reports dynamic targets separately, retains exact source locations and checks for changes between pages.
- Use `asset_references` to locate saved KAG commands that use a file from `asset_list`. The tool lists uncertain locations separately and reports the number of author Lua files. It never reads media or author Lua contents.
- MCP clients can page through saved-project diagnostics with `project_check`. The totals cover the whole report. If the checked project, source, target or page size changes, start a fresh query.

### Fixed

- Studio previews and editor sessions start with a hidden SDL window. Launching a game normally still shows its window.
- Exclude system-hidden files and folders from scene and asset reference lookups. Restart a paged lookup when its visible source set changes.
- KAG lint reports macro parameters as unresolved targets until expansion. The story graph omits speculative edges. A missing literal label still triggers an error.
- Studio recognizes local KAG macros in its language diagnostics and warns when an earlier definition may have been erased or skipped.
- Check source and destination folder identities before staging a conversion so aliases cannot create an import inside the original project.
- `scene_outline` uses the embedded KAG grammar to locate star labels. It handles adjacent labels and skips apparent labels inside dialogue, comments, scripts and macro definitions. Incomplete scenes and analysis limits now return explicit errors.
- MCP now reports every unvisited position counted by the explorer, including positions beyond the first 200 examples.
- Legacy imports preserve dialogue, comments and dynamic Lua suffixes while converting literal chapter paths. Three quotation marks in prose no longer hide a later call or jump.
- Route exploration handles complete multiline dialogue and empty blocks, preserves the source location of the next command and flags unfinished blocks for review.
- Desktop builds detect a Web player created after configuration and refresh its files even when the native executable does not need to relink.
- macOS Finder bundles now include the MCP guide. The packager checks its location both during assembly and when restoring the toolkit.
- Studio preserves each chapter's undo history when a cross-file replacement opens another tab.
- The Web packer now lets Node finish writing output and shut down normally after a successful export. This avoids forcing an exit after the completion message.
- Android ARM64 builds support 16 KiB load alignment. Studio checks both the engine and SDL3 before a Release build. Older runtime pairs can still be used for debugging.
- Loading or rolling back a scene can reuse an idle texture for the same font. Each selection starts with fresh glyph space, and pending draws keep their original pixels.
- The default engine and Studio packages leave third-party development archives and local build paths out of the runtime. Packaging checks flag stale archives in a reused installation.
- Studio 0.2.1 keeps a chapter closed when its recovery draft cannot be read. Retry reads both the script and the draft before editing resumes.
- Studio now recognizes a working title menu in a running preview. Waiting on the title screen no longer triggers a startup timeout or runs the opening scene early.
- Turning a page leaves timed waits, movement and scrolling credits to the frame clock. An unfinished credit roll can no longer be saved as a checkpoint.
- The Web player displays scrolling credits at their requested speed, color and size, pauses them in a hidden tab and reuses the active default font when only the size changes.
- The Web player now renders screen shake and message vibration. Consecutive flashes use their own colors and retire their temporary layers on completion or cancellation.
- Direct3D text rendering keeps the edges of scaled glyphs consistent when a restored scene loads characters in a different order.
- Windows can back up legacy saves close to the file path limit without overwriting existing backups.
- The bundled terminal now starts when an enclosing folder uses JavaScript modules.
- The Web player can start when a browser blocks site data. It reports storage failures and checks the last displayed save before loading, replacing or deleting it. Damaged slots require confirmation before removal.
- Changing one Web preference preserves unrelated settings already saved in another tab. Reset now persists the game's defaults.

### Changed

- On 2026-12-28, Caesura adopted the [MIT + No Capture License (MITNC-1.1)](LICENSE) for project-owned work it may license under these terms. The exclusions now depend on conduct. Previously distributed MITNC-1.0 copies and third-party licenses are unchanged.
- On 2026-12-21, the project announced that it would license its own code, documentation, examples and assets solely under the [MIT + NO CLAUDE License (MITNC-1.0)](https://github.com/caesura-team/Caesura-AmeKAG/blob/a94f1f82115ee2f7620d1acfcf9052be8205c86e/LICENSE). That notice covered Caesura and Studio, including all historical source revisions and release packages, starting with the tag-only `v1.0.0-alpha`. The project stopped offering the MIT license and withdrew prior MIT grants only to the extent permitted by applicable law. That [notice](README.md#许可证) superseded the previous supplemental offer. Original tags and packages are unchanged. Third-party components and assets retain their own licenses.

## [1.3.0]

### Added

- Exported games use a stable project ID to separate saves and settings. Keep the same ID when updating a game. Back up older projects and saves before migrating them.
- Native and Web players support custom title screens, save menus and galleries. The Web player supports offline reopening after the initial load.
- Studio 0.2.0 adds cross-chapter editing, character and asset references, multi-track previews, translation review and replayable route checks. The desktop authoring app is distributed separately from the engine packages.

### Changed

- Windows and Linux portable builds locate bundled resources relative to the executable when launched from another directory. Explicit resource roots still take precedence.
- The build center checks native and Web exports separately. Authors can verify offline updates and restore a previous player package.

### Fixed

- On Windows, Studio now waits for readers blocking replacement before checking the document revision. An intervening external edit is reported as a conflict.
- The macOS Finder app preserves the SDL Java sources needed for Android export. Packaging checks reject incomplete or unexpected files in that source tree.
- Web exports honor the project's language and keep choice input stable. Native games recognize theme metadata after a final jump.

## [1.2.1]

### Fixed

- The Apple Silicon disk image now opens to a single `Caesura.app` and an Applications shortcut. The app loads its own scripts, demo and CJK font even when launched from a different folder, and keeps saves and logs in Application Support.
- The macOS command-line kit falls back to the resources beside the executable when started outside a project. Explicit resource roots still take precedence.
- Package validation now checks the mounted application, its nested code and a relocated copy launched through macOS Launch Services. The bundle uses ad hoc signing and has no Apple notarization ticket.

## [1.2.0]

### Added

- Desktop Studio now runs KAG language services and the native debugger in the authoring window. Set conditional or inline breakpoints, inspect stack frames, watch variables and step back through recoverable commands.
- The story graph, timeline, character inspector and native stage follow the current source location. Authors can review a sprite move before applying it as one undoable edit.
- Studio adds split editing, cross-file replacement previews, Git operations, a permission-gated local terminal, draft recovery and offline export. The optional Code-OSS host shares the same KAG services.

### Changed

- The Web player fits the native 1920×1080 canvas to the browser and offers larger choice controls on touch screens. Check absolute coordinates in projects authored for the previous 1280×720 Web canvas.
- Apple player builds handle bundle resources and writable data separately. The build checks cover Metal assets and the iOS toolchain.

### Fixed

- Improved long-dialogue tokenization, conditional expressions, choice visibility and hot reload for Unicode filenames and missing optional directories.
- Windows saves recheck revisions when a file is briefly locked. Game exports exclude host tools and local caches from the Web runtime.

## [1.1.0]

### Added

- **Native visual novel flow**: title, new game, continue, settings, save selection and ending screens, with a playable First VN example.
- **Scripted effects**: BGM crossfade and timed scene blur on native and Web targets, with capability checks at runtime.
- **Cubism projects on Windows**: scripted motion and weighted expressions, plus save and rollback support for model declarations. Restored motions restart and expressions fade in again. Builds with Cubism include the D3D11 framework shaders.
- **Cubism on Linux and macOS**: SDK-enabled builds bind model textures to the OpenGL or Metal renderer and include its shaders in both engine and game-only packages.

- **Runnable validation evidence**: real-execution collectors, strict receipts/seed/source binding, and rejection of failed or missing runs (`54c537a6`), later extended into run/attempt-bound release dry-run input gates (`c9ab5858`).
- **Save, restore and rollback**: explicit save-state contracts, real cold-start restore, rollback safety points and side-effect cancellation (`b176a741`, `a5ba8c49`, `cd730f32`); rejected packages roll back to the previous known-good package.
- **Runtime lifecycle**: cancellable loads, atomic save replacement, job-completion barriers and safe engine teardown (`f9907fb5`, `d6692b4e`, `3f7e335b`).
- **Archive and distribution security**: host-selected CARC publisher trust plus allocation, bounds and concurrency hardening (`6efe18bc`, `1d9a71f1`); priority-ordered multi-CARC mounting and differential CARC patches.
- **Rendering evidence and effects**: D3D11/OpenGL 18-scene/82-image regression matrix, GPU-recovery and screenshot ownership, GL/Metal post-processing shader arrays (`c82a031d`, `6fee4957`, `7f02e25a`).
- **Input, audio and Web**: multi-pointer/gesture and IME/audio lifecycle ownership (`66bd645c`); Web audio envelopes and audio-clock waits (`c7471141`).
- **RPC and error outcomes**: runtime error presentation plus explicit RPC exit/timeout outcomes and owner-queue bounds (`c906ed1f`).
- **Target capabilities and controlled packages**: enforced target capability contracts (`9243e20d`); Windows ZIP, Linux TGZ/AppImage, macOS TGZ/DMG, Web ZIP and Pages tar built and validated as final packages with runtime receipts (`00944056`, `f779cc5d`, `59718416`).
- **Conditional platform lanes**: controlled Android compile and TEST-signed APK/AAB packages (`bbf78ddc`); the iOS compile probe was promoted to a hard gate (`0d6f4284`).
- **Cloud saves and optional SDKs**: explicit cloud prepare/read/history snapshots, immutable conflict observations, and local-save preservation when a registered Steam backend is unavailable (`7f09c75a`, `a1a516cb`, `b36aa8db`, `b470dece`).
- **Command contract audit**: per-name native evidence for 182 public/control/compatibility names, with 4 explicit refusals and 1 offline fallback recorded (see [2026-10-03-001](docs/plans/2026-10-03-001-command-native-audit-results.md)).
- **Platform status matrix**: evidence-HEAD drift gate and generated matrix refresh (`2be0c0e6`), keeping a single seven-tier platform-wording source of truth.

### Changed

- **Unified candidate CI**: 12-job run across three desktops (Debug and Release&Package), Web Final Package, iOS and Android probes, plus a release-input aggregate; 10 required producer jobs are bound to fixed artifact roles.
- **Release entry point**: `.github/workflows/release.yml` now performs a **Release input dry-run** only (`DRY_RUN_INPUTS_VERIFIED`, `release_ready=false`); it creates no GitHub release, uploads no release assets and deploys no Pages site.
- **Android/iOS CI status**: Android compile/package and the iOS compile probe are required gates instead of `continue-on-error` audits.
- **Web benchmarking**: story-throughput measurement moved to real Chromium, with validated font-resource reuse and startup-readiness retries (`b1a5b296`, `3aec41d4`).
- **Builds and packages**: source-built SDL3 in CI, explicit Linux EGL runtime dependency, macOS runtime-dependency relocation with TGZ/DMG lanes, and Unicode-path fixes for packaged runtime copies (`e5399223`, `a0d38919`).
- **Stricter failure semantics**: failed/skipped/cancelled/missing jobs, changed policy or source, version mismatch and substituted bytes now block the release dry-run; golden drivers no longer report `DONE` for command errors.
- **Bounded performance work**: validated-layer and backlog transfer, seen-scan, snapshot and rollback-capture reductions (`0ae83992`, `a699bc5c`, `094909fc`, `da2dae15`).
- **Docs and planning**: dated execution records retained per candidate; the platform matrix remains the single platform-wording source (AGENTS §12); this draft restarts versioned changelog maintenance after `v1.0.1`.

### Fixed

- **Packaged Studio** loads its browser assets through the engine's webroot override, including from non-ASCII Windows paths. The Connect button uses the browser's fetch receiver and RPC continues to require a bearer token.
- **KAG command contracts**: transition interruption, `[load]` restore lost after replay clicks, called-scene choices, `blt` fields/alias precedence, playback fade lifecycle, SE saturation, video entry, cache transactions and story recovery (`4e095830`, `5b9cc419`, `a4fdaab9`, `7ae0ace5`).
- **Live2D and SMA**: DLL unload access violation after device loss, explicit rejection of missing/corrupt SDK shaders, MAIN-view presentation, Cubism motion ownership transfer, voice-PCM mouth drive, and SMA default-view/opacity/skeleton-domain/tail-thread fixes (`5cbf2e8e`, `cce16914`, `91fbb0ac`, `7c23b22a`).
- **Runtime and saves**: coherent cold-start sessions, rollback presentation cleanup, cloud-chunk staging, correct-key encrypted load, and rollback to the previous package after a rejected package (`b176a741`, `cd730f32`, `766407a5`, `bef1a30b`).
- **Resource and audio leaks**: SoLoud resampler release on mixer re-initialization, owned Lua state destruction, and device voice-progress/solid-texture recovery (`8eba52fc`, `8b1312de`, `10089617`).
- **CI and validation stability**: macOS cleanup counter-proof timing, Linux Vite `/@fs` decoding, owned-browser startup readiness, platform-matrix evidence drift, Android slices upload paths and JDK input isolation (`3aec41d4`, `4a8b9284`, `2be0c0e6`, `c6cf2e10`, `877972de`).
- **Web runtime**: Service Worker takeover and offline package, root/subpath packaged smoke, loaded-save page waiting for input, repeated font decoding and the throughput measurement host (`f199950c`, `b1a5b296`).
- **Packaging**: macOS runtime-dependency relocation, Linux AppImage/TGZ lanes, Windows package static/runtime validation and Unicode paths (`e5399223`, `00944056`).
- **Release input gate**: exact-artifact authentication, CDP/offline controls, download-deadline accounting and Pages tar binding (`c9ab5858`, `59718416`, `0ce00398`, `63d5b58c`).
- **Tooling and docs**: clean generated markdown headers, ast-grep skill metadata without a BOM, and Unicode subprocess handling (`6f969dda`, `a2c585df`).

---

## [1.0.0] - 2026-08-25 (GA Release)

### Added
- **KAG Unified Semantic Layer (`scripts/kag/semantic.lua`)**: Single source of truth for `.ks` AST, control flow graph, translatable text, and diagnostics.
- **Direct AST Compilation (`scripts/kag/compiler.lua`)**: Compiler directly consumes AST models without redundant re-parsing.
- **Story Flow Graph Generator (`scripts/generate_story_flow.py`)**: Generates Mermaid diagrams, JSON topologies, and `--lint` diagnostics for broken jumps and orphan labels.
- **i18n Localization Pipeline (`scripts/extract_i18n.py`, `scripts/import_i18n.py`, `scripts/lint_i18n.py`)**: AST-driven extraction with deterministic hash keys, CSV/PO exports, and runtime dictionary compilation.
- **Unified Creator CLI (`scripts/caesura.py`)**: `create`, `doctor`, `flow`, `i18n`, `check`, and `build` commands.
- **Web Editor Story Map (`web/story-map.mjs`)**: Visual story branching graph in Web player/editor.
- **Live2D Extended Bindings**: `[live2d_motion]`, `[live2d_expression]`, and `[live2d_lip_sync]` command contracts.
- **CI/CD GA Pipeline (`.github/workflows/release.yml`)**: Multi-platform automated builds with SHA-256 integrity verification.

### Changed
- Refactored `scripts/generate_story_flow.py` and `scripts/extract_i18n.py` to eliminate regex-based semantic drift.
- Preloaded `kag.semantic` into engine sandbox rules (`scripts/kag/init.lua`).
- Updated `demo/example_game/` showcase with full 6-scene multi-branch storyline and 100% zh/en/ja translation coverage.

### Fixed
- Fixed UTF-8 string decoding issues in Windows subprocess calls across creator scripts.
- Clamped Live2D motion/expression/lip-sync parameters to valid ranges with graceful null-backend fallbacks.

---

## [1.0.0-rc.1] - 2026-08-24

### Added
- Multi-platform First-VN parity verification across Windows, Linux, Web, and Android.
- Android JNI IME input bridge with Japanese Romaji/Kana/Kanji conversion.
- Web PWA offline caching with Service Worker (`web/sw.js`).
- 16-module architectural coupling enforcement with CI gating.
- Full 1,052 C++ doctest suite with 385,299 assertions.
- 158 Lua test suites and 319 Web Vitest unit tests.

---

## Historical Releases & Evolution Rounds

### Round 101–127 — Productization & Steam SDK Integration
- **Web Editor expansion**: live syntax highlighting, scene outline, LSP diagnostics panel.
- **KAG3 ecosystem tooling**: `.xp3` archive parser and TLG5/6 image decoders.
- **Packaging & distribution**: `package_game.sh` one-click builds, Web baselines, CPack Release ZIP.
- **Cross-platform hardening**: Metal readiness, Android (NDK/arm64) build chain, CARC nonce-reuse detection.

### Round 81 — Editor live cross-referencing & Job exception isolation
- **Editor**: live engine position cross-reference in the scene outline.
- **Editor**: drive the live scene to a label via an eval jump.
- **Script**: LSP label rename across definition and navigation sites.
- **Script**: i18n plural tables, numeric formatting, and CLI round-trip.
- **Tests (C++)**: job exception isolation + engine lifecycle round-trip.

### Round 80 — Scene outline panel & LSP label rename
- **Editor**: scene outline parser and read-only panel wiring.
- **Script**: LSP label rename across definition + navigation sites.
- **Script**: i18n plural tables + numeric format + CLI round-trip.
- **Tests**: HTTP smoke over the round-71-80 command surface.

### Round 71–79 — KAG3 Compat & Advanced Control Flow
- **Script**: `ks_check` structural warnings, missing expression, duplicate params.
- **Script**: KAG3-compat command batch (arithmetic, character, text speed, effects, notify).
- **Web**: palette LUT binding, real i18n module, goto/i18n parity.

