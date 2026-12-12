const assert = require('node:assert/strict')
const path = require('node:path')
const os = require('node:os')
const { EventEmitter } = require('node:events')
const test = require('node:test')
const { createStudioWorkbench } = require('./extension.cjs')

const root = path.resolve('test-project')
const outside = path.resolve('outside-project')

function uri(fsPath) {
  return { scheme: 'file', fsPath, toString: () => 'file:' + fsPath }
}

function host({
  trusted = true, folders = [root], textDocuments = [], report, destination = outside, exportDeferred = false,
} = {}) {
  const commands = new Map()
  const native = new Map()
  const calls = { messages: [], checks: [], spawns: [], workers: [], logs: [], exports: [], reveals: [] }
  const output = {
    appendLine: (line) => calls.logs.push(line),
    show: () => calls.logs.push('output shown'),
    dispose() {},
  }
  const progressListeners = []
  let cancel
  const vscode = {
    env: {},
    workspace: {
      isTrusted: trusted,
      workspaceFolders: folders.map((location) => ({ name: path.basename(location), uri: uri(location) })),
      textDocuments,
      onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
      onDidGrantWorkspaceTrust: () => ({ dispose() {} }),
    },
    Uri: { file: uri },
    Range: class Range {
      constructor(...coordinates) { this.coordinates = coordinates }
    },
    Diagnostic: class Diagnostic {
      constructor(range, message, severity) { Object.assign(this, { range, message, severity }) }
    },
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2 },
    EventEmitter: class {
      event() {}
      fire() {}
      dispose() {}
    },
    TreeItem: class {
      constructor(label) { this.label = label }
    },
    ThemeIcon: class {},
    ProgressLocation: { Notification: 15 },
    commands: {
      registerCommand: (id, fn) => { commands.set(id, fn); return { dispose() {} } },
      executeCommand: (...args) => calls.reveals.push(args),
    },
    languages: {
      createDiagnosticCollection: (name) => {
        const data = new Map()
        native.set(name, data)
        return {
          clear: () => data.clear(),
          set: (entries) => { for (const [resource, diagnostics] of entries) data.set(resource.fsPath, diagnostics) },
          dispose() {},
        }
      },
    },
    window: {
      createOutputChannel: () => output,
      registerTreeDataProvider: () => ({ dispose() {} }),
      showWarningMessage: async (...args) => { calls.messages.push(args); return 'Save and Continue' },
      showErrorMessage: async (...args) => { calls.messages.push(args) },
      showInformationMessage: async (...args) => { calls.messages.push(args) },
      showQuickPick: async (items) => items[0],
      showOpenDialog: async () => [uri(destination)],
      withProgress: async (_opts, fn) => {
        let isCancelled = false
        const cancellation = { get isCancellationRequested() { return isCancelled },
          onCancellationRequested: (fn) => { progressListeners.push(fn); return { dispose() {} } } }
        cancel = () => { isCancelled = true; progressListeners.forEach((fn) => fn()) }
        return fn({ report: (p) => calls.logs.push(p.message) }, cancellation)
      },
    },
  }
  let stage = 'building'
  let unblock
  const runtime = {
    WorkspaceWorker: class {
      async request(method) {
        calls.workers.push(method)
        return { root, entry: 'story.ks', name: 'Fixture', documents: ['story.ks'] }
      }
      async close() { calls.workers.push('close') }
    },
    StudioGameTasks: class {
      async checkProject(project, target) {
        calls.checks.push({ project, target })
        return { schema: 1, target, diagnostics: report ?? [], passed: !report?.length }
      }
      async startPreview(project) { calls.preview = project; return { running: true } }
      async stopPreview() { calls.stopped = true }
      startExport(session, project, target, output) {
        calls.exports.push({ session, project, target, output })
        return { jobId: 'job', phase: stage, cancellable: true }
      }
      exportStatus() { return { jobId: 'job', phase: stage, artifacts: [], output: destination, log: 'build log' } }
      cancelExport(session, id) {
        calls.cancel = [session, id]
        stage = 'cancelled'
        unblock?.()
      }
      async dispose() { calls.disposed = true }
    },
  }
  const env = Object.fromEntries(['STUDIO_EXE','ENGINE_ROOT','ENGINE_EXE','PYTHON','NODE'].map((key) =>
    ['CAESURA_WORKBENCH_' + key, path.resolve(key)]))
  env.CAESURA_WORKBENCH_STUDIO_ARGS = JSON.stringify([path.resolve('authoring app')])
  env.ELECTRON_RUN_AS_NODE = '1'
  const context = { globalStorageUri: uri(path.join(os.tmpdir(), 'caesura-workbench-test')), subscriptions: [] }
  const extension = createStudioWorkbench(vscode, context, {
    env,
    loadRuntime: () => runtime,
    spawn: (program, args, options) => {
      calls.spawns.push({ program, args, options })
      const child = new EventEmitter()
      child.unref = () => {}
      queueMicrotask(() => child.emit('spawn'))
      return child
    },
    wait: async () => {
      if (exportDeferred && stage !== 'cancelled') await new Promise((resolve) => { unblock = resolve })
      else if (!exportDeferred) stage = 'succeeded'
    },
  })
  return { calls, commands, native, extension, cancel: () => cancel?.() }
}

