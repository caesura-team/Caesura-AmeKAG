// The desktop bridge accepts project-relative, typed operations only. The
// renderer never chooses an executable, preview directory or Lua chunk.
const fs = require('node:fs/promises')
const path = require('node:path')
const { studioError } = require('./workspace.cjs')
const { buildIdentity,verifySource,readRoute,minimalRoute } = require('./debug-route.cjs')
const { readReplay,checkBuild,trustedBoot,replay } = require('./debug-replay.cjs')

const invalid = (message = '调试请求无效。') => studioError('INVALID_DEBUG_REQUEST', message)
const expired = () => studioError('STALE_SESSION', '当前调试会话已结束。')
const staleSource = () => studioError('STALE_SOURCE', '磁盘剧本已更改。请重新打开剧本，确认内容后再调试。')
const validString = (value, limit) => typeof value === 'string' && value.length <= limit && value.isWellFormed()
const positive = value => Number.isSafeInteger(value) && value > 0
const stopCommands = new Set(['continue', 'next', 'stepIn', 'stepOut', 'stepBack', 'reverseContinue'])

function validateFile(project, filename, scriptOnly = true) {
  if (!validString(filename, 4096) || (scriptOnly && !/\.ksn?$/i.test(filename)) ||
      !project.documents.includes(filename) || filename.split('/').some(part =>
        !part || part === '.' || part === '..' || /[\\:\x00-\x1f]/.test(part))) {
    throw invalid('请选择当前工程中的剧本。')
  }
  return path.join(project.root, filename)
}

function pointsFor(project, points, file) {
  if (!Array.isArray(points) || points.length > 1024) throw invalid('断点数量超出上限。')
  return points.map(point => {
    if (!point || (file && point.path !== file) || !positive(point.line) ||
        (point.column !== undefined && !positive(point.column)) ||
        (point.enabled !== undefined && typeof point.enabled !== 'boolean')) throw invalid()
    validateFile(project, point.path)
    const data = { path: point.path, line: point.line, column: point.column ?? 1, enabled: point.enabled !== false }
    for (const [key, limit] of [['condition', 512], ['hitCondition', 64], ['logMessage', 2048]]) {
      if (point[key] === undefined) continue
      if (!validString(point[key], limit)) throw invalid()
      if (point[key].trim()) data[key] = point[key]
    }
    return data
  })
}

function validateOptions(project, options) {
  if (!options || Object.keys(options).some(key =>
    !['stopOnEntry', 'breakOnError', 'breakpoints', 'revisions','trace','replay'].includes(key)) ||
    (options.replay !== undefined && (options.replay !== true || !options.trace)) ||
    typeof options.breakOnError !== 'boolean' || typeof options.stopOnEntry !== 'boolean' ||
    !Array.isArray(options.revisions) || options.revisions.length > project.documents.length) throw invalid()
  if (options.trace !== undefined && (!positive(options.trace?.seed) || options.trace.seed >= 2147483647 ||
      !positive(options.trace.maxBytes) || options.trace.maxBytes < 65536 || options.trace.maxBytes > 16777216 ||
      (options.trace.profile !== undefined && typeof options.trace.profile !== 'boolean') ||
      Object.keys(options.trace).some(key=>!['seed','maxBytes','profile'].includes(key)))) throw invalid()
  for (const doc of options.revisions) {
    validateFile(project, doc?.path, false)
    if (typeof doc.revision !== 'string' || !/^[a-f0-9]{64}$/.test(doc.revision)) throw invalid()
  }
  return pointsFor(project, options.breakpoints)
}

class StudioTools {
  constructor({ professional, tasks, projects, publish, checkDebug, chooseReplay }) {
    this.professional = professional
    this.tasks = tasks
    this.projects = projects
    this.publish = publish
    this.checkDebug = checkDebug
    this.chooseReplay = chooseReplay
    this.checking = null
    this.languages = new Map()
    this.run = undefined
  }

  async language(id, input) {
    const { workspace } = this.projects.require(id)
    if (!this.languages.has(id)) {
      const { StudioLanguage } = require(path.join(this.professional, 'language.cjs'))
      this.languages.set(id, new StudioLanguage(this.tasks().engineRoot))
    }
    const result = await this.languages.get(id).query(workspace, input)
    this.projects.require(id)
    return result
  }

