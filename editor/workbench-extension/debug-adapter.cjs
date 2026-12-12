const fs = require('node:fs/promises')
const path = require('node:path')
const { Snapshot, breakpoints, sourceFiles, positions, parseSnapshot } = require('./debug-model.cjs')
const { createDebugPreview } = require('./debug-preview.cjs')
const { VisualSession } = require('./debug-visual.cjs')
const { compileExpression, evaluateExpression } = require('./debug-expression.cjs')

const type = 'caesura-kag'
const defaultLaunch = { type, request: 'launch', name: 'Debug KAG' }
const control = "return require('kag_debug').studio."

async function sessionCode() {
  const read = name => fs.readFile(path.join(__dirname, name + '.lua'), 'utf8')
  let code = await read('debug-session')
  for (const [name, variable] of [['debug-stage', 'stage'], ['debug-history', 'history'], ['debug-breakpoints', 'rules']]) {
    const body = await read(name)
    code = code.replace('-- #include ' + name, () => 'local ' + variable + ' = (function()\n' + body + '\nend)()')
  }
  return code
}

function registerDebugger(vscode, context, active, tools) {
  context.subscriptions.push(
    vscode.debug.registerDebugConfigurationProvider(type, {
      async resolveDebugConfiguration(folder, config) {
        if (!config.type && vscode.window.activeTextEditor?.document.languageId === type) config = { ...defaultLaunch }
        if (config.type !== type || config.request !== 'launch') return
        folder ??= await tools.chooseFolder()
        if (!folder || !(await tools.saveConfirmed(folder))) return
        if (config.noDebug) throw new Error('Use Studio: Run Preview to run without debugging.')
        return config
      },
    }),
    vscode.debug.registerDebugAdapterDescriptorFactory(type, {
      async createDebugAdapterDescriptor(session) {
        const folder = session.workspaceFolder ?? await tools.chooseFolder()
        if (!folder) throw new Error('Open a local Caesura project first.')
        tools.ensureFolder(folder)
        const adapter = new DebugAdapter(vscode, folder, tools, () => active.delete(adapter))
        active.add(adapter)
        return new vscode.DebugAdapterInlineImplementation(adapter)
      },
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(({ removed }) => {
      for (const adapter of active) {
        if (removed.some(item => item.uri.toString() === adapter.folder.uri.toString())) void adapter.finish()
      }
    }),
    vscode.window.onDidChangeTextEditorSelection(({ textEditor, selections, kind }) => {
      if (!selections[0] || textEditor.document.uri.scheme !== 'file' ||
          (kind !== vscode.TextEditorSelectionChangeKind.Mouse && kind !== vscode.TextEditorSelectionChangeKind.Keyboard)) return
      for (const adapter of active) adapter.visual.select(textEditor, selections[0].active)
    }),
    vscode.debug.onDidChangeBreakpoints(() => {
      for (const adapter of active) {
        adapter.visual.refreshPoints()
        if (adapter.visual.state) adapter.preview.update(adapter.visual.state)
      }
    }),
    vscode.workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (!contentChanges.length || document.uri.scheme !== 'file') return
      for (const adapter of active) {
        if (!adapter.files || ![...adapter.files.values()].some(file => !path.relative(file.path, document.uri.fsPath))) continue
        const message = 'KAG 剧本已更改，调试已停止。保存后请重新启动调试。'
        // Drain any breakpoint edit already sent for this document before
        // closing the runtime pipe. The edit itself stays in the editor.
        adapter.enqueue(() => adapter.finish(new Error(message)))
        void vscode.window.showWarningMessage(message)
      }
    }),
    vscode.languages.registerEvaluatableExpressionProvider({ language: type, scheme: 'file' }, {
      provideEvaluatableExpression(document, position) {
        const range = document.getWordRangeAtPosition(position, /\b(?:tf|sf|lf|mp|f)(?:\.[\p{L}_][\p{L}\p{N}_]*|\[\d+\])+/u)
        return range && new vscode.EvaluatableExpression(range)
      },
    }),
  )
}

class DebugAdapter {
  constructor(vscode, folder, tools, remove) {
    this.folder = folder
    this.tools = tools
    this.remove = remove
    this.emitter = new vscode.EventEmitter()
    this.onDidSendMessage = this.emitter.event
    this.nextId = 0
    this.sequence = 0
    this.queue = Promise.resolve()
    this.cancel = new AbortController()
    this.bound = new Map()
    this.dataPaths = new Map()
    this.breakOnError = true
    this.visual = new VisualSession(vscode, this)
    this.preview = createDebugPreview(vscode, (x, y, revision) => this.enqueue(async () => {
      const view = this.visual.state
      if (view?.revision === revision && this.waiting) {
        await this.input(Math.floor(x * view.width / 1280), Math.floor(y * view.height / 720))
      }
    }), () => this.finish(), action => this.enqueue(async () => {
      try { await this.visual.action(action) }
      catch (error) { this.preview.error(error.message) }
    }))
  }

  send(message) { this.emitter.fire({ seq: ++this.sequence, ...message }) }
  event(event, body) { this.send({ type: 'event', event, body }) }

  enqueue(operation) {
    this.queue = this.queue.then(async () => {
      if (!this.closing) await operation()
    }).catch(error => this.finish(error))
  }

