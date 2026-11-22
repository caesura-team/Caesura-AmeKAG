const { app, BrowserWindow, dialog, ipcMain, net, protocol, session, shell } = require('electron')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { StudioProjects } = require('./projects.cjs')
const { assetDialogFilters, mintAssetPreview, serveAssetPreview } = require('./asset-preview.cjs')
const { WorkspaceWorker, engineCandidates, studioError } = require('./workspace.cjs')
const { StudioGameTasks } = require('./game-tasks.cjs')

const scheme = 'caesura'
const studioURL = scheme + '://studio/index.html'
const editorRoot = path.join(__dirname, '..')
const rendererRoot = path.join(editorRoot, 'dist')
let mainWindow = null
let projects
let gameTasks
let launchProject
let quitting = false
let closeApproved = false

protocol.registerSchemesAsPrivileged([{
  scheme,
  privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true, stream: true },
}])

function engineExecutable() {
  const override = process.env.CAESURA_ENGINE_EXE
  const candidates = engineCandidates(process.resourcesPath, editorRoot, app.isPackaged, override)
  const executable = candidates.find(value => path.isAbsolute(value) && fs.statSync(value, {
    throwIfNoEntry: false,
  })?.isFile())
  if (!executable) {
    throw studioError('ENGINE_NOT_FOUND', 'The Caesura engine was not found in this Studio installation.')
  }
  return executable
}

function workspaceFor(root) {
  const executable = engineExecutable()
  const child = spawn(executable, ['--studio-workspace', root], {
    cwd: path.dirname(executable),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  return new WorkspaceWorker(child)
}

function gameTaskService() {
  const engineRoot = path.dirname(engineExecutable())
  const python = (!app.isPackaged && process.env.CAESURA_STUDIO_PYTHON) ||
    path.join(process.resourcesPath, 'toolchain', 'python', process.platform === 'win32' ? 'python.exe' : 'bin/python3')
  const node = (!app.isPackaged && process.env.CAESURA_NODE) ||
    path.join(process.resourcesPath, 'toolchain', 'node', process.platform === 'win32' ? 'node.exe' : 'bin/node')
  return gameTasks ??= new StudioGameTasks(engineRoot, python, path.join(app.getPath('userData'), 'previews'), node)
}

function resourcePath(address) {
  const url = new URL(address)
  if (url.protocol !== scheme + ':' || url.host !== 'studio' || url.username || url.password) return null
  const parts = decodeURIComponent(url.pathname.slice(1) || 'index.html').split('/')
  if (parts.some(part => part === '' || part === '.' || part === '..' || /[\\:\u0000-\u001f]/u.test(part))) {
    return null
  }
  return path.join(rendererRoot, ...parts)
}

function installProtocol() {
  const readAsset = projects.readAsset.bind(projects)
  protocol.handle(scheme, async request => {
    try {
      const asset = await serveAssetPreview(request, readAsset)
      if (asset) return asset
      if (request.method !== 'GET') return new Response(null, { status: 405 })
      const resource = resourcePath(request.url)
      if (!resource) return new Response(null, { status: 404 })
      const reply = await net.fetch(pathToFileURL(resource).href)
      const headers = new Headers(reply.headers)
      headers.set('Content-Security-Policy',
        "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
        "worker-src 'self' blob:; img-src 'self' data: blob:; font-src 'self' data:; " +
        "media-src 'self' blob:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'")
      return new Response(reply.body, { status: reply.status, headers })
    } catch {
      return new Response(null, { status: 404 })
    }
  })
}

async function selectProject() {
  const reply = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] })
  return reply.canceled ? null : projects.open(reply.filePaths[0])
}

async function exportProject(sessionId, target) {
  projects.require(sessionId)
  const selected = await dialog.showOpenDialog(mainWindow, {
    title: target === 'web' ? '选择 Web 导出目录' : '选择游戏导出目录',
    properties: ['openDirectory', 'createDirectory'],
  })
  if (selected.canceled) return null
  const { workspace } = projects.require(sessionId)
  const output = selected.filePaths[0]
  return target === 'web' ? gameTaskService().exportWeb(workspace, output)
    : gameTaskService().exportWindows(workspace, output)
}

function projectArgument() {
  const index = process.argv.indexOf('--project')
  if (index < 0) return null
  const selected = process.argv[index + 1]
  if (!selected || !path.isAbsolute(selected)) {
    throw studioError('INVALID_PATH', 'Supply an absolute folder path after --project.')
  }
  return selected
}

