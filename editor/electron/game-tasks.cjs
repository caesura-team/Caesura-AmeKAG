const { spawn } = require('node:child_process')
const { createHash, randomUUID } = require('node:crypto')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: pause } = require('node:timers/promises')
const { WorkspaceWorker, studioError } = require('./workspace.cjs')

const attemptName = /^caesura-preview-[A-Za-z0-9]{6}$/u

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

function run(executable, args, cwd, { showWindow = false, env = process.env, input } = {}) {
  const child = spawn(executable, args, {
    cwd, env, windowsHide: !showWindow, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
  })
  let logs = ''
  let stdout = ''
  let oversized = false
  function collect(chunk) { logs = (logs + chunk).slice(-65536) }
  child.stdout.setEncoding('utf8').on('data', chunk => {
    collect(chunk)
    if (input === undefined || oversized) return
    stdout += chunk
    if (stdout.length > 4 * 1024 * 1024) {
      oversized = true
      child.kill()
    }
  })
  child.stderr.setEncoding('utf8').on('data', collect)
  if (input !== undefined) {
    child.stdin.on('error', () => { /* close status and stderr report tool failure */ })
    child.stdin.end(input)
  }
  const closed = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', code => resolve({ code, logs, stdout, oversized }))
  })
  // A failure can arrive before the caller awaits startup or completion.
  closed.catch(() => {})
  return { child, closed, getLogs: () => logs }
}

class StudioGameTasks {
  constructor(engineRoot, python, cache, node) {
    this.engineRoot = engineRoot
    this.python = python
    this.cache = cache
    this.node = node
    this.active = null
    this.commands = new Set()
    this.captures = new Set()
    this.disposing = false
  }

  async createProject(destination, template) {
    if (!['blank', 'basic', 'showcase'].includes(template)) {
      throw studioError('INVALID_TEMPLATE', 'Choose a Studio project template.')
    }
    return this.#cli(['create', path.basename(destination), '--template', template, '--out', destination])
  }