  handleMessage(request) {
    if (request.type !== 'request') return
    const { command, seq, arguments: args = {} } = request
    let responded = false
    const respond = (body, message) => {
      responded = true
      this.send({ type: 'response', request_seq: seq, command, success: !message, message, body })
    }
    if (command === 'disconnect' || command === 'terminate') {
      respond()
      void this.finish()
      return
    }
    this.enqueue(async () => {
      try {
        this.tools.ensureFolder(this.folder)
        switch (command) {
          case 'initialize':
            return respond({ supportsConfigurationDoneRequest: true, supportsTerminateRequest: true,
              supportsConditionalBreakpoints: true, supportsHitConditionalBreakpoints: true,
              supportsLogPoints: true, supportsDataBreakpoints: true, supportsStepBack: true,
              supportsSetVariable: true, supportsSetExpression: true, supportsExceptionInfoRequest: true,
              exceptionBreakpointFilters: [{ filter: 'kag', label: 'KAG 指令异常', default: true }],
              supportsEvaluateForHovers: true })
          case 'launch': {
            if (this.starting) throw new Error('KAG debugger already started.')
            this.starting = this.tools.launch(this.folder, this.cancel.signal)
            this.session = await this.starting
            this.files = sourceFiles(this.session.root, this.session.info)
            if (await this.evaluateLua(await sessionCode()) !== 'ready') throw new Error('KAG debugger startup failed.')
            this.stopOnEntry = args.stopOnEntry === true
            this.session.worker.closed.then(() => {
              if (!this.closing) void this.finish(new Error('KAG preview exited unexpectedly.'))
            })
            respond()
            this.event('initialized')
            return
          }
          case 'setBreakpoints':
            return respond({ breakpoints: await this.bind(args.source?.path, args.breakpoints ?? []) })
          case 'setExceptionBreakpoints':
            this.breakOnError = args.filters.includes('kag')
            return respond({ breakpoints: args.filters.map(filter => ({ verified: filter === 'kag' })) })
          case 'exceptionInfo':
            if (!this.exception) throw new Error('No current KAG exception.')
            return respond({ exceptionId: 'KAG.' + this.snapshot.frames[0].command,
              description: this.exception, breakMode: 'always' })
          case 'configurationDone': {
            const entry = parseSnapshot(await this.readEvents('begin(' + this.stopOnEntry + ')'))
            respond()
            if (this.stopOnEntry || entry.hit) await this.stop(entry, entry.reason)
            else await this.resume('continue')
            return
          }
          case 'threads':
            return respond({ threads: [{ id: 1, name: 'KAG' }] })
          case 'stackTrace':
            return respond(await this.stack(args))
          case 'scopes':
            return respond({ scopes: this.paused().scopes(args.frameId) })
          case 'variables':
            return respond({ variables: this.paused().variables(args.variablesReference) })
          case 'evaluate':
            return respond(this.paused().evaluate(args))
          case 'setVariable':
          case 'setExpression': {
            const result = await this.edit(args)
            respond(result)
            this.event('invalidated', { areas: ['variables'], threadId: 1 })
            return
          }
          case 'dataBreakpointInfo':
            return respond(this.dataInfo(args))
          case 'setDataBreakpoints':
            return respond({ breakpoints: await this.watch(args.breakpoints) })
          case 'stepBack':
          case 'reverseContinue': {
            this.paused()
            let status
            try { status = await this.evaluateLua(control + 'rewind(' + (command === 'reverseContinue') + ')') }
            catch (error) {
              respond(undefined, error.message)
              return this.finish(error)
            }
            if (status !== 'ok') throw new Error(status)
            this.visual.clear()
            this.snapshot = this.exception = undefined
            respond()
            this.event('continued', { threadId: 1, allThreadsContinued: true })
            return this.poll()
          }
          case 'pause':
            if (!this.snapshot) await this.evaluateLua(control + 'pause()')
            return respond()
          case 'caesuraVisual':
            return respond(this.visual.state ?? { running: true })
          case 'caesuraVisualAction':
            await this.visual.action(args)
            return respond()
          case 'caesuraInput':
            await this.input(args.x, args.y)
            return respond()
          case 'continue':
          case 'stepIn':
          case 'stepOut':
          case 'next':
            this.paused()
            if (this.exception) {
              respond({ allThreadsContinued: true })
              return this.finish()
            }
            await this.resume(command)
            respond({ allThreadsContinued: true })
            return this.event('continued', { threadId: 1, allThreadsContinued: true })
          default:
            return respond(undefined, 'Unsupported KAG debug request: ' + command)
        }
      } catch (error) {
        if (this.cancel.signal.aborted && command === 'setBreakpoints') {
          return respond({ breakpoints: (args.breakpoints ?? []).map(() => ({ verified: false })) })
        }
        if (!responded) respond(undefined, error.message || String(error))
        if (command === 'launch' || command === 'configurationDone') await this.finish(error)
      }
    })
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
    this.cancel.abort()
    this.preview.dispose()
    this.closing = (async () => {
      if (error) this.event('output', { category: 'stderr', output: String(error.message ?? error) + '\n' })
      const session = await this.starting?.catch(() => undefined)
      await session?.close()
      this.remove()
      this.event('terminated')
      this.emitter.dispose()
    })()
    return this.closing
  }

  dispose() { return this.finish() }
}

module.exports = { registerDebugger }