  cancelIndex(id) {
    this.projects.require(id)
    this.languages.get(id)?.cancelIndex()
    return true
  }

  async retire(id) {
    if (this.checking?.id === id) this.checking = null
    const language = this.languages.get(id)
    this.languages.delete(id)
    const run = this.run
    const pending = [language?.dispose()]
    if (run?.sessionId === id) pending.push(run.stop())
    await Promise.allSettled(pending)
  }

  async start(id, runId, options) {
    const { workspace } = this.projects.require(id)
    if (this.run || this.checking) throw studioError('DEBUG_RUNNING', '请先结束当前调试。')
    if (typeof runId !== 'string' || !/^[0-9a-f-]{36}$/i.test(runId)) throw invalid()
    const points = validateOptions(workspace, options)
    let receipt
    if (this.checkDebug || options.replay) {
      const pending = this.checking = { id, runId }
      try {
        if (this.checkDebug) await this.checkDebug()
        if (this.checking !== pending || this.projects.require(id).workspace.entry !== workspace.entry) throw expired()
        if (options.replay) {
          if (!this.chooseReplay) throw invalid()
          const selected = await this.chooseReplay()
          if (this.checking !== pending) throw expired()
          if (!selected) throw studioError('CANCELLED','已取消路线选择。')
          receipt = await readReplay(selected)
          if (receipt.maxBytes > options.trace.maxBytes) throw studioError('INVALID_REPLAY','此路线超过当前调试内存上限。')
          if (this.checking !== pending || this.projects.require(id).workspace.entry !== workspace.entry) throw expired()
        }
      } finally {
        if (this.checking === pending) this.checking = null
      }
    }
    const { KagDebugSession } = require(path.join(this.professional, 'session.cjs'))
    const run = new DesktopDebugRun(this, workspace, runId, KagDebugSession)
    this.run = run
    try {
      await run.start(options, points, receipt)
      return { runId }
    } catch (error) {
      // A failed launch also aborts the player's transport. Keep its actual
      // error unless Studio explicitly stopped or retired the request.
      const cancelled = receipt && run.stopRequested
      await run.stop()
      if (cancelled) throw studioError('CANCELLED','已停止路线回放。')
      throw error
    }
  }

  async command(id, runId, input) {
    this.projects.require(id)
    if (this.checking?.id === id && this.checking.runId === runId && input?.command === 'stop') {
      this.checking = null
      return null
    }
    const run = this.run
    if (!run || run.sessionId !== id || run.id !== runId) throw expired()
    if (input?.command === 'stop') return run.stop()
    if (!run.ready || run.core.closing) throw invalid('调试器尚未就绪。')
    return run.command(input)
  }
}

class DesktopDebugRun {
  constructor(owner, project, id, Session) {
    this.owner = owner
    this.project = project
    this.sessionId = project.sessionId
    this.id = id
    this.seq = 0
    this.points = new Map()
    this.core = new Session({
      ensure: () => this.ensure(),
      launch: async signal => {
        this.ensure()
        const tasks = owner.tasks()
        const runtime = await tasks.startDebugRuntime(project, signal,this.profile,
          this.receipt ? build => checkBuild(this,this.receipt,build) : undefined)
        return { ...runtime, engine: tasks.engineRoot, root: project.root }
      },
      onEvent: (type, body) => this.onEvent(type, body),
      points: file => this.points.get(this.relative(file)) ?? [],
      addPoint: async (file, line, column) => {
        const name = this.relative(file)
        await this.bind(name, [...(this.points.get(name) ?? []), { path: name, line, column, enabled: true }])
      },
      removePoint: async point => {
        await this.bind(point.path, this.points.get(point.path).filter(item => item !== point))
      },
      reveal: (file, line, column) => this.emit('navigate', { path: this.relative(file), line, column }),
      preview: {
        show: (png, _waiting, visual) => this.emit('frame', { png, visual }),
        update: visual => this.emit('frame', { visual }),
        running: () => this.emit('running'),
        canSample: () => true,
        dispose() {},
      },
    })
  }

  ensure() {
    if (this.owner.run !== this || this.core.closing) throw expired()
    this.owner.projects.require(this.sessionId)
  }

