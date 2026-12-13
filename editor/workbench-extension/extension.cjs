const { spawn } = require('node:child_process')
const { createHash, randomUUID } = require('node:crypto')
const { existsSync } = require('node:fs')
const fs = require('node:fs/promises')
const path = require('node:path')
const { setTimeout: pause } = require('node:timers/promises')

const prefix = 'caesura.studio.'
const viewId = prefix + 'workflow'
const exportPhases = {
  checking: 'Checking project',
  building: 'Building game',
  verifying: 'Verifying package',
  publishing: 'Publishing verified output',
  cancelling: 'Cancelling export',
}
const exportDone = new Set(['succeeded', 'failed', 'cancelled'])
const workflow = [
  ['openAuthoringWorkspace', 'Open Authoring Workspace', 'book'],
  ['checkNative', 'Check Project (Native)', 'check'],
  ['checkWeb', 'Check Project (Web)', 'globe'],
  ['preview', 'Run Preview', 'play'],
  ['debugKag', 'Debug KAG', 'debug-alt'],
  ['stopPreview', 'Stop Preview', 'debug-stop'],
  ['exportNative', 'Export Native Game', 'desktop-download'],
  ['exportWeb', 'Export Web Game', 'package'],
  ['showOutput', 'Show Output', 'output'],
]

function embeddedRuntime() {
  const packaged = path.join(__dirname, 'runtime')
  const location = existsSync(packaged) ? packaged : path.join(__dirname, '..', 'electron')
  const { WorkspaceWorker } = require(path.join(location, 'workspace.cjs'))
  const { StudioGameTasks } = require(path.join(location, 'game-tasks.cjs'))
  return { WorkspaceWorker, StudioGameTasks }
}

function absoluteEnv(env, name) {
  const key = 'CAESURA_WORKBENCH_' + name
  const value = env[key]
  if (typeof value !== 'string' || value.includes('\0') || !path.isAbsolute(value)) {
    throw new Error('Caesura Studio tool location is missing or invalid (' + key + '). Start the workbench from Studio.')
  }
  return value
}

function studioArguments(env) {
  let args
  try { args = JSON.parse(env.CAESURA_WORKBENCH_STUDIO_ARGS || '[]') }
  catch { throw new Error('The Studio launcher supplied invalid application arguments.') }
  if (!Array.isArray(args) || args.length > 1 ||
      args.some((arg) => typeof arg !== 'string' || !path.isAbsolute(arg) || arg.includes('\0'))) {
    throw new Error('The Studio launcher supplied invalid application arguments.')
  }
  return args
}

function isLocalUri(uri) {
  return uri?.scheme === 'file' && !uri.authority && path.isAbsolute(uri.fsPath)
    && !(process.platform === 'win32' && /^[\\/]{2}/.test(uri.fsPath))
}

function contains(root, candidate) {
  const relative = path.relative(root, candidate)
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
}

function diagnosticPath(root, relative) {
  if (typeof relative !== 'string') return null
  const segments = relative.split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..' || /[\\:\u0000-\u001f]/.test(segment))) return null
  const filename = path.join(root, ...segments)
  return contains(root, filename) ? filename : null
}

function validIndex(value, fallback = 0) {
  return Number.isSafeInteger(value) && value > 0 ? value - 1 : fallback
}

