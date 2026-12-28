const { app, BrowserWindow, dialog, ipcMain, nativeTheme, net, protocol, screen, session, shell } = require('electron')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { StudioProjects } = require('./projects.cjs')
const { TextTransactions } = require('./text-transactions.cjs')
const { GameIdentity } = require('./game-identity.cjs')
const { verifyArtifact } = require('./export-jobs.cjs')
const { Distribution } = require('./distribution.cjs')
const { PlayerUpdates, inspect: inspectUpdateFile } = require('./player-updates.cjs')
const { RouteExplorer } = require('./route-explorer.cjs')
const { StudioInspections } = require('./inspections.cjs')
const { reviewHandoff } = require('./handoff.cjs')
const { CreationTarget, writableParent } = require('./creation-target.cjs')
const { windowSize, rememberWorkspaces } = require('./appearance.cjs')
const { AssetImports } = require('./asset-import.cjs')
const { directory } = require('./recent-projects.cjs')
const { assetDialogFilters, mintAssetPreview, serveAssetPreview } = require('./asset-preview.cjs')
const { WorkspaceWorker, engineCandidates, studioError } = require('./workspace.cjs')
const { StudioGameTasks } = require('./game-tasks.cjs')
const { StudioTools } = require('./studio-tools.cjs')
const { SourceControl } = require('./source-control.cjs')
const { StudioDiagnostics } = require('./diagnostics.cjs')
const { inspectToolchain } = require('./toolchain.cjs')
const { StudioTerminal } = require('./terminal.cjs')
const { launchWorkbench, workbenchExecutable } = require('./advanced-workbench.cjs')

const scheme = 'caesura'
const studioURL = scheme + '://studio/index.html'
const editorRoot = path.join(__dirname, '..')
const rendererRoot = path.join(editorRoot, 'dist')
const workbenchRoot = (!app.isPackaged && process.env.CAESURA_STUDIO_WORKBENCH_ROOT) ||
  path.join(process.resourcesPath, 'workbench')
let mainWindow = null
let reflectWorkspace
let projects
let creationTarget
let imports
let gameTasks
let studioTools
let distribution
let updates
let routes
let inspections
const indexEpoch = new Map()
const sourceControl = new SourceControl()
const diagnostics = app.isPackaged ? new StudioDiagnostics(
  () => inspectToolchain({ resources: process.resourcesPath, studioVersion: app.getVersion() }),
  () => sourceControl.available(process.resourcesPath),
  () => inspectToolchain({ resources: process.resourcesPath, studioVersion: app.getVersion(), scope: 'lua' }),
) : null
const terminalWorker = app.isPackaged ? path.join(process.resourcesPath, 'studio-pty', 'terminal-worker.cjs')
  : path.join(editorRoot, 'professional', 'terminal-worker.cjs')
const terminal = new StudioTerminal({
  worker: terminalWorker, node: () => toolchainPaths().node,
  async authorize(workspace) {
    if (!mainWindow || mainWindow.webContents.getURL() !== studioURL) return false
    const reply = await dialog.showMessageBox(mainWindow, {
      type: 'warning', title: 'Caesura Studio', message: '在此工程打开本地终端？',
      detail: workspace.root + '\n\n命令将以你的系统账户运行，可以读取和修改工程外的文件。请仅在信任此工程时继续。',
      buttons: ['取消', '打开终端'], defaultId: 0, cancelId: 0, noLink: true,
    })
    if (reply.response !== 1) return false
    await diagnostics?.require('terminal', true)
    return true
  },
  publish: event => publishToStudio('studio:terminal-event', event),
})
let reviewedTranslation
let reviewedAsset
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