  relative(file) {
    const name = path.relative(this.project.root, file).split(path.sep).join('/')
    validateFile(this.project, name)
    return name
  }

  emit(kind, details = {}) {
    if (this.owner.run !== this) return
    this.owner.publish({ ...details, kind, seq: ++this.seq, sessionId: this.sessionId, runId: this.id })
  }

  onEvent(type, body) {
    if (type === 'terminated') {
      this.ready = false
      this.emit('ended')
      if (this.owner.run === this) this.owner.run = undefined
    } else if (type === 'output') {
      this.emit('output', { text: body.output, error: body.category === 'stderr',
        path: body.source?.path && this.relative(body.source.path), line: body.line, column: body.column })
    } else if (type === 'stopped') {
      this.pauseId = this.core.snapshot.frames[0].id
      this.emit('stopped', { pauseId: this.pauseId, reason: body.reason, description: body.description })
    } else if (type === 'continued') this.pauseId = undefined
    else if (type === 'invalidated') this.emit('variables')
  }

  async start(options, points, receipt) {
    this.receipt = receipt
    this.profile = options.trace?.profile === true
    await this.core.request('launch', { stopOnEntry: options.stopOnEntry })
    this.ensure()
    // Refuse to bind an editor's old line numbers to a newer disk copy.
    const { game, info } = this.core.session
    const ledger = JSON.parse(await fs.readFile(path.join(game, '.caesura-output.json'), 'utf8'))
    this.revisions = ledger.files
    if (options.trace) {
      const settings = receipt ?? options.trace
      this.recording = {seed:settings.seed,maxBytes:settings.maxBytes}
      this.identity = buildIdentity(this)
      this.bootSupported = await trustedBoot(this.owner.tasks().engineRoot,this.core.session,this.identity)
      await this.core.sendData('enableRoute',this.recording)
    }
    for (const { path: name, revision } of options.revisions) {
      if (ledger.files['projects/' + info.game + '/' + name] !== revision) throw staleSource()
    }
    const target = receipt && await this.core.serial(()=>replay(this,receipt))
    this.receipt = undefined
    const byFile = new Map()
    for (const point of points) {
      if (!byFile.has(point.path)) byFile.set(point.path, [])
      byFile.get(point.path).push(point)
    }
    for (const [name, group] of byFile) await this.bind(name, group)
    await this.core.request('setExceptionBreakpoints', { filters: options.breakOnError ? ['kag'] : [] })
    this.ensure()
    this.ready = true
    if (target) await this.core.serial(()=>this.core.acceptReplay(target))
    else await this.core.request('configurationDone')
  }

  async bind(name, points) {
    this.ensure()
    const file = validateFile(this.project, name)
    const active = points.filter(p => p.enabled)
    const results = await this.core.bind(file, active)
    this.ensure()
    let index = 0
    const resolved = points.map(p => {
      if (!p.enabled) return p
      const { verified, message } = results[index++]
      return { ...p, verified, message }
    })
    this.points.set(name, resolved)
    this.emit('bindings', { path: name, points: resolved })
    this.core.visual.refreshPoints()
    if (this.core.visual.state) this.core.preview.update(this.core.visual.state)
  }

  async stop() {
    this.stopRequested = true
    this.ready = false
    await this.core.dispose()
  }

  async plan(input) {
    const view = this.core.visual.state
    const pause = this.core.snapshot
    const actor = view?.actors.find(item => item.key === input.key)
    if (!actor?.editable || view.revision !== input.revision || !pause || view.waiting || view.running ||
        view.reason === 'exception') throw expired()
    const { planPlacement, planPlacements } = require(path.join(this.owner.professional, 'placement.cjs'))
    if (input.targets !== undefined && input.targets?.[0]?.key !== input.key) throw invalid()
    const plan = input.targets === undefined
      ? await planPlacement(this.core.session, this.core.files, actor, this.core.cancel.signal)
      : await planPlacements(this.core.session, this.core.files, view, input.targets, this.core.cancel.signal)
    validateFile(this.project, plan.path)
    const disk = await this.owner.projects.read(this.sessionId, plan.path)
    this.ensure()
    if (this.core.visual.state !== view || this.core.snapshot !== pause || plan.revision !== disk.revision ||
        this.revisions['projects/' + this.core.session.info.game + '/' + plan.path] !== plan.revision ||
        !await this.core.visual.matches(view)) throw staleSource()
    this.ensure()
    return plan
  }