function registerProjectIpc() {
  const handlers = {
    'studio:open-guide': async () => {
      const guide = app.isPackaged
        ? path.join(path.dirname(engineExecutable()), 'Studio-Guide.txt')
        : path.join(editorRoot, '..', 'docs', 'guides', 'studio-getting-started.md')
      const result = await shell.openPath(guide)
      if (result) throw studioError('GUIDE_UNAVAILABLE', result)
    },
    'studio:initial-project': () => {
      launchProject ??= projects.open(projectArgument())
      return launchProject
    },
    'studio:open-project': selectProject,
    'studio:confirm-window-close': () => {
      closeApproved = true
      setImmediate(() => mainWindow?.close())
    },
    'studio:reopen-project': id => projects.reopen(id),
    'studio:close-project': id => projects.close(id),
    'studio:recent-projects': () => projects.recentProjects(),
    'studio:list-assets': id => projects.listAssets(id),
    'studio:asset-preview-url': (id, relative) =>
      mintAssetPreview(id, relative, projects.readAsset.bind(projects)),
    'studio:import-asset': async (id, kind) => {
      projects.require(id)
      const selected = await dialog.showOpenDialog(mainWindow, {
        title: '导入素材', properties: ['openFile'], filters: assetDialogFilters(kind),
      })
      const source = selected.filePaths[0]
      return selected.canceled || !source ? null : projects.importAsset(id, source, kind)
    },
    'studio:read-document': (id, relative) => projects.read(id, relative),
    'studio:save-document': (id, relative, text, revision) => projects.save(id, relative, text, revision),
    'studio:load-draft': (id, relative) => projects.loadDraft(id, relative),
    'studio:store-draft': (id, draft) => projects.storeDraft(id, draft),
    'studio:clear-draft': (id, relative, text) => projects.clearDraft(id, relative, text),
    'studio:create-project': async template => {
      const target = await dialog.showSaveDialog(mainWindow, {
        title: '新建工程', defaultPath: path.join(app.getPath('documents'), '我的作品'),
      })
      if (target.canceled) return null
      await gameTaskService().createProject(target.filePath, template)
      return projects.open(target.filePath)
    },
    'studio:preview-start': id => gameTaskService().startPreview(projects.require(id).workspace),
    'studio:preview-frame': async id => {
      const { workspace } = projects.require(id)
      const frame = await gameTaskService().capturePreview(workspace)
      projects.require(id)
      return frame
    },
    'studio:scene-boundaries': (id, request) => {
      const { workspace } = projects.require(id)
      if (!request || typeof request.path !== 'string' || !workspace.documents.includes(request.path) ||
          !request.path.toLowerCase().endsWith('.ks') || typeof request.text !== 'string' ||
          !request.text.isWellFormed() || Buffer.byteLength(request.text) > 2 * 1024 * 1024) {
        throw studioError('INVALID_DOCUMENT', 'Select a KAG document in this project.')
      }
      return gameTaskService().sceneBoundaries(request.text)
    },
    'studio:export-windows': id => exportProject(id, 'windows'),
    'studio:export-web': id => exportProject(id, 'web'),
  }
  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.handle(channel, async (event, ...args) => {
      if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame ||
          event.senderFrame?.url !== studioURL) {
        return { ok: false, error: { code: 'UNTRUSTED_FRAME', message: 'This request is outside Studio.' } }
      }
      try {
        return { ok: true, value: await handler(...args) }
      } catch (error) {
        return { ok: false, error: { code: error.code || 'STUDIO_ERROR', message: error.message } }
      }
    })
  }
}

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: 'Caesura Studio',
    backgroundColor: '#1e1e2e',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-navigate', event => event.preventDefault())
  mainWindow.webContents.on('will-attach-webview', event => event.preventDefault())
  mainWindow.webContents.on('will-prevent-unload', event => {
    if (closeApproved) event.preventDefault()
    else mainWindow?.webContents.send('studio:close-requested')
  })
  mainWindow.on('closed', () => { mainWindow = null })
  await mainWindow.loadURL(studioURL)
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore()
    mainWindow?.focus()
  })

  app.whenReady().then(async () => {
    if (!fs.existsSync(path.join(rendererRoot, 'index.html'))) {
      throw new Error('Studio UI is missing. Run npm run build in the editor directory before local development.')
    }
    projects = new StudioProjects(app.getPath('userData'), workspaceFor)
    installProtocol()
    session.defaultSession.setPermissionCheckHandler(() => false)
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    registerProjectIpc()
    await createWindow()
  }).catch(error => {
    dialog.showErrorBox('Caesura Studio', error.message)
    app.quit()
  })

  app.on('window-all-closed', () => app.quit())
  app.on('will-quit', event => {
    if (quitting || !projects) return
    event.preventDefault()
    Promise.allSettled([projects.dispose(), gameTasks?.dispose()]).finally(() => {
      quitting = true
      app.quit()
    })
  })
}
