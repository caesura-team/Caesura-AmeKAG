const fs = require('node:fs/promises')
const path = require('node:path')
const { Snapshot, breakpoints, sourceFiles, positions, parseSnapshot } = require('./debug-model.cjs')
const { createDebugPreview } = require('./debug-preview.cjs')

const type = 'caesura-kag'
const defaultLaunch = { type, request: 'launch', name: 'Debug KAG' }
const control = "return require('kag_debug').studio."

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
    this.preview = createDebugPreview(vscode, (x, y) => this.enqueue(() => this.input(x, y)), () => this.finish())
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
              supportsEvaluateForHovers: true })
          case 'launch': {
            if (this.starting) throw new Error('KAG debugger already started.')
            this.starting = this.tools.launch(this.folder, this.cancel.signal)
            this.session = await this.starting
            this.files = sourceFiles(this.session.root, this.session.info)
            const code = await fs.readFile(path.join(__dirname, 'debug-session.lua'), 'utf8')
            this.entry = parseSnapshot(await this.evaluateLua(code))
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
            return respond({ breakpoints: [] })
          case 'configurationDone': {
            const top = this.entry.frames[0]
            const hit = this.bound.get(top.scene)?.has(top.index)
            respond()
            if (this.stopOnEntry || hit) await this.stop(this.entry, hit ? 'breakpoint' : 'entry')
            else await this.resume('continue')
            this.entry = undefined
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
          case 'pause':
            if (!this.snapshot) await this.evaluateLua(control + 'pause()')
            return respond()
          case 'caesuraInput':
            await this.input(args.x, args.y)
            return respond()
          case 'continue':
          case 'stepIn':
          case 'stepOut':
          case 'next':
            this.paused()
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
    const indexes = new Set(points.filter(p => p.verified).map(p => p.index))
    // Replace the whole source set in one owner-thread operation, including
    // its assets/script alias. Names come only from the validated build list.
    const code = ["local kd = require('kag_debug')"]
    for (const [name] of sources) {
      code.push('do local scene = ' + JSON.stringify(name), 'kd.clear_breakpoints(scene)')
      for (const index of indexes) code.push('kd.set_breakpoint(scene,' + index + ')')
      code.push('end')
    }
    await this.evaluateLua(code.join('\n') + '\nreturn true')
    for (const [name] of sources) this.bound.set(name, indexes)
    return points.map(({ index, ...point }) => ({ ...point, id: ++this.nextId }))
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
    this.snapshot = undefined
    this.poll()
  }

  async render(waiting) {
    const { frame } = await this.session.worker.request('getFrame', { w: 1280, h: 720 })
    this.preview.show(frame, waiting)
  }

  async stop(state, reason) {
    this.waiting = false
    this.snapshot = new Snapshot(state, () => ++this.nextId)
    this.event('stopped', { reason, threadId: 1, allThreadsStopped: true })
    await this.render(false)
  }

  async input(x, y) {
    if (!this.waiting || !Number.isInteger(x) || x < 0 || x >= 1280 ||
        !Number.isInteger(y) || y < 0 || y >= 720) throw new Error('Invalid KAG preview input.')
    this.waiting = false
    await this.evaluateLua(control + 'input(' + x + ',' + y + ')')
  }

  poll() {
    if (this.closing) return
    this.timer = setTimeout(() => this.enqueue(async () => {
      const state = await this.evaluateLua(control + 'state()')
      if (state === 'ended') return this.finish()
      if (state === 'error') throw new Error('The KAG scene stopped with a runtime error.')
      if (state !== 'running' && state !== 'waiting') {
        const snapshot = parseSnapshot(state)
        return this.stop(snapshot, snapshot.reason)
      }
      if (state === 'waiting' && !this.waiting) {
        await this.render(true)
        this.event('caesuraInput', { waiting: true })
      }
      this.waiting = state === 'waiting'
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