const id = (name) => 'caesura.studio.' + name

test('activation and direct commands never start a process for untrusted or remote workspaces', async () => {
  const restricted = host({ trusted: false })
  assert.equal(restricted.calls.spawns.length, 0)
  await restricted.commands.get(id('preview'))()
  assert.equal(restricted.calls.spawns.length, 0)
  assert.match(restricted.calls.messages.at(-1)[0], /trust/i)

  const virtual = host({ folders: [] })
  await virtual.commands.get(id('checkNative'))()
  assert.equal(virtual.calls.spawns.length, 0)
  assert.match(virtual.calls.messages.at(-1)[0], /local/i)
})

test('prompts for saved workspace files and publishes safe scoped diagnostics to Problems', async () => {
  let saved = false
  const local = {
    isDirty: true, uri: uri(path.join(root, 'story.ks')),
    async save() { saved = true; this.isDirty = false; return true },
  }
  const report = [
    { severity: 'error', code: 'SCENE', path: 'story.ks', line: 3, column: 6, message: 'Broken link' },
    { severity: 'warning', code: 'BOUNDARY', path: '../outside.ks', message: 'Path rejected' },
  ]
  const studio = host({ textDocuments: [local], report })
  const result = await studio.commands.get(id('checkWeb'))()
  assert.equal(saved, true)
  assert.equal(result.target, 'web')
  assert.equal(studio.calls.checks[0].project.root, root)
  assert.deepEqual(studio.calls.workers, ['workspace.info', 'close'])
  const diagnostics = studio.native.get('caesura-web')
  assert.deepEqual([...diagnostics.keys()], [path.join(root, 'story.ks')])
  assert.deepEqual(diagnostics.get(path.join(root, 'story.ks'))[0].range.coordinates, [2, 5, 2, 6])
  assert(studio.calls.logs.some((line) => line.includes('Path rejected')))
})

test('opens the exact folder in Studio with a separate profile and a safe argument vector', async () => {
  const studio = host()
  await studio.commands.get(id('openAuthoringWorkspace'))()
  const launch = studio.calls.spawns[0]
  assert.equal(launch.program, path.resolve('STUDIO_EXE'))
  assert.equal(launch.args[0], path.resolve('authoring app'))
  assert.match(launch.args[1], /^--user-data-dir=.+[\\/]authoring[\\/][a-f0-9]{16}$/)
  assert.deepEqual(launch.args.slice(-2), ['--project', root])
  assert.equal(launch.options.shell, false)
  assert.equal(launch.options.env.ELECTRON_RUN_AS_NODE, undefined)
})

test('exports with native progress and allows cancellation only through the owned job', async () => {
  const studio = host({ exportDeferred: true })
  const operation = studio.commands.get(id('exportWeb'))()
  while (studio.calls.exports.length === 0) await new Promise((resolve) => setImmediate(resolve))
  studio.cancel()
  const result = await operation
  assert.equal(result.phase, 'cancelled')
  assert.equal(studio.calls.exports[0].target, 'web')
  assert.equal(studio.calls.exports[0].output, outside)
  assert.deepEqual(studio.calls.cancel, [studio.calls.exports[0].session, 'job'])
  await studio.extension.dispose()
  assert.equal(studio.calls.disposed, true)
})
