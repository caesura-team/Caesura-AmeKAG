const fs = require('node:fs/promises')
const path = require('node:path')
const { Snapshot, breakpoints, sourceFiles, positions, parseSnapshot } = require('./debug-model.cjs')
const { VisualSession } = require('./debug-visual.cjs')
const { compileExpression, evaluateExpression } = require('./debug-expression.cjs')

const control = "return require('kag_debug').studio."

async function sessionCode(engine) {
  const read = name => fs.readFile(path.join(__dirname, name + '.lua'), 'utf8')
  let code = await read('debug-session')
  for (const [file,name] of [['studio_route_random','route_random'],['studio_route_guard','replay_guard']]) {
    const body = await fs.readFile(path.join(engine,'scripts',file+'.lua'),'utf8')
    code = code.replace('-- #include '+file, () => 'local '+name+' = (function()\n'+body+'\nend)()')
  }
  for (const [name, variable] of [['debug-stage', 'stage'], ['debug-route','route'], ['debug-history', 'history'], ['debug-breakpoints', 'rules']]) {
    const body = await read(name)
    code = code.replace('-- #include ' + name, () => 'local ' + variable + ' = (function()\n' + body + '\nend)()')
  }
  return code
}

// The debugger owns exactly one native player and serializes every operation
// on its private stdio pipe. Hosts supply file navigation and presentation.
// No editor API, transport socket or project-authored launch command is needed.
class KagDebugSession {
  constructor(host) {
    this.host = host
    this.preview = host.preview
    this.nextId = 0
    this.queue = Promise.resolve()
    this.cancel = new AbortController()
    this.bound = new Map()
    this.dataPaths = new Map()
    this.breakOnError = true
    this.visual = new VisualSession(host, this)
  }

  event(type, body) {
    if (!this.closing || type === 'terminated' || type === 'output') this.host.onEvent(type, body)
  }

  // Poll failures end a session. A rejected interactive request (e.g. an
  // invalid expression or a rewind across a barrier) leaves it usable.
  enqueue(operation) {
    this.queue = this.queue.then(async () => {
      if (!this.closing) await operation()
    }).catch(error => this.finish(error))
  }

  request(command, args = {}) {
    if (command === 'disconnect' || command === 'terminate') return this.finish()
    return this.serial(async () => {
      try { return await this.execute(command, args) }
      catch (error) {
        if (command === 'launch' || command === 'configurationDone') await this.finish(error)
        throw error
      }
    })
  }

  serial(action) {
    const operation = this.queue.then(() => {
      if (this.closing) throw new Error('KAG debug session closed.')
      this.host.ensure()
      return action()
    })
    this.queue = operation.catch(() => {})
    return operation
  }

