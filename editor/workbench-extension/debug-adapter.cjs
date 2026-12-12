const path = require('node:path')
const { core, navigation } = require('./debug-visual.cjs')
const { KagDebugSession } = require(core + 'session.cjs')
const { createDebugPreview } = require('./debug-preview.cjs')

const type = 'caesura-kag'
const defaultLaunch = { type, request: 'launch', name: 'Debug KAG' }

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
        if (removed.some(item => item.uri.toString() === adapter.folder.uri.toString())) void adapter.session.finish()
      }
    }),
    vscode.window.onDidChangeTextEditorSelection(({ textEditor, selections, kind }) => {
      if (!selections[0] || textEditor.document.uri.scheme !== 'file' ||
          (kind !== vscode.TextEditorSelectionChangeKind.Mouse && kind !== vscode.TextEditorSelectionChangeKind.Keyboard)) return
      for (const adapter of active) adapter.visual.select(textEditor.document.uri.fsPath, selections[0].active.line + 1, selections[0].active.character + 1)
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
        if (!adapter.session.files || ![...adapter.session.files.values()].some(file => !path.relative(file.path, document.uri.fsPath))) continue
        const message = 'KAG 剧本已更改，调试已停止。保存后请重新启动调试。'
        // Drain any breakpoint edit already sent for this document before
        // closing the runtime pipe. The edit itself stays in the editor.
        adapter.session.enqueue(() => adapter.session.finish(new Error(message)))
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
    this.sequence = 0
    this.emitter = new vscode.EventEmitter()
    this.onDidSendMessage = this.emitter.event
    this.preview = createDebugPreview(vscode, (x, y, revision) => {
      const view = this.visual.state
      if (view?.revision === revision && view.waiting) {
        this.session.request('caesuraInput', { revision, x: Math.floor(x * view.width / 1280),
          y: Math.floor(y * view.height / 720) }).catch(error => this.preview.error(error.message))
      }
    }, () => this.dispose(), action => {
      this.session.request('caesuraVisualAction', action).catch(error => this.preview.error(error.message))
    })
    this.session = new KagDebugSession({
      ...navigation(vscode),
      ensure: () => tools.ensureFolder(folder),
      launch: signal => tools.launch(folder, signal),
      preview: this.preview,
      onEvent: (event, body) => {
        this.send({ type: 'event', event, body })
        if (event === 'terminated') remove()
      },
    })
    this.visual = this.session.visual
  }

  send(message) { this.emitter.fire({ seq: ++this.sequence, ...message }) }

  async handleMessage(request) {
    if (request.type !== 'request') return
    const { command, seq: request_seq, arguments: args } = request
    const respond = (body, message) => this.send({ type: 'response', request_seq, command, success: !message, message, body })
    try { respond(await this.session.request(command, args)) }
    catch (error) {
      if (this.session.cancel.signal.aborted && command === 'setBreakpoints') {
        return respond({ breakpoints: (args?.breakpoints ?? []).map(() => ({ verified: false })) })
      }
      respond(undefined, error.message || String(error))
    }
  }

  async dispose() {
    await this.session.dispose()
    this.emitter.dispose()
  }
}

module.exports = { registerDebugger }
