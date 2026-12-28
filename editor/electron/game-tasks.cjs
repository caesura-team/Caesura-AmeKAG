const { execFile, spawn } = require('node:child_process')
const runFile = require('node:util').promisify(execFile)
const { createHash, randomUUID } = require('node:crypto')
const fs = require('node:fs/promises')
const { statSync } = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: pause } = require('node:timers/promises')
const { WorkspaceWorker, studioError } = require('./workspace.cjs')
const { StudioExportJobs } = require('./export-jobs.cjs')

const attemptName = /^caesura-preview-[A-Za-z0-9]{6}$/u
const mcpClients = new Set(['codex', 'cursor', 'vscode', 'claude', 'gemini', 'opencode',
  'opencode-v1', 'cline', 'roo', 'windsurf', 'json'])

async function previousAttempt(cache) {
  try {
    const entry = (await fs.readFile(path.join(cache, 'current'), 'utf8')).trim()
    const attempt = path.join(cache, entry)
    if (!attemptName.test(entry) || !(await fs.lstat(attempt)).isDirectory()) {
      throw studioError('PREVIEW_CACHE_INVALID', 'The previous preview location is invalid.')
    }
    return attempt
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

async function restorePreviewSaves(previous, game) {
  if (!previous) return
  const source = path.join(previous, 'game', 'saves')
  let names
  try {
    if (!(await fs.lstat(source)).isDirectory()) {
      throw studioError('PREVIEW_CACHE_INVALID', 'The previous preview save folder is invalid.')
    }
    names = await fs.readdir(source, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }
  const destination = path.join(game, 'saves')
  await fs.mkdir(destination, { recursive: true })
  for (const item of names) {
    if (!item.isFile() || !/^save_(?:[0-9]+|quick|auto)\.json$/u.test(item.name)) continue
    await fs.copyFile(path.join(source, item.name), path.join(destination, item.name))
  }
}

async function publishPreview(cache, attempt) {
  const temporary = path.join(cache, 'current-' + randomUUID())
  try {
    await fs.writeFile(temporary, path.basename(attempt), { flag: 'wx' })
    await fs.rename(temporary, path.join(cache, 'current'))
  } finally {
    await fs.unlink(temporary).catch(() => {})
  }
}

async function removeAttempt(cache, attempt) {
  if (attempt && path.dirname(path.resolve(attempt)) === path.resolve(cache) &&
      attemptName.test(path.basename(attempt))) {
    try {
      const parent = await fs.realpath(cache)
      const target = await fs.realpath(attempt)
      if (path.dirname(target) === parent && path.basename(target) === path.basename(attempt)) {
        await fs.rm(target, { recursive: true, force: true })
      }
    } catch { /* a later preview can still use the published attempt */ }
  }
}

function run(executable, args, cwd, { showWindow = false, env = process.env, input, signal, outputBytes } = {}) {
  signal?.throwIfAborted()
  const child = spawn(executable, args, {
    cwd, env, windowsHide: !showWindow, stdio: [input !== undefined || signal ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  })
  let logs = ''
  let stdout = ''
  let bytes = 0
  let oversized = false
  function collect(chunk) { logs = (logs + chunk).slice(-65536) }
  child.stdout.setEncoding('utf8').on('data', chunk => {
    collect(chunk)
    if (input === undefined || oversized) return
    stdout += chunk
    if (outputBytes !== undefined) bytes += Buffer.byteLength(chunk)
    if (outputBytes !== undefined ? bytes > outputBytes : stdout.length > 4 * 1024 * 1024) {
      oversized = true
      child.kill()
    }
  })
  child.stderr.setEncoding('utf8').on('data', collect)
  if (child.stdin) {
    child.stdin.on('error', () => { /* close status and stderr report tool failure */ })
    if (signal) {
      // The owner script keeps the CLI and its descendants isolated. Closing
      // only this pipe requests cancellation. Still await close before cleanup.
      const stop = () => child.stdin.end()
      signal.addEventListener('abort', stop, { once: true })
      child.once('close', () => signal.removeEventListener('abort', stop))
    } else child.stdin.end(input)
  }
  const closed = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', code => resolve({ code, logs, stdout, oversized }))
  })
  // A failure can arrive before the caller awaits startup or completion.
  closed.catch(() => {})
  return { child, closed, getLogs: () => logs }
}

async function stopGame(running) {
  const escalation = setTimeout(() => running.child.kill('SIGKILL'), 2500)
  try {
    running.child.kill()
    await running.closed.catch(() => {})
  } finally {
    clearTimeout(escalation)
  }
}

class StudioGameTasks {
  constructor(engineRoot, python, cache, node, engineBinary, verifyLaunch) {
    this.engineRoot = engineRoot
    this.python = python
    this.cache = cache
    this.node = node
    this.engineBinary = engineBinary
    this.verifyLaunch = verifyLaunch
    this.exportJobs = new StudioExportJobs((project, target, output) => this.#launchExport(project, target, output))
    this.active = null
    this.commands = new Set()
    this.captures = new Set()
    this.previewHistory = null
    this.warmCapture = null
    this.disposing = false
  }

  async createProject(destination, template, story, parentId) {
    if (!['blank', 'basic', 'showcase'].includes(template)) {
      throw studioError('INVALID_TEMPLATE', 'Choose a Studio project template.')
    }
    if (story !== undefined && (template !== 'basic' || typeof story !== 'string' ||
        !story.trim() || !story.isWellFormed() || story.includes('\0') || Buffer.byteLength(story) > 2 * 1024 * 1024)) {
      throw studioError('INVALID_STORY', '首幕内容无效，请检查台词与选项。')
    }
    const expected = parentId ? ['--expected-parent', parentId] : []
    return this.#cli(['create', '--template', template, '--out', destination, '--studio-json', ...expected, '--', path.basename(destination)],
      { createInput: JSON.stringify({ schema: 1, story }) })
  }

  async duplicateProject(project, destination, parentId) {
    if (parentId) {
      return this.#cli(['duplicate', project.root, '--out', destination, '--expected-parent', parentId,
        '--expected-source', project.folderId], { createInput: '' })
    }
    return this.#cli(['duplicate', project.root, '--out', destination])
  }

  async importKs(source, destination, parentId, fresh = false) {
    return this.#cli(['import-ks', source.root, '--out', destination, '--expected-parent', parentId,
      '--expected-source', source.folderId, ...(fresh ? ['--fresh'] : [])], { createInput: '' })
  }

  // The renderer selects a format and access mode. The host supplies both
  // paths and always passes --config so the CLI prints a snippet and exits.
  async mcpConfig(projects, id, client, writable) {
    if (!mcpClients.has(client) || typeof writable !== 'boolean') {
      throw studioError('INVALID_REQUEST', '请选择支持的客户端和权限。')
    }
    const currentRoot = async () => {
      const root = writable ? (await projects.writable(id)).folder.root : await projects.activeDirectory(id)
      if (this.disposing || projects.disposed) throw studioError('STALE_SESSION', '工程已关闭。')
      return root
    }
    const root = await currentRoot()
    const engine = this.#engine()
    if (!path.isAbsolute(root) || !path.isAbsolute(engine)) {
      throw studioError('INVALID_PATH', '无法核对当前工程或引擎路径。')
    }
    const args = ['mcp', '--project', root, '--engine', engine, '--config', client]
    if (writable) args.push('--write')
    let text
    try {
      const result = await this.#cli(args, {structuredOutput:true})
      if (!result.oversized && result.stdout.trim()) text = result.stdout
    } catch {
      // Never relay subprocess logs containing a previous session's paths.
    }
    if (await currentRoot() !== root) throw studioError('PROJECT_CHANGED', '请重新打开工程。')
    if (!text) throw studioError('MCP_CONFIG_FAILED', '未能生成配置，请检查随附的引擎与创作工具。')
    return text
  }

  startExport(session, project, target, output) {
    if (!project.entry || !/\.ksn?$/i.test(project.entry)) {
      throw studioError('INVALID_PROJECT', 'Select an entry scene before exporting.')
    }
    if (target === 'windows' && os.platform() !== 'win32') {
      throw studioError('TARGET_UNSUPPORTED', 'Windows export requires the Windows author package.')
    }
    return this.exportJobs.start(session, project, target, output)
  }

  exportStatus(session, id) {
    return this.exportJobs.status(session, id)
  }

  cancelExport(session, id) {
    return this.exportJobs.cancel(session, id)
  }

  async exportWindows(project, output) {
    return this.#waitLegacyExport(project, 'windows', output)
  }

  async exportNative(project, output) {
    return this.#waitLegacyExport(project, 'native', output)
  }

  async exportWeb(project, output) {
    return this.#waitLegacyExport(project, 'web', output)
  }

  async #waitLegacyExport(project, target, output) {
    const session = project.sessionId || 'internal'
    const started = this.startExport(session, project, target, output)
    const result = await this.exportJobs.wait(session, started.jobId)
    if (result.phase !== 'succeeded') {
      throw studioError(result.error?.code || 'CANCELLED',
        [result.error?.message || 'Export cancelled.', result.log.trim()].filter(Boolean).join('\n'))
    }
    return { output: result.output, log: result.log, artifacts: result.artifacts }
  }

  #launchExport(project, target, output) {
    const script = path.join(this.engineRoot, 'scripts', 'studio_export.py')
    // startExport reserves a job synchronously. Check the specific local
    // tools for this target before reserving it or spawning the CLI.
    const tools = [['Python', this.python], ['Lua', this.#lua()], ['studio_export.py', script]]
    if (target === 'web') tools.push(['Node.js', this.node])
    for (const [name, file] of tools) {
      if (!file || !path.isAbsolute(file) || !statSync(file, { throwIfNoEntry: false })?.isFile()) {
        throw studioError('TOOLS_NOT_FOUND', '缺少导出工具 ' + name)
      }
    }
    const env = { ...process.env, CAESURA_LUA: this.#lua(), CAESURA_NODE: this.node || '' }
    for (const name of ['NODE_OPTIONS', 'NODE_PATH', 'LUA_INIT', 'LUA_INIT_5_4', 'LUA_PATH', 'LUA_PATH_5_4',
      'LUA_CPATH', 'LUA_CPATH_5_4', 'CAESURA_RESOURCE_ROOT']) {
      delete env[name]
    }
    const args = ['-I', '-B', '-u', '-X', 'utf8', script,
      '--project', project.root, '--entry', project.entry, '--target', target, '--output', output]
    if (target !== 'web') args.push('--engine', this.#engine())
    return spawn(this.python, args, { cwd: this.engineRoot, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  }

  async sceneBoundaries(text, signature = false) {
    if (this.disposing) throw studioError('CANCELLED', 'Studio is closing.')
    const env = { ...process.env }
    for (const name of ['LUA_INIT', 'LUA_INIT_5_4', 'LUA_PATH', 'LUA_PATH_5_4', 'LUA_CPATH', 'LUA_CPATH_5_4']) {
      delete env[name]
    }
    const outlineArgs = [path.join(this.engineRoot, 'scripts', 'studio_scene_outline.lua')]
    if (signature) outlineArgs.push('--preview-signature')
    const command = run(this.#lua(), outlineArgs, this.engineRoot, {
      input: text, env,
    }).closed
    this.commands.add(command)
    const result = await command.finally(() => this.commands.delete(command))
    if (result.oversized) throw studioError('OUTLINE_TOO_LARGE', 'This scene has too many editable positions.')
    if (result.code !== 0) throw studioError('SCENE_PARSE_FAILED', result.logs.trim() || 'Unable to parse the scene.')
    try {
      return JSON.parse(result.stdout)
    } catch {
      throw studioError('INVALID_OUTLINE', 'The scene tool did not return a valid outline.')
    }
  }

  async checkProject(project, target) {
    if (target !== 'native' && target !== 'web') {
      throw studioError('TARGET_UNSUPPORTED', 'Choose a Native or Web diagnostic target.')
    }
    const args = ['diagnose', project.root, '--target', target]
    if (target === 'native') args.push('--engine', this.#engine())
    const { stdout } = await this.#cli(args, { structuredOutput: true })
    try {
      const report = JSON.parse(stdout)
      if (report.schema !== 1 || report.target !== target || !Array.isArray(report.diagnostics)) throw new Error()
      return report
    } catch {
      throw studioError('INVALID_DIAGNOSTICS', 'The author tool did not return a valid diagnostics report.')
    }
  }

  async localize(project, language, options = []) {
    if (typeof language !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,31}$/u.test(language) ||
        /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/iu.test(language)) {
      throw studioError('INVALID_LANGUAGE', '请输入有效的语言代码，例如 ja 或 fr-CA。')
    }
    const { stdout } = await this.#cli(['localize', project.root, '--language', language, ...options], { structuredOutput: true })
    try {
      const report = JSON.parse(stdout)
      if (report.schema !== 1 || report.language !== language || !Array.isArray(report.entries) ||
          !Array.isArray(report.issues) || typeof report.revision !== 'string') throw new Error()
      return report
    } catch {
      throw studioError('INVALID_TRANSLATIONS', 'The author tool did not return a valid translation report.')
    }
  }

  async assetReferences(project, asset, name, revision) {
    if (typeof asset !== 'string' || !asset.startsWith('assets/') ||
        (name !== undefined && typeof name !== 'string') ||
        (revision !== undefined && !/^[a-f0-9]{64}$/u.test(revision))) {
      throw studioError('INVALID_ASSET', '请选择工程内的素材。')
    }
    const args = ['asset-references', project.root, asset]
    if (name !== undefined) args.push('--rename=' + name)
    if (revision !== undefined) args.push('--apply', '--expected-revision', revision)
    const { stdout } = await this.#cli(args, { structuredOutput: true })
    try {
      const report = JSON.parse(stdout)
      if (report.schema !== 1 || !Array.isArray(report.references) ||
          !Array.isArray(report.unproven) || !Array.isArray(report.issues)) throw new Error()
      return report
    } catch {
      throw studioError('INVALID_REFERENCES', '素材工具返回的引用报告无效。')
    }
  }

  async startPreview(project) {
    if (this.active) throw studioError('PREVIEW_RUNNING', 'Close the current game before running another preview.')
    if (!/^[a-f0-9]{64}$/u.test(project.projectId)) throw studioError('INVALID_PROJECT', 'Preview requires an open Studio project.')
    const cache = path.join(this.cache, project.projectId)
    const preview = { cache, directory: null, published: false, running: null, stopped: false, finished: null,
      controller: new AbortController() }
    this.active = preview
    preview.prepared = this.#preparePreview(project, preview)
    return preview.prepared
  }

  async capturePreview(project, input) {
    if (this.disposing || this.captures.size) {
      throw studioError('PREVIEW_BUSY', 'Wait for the current frame capture to finish.')
    }
    let replay
    if (input) {
      const last = this.previewHistory
      if (!last || last.sessionId !== project.sessionId || last.projectId !== project.projectId || input.frameId !== last.frameId) {
        throw studioError('PREVIEW_INPUT_STALE', '请重新采集画面，再继续预览。')
      }
      if (Number.isInteger(input.stopAt) && input.stopAt > 0 && input.stopAt <= 65535) {
        replay = { fingerprint: last.fingerprint, clicks: last.clicks, stopAt: input.stopAt }
      } else {
        if (!Number.isInteger(input.x) || input.x < 0 || input.x >= last.logicalWidth ||
            !Number.isInteger(input.y) || input.y < 0 || input.y >= last.logicalHeight ||
            last.clicks.length >= 32) throw studioError('PREVIEW_INPUT_INVALID', '请选择画面内的位置，或从头预览。')
        replay = { fingerprint: last.fingerprint, clicks: [...last.clicks, { x: input.x, y: input.y }] }
      }
    }
    const capture = this.#capturePreview(project, replay).then(frame => {
      this.previewHistory = { frameId: frame.frameId, sessionId: project.sessionId, projectId: project.projectId,
        logicalWidth: frame.logicalWidth, logicalHeight: frame.logicalHeight,
        fingerprint: frame.fingerprint, clicks: replay?.clicks ?? [] }
      delete frame.fingerprint
      return frame
    })
    this.captures.add(capture)
    return capture.finally(() => this.captures.delete(capture))
  }

  async #capturePreview(project, replay) {
    if (this.verifyLaunch) await this.verifyLaunch(project)
    if (this.disposing) throw studioError('CANCELLED', 'Studio is closing.')
    await fs.mkdir(this.cache, { recursive: true })
    const snapshot = replay ? null : await this.#staticPreview(project)
    const previous = this.warmCapture
    this.warmCapture = null
    clearTimeout(previous?.expiry)
    const reusable = snapshot && previous && !previous.runtime.failure &&
      previous.projectRoot === project.root && previous.sessionId === project.sessionId &&
      previous.signature === snapshot.signature && previous.dependencies === snapshot.dependencies
    if (!reusable) await this.#releaseWarmCapture(previous)
    const attempt = reusable ? previous.attempt : await fs.mkdtemp(path.join(this.cache, 'caesura-preview-'))
    let runtime = reusable ? previous.runtime : undefined
    let keep
    try {
      const game = path.join(attempt, 'game')
      if (reusable) await fs.writeFile(previous.entry, snapshot.bytes)
      else await this.#buildPreview(project, game)
      if (this.disposing) throw studioError('CANCELLED', 'Studio is closing.')
      const buildInfo = JSON.parse(await fs.readFile(path.join(game, 'BUILD-INFO.json'), 'utf8'))
      const entry = path.resolve(game, buildInfo.entry_scene)
      const relativeEntry = path.relative(game, entry)
      if (!relativeEntry.startsWith('projects' + path.sep)) {
        throw studioError('PREVIEW_FAILED', 'The preview build has an invalid entry scene.')
      }
      const revision = createHash('sha256').update(await fs.readFile(entry)).digest('hex')
      const inventory = JSON.parse(await fs.readFile(path.join(game, '.caesura-output.json'), 'utf8'))
      const fingerprint = createHash('sha256').update(JSON.stringify(
        Object.entries(inventory.files).filter(([name]) => /^(projects|assets|scripts)\//u.test(name))
          .map(([name, digest]) => [name, name === buildInfo.entry_scene ? revision : digest]),
      )).digest('hex')
      if (replay && replay.fingerprint !== fingerprint) {
        throw studioError('PREVIEW_INPUT_STALE', '工程文件已改变，请从头预览。')
      }
      if (runtime) {
        const { result } = await runtime.request('eval', {
          code: "local k = require('kag_runner'); k.stop(); return k.start(" + JSON.stringify(buildInfo.entry_scene) + ")",
        })
        if (result !== 'true') throw studioError('PREVIEW_FAILED', 'The saved scene could not restart.')
      } else {
        const env = { ...process.env }
        delete env.CAESURA_RESOURCE_ROOT
        delete env.CAESURA_STUDIO_BREAK_TOKEN
        if (replay?.stopAt) env.CAESURA_STUDIO_BREAK_TOKEN = String(replay.stopAt)
        const child = spawn(this.#engine(game), ['--studio-preview-stdio', '--resolution', '1280x720'], {
          cwd: game, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
        })
        runtime = new WorkspaceWorker(child, { runtime: true })
        await runtime.request('ping')
      }
      for (const click of replay?.clicks ?? []) {
        if (!await this.#replayClick(runtime, click)) break
      }
      const { result: geometry } = await runtime.request('eval', {
        code: "local w, h = require('viewport').wh(); return tostring(w) .. 'x' .. tostring(h)",
      })
      const dimensions = /^(\d+)x(\d+)$/u.exec(geometry)
      if (!dimensions) throw studioError('PREVIEW_FAILED', 'The engine did not report the preview resolution.')
      const sceneContext = "local runner = require('kag_runner'); local ctx = runner.get_ctx(); " +
        "local paused = require('kag_debug').is_paused(); " +
        "local function revealed() return not ctx or ctx._choiceMode == true or not ctx.reveal or " +
        "require('kag.text_scene').get_state(ctx).reveal_chars >= ctx.reveal.total end; "
      const snapshotCode = "local layers = require('studio_preview_layers').snapshot(ctx); " +
        "return assert(require('capability_json').encode({scene=ctx and ctx.current_scene or '', " +
        "tokenIndex=ctx and ctx.token_index or 0, waiting=ctx and ctx.waiting_input == true or false, " +
        "pausedAt=ctx and paused and ctx._executing_index or 0, revealed=revealed(), anchors=layers}))"
      const revealCode = "if not paused and not revealed() then runner.on_click() end; "
      let frame, state, matched
      for (let attempt = 0; attempt < 4; attempt++) {
        // The scene can reach a text wait between requests. Read the reveal
        // state in the same request that finishes it before capturing.
        const before = await runtime.request('eval', { code: sceneContext + revealCode + snapshotCode })
        const captured = await runtime.request('getFrame', { w: 1280, h: 720 })
        frame = captured.frame
        const after = await runtime.request('eval', { code: sceneContext + snapshotCode })
        state = JSON.parse(before.result)
        matched = before.result === after.result
        if (matched && ((state.waiting && state.revealed) || state.pausedAt > 0)) break
      }
      if (!state.scene) throw studioError('PREVIEW_FAILED', 'The preview did not load a story.')
      const png = typeof frame === 'string' ? Buffer.from(frame, 'base64') : Buffer.alloc(0)
      if (png.length < 24 || png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
        throw studioError('PREVIEW_FAILED', 'The engine did not return a preview image.')
      }
      const current = snapshot && (reusable ? snapshot : await this.#staticPreview(project))
      if (current?.revision === revision && current.dependencies === snapshot.dependencies &&
          state.scene === buildInfo.entry_scene && matched && state.revealed && state.waiting && !this.disposing) {
        const parked = { projectRoot: project.root, sessionId: project.sessionId, attempt, entry, runtime,
          signature: snapshot.signature, dependencies: snapshot.dependencies, expiry: null }
        parked.expiry = setTimeout(() => {
          if (this.warmCapture !== parked) return
          this.warmCapture = null
          void this.#releaseWarmCapture(parked).catch(() => {})
        }, 10000)
        parked.expiry.unref()
        this.warmCapture = parked
        keep = true
      }
      return {
        frameId: randomUUID(), scene: state.scene, tokenIndex: state.tokenIndex,
        pausedAt: state.pausedAt, requestedStop: replay?.stopAt,
        source: project.entry, revision, fingerprint, logicalWidth: Number(dimensions[1]), logicalHeight: Number(dimensions[2]),
        anchors: matched && state.scene === buildInfo.entry_scene &&
          ((state.waiting && state.revealed) || state.pausedAt > 0) ? state.anchors : [],
        width: png.readUInt32BE(16), height: png.readUInt32BE(20), png: frame,
        reusedPreview: Boolean(reusable),
      }
    } finally {
      if (!keep) {
        await runtime?.close()
        await removeAttempt(this.cache, attempt)
      }
    }
  }

  async #releaseWarmCapture(parked) {
    if (!parked) return
    clearTimeout(parked.expiry)
    await parked.runtime.close()
    await removeAttempt(this.cache, parked.attempt)
  }

  async #staticPreview(project) {
    try {
      const items = await fs.readdir(project.root, { recursive: true, withFileTypes: true })
      if (items.length > 512) return null
      const dependencies = createHash('sha256')
      let bytes, total = 0
      const relative = item => path.relative(project.root, path.join(item.parentPath, item.name)).split(path.sep).join('/')
      for (const item of items.sort((a, b) => relative(a).localeCompare(relative(b)))) {
        const name = relative(item)
        if (name.startsWith('../') || !name) return null
        if (item.isDirectory()) continue
        if (!item.isFile() || (/\.(?:lua|ksn?)$/iu.test(name) && name !== project.entry && name !== 'entry.lua')) return null
        const filename = path.join(item.parentPath, item.name)
        const status = await fs.lstat(filename)
        total += status.size
        if (!status.isFile() || total > 16 * 1024 * 1024) return null
        const data = await fs.readFile(filename)
        if (name === 'entry.lua') {
          const templates = await Promise.all(['blank', 'basic', 'showcase'].map(template =>
            fs.readFile(path.join(this.engineRoot, 'tools', 'project_templates', template, 'entry.lua')).catch(() => null)))
          if (!templates.some(template => template?.equals(data))) return null
        }
        if (name === project.entry) bytes = data
        else dependencies.update(name + '\0').update(createHash('sha256').update(data).digest())
      }
      if (!bytes || bytes.byteLength > 2 * 1024 * 1024) return null
      const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      const { signature } = await this.sceneBoundaries(source, true)
      if (!Array.isArray(signature)) return null
      return { bytes, revision: createHash('sha256').update(bytes).digest('hex'),
        signature: JSON.stringify(signature), dependencies: dependencies.digest('hex') }
    } catch {
      // The ordinary isolated build handles anything outside the static fast path.
      return null
    }
  }

  async #replayClick(runtime, { x, y }) {
    const clickCode = [
      "local runner = require('kag_runner'); local ctx = runner.get_ctx()",
      "if require('kag_debug').is_paused() then return 'paused' end",
      "if not ctx or not ctx.waiting_input then return 'waiting' end",
      "if ctx.reveal and require('kag.text_scene').get_state(ctx).reveal_chars < ctx.reveal.total then runner.on_click() end",
      `_G._GAME_MOUSE_X = ${x}; _G._GAME_MOUSE_Y = ${y}`,
      "local click = _G._KAG_onClick",
      "if type(click) == 'function' then click() else runner.on_click() end",
      "return 'clicked'",
    ].join('\n')
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      const { result } = await runtime.request('eval', { code: clickCode })
      if (result === 'clicked') return true
      if (result === 'paused') return false
      await pause(35)
    }
    throw studioError('PREVIEW_REPLAY_FAILED', '预览在等待点之前停下。请检查前置剧情。')
  }

  #buildPreview(project, game, signal) {
    return this.#cli([
      'build', project.root, '--entry', project.entry, '--out', game,
      '--engine', this.#engine(), '--studio-preview',
    ], { signal })
  }

  async debugInputNames(project,signal) {
    const script = path.join(this.engineRoot,'scripts','studio_preview_build.py')
    const args = ['-I','-B','-X','utf8',script,'--input-names',project.root]
    const { stdout } = await runFile(this.python,args,{
      cwd:this.engineRoot,signal,windowsHide:true,timeout:30000,maxBuffer:4096,
    })
    return stdout.trim()
  }

  // Each debugger owns an unpublished build. Never import saves from the
  // interactive preview or promote a debugging session to the next preview.
  async startDebugRuntime(project, signal, profile = false, beforeLaunch) {
    if (this.verifyLaunch) await this.verifyLaunch(project)
    signal.throwIfAborted()
    await fs.mkdir(this.cache, { recursive: true })
    const directory = await fs.mkdtemp(path.join(this.cache, 'caesura-preview-'))
    const game = path.join(directory, 'game')
    let worker, closing
    const close = () => closing ??= (async () => {
      try { await worker?.close() }
      finally { await removeAttempt(this.cache, directory) }
    })()
    try {
      signal.throwIfAborted()
      await this.#buildPreview(project, game, signal)
      const info = JSON.parse(await fs.readFile(path.join(game, 'BUILD-INFO.json'), 'utf8'))
      if (this.disposing) throw studioError('CANCELLED', 'Studio is closing.')
      signal.throwIfAborted()
      // A packaged entry.lua runs before the first KAG breakpoint. A replay
      // must check the immutable build inputs before starting this process.
      if (beforeLaunch) await beforeLaunch({game,info})
      signal.throwIfAborted()
      const env = { ...process.env, CAESURA_STUDIO_BREAK_TOKEN: '1', CAESURA_STUDIO_PROFILE: profile ? '1' : '0' }
      delete env.CAESURA_RESOURCE_ROOT
      const child = spawn(this.#engine(game), ['--studio-preview-stdio', '--resolution', '1280x720'], {
        cwd: game, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      })
      worker = new WorkspaceWorker(child, { runtime: true })
      signal.addEventListener('abort', close, { once: true })
      await worker.request('ping')
      return { game, info, worker, close }
    } catch (error) {
      await close()
      throw error
    }
  }

  async #preparePreview(project, preview) {
    try {
      if (this.verifyLaunch) await this.verifyLaunch(project)
      if (preview.stopped) throw studioError('CANCELLED', 'Preview was stopped.')
      await fs.mkdir(preview.cache, { recursive: true })
      const previous = await previousAttempt(preview.cache)
      preview.directory = await fs.mkdtemp(path.join(preview.cache, 'caesura-preview-'))
      const game = path.join(preview.directory, 'game')
      await this.#buildPreview(project, game, preview.controller.signal)
      if (preview.stopped) throw studioError('CANCELLED', 'Preview was stopped.')
      await restorePreviewSaves(previous, game)
      if (preview.stopped) throw studioError('CANCELLED', 'Preview was stopped.')
      await publishPreview(preview.cache, preview.directory)
      preview.published = true
      await removeAttempt(preview.cache, previous)
      if (preview.stopped) throw studioError('CANCELLED', 'Preview was stopped.')
      const executable = this.#engine(game)
      // The game is already under its own asset root. The current-directory
      // entry also preserves native Unicode paths on Windows.
      const env = { ...process.env }
      delete env.CAESURA_RESOURCE_ROOT
      const running = run(executable, [], game, { showWindow: true, env })
      preview.running = running
      preview.finished = running.closed.finally(() => this.#cleanup(preview))
      preview.finished.catch(() => {})
      const ended = running.closed.then(() => {
        preview.exited = true
        if (preview.stopped) throw studioError('CANCELLED', 'Preview was stopped.')
        throw studioError('PREVIEW_FAILED', running.getLogs().trim() || 'The preview closed during startup.')
      })
      await Promise.race([ended, this.#waitForPreview(running, preview)])
      return { running: true }
    } catch (error) {
      await this.#cleanup(preview)
      throw error
    }
  }

  async #waitForPreview(running, preview) {
    // The opening menu must be usable even if the author never presses Start.
    // Wait for its first submitted frame, not the earlier package boot message.
    const ready = /^(?:\[KAG Runner\] Started|\[Player menu\] Title ready): [^\r\n]+\r?\n/mu
    const deadline = Date.now() + 20000
    while (Date.now() < deadline && !preview.stopped && !preview.exited) {
      if (ready.test(running.getLogs())) return
      await pause(50)
    }
    if (preview.stopped) throw studioError('CANCELLED', 'Preview was stopped.')
    if (!preview.exited) await stopGame(running)
    throw studioError('PREVIEW_FAILED', running.getLogs().trim() || 'The preview did not start a story or display its title menu.')
  }

  async stopPreview() {
    const preview = this.active
    if (!preview) return
    preview.stopped = true
    preview.controller.abort(studioError('CANCELLED', 'Preview was stopped.'))
    if (preview.running) {
      await stopGame(preview.running)
      await preview.finished.catch(() => {})
    } else {
      await preview.prepared.catch(() => {})
    }
  }

  async dispose() {
    this.disposing = true
    await Promise.allSettled([this.stopPreview(), this.exportJobs.dispose(), ...this.commands, ...this.captures])
    await this.#releaseWarmCapture(this.warmCapture)
    this.warmCapture = null
  }

  #engine(directory) {
    if (!directory && this.engineBinary) return this.engineBinary
    return path.join(directory ?? this.engineRoot, process.platform === 'win32' ? 'CaesuraAmeKAG.exe' : 'CaesuraAmeKAG')
  }

  #lua() {
    return path.join(this.engineRoot, 'external', 'lua', process.platform === 'win32' ? 'lua.exe' : 'lua')
  }

  async #cli(args, { structuredOutput = false, signal, createInput } = {}) {
    if (this.disposing) throw studioError('CANCELLED', 'Studio is closing.')
    const cli = path.join(this.engineRoot, 'scripts', signal ? 'studio_preview_build.py' : 'caesura.py')
    const lua = this.#lua()
    try {
      await Promise.all([fs.access(this.python), fs.access(cli), fs.access(lua)])
    } catch {
      throw studioError('TOOLS_NOT_FOUND', 'This Studio installation is missing the bundled author tools.')
    }
    if (this.disposing) throw studioError('CANCELLED', 'Studio is closing.')
    const command = run(this.python, ['-I', '-B', '-X', 'utf8', cli, ...args], this.engineRoot, {
      env: { ...process.env, CAESURA_LUA: lua, PYTHONUTF8: '1' },
      input: createInput ?? (structuredOutput ? '' : undefined), signal,
      // Match the bounded UTF-8 localization report, including its issue list.
      outputBytes: args[0] === 'localize' ? 8 * 1024 * 1024 : undefined,
    }).closed
    this.commands.add(command)
    const result = await command.finally(() => this.commands.delete(command))
    signal?.throwIfAborted()
    if (result.oversized && args[0] === 'localize') {
      throw studioError('TRANSLATION_REPORT_LIMIT', '翻译报告超过容量，请减少本次翻译条目后重试。')
    }
    if (createInput !== undefined) {
      let report
      try { report = JSON.parse(result.stdout.trim().split('\n').at(-1)) } catch { /* Incomplete response */ }
      if (result.code !== 0 || report?.ok !== true) {
        const known = ['INVALID_TEMPLATE', 'INVALID_STORY', 'INVALID_PROJECT_NAME', 'PROJECT_EXISTS', 'CREATE_FAILED',
          'KSN_CONFLICT', 'KSN_INVALID', 'PROJECT_CHANGED', 'LOCATION_CHANGED']
        if (report?.ok === false && known.includes(report.code) && typeof report.message === 'string') {
          throw studioError(report.code, report.message)
        }
        throw studioError('CREATE_FAILED', '无法确认新工程。请先核对保存位置与工具体检结果。')
      }
      return report
    }
    if (result.code !== 0) {
      throw studioError('BUILD_FAILED', result.logs.trim() || 'The author tool exited before completing.')
    }
    return result
  }

  async #cleanup(preview) {
    if (this.active === preview) this.active = null
    if (!preview.published) await removeAttempt(preview.cache, preview.directory)
  }
}

module.exports = { StudioGameTasks }