  async execute(command, args) {
    switch (command) {
      case 'initialize':
        return { supportsConfigurationDoneRequest: true, supportsTerminateRequest: true,
          supportsConditionalBreakpoints: true, supportsHitConditionalBreakpoints: true,
          supportsLogPoints: true, supportsDataBreakpoints: true, supportsStepBack: true,
          supportsSetVariable: true, supportsSetExpression: true, supportsExceptionInfoRequest: true,
          exceptionBreakpointFilters: [{ filter: 'kag', label: 'KAG 指令异常', default: true }],
          supportsEvaluateForHovers: true }
      case 'launch': {
        if (this.starting) throw new Error('KAG debugger already started.')
        this.starting = Promise.resolve().then(() => this.host.launch(this.cancel.signal))
        this.session = await this.starting
        this.cancel.signal.throwIfAborted()
        this.host.ensure()
        this.files = sourceFiles(this.session.root, this.session.info)
        if (await this.evaluateLua(await sessionCode(this.session.engine)) !== 'ready') throw new Error('KAG debugger startup failed.')
        this.stopOnEntry = args.stopOnEntry === true
        this.session.worker.closed.then(() => {
          if (!this.closing) void this.finish(new Error('KAG preview exited unexpectedly.'))
        })
        this.event('initialized')
        return
      }
      case 'setBreakpoints':
        return { breakpoints: await this.bind(args.source?.path, args.breakpoints ?? []) }
      case 'setExceptionBreakpoints':
        this.breakOnError = args.filters.includes('kag')
        return { breakpoints: args.filters.map(filter => ({ verified: filter === 'kag' })) }
      case 'exceptionInfo':
        if (!this.exception) throw new Error('No current KAG exception.')
        return { exceptionId: 'KAG.' + this.snapshot.frames[0].command, description: this.exception, breakMode: 'always' }
      case 'configurationDone': {
        if (this.configured) throw new Error('KAG is already configured.')
        this.configured = true
        const entry = parseSnapshot(await this.readEvents('begin(' + this.stopOnEntry + ')'))
        if (this.stopOnEntry || entry.hit) await this.stop(entry, entry.reason)
        else await this.resume('continue')
        return
      }
      case 'threads': return { threads: [{ id: 1, name: 'KAG' }] }
      case 'stackTrace': return this.stack(args)
      case 'scopes': return { scopes: this.paused().scopes(args.frameId) }
      case 'variables': return { variables: this.paused().variables(args.variablesReference) }
      case 'evaluate': return this.paused().evaluate(args)
      case 'setVariable':
      case 'setExpression': {
        const result = await this.edit(args)
        this.event('invalidated', { areas: ['variables'], threadId: 1 })
        return result
      }
      case 'dataBreakpointInfo': return this.dataInfo(args)
      case 'setDataBreakpoints': return { breakpoints: await this.watch(args.breakpoints) }
      case 'stepBack':
      case 'rewindChoice':
      case 'reverseContinue': {
        this.paused()
        if (command === 'rewindChoice' && (!Number.isSafeInteger(args.choiceId) || args.choiceId < 1)) throw new Error('Invalid choice.')
        let status
        try { status = await this.evaluateLua(control + 'rewind(' + (command === 'reverseContinue') +
          (command === 'rewindChoice' ? ',' + args.choiceId : '') + ')') }
        catch (error) {
          await this.finish(error)
          throw error
        }
        if (status !== 'ok') throw new Error(status)
        this.visual.clear()
        this.snapshot = this.exception = undefined
        this.event('continued', { threadId: 1, allThreadsContinued: true })
        return this.poll()
      }
      case 'pause':
        if (!this.snapshot) await this.evaluateLua(control + 'pause()')
        return
      case 'caesuraVisual': return this.visual.state ?? { running: true }
      case 'caesuraVisualAction': return this.visual.action(args)
      case 'caesuraInput':
        if (args.revision !== undefined && this.visual.state?.revision !== args.revision) throw new Error('画面已更新。')
        return this.input(args.x, args.y)
      case 'continue':
      case 'stepIn':
      case 'stepOut':
      case 'next':
        this.paused()
        if (this.exception) return this.finish()
        await this.resume(command)
        this.event('continued', { threadId: 1, allThreadsContinued: true })
        return { allThreadsContinued: true }
      default: throw new Error('Unsupported KAG debug request: ' + command)
    }
  }

  async evaluateLua(code) {
    // Only internal operations reach the private pipe. DAP watch expressions
    // are resolved from Snapshot in the host, never interpolated into Lua.
    return (await this.session.worker.request('eval', { code })).result
  }

  async bind(filename, requested) {
    const sources = [...this.files].filter(([, file]) =>
      typeof filename === 'string' && path.isAbsolute(filename) && !path.relative(file.path, filename))
    if (!sources.length) return requested.map(() => ({ verified: false, message: 'Not a scene in this build.' }))
    const file = sources[0][1]
    const points = breakpoints(await positions(this.session, file, this.cancel.signal), requested)
    const previous = this.bound.get(file)
    const stable = new Map()
    const bound = points.map(point => {
      if (!point.verified) return point
      const identity = JSON.stringify(point)
      const id = previous?.get(identity) ?? ++this.nextId
      stable.set(identity, id)
      return { ...point, id }
    })
    // Replace the whole source set in one owner-thread operation, including
    // its assets/script alias. Names come only from the validated build list.
    await this.sendData('bind', { scenes: sources.map(([name]) => name),
      keep: Object.fromEntries([...stable.values()].map(id => [id, true])),
      points: bound.filter(point => point.verified) })
    this.bound.set(file, stable)
    return bound.map(({ id, verified, line, column, message }) => ({ id, verified, line, column, message }))
  }