async function workspaceFor(root) {
  await diagnostics?.require('workspace', true)
  const executable = engineExecutable()
  const child = spawn(executable, ['--studio-workspace', root], {
    cwd: path.dirname(executable),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  return new WorkspaceWorker(child)
}

function nodePath() {
  return (!app.isPackaged && process.env.CAESURA_NODE) ||
    path.join(process.resourcesPath, 'toolchain', 'node', process.platform === 'win32' ? 'node.exe' : 'bin/node')
}

function toolchainPaths() {
  const executable = engineExecutable()
  const engineRoot = app.isPackaged ? path.join(process.resourcesPath, 'engine') : path.dirname(executable)
  const python = (!app.isPackaged && process.env.CAESURA_STUDIO_PYTHON) ||
    path.join(process.resourcesPath, 'toolchain', 'python', process.platform === 'win32' ? 'python.exe' : 'bin/python3')
  return { executable, engineRoot, python, node: nodePath() }
}

function gameTaskService() {
  const { executable, engineRoot, python, node } = toolchainPaths()
  return gameTasks ??= new StudioGameTasks(engineRoot, python, path.join(app.getPath('userData'), 'previews'),
    node, executable, async project => {
      await diagnostics?.require('native', true)
      await projects.verifyLaunch(project)
    })
}

function publishToStudio(channel, event) {
  const contents = mainWindow?.webContents
  if (contents && !contents.isDestroyed() && contents.getURL() === studioURL &&
      projects.active?.workspace.sessionId === event.sessionId) contents.send(channel, event)
}

async function retireTools(id) {
  indexEpoch.delete(id)
  distribution?.retire(id)
  updates?.retire(id)
  inspections?.retire(id)
  await routes?.cancel(id)
  imports?.retire(id)
  await Promise.allSettled([terminal.retire(id), studioTools.retire(id), sourceControl.retire(id), gameTasks?.stopPreview()])
}

function resourcePath(address) {
  const url = new URL(address)
  if (url.protocol !== scheme + ':' || url.host !== 'studio' || url.username || url.password) return null
  // Reuse the installed engine font. Other engine assets are outside this protocol route.
  if (url.pathname === '/bundled-font/NotoSansCJKsc-Regular.otf') {
    const assetRoot = app.isPackaged ? path.join(process.resourcesPath, 'engine') : path.join(editorRoot, '..')
    return path.join(assetRoot, 'assets', 'fonts', 'NotoSansCJKsc-Regular.otf')
  }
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
  const reply = await dialog.showOpenDialog(mainWindow, {
    title: '打开工程，旧版 .ks 工程会保留原件并打开 .Ksn 副本', properties: ['openDirectory'],
  })
  return reply.canceled ? null : projects.open(reply.filePaths[0])
}

async function selectScript() {
  const reply = await dialog.showOpenDialog(mainWindow, {
    title: '导入单个 .ks 剧本并创建 .Ksn 工程', properties: ['openFile'],
    filters: [{ name: 'KAG 剧本', extensions: ['ks'] }],
  })
  return reply.canceled ? null : projects.importScript(reply.filePaths[0])
}

async function importKs(source, destination, parentId, fresh) {
  await diagnostics?.require('native', true)
  const parent = await writableParent(path.dirname(destination), [process.resourcesPath, app.getPath('userData')])
  if (parent.folderId !== parentId) throw studioError('LOCATION_CHANGED', '转换副本的位置发生了变化。')
  return gameTaskService().importKs(source, destination, parentId, fresh)
}

async function translationReport(sessionId, language, args = []) {
  await diagnostics?.require('native', true)
  const { workspace } = projects.require(sessionId)
  const report = await gameTaskService().localize(workspace, language, args)
  projects.require(sessionId)
  return report
}

async function exportProject(sessionId, target, background = false) {
  if (target !== 'web' && target !== 'windows' && target !== 'native') {
    throw studioError('INVALID_TARGET', 'Choose a supported export target.')
  }
  projects.require(sessionId)
  const selected = await dialog.showOpenDialog(mainWindow, {
    title: target === 'web' ? '选择 Web 导出目录' : '选择游戏导出目录',
    properties: ['openDirectory', 'createDirectory'],
  })
  const output = selected.filePaths[0]
  if (selected.canceled || !output) return null
  await diagnostics?.require(target === 'web' ? 'web' : 'native', true)
  const { workspace } = projects.require(sessionId)
  await projects.verifyLaunch(workspace)
  projects.require(sessionId)
  if (background) return gameTaskService().startExport(sessionId, workspace, target, output)
  if (target === 'web') return gameTaskService().exportWeb(workspace, output)
  if (target === 'native') return gameTaskService().exportNative(workspace, output)
  return gameTaskService().exportWindows(workspace, output)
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

async function relocateRecent(id) {
  const selected = await dialog.showOpenDialog(mainWindow, {
    title: '重新定位工程', properties: ['openDirectory'],
  })
  if (selected.canceled || !selected.filePaths[0]) return null
  return projects.relocate(id, selected.filePaths[0], async ({ oldRoot, newRoot, verified, draftCount, convert }) => {
    const summary = verified ? '入口剧本与原记录一致。' : '旧记录缺少入口修订，请核对两个位置。'
    const message = await dialog.showMessageBox(mainWindow, {
      type: verified ? 'question' : 'warning', title: '重新定位工程',
      message: convert ? '从这个旧工程生成并打开 .Ksn 副本？' : '将最近工程指向这个目录？',
      detail: [summary, '', '原位置', oldRoot, '新位置', newRoot, '',
        convert ? '原件和原有草稿将保留在原位。' :
          draftCount ? '将一并迁移 ' + draftCount + ' 份已核对的本机草稿。' : '没有需要迁移的草稿。'].join('\n'),
      buttons: ['取消', '确认重新定位'], defaultId: 0, cancelId: 0, noLink: true,
    })
    return message.response === 1
  })
}

async function confirmLegacyDrafts({ name, root, draftCount }) {
  if (!mainWindow || mainWindow.webContents.getURL() !== studioURL) return false
  const message = await dialog.showMessageBox(mainWindow, {
    type: 'warning', title: '核对旧版草稿', message: '这些旧版草稿属于当前工程吗？',
    detail: [name, root, '', '此位置有 ' + draftCount + ' 份旧版草稿，缺少目录身份记录。',
      '请核对工程名和位置。确认后打开对应的剧本可以逐份比较，原文件保持不变。'].join('\n'),
    buttons: ['取消', '确认并打开'], defaultId: 0, cancelId: 0, noLink: true,
  })
  return message.response === 1
}

async function copyProject(root, checkSource) {
  const source = await directory(root)
  if (!source.folderId || await checkSource() !== root) throw studioError('PROJECT_CHANGED', '请先核对原工程。')
  const target = await dialog.showSaveDialog(mainWindow, {
    title: '复制已保存工程', defaultPath: path.join(path.dirname(root), path.basename(root) + ' 副本'),
  })
  if (target.canceled || !target.filePath) return null
  await diagnostics?.require('native', true)
  const selection = new CreationTarget([process.resourcesPath, app.getPath('userData')])
  const { token } = await selection.select(path.dirname(target.filePath))
  return selection.use({ token, name: path.basename(target.filePath) }, (destination, verify) =>
    projects.copySaved(source, destination, async () => {
      if (await checkSource() !== root) throw studioError('PROJECT_CHANGED', '原工程位置已变化，请重新选择。')
      return verify()
    }, (folder, output, parent) => gameTaskService().duplicateProject(folder, output, parent)))
}

function registerProjectIpc() {
  routes = new RouteExplorer({projects,tasks:gameTaskService,verify:async id=>{
    await diagnostics?.requireLua()
    await projects.writable(id)
  }})
  inspections = new StudioInspections(nodePath(),app.getPath('userData'),{
    worker:path.join(app.isPackaged ? process.resourcesPath : editorRoot,'professional','inspection-worker.cjs'),
    verify:async () => {
      if (!diagnostics) return
      const report=await diagnostics.report(true)
      if (report.checks.terminal.some(item=>['manifest','studio','node'].includes(item.component))) {
        throw studioError('TOOLS_NOT_FOUND','随附的 Node.js 未通过校验，请检查安装。')
      }
    },
  })
  const bundledTools = path.join(process.resourcesPath,'toolchain','player')
  const toolRoot = (!app.isPackaged && process.env.CAESURA_STUDIO_PLAYER_TOOLS) || bundledTools
  const plugin = (!app.isPackaged && process.env.CAESURA_STUDIO_NSIS_PLUGIN) || path.join(bundledTools,'StdUtils.dll')
  distribution = new Distribution({
    toolsRoot:process.platform === 'darwin' ? undefined : process.platform === 'win32' && toolRoot === bundledTools
      ? path.join(bundledTools,'nsis') : toolRoot,
    plugin:process.platform === 'win32' ? plugin : undefined,
    job:(id,jobId) => { projects.require(id);return gameTaskService().exportStatus(id,jobId) },
    verify:async () => { await diagnostics?.require('native',true);return toolchainPaths() },
  })
  const identity = new GameIdentity({projects,verify:async () => {
    await diagnostics?.require('native',true)
    return toolchainPaths()
  }})
  const chooseUpdatePath = async options => {
    const selected = await dialog.showOpenDialog(mainWindow,options)
    return selected.canceled ? null : selected.filePaths[0]
  }
  updates = new PlayerUpdates({
    projects,identity,reserved:[process.resourcesPath,app.getPath('userData')],
    chooseFile:chooseUpdatePath,chooseFolder:chooseUpdatePath,
    async verify(signed) {
      const tools=toolchainPaths()
      if (!signed) {
        await diagnostics?.require('native',true)
        return tools
      }
      if (app.isPackaged) {
        const checked = await inspectToolchain({resources:process.resourcesPath,studioVersion:app.getVersion(),scope:'updates'})
        return {...tools,nodeSha256:checked.nodeSha256}
      }
      const node=await fs.promises.realpath(tools.node)
      return {...tools,node,nodeSha256:(await inspectUpdateFile(node,512*1024**2)).sha256}
    },
  })
  const guarded = new Set(['studio:source-control','studio:terminal','studio:open-workbench','studio:duplicate-project',
    'studio:localize-apply','studio:asset-rename','studio:import-asset','studio:debug-start','studio:preview-start',
    'studio:preview-frame','studio:start-export','studio:export-windows','studio:export-web'])
  const switches = new Set(['studio:initial-project', 'studio:open-project', 'studio:import-script', 'studio:reopen-project',
    'studio:duplicate-recent', 'studio:relocate-recent', 'studio:duplicate-project',
    'studio:create-project', 'studio:close-project'])
  const handlers = {
    'studio:terminal': (id, input) => terminal.request(projects.require(id).workspace, input,
      () => projects.require(id)),
    'studio:source-control': (id, input) => sourceControl.request(projects.require(id).workspace, input,
      () => projects.require(id)),
    'studio:save-handoff': async (id,report) => {
      projects.require(id)
      const result=await dialog.showSaveDialog(mainWindow,{
        title:'另存交接清单',defaultPath:'caesura-handoff.json',filters:[{name:'交接清单',extensions:['json']}],
      })
      if (result.canceled || !result.filePath) return false
      if (!/\.json$/i.test(result.filePath)) throw studioError('INVALID_PATH','请选择 JSON 文件。')
      const contents=await reviewHandoff(projects,id,report)
      projects.require(id)
      try { await fs.promises.writeFile(result.filePath,contents,{flag:'wx',mode:0o600}) }
      catch { throw studioError('WRITE_FAILED','请选择可写目录中的新文件名。') }
      return true
    },
    'studio:cancel-index': id => {
      projects.require(id)
      indexEpoch.set(id,Symbol())
      return studioTools.cancelIndex(id)
    },
    'studio:explore-routes': (id,input) => routes.run(id,input),
    'studio:cancel-routes': id => routes.cancel(id),
    'studio:inspections': (id,command) => inspections.request(projects,id,command),
    'studio:language-query': async (id, input) => {
      const epoch=indexEpoch.get(id)
      await diagnostics?.requireLua()
      if (input?.method==='semantics' && epoch!==indexEpoch.get(id)) throw studioError('LANGUAGE_CANCELLED','索引请求已取消。')
      return studioTools.language(id, input)
    },
    'studio:debug-start': (id, runId, options) => studioTools.start(id, runId, options),
    'studio:debug-command': async (id, runId, input) => {
      if (input?.command !== 'exportRoute') return studioTools.command(id,runId,input)
      const request = {command:'failureRoute',pauseId:input.pauseId}
      await studioTools.command(id,runId,request)
      const chosen = await dialog.showSaveDialog(mainWindow,{
        title:'保存最小调试路线',defaultPath:'caesura-route.json',filters:[{name:'路线 JSON',extensions:['json']}],
      })
      if (chosen.canceled || !chosen.filePath) return false
      if (!/\.json$/i.test(chosen.filePath)) throw studioError('INVALID_PATH','请选择一个新的 JSON 文件。')
      const report = await studioTools.command(id,runId,request)
      try { await fs.promises.writeFile(chosen.filePath,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600}) }
      catch { throw studioError('WRITE_FAILED','请选择尚不存在的文件名，并确认目录可写。') }
      return true
    },
    'studio:preview-stop': async id => {
      projects.require(id)
      await gameTasks?.stopPreview()
      projects.require(id)
    },
    'studio:preview-status': id => {
      projects.require(id)
      return { running: !!gameTasks?.active?.running }
    },
    'studio:open-workbench': sessionId => {
      const { workspace } = projects.require(sessionId)
      const { executable, engineRoot, python, node } = toolchainPaths()
      return launchWorkbench({
        workbenchRoot,
        profileRoot: path.join(app.getPath('userData'), 'advanced-workbench'),
        projectRoot: workspace.root,
        studioExecutable: process.execPath,
        studioArgs: app.isPackaged ? [] : [editorRoot],
        engineRoot, engineExecutable: executable, python, node,
      })
    },
    'studio:open-guide': async () => {
      const guide = app.isPackaged
        ? path.join(path.dirname(engineExecutable()), 'Studio-Guide.txt')
        : path.join(editorRoot, '..', 'docs', 'guides', 'studio-getting-started.md')
      const result = await shell.openPath(guide)
      if (result) throw studioError('GUIDE_UNAVAILABLE', result)
    },
    'studio:initial-project': () => {
      if (projects.active) return projects.active.workspace
      launchProject ??= projects.open(projectArgument())
      return launchProject
    },
    'studio:open-project': selectProject,
    'studio:import-script': selectScript,
    'studio:mcp-config': async (id, client, writable) => {
      projects.require(id)
      await diagnostics?.require('native', true)
      return gameTaskService().mcpConfig(projects, id, client, writable)
    },
    'studio:original-drafts': async id => {
      const folder = await projects.originalDrafts(id)
      if (await shell.openPath(folder)) throw studioError('PROFILE_READ_FAILED', '无法打开原工程草稿目录。')
      return null
    },
    'studio:tool-report': refresh => diagnostics?.report(refresh === true),
    'studio:export-diagnostics': async () => {
      if (!diagnostics) throw studioError('DIAGNOSTIC_UNAVAILABLE', '源码模式未提供安装诊断。')
      const file = await dialog.showSaveDialog(mainWindow, {
        title: '导出诊断', defaultPath: 'Caesura-Studio-diagnostics.json',
        filters: [{ name: 'JSON', extensions: ['json'] }],
      })
      if (file.canceled || !file.filePath) return false
      await diagnostics.write(file.filePath)
      return true
    },
    'studio:reveal-recent': async id => {
      const root = await projects.recentDirectory(id)
      if (await shell.openPath(root)) throw studioError('PROJECT_OPEN_FAILED', '无法打开所在目录。')
      return null
    },
    'studio:duplicate-recent': async id => {
      const { root, check } = await projects.recentSource(id)
      return copyProject(root, check)
    },
    'studio:relocate-recent': relocateRecent,
    'studio:refresh-project': id => projects.refresh(id),
    'studio:read-identity': id => identity.read(id),
    'studio:plan-identity': (id,input) => identity.plan(id,input),
    'studio:apply-identity': (id,token) => identity.apply(id,token),
    'studio:distribution-options': id => {
      projects.require(id)
      return distribution.options(id)
    },
    'studio:choose-installer-tools': async id => {
      projects.require(id)
      const win = process.platform === 'win32'
      if (!win && process.platform !== 'linux') throw studioError('INVALID_TARGET','此平台不需要另选工具。')
      const choice = await dialog.showOpenDialog(mainWindow,{
        title:win ? '选择 NSIS 3.0.4.1 工具目录' : '选择含 mksquashfs 和 runtime 的 AppImage 工具目录',
        properties:['openDirectory'],
      })
      if (choice.canceled || !choice.filePaths[0]) return null
      projects.require(id)
      const plugin = win ? await dialog.showOpenDialog(mainWindow,{
        title:'选择 x86-unicode 目录中的 StdUtils.dll',filters:[{name:'StdUtils',extensions:['dll']}],properties:['openFile'],
      }) : undefined
      if (win && (plugin.canceled || !plugin.filePaths[0])) return null
      projects.require(id)
      return distribution.selectTools(id,choice.filePaths[0],plugin?.filePaths[0])
    },
    'studio:choose-installer-icon': async (id,reset) => {
      projects.require(id)
      if (reset === true) return distribution.selectIcon(id,null)
      const selected = await dialog.showOpenDialog(mainWindow,{
        title:'选择独立游戏图标',properties:['openFile'],filters:[{name:'PNG',extensions:['png']}],
      })
      projects.require(id)
      return selected.canceled || !selected.filePaths[0] ? null : distribution.selectIcon(id,selected.filePaths[0])
    },
    'studio:choose-android-runtime': async (id,reset) => {
      projects.require(id)
      if (reset === true) return distribution.selectAndroidRuntime(id,null)
      const selected = await dialog.showOpenDialog(mainWindow,{
        title:'选择含引擎与 SDL3 的 arm64-v8a 目录',properties:['openDirectory'],
      })
      if (selected.canceled || !selected.filePaths[0]) return null
      projects.require(id)
      const result = await distribution.selectAndroidRuntime(id,selected.filePaths[0])
      projects.require(id)
      return result
    },
    'studio:build-installer': (id,jobId) => projects.runTransition(async () => {
      await projects.writable(id)
      return distribution.build(id,jobId)
    }),
    'studio:build-mobile-project': (id,jobId,platform,number,reviewedSha256) => projects.runTransition(async () => {
      await projects.writable(id)
      return distribution.buildMobile(id,jobId,platform,number,reviewedSha256)
    }),
    'studio:show-installer': async (id,jobId,platform) => {
      const filename = await distribution.resolve(id,jobId,platform)
      projects.require(id)
      shell.showItemInFolder(filename)
    },
    'studio:choose-update-input': (id,role) => updates.pick(id,role),
    'studio:run-player-update': (id,input) => updates.run(id,input),
    'studio:show-player-update': async (id,token) => {
      const file = await updates.resolve(id,token)
      projects.require(id)
      shell.showItemInFolder(file)
    },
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
      return selected.canceled || !source ? null : imports.begin(id, source, kind)
    },
    'studio:resolve-import': (id, token, action, leaf) => imports.resolve(id, token, action, leaf),
    'studio:show-asset-backup': async (id, relative) => {
      const file = await imports.backup(id, relative)
      projects.require(id)
      shell.showItemInFolder(file)
      return null
    },
    'studio:read-document': (id, relative) => projects.read(id, relative),
    'studio:create-document': (id, relative, text, preserveEntry) => projects.createDocument(id, relative, text, preserveEntry),
    'studio:save-document': (id, relative, text, revision) => projects.save(id, relative, text, revision),
    'studio:save-batch': (id,changes) => projects.saveBatch(id,changes),
    'studio:load-draft': (id, relative) => projects.loadDraft(id, relative),
    'studio:store-draft': (id, draft) => projects.storeDraft(id, draft),
    'studio:clear-draft': (id, relative, text) => projects.clearDraft(id, relative, text),
    'studio:choose-project-folder': async () => {
      const reply = await dialog.showOpenDialog(mainWindow, {
        title: '选择新工程的保存文件夹', defaultPath: app.getPath('documents'),
        properties: ['openDirectory', 'createDirectory'],
      })
      if (reply.canceled || !reply.filePaths[0]) return null
      return creationTarget.select(reply.filePaths[0])
    },
    'studio:forget-project-folder': token => { creationTarget.forget(token); return null },
    'studio:create-project': (template, input) => creationTarget.use(input, async (target, verify) => {
      await diagnostics?.require('native', true)
      await projects.ensureFreshCopyDestination(target)
      const result = await gameTaskService().createProject(target, template, input.story, await verify())
      try {
        await verify()
        return await projects.openPublished(target, result.folderId)
      } catch {
        throw studioError('CREATED_NOT_OPENED', '工程已经建好，请核对保存位置并使用“打开工程”重试。')
      }
    }),
    'studio:preview-start': id => gameTaskService().startPreview(projects.require(id).workspace),
    'studio:duplicate-project': async id => copyProject(await projects.activeDirectory(id), () => projects.activeDirectory(id)),
    'studio:preview-frame': async (id, input) => {
      const { workspace } = projects.require(id)
      const frame = await gameTaskService().capturePreview(workspace, input)
      projects.require(id)
      return frame
    },
    'studio:scene-boundaries': async (id, request) => {
      await diagnostics?.requireLua()
      const { workspace } = projects.require(id)
      if (!request || typeof request.path !== 'string' || !workspace.documents.includes(request.path) ||
          !/\.ksn?$/i.test(request.path) || typeof request.text !== 'string' ||
          !request.text.isWellFormed() || Buffer.byteLength(request.text) > 2 * 1024 * 1024) {
        throw studioError('INVALID_DOCUMENT', 'Select a KAG document in this project.')
      }
      return gameTaskService().sceneBoundaries(request.text)
    },
    'studio:check-project': async (id, target) => {
      await diagnostics?.require(target === 'web' ? 'web' : 'native', true)
      const { workspace } = projects.require(id)
      const report = await gameTaskService().checkProject(workspace, target)
      projects.require(id)
      return report
    },
    'studio:localize-lint': (id, language) => translationReport(id, language),
    'studio:localize-export': async (id, language) => {
      projects.require(id)
      const output = await dialog.showSaveDialog(mainWindow, {
        title: '导出翻译表', defaultPath: 'translation.csv',
        filters: [{ name: 'CSV', extensions: ['csv'] }],
      })
      if (output.canceled) return null
      const report = await translationReport(id, language, ['--export-csv', output.filePath])
      if (!report.exported) throw studioError('TRANSLATION_EXPORT_FAILED',
        report.issues.find(issue => issue.severity === 'error')?.message || '工具未确认已导出翻译表。')
      return { output: output.filePath }
    },
    'studio:localize-preview': async (id, language) => {
      projects.require(id)
      const input = await dialog.showOpenDialog(mainWindow, {
        title: '打开翻译表', properties: ['openFile'],
        filters: [{ name: 'CSV', extensions: ['csv'] }],
      })
      if (input.canceled) return null
      const filename = input.filePaths[0]
      const report = await translationReport(id, language, ['--import-csv', filename])
      reviewedTranslation = { id, language, filename, revision: report.revision }
      return report
    },
    'studio:localize-apply': async (id, language, revision) => {
      if (!reviewedTranslation || reviewedTranslation.id !== id ||
          reviewedTranslation.language !== language || reviewedTranslation.revision !== revision) {
        throw studioError('TRANSLATIONS_STALE', '请重新检查翻译表，再应用修改。')
      }
      const { filename } = reviewedTranslation
      reviewedTranslation = undefined
      return translationReport(id, language, ['--import-csv', filename, '--apply', '--expected-revision', revision])
    },
    'studio:asset-references': async (id, asset, newLeaf) => {
      await diagnostics?.require('native', true)
      const { workspace } = projects.require(id)
      const report = await gameTaskService().assetReferences(workspace, asset, newLeaf)
      projects.require(id)
      if (newLeaf !== undefined) reviewedAsset = { id, asset, newLeaf, revision: report.revision }
      return report
    },
    'studio:asset-rename': async (id, asset, newLeaf, revision) => {
      await diagnostics?.require('native', true)
      const { workspace } = projects.require(id)
      if (!reviewedAsset || reviewedAsset.id !== id || reviewedAsset.asset !== asset ||
          reviewedAsset.newLeaf !== newLeaf || reviewedAsset.revision !== revision) {
        throw studioError('ASSET_REVIEW_STALE', '请重新预览素材更名，再应用修改。')
      }
      reviewedAsset = undefined
      const report = await gameTaskService().assetReferences(workspace, asset, newLeaf, revision)
      projects.require(id)
      return report
    },
    'studio:start-export': (id, target) => exportProject(id, target, true),
    'studio:export-status': (id, jobId) => {
      projects.require(id)
      return gameTaskService().exportStatus(id, jobId)
    },
    'studio:cancel-export': (id, jobId) => {
      projects.require(id)
      return gameTaskService().cancelExport(id, jobId)
    },
    'studio:show-export': async (id, jobId) => {
      projects.require(id)
      const job = gameTaskService().exportStatus(id, jobId)
      const filename = await verifyArtifact(job)
      projects.require(id)
      shell.showItemInFolder(filename)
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
        if (guarded.has(channel)) await projects.writable(args[0])
        const value = await handler(...args)
        // A resize is cosmetic. An OS refusal must never turn a successful
        // save, import or project switch into a failed operation.
        if (switches.has(channel)) {
          try { reflectWorkspace?.(!!projects.active) } catch { /* retain current bounds */ }
        }
        return { ok: true, value }
      } catch (error) {
        return { ok: false, error: { code: error.code || 'STUDIO_ERROR', message: error.message } }
      }
    })
  }
}