  async exportWindows(project, output) {
    if (os.platform() !== 'win32') {
      throw studioError('TARGET_UNSUPPORTED', 'Windows export requires the Windows author package.')
    }
    const result = await this.#cli([
      'package', project.root, '--target', 'windows', '--entry', project.entry,
      '--out', output, '--engine', this.#engine(),
    ])
    return { output, log: result.logs }
  }

  async exportWeb(project, output) {
    try {
      await Promise.all([
        fs.access(this.node),
        fs.access(path.join(this.engineRoot, 'web', 'dist', 'capabilities-build.json')),
      ])
    } catch {
      throw studioError('TOOLS_NOT_FOUND', 'This Studio installation is missing the offline Web player or author tools.')
    }
    const result = await this.#cli([
      'package', project.root, '--target', 'web', '--entry', project.entry,
      '--offline', '--output-root', output,
    ], { CAESURA_NODE: this.node })
    return { output, log: result.logs }
  }

  async sceneBoundaries(text) {
    if (this.disposing) throw studioError('CANCELLED', 'Studio is closing.')
    const env = { ...process.env }
    for (const name of ['LUA_INIT', 'LUA_INIT_5_4', 'LUA_PATH', 'LUA_PATH_5_4', 'LUA_CPATH', 'LUA_CPATH_5_4']) {
      delete env[name]
    }
    const command = run(this.#lua(), [path.join(this.engineRoot, 'scripts', 'studio_scene_outline.lua')], this.engineRoot, {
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

  async startPreview(project) {
    if (this.active) throw studioError('PREVIEW_RUNNING', 'Close the current game before running another preview.')
    if (!/^[a-f0-9]{64}$/u.test(project.projectId)) throw studioError('INVALID_PROJECT', 'Preview requires an open Studio project.')
    const cache = path.join(this.cache, project.projectId)
    const preview = { cache, directory: null, published: false, running: null, stopped: false, finished: null }
    this.active = preview
    preview.prepared = this.#preparePreview(project, preview)
    return preview.prepared
  }

  async capturePreview(project) {
    if (this.disposing || this.captures.size) {
      throw studioError('PREVIEW_BUSY', 'Wait for the current frame capture to finish.')
    }
    const capture = this.#capturePreview(project)
    this.captures.add(capture)
    return capture.finally(() => this.captures.delete(capture))
  }

  async #capturePreview(project) {
    await fs.mkdir(this.cache, { recursive: true })
    const attempt = await fs.mkdtemp(path.join(this.cache, 'caesura-preview-'))
    let runtime
    try {
      const game = path.join(attempt, 'game')
      await this.#buildPreview(project, game)
      if (this.disposing) throw studioError('CANCELLED', 'Studio is closing.')
      const buildInfo = JSON.parse(await fs.readFile(path.join(game, 'BUILD-INFO.json'), 'utf8'))
      const entry = path.resolve(game, buildInfo.entry_scene)
      const relativeEntry = path.relative(game, entry)
      if (!relativeEntry.startsWith('projects' + path.sep)) {
        throw studioError('PREVIEW_FAILED', 'The preview build has an invalid entry scene.')
      }
      const revision = createHash('sha256').update(await fs.readFile(entry)).digest('hex')
      const env = { ...process.env }
      delete env.CAESURA_RESOURCE_ROOT
      const child = spawn(this.#engine(game), ['--studio-preview-stdio', '--resolution', '1280x720'], {
        cwd: game, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      })
      runtime = new WorkspaceWorker(child, { runtime: true })
      await runtime.request('ping')
      const { state } = await runtime.request('getState')
      if (!state?.scene) throw studioError('PREVIEW_FAILED', 'The preview did not load a story.')
      const { result: geometry } = await runtime.request('eval', { code: [
        "local k = require('kag_runner'); local ctx = k.get_ctx()",
        "if ctx and ctx.reveal and require('kag.text_scene').get_state(ctx).reveal_chars < ctx.reveal.total then k.on_click() end",
        "local w, h = require('viewport').wh(); return tostring(w) .. 'x' .. tostring(h)",
      ].join('\n') })
      const dimensions = /^(\d+)x(\d+)$/u.exec(geometry)
      if (!dimensions) throw studioError('PREVIEW_FAILED', 'The engine did not report the preview resolution.')
      const { frame } = await runtime.request('getFrame', { w: 1280, h: 720 })
      const png = typeof frame === 'string' ? Buffer.from(frame, 'base64') : Buffer.alloc(0)
      if (png.length < 24 || png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
        throw studioError('PREVIEW_FAILED', 'The engine did not return a preview image.')
      }
      return {
        frameId: randomUUID(), scene: state.scene, tokenIndex: state.token_index,
        source: project.entry, revision, logicalWidth: Number(dimensions[1]), logicalHeight: Number(dimensions[2]),
        width: png.readUInt32BE(16), height: png.readUInt32BE(20), png: frame,
      }
    } finally {
      await runtime?.close()
      await removeAttempt(this.cache, attempt)
    }
  }

  #buildPreview(project, game) {
    return this.#cli([
      'build', project.root, '--entry', project.entry, '--out', game,
      '--engine', this.#engine(),
    ])
  }

  async #preparePreview(project, preview) {
    try {
      await fs.mkdir(preview.cache, { recursive: true })
      const previous = await previousAttempt(preview.cache)
      preview.directory = await fs.mkdtemp(path.join(preview.cache, 'caesura-preview-'))
      const game = path.join(preview.directory, 'game')
      await this.#buildPreview(project, game)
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
        throw studioError('PREVIEW_FAILED', running.getLogs().trim() || 'The preview closed during startup.')
      })
      await Promise.race([ended, this.#waitForStory(running, preview)])
      return { running: true }
    } catch (error) {
      await this.#cleanup(preview)
      throw error
    }
  }

  async #waitForStory(running, preview) {
    const deadline = Date.now() + 20000
    while (Date.now() < deadline && !preview.stopped && !preview.exited) {
      if (running.getLogs().includes('[KAG Runner] Started:')) return
      await pause(50)
    }
    if (preview.stopped) throw studioError('CANCELLED', 'Preview was stopped.')
    if (!preview.exited) running.child.kill()
    await running.closed.catch(() => {})
    throw studioError('PREVIEW_FAILED', running.getLogs().trim() || 'The preview did not start a story.')
  }

  async stopPreview() {
    const preview = this.active
    if (!preview) return
    preview.stopped = true
    if (preview.running) {
      preview.running.child.kill()
      await preview.finished.catch(() => {})
    } else {
      await preview.prepared.catch(() => {})
    }
  }

  async dispose() {
    this.disposing = true
    await Promise.allSettled([this.stopPreview(), ...this.commands, ...this.captures])
  }

  #engine(directory = this.engineRoot) {
    return path.join(directory, process.platform === 'win32' ? 'CaesuraAmeKAG.exe' : 'CaesuraAmeKAG')
  }

  #lua() {
    return path.join(this.engineRoot, 'external', 'lua', process.platform === 'win32' ? 'lua.exe' : 'lua')
  }

  async #cli(args, tools = {}) {
    if (this.disposing) throw studioError('CANCELLED', 'Studio is closing.')
    const cli = path.join(this.engineRoot, 'scripts', 'caesura.py')
    const lua = this.#lua()
    try {
      await Promise.all([fs.access(this.python), fs.access(cli), fs.access(lua)])
    } catch {
      throw studioError('TOOLS_NOT_FOUND', 'This Studio installation is missing the bundled author tools.')
    }
    if (this.disposing) throw studioError('CANCELLED', 'Studio is closing.')
    const command = run(this.python, ['-I', '-B', '-X', 'utf8', cli, ...args], this.engineRoot, {
      env: { ...process.env, ...tools, CAESURA_LUA: lua, PYTHONUTF8: '1' },
    }).closed
    this.commands.add(command)
    const result = await command.finally(() => this.commands.delete(command))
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