  async sendData(method, data) {
    // A JSON document inside a quoted string, decoded as data in the VM.
    const text = JSON.stringify(data)
    if (Buffer.byteLength(text) > 512 * 1024) throw new Error('KAG debugger request too large.')
    return this.evaluateLua(control + method + '(' + JSON.stringify(text) + ')')
  }

  async readEvents(action) {
    const packet = await this.evaluateLua(control + action)
    const split = packet.indexOf('\n')
    for (const line of JSON.parse(packet.slice(0, split))) this.event('output', { category: 'console', output: line + '\n' })
    return packet.slice(split + 1)
  }

  async replaySnapshot() {
    if (this.configured) throw new Error('KAG session already configured.')
    return parseSnapshot(await this.readEvents('finishReplay()'))
  }

  async acceptReplay(state) {
    this.configured = true
    const previous = this.breakOnError
    this.breakOnError = true
    try { await this.stop(state, state.reason) }
    finally { this.breakOnError = previous }
  }

  async edit(args) {
    if (this.exception) throw new Error('Step back before editing a failed command.')
    const view = this.paused()
    const { depth, parts, parent, key } = view.binding(args)
    const ast = compileExpression(args.value)
    if (ast.op !== 'literal' && !(ast.op === 'neg' && ast.a.op === 'literal')) {
      throw new Error('Enter a number, true, false or a quoted string.')
    }
    const value = evaluateExpression(ast, {})
    if (typeof value === 'bigint') throw new Error('Integer exceeds the editable range.')
    await this.sendData('edit', { depth, parts, value })
    parent[key] = value
    const item = view.describe(value)
    return { value: item.result, type: item.type, variablesReference: 0 }
  }

  dataInfo(args) {
    try {
      const { parts, expression } = this.paused().binding({ ...args, expression: args.name })
      if (!['f', 'sf', 'tf'].includes(parts[0])) throw new Error('Choose a shared f, sf or tf variable.')
      this.dataPaths.set(expression, parts)
      return { dataId: expression, description: expression, accessTypes: ['write'], canPersist: false }
    } catch (error) { return { dataId: null, description: error.message } }
  }

  async watch(requested) {
    const watches = []
    const replies = requested.map(({ dataId, accessType, condition, hitCondition }) => {
      if (!this.dataPaths.has(dataId) || (accessType && accessType !== 'write') || condition || hitCondition) {
        return { verified: false, message: 'Select a shared variable and break on value change.' }
      }
      const id = ++this.nextId
      watches.push({ id, name: dataId, parts: this.dataPaths.get(dataId) })
      return { verified: true, id }
    })
    await this.sendData('watch', watches)
    return replies
  }

  paused() {
    if (!this.snapshot) throw new Error('KAG is not paused.')
    return this.snapshot
  }

  async stack({ startFrame = 0, levels }) {
    const frames = this.paused().frames
    const stackFrames = []
    for (const frame of frames.slice(startFrame, levels ? startFrame + levels : undefined)) {
      const file = this.files.get(frame.scene)
      const location = file && (await positions(this.session, file, this.cancel.signal))[frame.index - 1]
      const name = '[' + frame.command + '] ' + (file ? path.basename(file.path) : frame.scene)
      stackFrames.push({ id: frame.id, name, line: location?.line ?? 0, column: location?.column ?? 0,
        source: location && { path: file.path, name: path.basename(file.path) } })
    }
    return { stackFrames, totalFrames: frames.length }
  }

  async resume(action) {
    await this.evaluateLua(control + 'resume("' + action + '")')
    this.visual.clear()
    this.snapshot = undefined
    this.poll()
  }