async function createWindow() {
  const additionalArguments = []
  if (app.isPackaged) additionalArguments.push('--studio-packaged')
  if (fs.existsSync(workbenchExecutable(workbenchRoot))) additionalArguments.push('--studio-workbench')
  if (fs.existsSync(terminalWorker) && fs.existsSync(nodePath())) additionalArguments.push('--studio-terminal')
  const { width, height } = screen.getPrimaryDisplay().workAreaSize
  const initialWorkspace = process.argv.includes('--project')
  const windowColor = () => nativeTheme.shouldUseDarkColors ? '#252527' : '#f5f5f7'
  mainWindow = new BrowserWindow({
    ...windowSize(initialWorkspace, { width, height }),
    minWidth: Math.min(640, width),
    minHeight: Math.min(400, height),
    title: 'Caesura Studio',
    backgroundColor: windowColor(),
    icon: path.join(rendererRoot, 'studio-icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      additionalArguments,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  reflectWorkspace = rememberWorkspaces(mainWindow, bounds => screen.getDisplayMatching(bounds).workArea, initialWorkspace)
  const syncColor = () => mainWindow?.setBackgroundColor(windowColor())
  nativeTheme.on('updated', syncColor)
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  function detachRenderer() {
    launchProject = Promise.resolve(null)
    creationTarget.forget(creationTarget.selection?.token)
    reviewedTranslation = reviewedAsset = undefined
    if (projects.active) void retireTools(projects.active.workspace.sessionId)
  }
  mainWindow.webContents.on('render-process-gone', detachRenderer)
  mainWindow.webContents.on('did-start-navigation', ({ isSameDocument, isMainFrame }) => {
    if (isMainFrame && !isSameDocument && launchProject) detachRenderer()
  })
  mainWindow.webContents.on('will-navigate', event => event.preventDefault())
  mainWindow.webContents.on('will-attach-webview', event => event.preventDefault())
  mainWindow.webContents.on('will-prevent-unload', event => {
    if (closeApproved) event.preventDefault()
    else mainWindow?.webContents.send('studio:close-requested')
  })
  mainWindow.on('closed', () => {
    nativeTheme.off('updated', syncColor)
    reflectWorkspace = undefined
    mainWindow = null
  })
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
    const textWriter = async () => {
      await diagnostics?.require('native',true)
      const { engineRoot,python } = toolchainPaths()
      return new TextTransactions(engineRoot,python,app.getPath('userData'))
    }
    projects = new StudioProjects(app.getPath('userData'), workspaceFor, retireTools, confirmLegacyDrafts, {
      commit: async (folder,changes) => (await textWriter()).commit(folder,changes),
      recover: async folder => (await textWriter()).recover(folder),
    }, importKs)
    creationTarget = new CreationTarget([process.resourcesPath, app.getPath('userData')])
    imports = new AssetImports(projects, async (workspace, asset) => {
      await diagnostics?.require('native', true)
      await projects.activeDirectory(workspace.sessionId)
      return gameTaskService().assetReferences(workspace, asset)
    }, async kind => {
      assetDialogFilters(kind)
      const { engineRoot } = toolchainPaths()
      try {
        return await fs.promises.readdir(path.join(engineRoot, 'assets', kind))
      } catch (error) {
        if (error.code === 'ENOENT') return []
        throw studioError('INVALID_ASSET', '无法核对安装包的共享素材，请检查工具体检。')
      }
    })
    studioTools = new StudioTools({
      projects, tasks: gameTaskService, checkDebug: () => diagnostics?.require('debug', true),
      chooseReplay: async () => {
        const result = await dialog.showOpenDialog(mainWindow, {
          title:'回放调试路线',properties:['openFile'],filters:[{name:'调试路线 JSON',extensions:['json']}],
        })
        return result.canceled ? null : result.filePaths[0]
      },
      professional: path.join(app.isPackaged ? process.resourcesPath : editorRoot, 'professional'),
      publish: event => publishToStudio('studio:debug-event', event),
    })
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
    Promise.allSettled([distribution?.active,updates?.active,routes?.dispose(),inspections?.dispose()])
      .then(() => projects.dispose()).finally(() => gameTasks?.dispose()).finally(() => {
      quitting = true
      session.defaultSession.flushStorageData()
      app.quit()
    })
  })
}