  async command(input) {
    const { command, pauseId } = input ?? {}
    if (command === 'pause') return this.core.request('pause')
    if (command === 'points') {
      validateFile(this.project, input.path)
      const points = pointsFor(this.project, input.points, input.path)
      // Serialize with stepping as a single source-set replacement.
      return this.core.serial(() => this.bind(input.path, points))
    }
    if (command === 'exceptions' && typeof input.enabled === 'boolean') {
      return this.core.request('setExceptionBreakpoints', { filters: input.enabled ? ['kag'] : [] })
    }
    if (command === 'select') {
      const file = validateFile(this.project, input.path)
      if (!positive(input.line) || !positive(input.column)) throw invalid()
      this.core.visual.select(file, input.line, input.column)
      return
    }
    if (command === 'stage') {
      const action = input.action
      if (!positive(action?.revision)) throw invalid()
      if (action.action === 'input') return this.core.request('caesuraInput', action)
      if (!validString(action.key, 64)) throw invalid()
      if (action.action === 'apply') return this.core.serial(() => this.plan(action))
      if (!['adjust', 'reveal', 'breakpoint'].includes(action.action)) throw invalid()
      return this.core.request('caesuraVisualAction', action)
    }
    if (!positive(pauseId) || pauseId !== this.pauseId) throw expired()
    // Check again inside the runtime queue: the user can resume while a
    // variables or expression request is still crossing the IPC boundary.
    return this.core.serial(async () => {
      if (pauseId !== this.pauseId || !this.core.snapshot) throw expired()
      if (command === 'route') return readRoute(this)
      if (command === 'rewindChoice' || command === 'failureRoute' ||
          (this.recording && (command === 'stepBack' || command === 'reverseContinue'))) {
        if (!this.recording) throw invalid()
        await verifySource(this)
        if (command === 'failureRoute') return minimalRoute(await readRoute(this))
        if (command === 'rewindChoice') {
          if (!positive(input.choiceId) || (await readRoute(this)).choiceId !== input.choiceId) throw expired()
          return this.core.execute('rewindChoice',{choiceId:input.choiceId})
        }
      }
      if (stopCommands.has(command)) return this.core.execute(command, {})
      switch (command) {
        case 'stack': {
          const { stackFrames } = await this.core.stack({})
          return stackFrames.map(frame => {
            const file = frame.source?.path && this.relative(frame.source.path)
            return { id: frame.id, name: frame.name, path: file, line: frame.line, column: frame.column,
              revision: file && this.revisions['projects/' + this.core.session.info.game + '/' + file] }
          })
        }
        case 'scopes':
          if (positive(input.frameId)) return this.core.paused().scopes(input.frameId)
          break
        case 'variables':
          if (positive(input.variablesReference)) return this.core.paused().variables(input.variablesReference)
          break
        case 'evaluate':
          if (positive(input.frameId) && validString(input.expression, 512)) {
            return this.core.paused().evaluate(input)
          }
          break
        case 'setVariable':
          if (positive(input.variablesReference) && validString(input.name, 256) && validString(input.value, 512)) {
            return this.core.execute(command, { variablesReference: input.variablesReference, name: input.name, value: input.value })
          }
          break
        case 'setExpression':
          if (positive(input.frameId) && validString(input.expression, 512) && validString(input.value, 512)) {
            return this.core.execute(command, { frameId: input.frameId, expression: input.expression, value: input.value })
          }
          break
        case 'watchData': {
          if (!Array.isArray(input.paths) || input.paths.length > 64 || !positive(input.frameId)) throw invalid()
          const breakpoints = input.paths.map(name => {
            if (!validString(name, 512)) throw invalid()
            const { dataId, description } = this.core.dataInfo({ frameId: input.frameId, name })
            if (!dataId) throw invalid(description)
            return { dataId, accessType: 'write' }
          })
          return this.core.watch(breakpoints)
        }
      }
      throw invalid()
    })
  }
}
module.exports = { StudioTools }