  async render(waiting, focusLayer, running = false) {
    const state = await this.visual.capture(waiting, focusLayer, running)
    if (!state) return false
    const { frame } = await this.session.worker.request('getFrame', { w: 1280, h: 720 })
    if (this.visual.state !== state) return false
    if (!running && !waiting && !await this.visual.matches(state)) {
      // An effect or another instruction advanced during capture. The
      // image is still useful for inspection, never for a position edit.
      if (this.visual.state !== state) return false
      for (const actor of state.actors) actor.editable = false
    }
    this.preview.show(frame, state.waiting, state)
    return true
  }

  async stop(state, reason) {
    this.waiting = false
    this.stopReason = reason
    this.snapshot = new Snapshot(state, () => ++this.nextId)
    if (reason === 'exception') {
      // [assert] appends the last completed token index. Show the current
      // source line instead, and make the console entry navigable.
      const [frame] = (await this.stack({ levels: 1 })).stackFrames
      const top = this.snapshot.frames[0]
      if (frame.source) {
        const suffix = state.description.lastIndexOf(' at ' + top.scene + ':')
        const text = top.command === 'assert' && suffix >= 0 ? state.description.slice(0, suffix) : state.description
        state.description = text + ' at ' + frame.source.name + ':' + frame.line
      }
      this.exception = state.description
      if (!this.breakOnError) return this.finish(new Error(this.exception))
      this.event('output', { category: 'stderr', output: this.exception + '\n',
        source: frame.source, line: frame.line, column: frame.column })
    }
    this.event('stopped', { reason, threadId: 1, allThreadsStopped: true,
      description: state.description, text: state.description, hitBreakpointIds: state.hit ? [state.hit] : undefined })
    await this.render(false)
  }

  async input(x, y) {
    const view = this.visual.state
    if (!this.waiting || !view?.waiting || !Number.isInteger(x) || x < 0 || x >= view.width ||
        !Number.isInteger(y) || y < 0 || y >= view.height) throw new Error('Invalid KAG preview input.')
    const expected = this.waiting
    this.waiting = false
    this.visual.clear()
    await this.evaluateLua(control + 'input(' + x + ',' + y + ',' + expected + ')')
  }

  poll() {
    if (this.closing) return
    this.timer = setTimeout(() => this.enqueue(async () => {
      const state = await this.readEvents('events()')
      if (state === 'ended') return this.finish()
      if (state === 'error') throw new Error('The KAG scene stopped with a runtime error.')
      const waiting = Number(/^waiting:(\d+)$/.exec(state)?.[1]) || false
      if (state !== 'running' && !waiting) {
        const snapshot = parseSnapshot(state)
        return this.stop(snapshot, snapshot.reason)
      }
      if (waiting && this.waiting !== waiting) {
        if (!await this.render(waiting)) return this.poll()
        this.event('caesuraInput', { waiting: true })
      }
      if (this.waiting && state === 'running') this.visual.clear()
      this.waiting = waiting
      if (!this.waiting && Date.now() >= this.visual.nextSample && this.preview.canSample()) {
        // Use the same serial queue as DAP so captures cannot pile up during
        // long transitions. A subsequent stop always replaces the sample.
        await this.render(false, undefined, true)
        this.visual.nextSample = Date.now() + 250
      }
      this.poll()
    }), this.waiting ? 150 : 40)
  }

  finish(error) {
    if (this.closing) return this.closing
    clearTimeout(this.timer)
    this.closing = Promise.resolve().then(async () => {
      if (error) this.event('output', { category: 'stderr', output: String(error.message ?? error) + '\n' })
      const session = await this.starting?.catch(() => undefined)
      try { await session?.close() }
      finally {
        this.snapshot = undefined
        this.event('terminated')
      }
    })
    this.cancel.abort()
    this.preview.dispose()
    return this.closing
  }

  dispose() { return this.finish() }
}

module.exports = { KagDebugSession }