function createStudioWorkbench(vscode, context, {
  env = process.env, loadRuntime = embeddedRuntime, spawn: launch = spawn, wait = pause,
} = {}) {
  const output = vscode.window.createOutputChannel('Caesura Studio')
  const diagnostics = {
    native: { collection: vscode.languages.createDiagnosticCollection('caesura-native'), folders: new Map() },
    web: { collection: vscode.languages.createDiagnosticCollection('caesura-web'), folders: new Map() },
  }
  const viewChanged = new vscode.EventEmitter()
  const workers = new Set()
  let runtime
  let tasks
  let disposed = false
  let previewOwner
  let exportOwner

  function trusted() {
    return !disposed && vscode.workspace.isTrusted && !vscode.env.remoteName
  }

  function localFolders() {
    return (vscode.workspace.workspaceFolders ?? []).filter(({ uri }) => isLocalUri(uri))
  }

  function guardTrust() {
    if (disposed) throw new Error('Caesura Studio is closing.')
    if (!vscode.workspace.isTrusted) throw new Error('Trust this workspace before running Studio tools.')
    if (vscode.env.remoteName) throw new Error('Open a local project folder to run Studio tools.')
  }

  async function chooseFolder() {
    guardTrust()
    const folders = localFolders()
    if (!folders.length) throw new Error('Open a local project folder to run Studio tools.')
    if (folders.length === 1) return folders[0]
    const selected = await vscode.window.showQuickPick(folders.map((folder) => ({
      label: folder.name, description: folder.uri.fsPath, folder,
    })), { placeHolder: 'Choose the local Caesura project' })
    return selected?.folder
  }

  function ensureFolder(folder) {
    guardTrust()
    if (!localFolders().some(({ uri }) => uri.toString() === folder.uri.toString())) {
      throw new Error('The selected project folder is no longer open.')
    }
  }

  function dirtyFiles(folder) {
    return vscode.workspace.textDocuments.filter((document) => document.isDirty && isLocalUri(document.uri)
      && contains(folder.uri.fsPath, document.uri.fsPath))
  }

  async function saveConfirmed(folder) {
    ensureFolder(folder)
    const dirty = dirtyFiles(folder)
    if (!dirty.length) return true
    const answer = await vscode.window.showWarningMessage(
      'Save the selected project’s changes before continuing?', { modal: true }, 'Save and Continue')
    if (answer !== 'Save and Continue') return false
    ensureFolder(folder)
    for (const document of dirty) {
      if (document.isDirty && !(await document.save())) throw new Error('Could not save ' + document.uri.fsPath)
    }
    ensureSaved(folder)
    return true
  }

  function ensureSaved(folder) {
    ensureFolder(folder)
    if (dirtyFiles(folder).length) throw new Error('The project changed. Save its files and try again.')
  }

  function services() {
    if (!runtime) runtime = loadRuntime()
    if (!tasks) {
      tasks = new runtime.StudioGameTasks(
        absoluteEnv(env, 'ENGINE_ROOT'), absoluteEnv(env, 'PYTHON'),
        path.join(context.globalStorageUri.fsPath, 'previews'), absoluteEnv(env, 'NODE'), absoluteEnv(env, 'ENGINE_EXE'),
      )
    }
    return { tasks, WorkspaceWorker: runtime.WorkspaceWorker }
  }

  async function openProject(folder) {
    ensureSaved(folder)
    const { WorkspaceWorker } = services()
    const engine = absoluteEnv(env, 'ENGINE_EXE')
    const root = folder.uri.fsPath
    const child = launch(engine, ['--studio-workspace', root], {
      cwd: path.dirname(engine), windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'],
    })
    const worker = new WorkspaceWorker(child)
    workers.add(worker)
    try {
      const info = await worker.request('workspace.info')
      ensureSaved(folder)
      if (!info || !path.isAbsolute(info.root || '') || path.relative(root, info.root) !== '' ||
          typeof info.entry !== 'string' || !Array.isArray(info.documents)) {
        throw new Error('The authoring service did not identify the selected project.')
      }
      return { ...info, projectId: createHash('sha256').update(info.root).digest('hex'), sessionId: randomUUID() }
    } finally {
      workers.delete(worker)
      await worker.close()
    }
  }

  async function openAuthoringWorkspace() {
    const folder = await chooseFolder()
    if (!folder || !(await saveConfirmed(folder))) return
    const executable = absoluteEnv(env, 'STUDIO_EXE')
    const args = studioArguments(env)
    const normalized = path.resolve(folder.uri.fsPath)
    const identity = process.platform === 'win32' ? normalized.toLowerCase() : normalized
    const profile = path.join(context.globalStorageUri.fsPath, 'authoring',
      createHash('sha256').update(identity).digest('hex').slice(0, 16))
    await fs.mkdir(profile, { recursive: true })
    ensureSaved(folder)
    const childEnv = { ...env }
    // The Workbench's extension host may itself have been started in
    // Electron's Node mode. Studio should open its normal desktop window.
    delete childEnv.ELECTRON_RUN_AS_NODE
    const child = launch(executable, [...args, '--user-data-dir=' + profile, '--project', normalized], {
      cwd: path.dirname(executable), detached: true, stdio: 'ignore', shell: false, env: childEnv,
    })
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve)
      child.once('error', reject)
    })
    child.unref()
    return { launched: true, workspace: normalized }
  }

  function displayDiagnostics(target, folder, report) {
    const entries = new Map()
    const level = vscode.DiagnosticSeverity
    const severity = { error: level.Error, warning: level.Warning, info: level.Information }
    const root = folder.uri.fsPath
    for (const problem of report.diagnostics) {
      output.appendLine([problem.code, problem.path, problem.line, problem.message].filter(Boolean).join(' · '))
      const file = diagnosticPath(root, problem.path)
      if (!file) continue
      const line = validIndex(problem.line)
      const column = validIndex(problem.column)
      const endLine = Math.max(line, validIndex(problem.endLine, line))
      const endColumn = Math.max(endLine === line ? column + 1 : 0, validIndex(problem.endColumn, column + 1))
      const diagnostic = new vscode.Diagnostic(new vscode.Range(line, column, endLine, endColumn), problem.message,
        severity[problem.severity] ?? level.Information)
      diagnostic.code = problem.code
      diagnostic.source = 'Caesura ' + (target === 'web' ? 'Web' : 'Native')
      if (!entries.has(file)) entries.set(file, [])
      entries.get(file).push(diagnostic)
    }
    diagnostics[target].folders.set(folder.uri.toString(), entries)
    renderDiagnostics(diagnostics[target])
  }

  function renderDiagnostics({ collection, folders }) {
    const combined = new Map()
    for (const entries of folders.values()) {
      for (const [file, items] of entries) combined.set(file, [...(combined.get(file) ?? []), ...items])
    }
    collection.clear()
    collection.set([...combined].map(([file, items]) => [vscode.Uri.file(file), items]))
  }

  async function check(target) {
    const folder = await chooseFolder()
    if (!folder || !(await saveConfirmed(folder))) return
    const project = await openProject(folder)
    ensureSaved(folder)
    const report = await vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification, title: 'Checking Caesura project (' + target + ')',
    }, () => tasks.checkProject(project, target))
    ensureSaved(folder)
    output.appendLine('Checking ' + project.root + ' for ' + target)
    displayDiagnostics(target, folder, report)
    if (report.passed) void vscode.window.showInformationMessage('Caesura project check passed (' + target + ').')
    else void vscode.window.showWarningMessage('Caesura found project issues. See Problems and the Caesura Studio output.')
    return report
  }

  async function preview() {
    const folder = await chooseFolder()
    if (!folder || !(await saveConfirmed(folder))) return
    const project = await openProject(folder)
    ensureSaved(folder)
    const result = await vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification, title: 'Starting Caesura preview',
    }, () => tasks.startPreview(project))
    if (result.running) {
      previewOwner = folder.uri.toString()
      output.appendLine('Started preview for ' + project.root)
    }
    return result
  }

  async function stopPreview() {
    guardTrust()
    if (!tasks) return
    await tasks.stopPreview()
    previewOwner = undefined
  }

  function cancelOwnedExport() {
    if (!exportOwner || !tasks) return
    try { tasks.cancelExport(exportOwner.session, exportOwner.jobId) }
    catch (error) {
      if (error.code === 'EXPORT_COMMITTING') {
        output.appendLine('Verified output is being published and can no longer be cancelled.')
      } else output.appendLine('Export cancellation: ' + error.message)
    }
  }

  async function exportGame(target) {
    const folder = await chooseFolder()
    if (!folder) return
    const selected = await vscode.window.showOpenDialog({
      defaultUri: folder.uri, canSelectFiles: false, canSelectFolders: true, canSelectMany: false,
      openLabel: target === 'web' ? 'Choose Web output folder' : 'Choose native output folder',
    })
    if (!selected?.length || !(await saveConfirmed(folder))) return
    if (!isLocalUri(selected[0])) throw new Error('Choose a local output folder.')
    const project = await openProject(folder)
    ensureSaved(folder)
    return vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification, title: 'Exporting Caesura game (' + target + ')',
      cancellable: true,
    }, async (progress, token) => {
      ensureSaved(folder)
      if (token.isCancellationRequested) return
      const outputDirectory = selected[0].fsPath
      let job = tasks.startExport(project.sessionId, project, target, outputDirectory)
      const owner = { session: project.sessionId, jobId: job.jobId, folder: folder.uri.toString() }
      exportOwner = owner
      const subscription = token.onCancellationRequested(() => { if (exportOwner === owner) cancelOwnedExport() })
      try {
        let phase
        while (!exportDone.has(job.phase)) {
          if (phase !== job.phase) {
            phase = job.phase
            progress.report({ message: exportPhases[phase] ?? phase })
          }
          await wait(200)
          job = tasks.exportStatus(owner.session, owner.jobId)
        }
        if (job.log) output.appendLine(job.log)
        if (job.phase === 'failed') throw new Error(job.error?.message || 'The export failed.')
        if (job.phase === 'cancelled') output.appendLine('Export cancelled.')
        if (job.phase === 'succeeded') {
          output.appendLine('Exported ' + job.output)
          for (const artifact of job.artifacts ?? []) output.appendLine(artifact.name + ' · ' + artifact.sha256)
          void vscode.window.showInformationMessage('Caesura game exported to ' + job.output)
        }
        return job
      } finally {
        subscription.dispose()
        if (exportOwner === owner) exportOwner = undefined
      }
    })
  }

  const handlers = {
    async debugKag() {
      const folder = await chooseFolder()
      if (!folder) return
      return vscode.debug.startDebugging(folder, { type: 'caesura-kag', request: 'launch', name: 'Debug KAG' })
    },
    openAuthoringWorkspace,
    checkNative: () => check('native'),
    checkWeb: () => check('web'),
    preview,
    stopPreview,
    exportNative: () => exportGame('native'),
    exportWeb: () => exportGame('web'),
    showOutput: () => output.show(true),
  }
  const registrations = Object.entries(handlers).map(([name, run]) => vscode.commands.registerCommand(prefix + name, async () => {
    try { return await run() }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      output.appendLine(message)
      void vscode.window.showErrorMessage(message)
      return undefined
    }
  }))
  const tree = vscode.window.registerTreeDataProvider(viewId, {
    onDidChangeTreeData: viewChanged.event,
    getChildren: (parent) => !parent && trusted() && localFolders().length ? workflow : [],
    getTreeItem: ([command, label, icon]) => {
      const item = new vscode.TreeItem(label)
      item.iconPath = new vscode.ThemeIcon(icon)
      item.command = { command: prefix + command, title: label }
      return item
    },
  })
  const workspaceChanged = vscode.workspace.onDidChangeWorkspaceFolders(({ removed }) => {
    const removedUris = new Set(removed.map(({ uri }) => uri.toString()))
    for (const target of Object.values(diagnostics)) {
      for (const key of removedUris) target.folders.delete(key)
      renderDiagnostics(target)
    }
    if (removedUris.has(previewOwner)) void stopPreview().catch((error) => output.appendLine(error.message))
    if (exportOwner && removedUris.has(exportOwner.folder)) cancelOwnedExport()
    viewChanged.fire()
  })
  const trustGranted = vscode.workspace.onDidGrantWorkspaceTrust(() => viewChanged.fire())
  context.subscriptions.push(output, diagnostics.native.collection, diagnostics.web.collection,
    viewChanged, tree, workspaceChanged, trustGranted, ...registrations)

  const debuggers = new Set()
  return {
    registerDebugger() {
      require('./debug-adapter.cjs').registerDebugger(vscode, context, debuggers, {
        chooseFolder, saveConfirmed, ensureFolder,
        async launch(folder, signal) {
          const project = await openProject(folder)
          const session = await tasks.startDebugRuntime(project, signal)
          try {
            ensureSaved(folder)
            return { ...session, root: project.root, engine: tasks.engineRoot }
          } catch (error) {
            await session.close()
            throw error
          }
        },
      })
    },
    async dispose() {
      disposed = true
      await Promise.allSettled(Array.from(debuggers, adapter => adapter.dispose()))
      await Promise.allSettled([...Array.from(workers, (worker) => worker.close()), tasks?.dispose()])
    },
  }
}

let active
function activate(context) {
  const vscode = require('vscode')
  active = createStudioWorkbench(vscode, context)
  active.registerDebugger()
  require('./language.cjs').registerLanguage(vscode, context)
}
function deactivate() {
  return active?.dispose()
}

module.exports = { activate, deactivate, createStudioWorkbench }
