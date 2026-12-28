const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('caesuraStudio', {
  authorPlatform: process.platform,
  readIdentity: id => ipcRenderer.invoke('studio:read-identity',id),
  planIdentity: (id,input) => ipcRenderer.invoke('studio:plan-identity',id,input),
  applyIdentity: (id,token) => ipcRenderer.invoke('studio:apply-identity',id,token),
  distributionOptions: id => ipcRenderer.invoke('studio:distribution-options',id),
  chooseInstallerTools: id => ipcRenderer.invoke('studio:choose-installer-tools',id),
  chooseInstallerIcon: (id,reset) => ipcRenderer.invoke('studio:choose-installer-icon',id,reset),
  chooseAndroidRuntime: (id,reset) => ipcRenderer.invoke('studio:choose-android-runtime',id,reset),
  buildInstaller: (id,jobId) => ipcRenderer.invoke('studio:build-installer',id,jobId),
  buildMobileProject: (id,jobId,platform,number,reviewedSha256) =>
    ipcRenderer.invoke('studio:build-mobile-project',id,jobId,platform,number,reviewedSha256),
  showInstaller: (id,jobId,platform) => ipcRenderer.invoke('studio:show-installer',id,jobId,platform),
  chooseUpdateInput: (id,role) => ipcRenderer.invoke('studio:choose-update-input',id,role),
  runPlayerUpdate: (id,input) => ipcRenderer.invoke('studio:run-player-update',id,input),
  showPlayerUpdate: (id,token) => ipcRenderer.invoke('studio:show-player-update',id,token),
  ...(process.argv.includes('--studio-terminal') && {
    terminal: (id, input) => ipcRenderer.invoke('studio:terminal', id, input),
    onTerminalEvent: callback => {
      const listener = (_event, data) => callback(data)
      ipcRenderer.on('studio:terminal-event', listener)
      return () => { ipcRenderer.removeListener('studio:terminal-event', listener) }
    },
  }),
  sourceControl: (id, input) => ipcRenderer.invoke('studio:source-control', id, input),
  saveHandoff: (id,report) => ipcRenderer.invoke('studio:save-handoff',id,report),
  languageQuery: (id, input) => ipcRenderer.invoke('studio:language-query', id, input),
  cancelIndex: id => ipcRenderer.invoke('studio:cancel-index', id),
  exploreRoutes: (id,input) => ipcRenderer.invoke('studio:explore-routes',id,input),
  cancelRoutes: id => ipcRenderer.invoke('studio:cancel-routes',id),
  inspections: (id,command) => ipcRenderer.invoke('studio:inspections',id,command),
  debugStart: (id, runId, options) => ipcRenderer.invoke('studio:debug-start', id, runId, options),
  debugCommand: (id, runId, input) => ipcRenderer.invoke('studio:debug-command', id, runId, input),
  onDebugEvent: callback => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('studio:debug-event', listener)
    return () => { ipcRenderer.removeListener('studio:debug-event', listener) }
  },
  previewStop: id => ipcRenderer.invoke('studio:preview-stop', id),
  previewStatus: id => ipcRenderer.invoke('studio:preview-status', id),
  openGuide: () => ipcRenderer.invoke('studio:open-guide'),
  ...(process.argv.includes('--studio-workbench') && {
    openWorkbench: sessionId => ipcRenderer.invoke('studio:open-workbench', sessionId),
  }),
  initialProject: () => ipcRenderer.invoke('studio:initial-project'),
  ...(process.argv.includes('--studio-packaged') && {
    toolReport: refresh => ipcRenderer.invoke('studio:tool-report', refresh === true),
    exportDiagnostics: () => ipcRenderer.invoke('studio:export-diagnostics'),
  }),
  revealRecent: projectId => ipcRenderer.invoke('studio:reveal-recent', projectId),
  duplicateRecent: projectId => ipcRenderer.invoke('studio:duplicate-recent', projectId),
  relocateRecent: projectId => ipcRenderer.invoke('studio:relocate-recent', projectId),
  openProject: () => ipcRenderer.invoke('studio:open-project'),
  importScript: () => ipcRenderer.invoke('studio:import-script'),
  mcpConfig: (id, client, writable) => ipcRenderer.invoke('studio:mcp-config', id, client, writable),
  revealOriginalDrafts: id => ipcRenderer.invoke('studio:original-drafts', id),
  refreshProject: sessionId => ipcRenderer.invoke('studio:refresh-project', sessionId),
  onCloseRequested: callback => {
    const listener = () => callback()
    ipcRenderer.on('studio:close-requested', listener)
    return () => { ipcRenderer.removeListener('studio:close-requested', listener) }
  },
  confirmWindowClose: () => ipcRenderer.invoke('studio:confirm-window-close'),
  reopenProject: projectId => ipcRenderer.invoke('studio:reopen-project', projectId),
  closeProject: sessionId => ipcRenderer.invoke('studio:close-project', sessionId),
  recentProjects: () => ipcRenderer.invoke('studio:recent-projects'),
  listAssets: sessionId => ipcRenderer.invoke('studio:list-assets', sessionId),
  assetPreviewUrl: (sessionId, path) => ipcRenderer.invoke('studio:asset-preview-url', sessionId, path),
  importAsset: (sessionId, kind) => ipcRenderer.invoke('studio:import-asset', sessionId, kind),
  resolveImport: (sessionId, token, action, leaf) => ipcRenderer.invoke('studio:resolve-import', sessionId, token, action, leaf),
  showAssetBackup: (sessionId, relative) => ipcRenderer.invoke('studio:show-asset-backup', sessionId, relative),
  readDocument: (sessionId, path) => ipcRenderer.invoke('studio:read-document', sessionId, path),
  createDocument: (sessionId, path, text, preserveEntry) =>
    ipcRenderer.invoke('studio:create-document', sessionId, path, text, preserveEntry),
  saveBatch: (id,changes) => ipcRenderer.invoke('studio:save-batch',id,changes),
  saveDocument: (sessionId, path, text, revision) =>
    ipcRenderer.invoke('studio:save-document', sessionId, path, text, revision),
  loadDraft: (sessionId, path) => ipcRenderer.invoke('studio:load-draft', sessionId, path),
  storeDraft: (sessionId, draft) => ipcRenderer.invoke('studio:store-draft', sessionId, draft),
  clearDraft: (sessionId, path, text) => ipcRenderer.invoke('studio:clear-draft', sessionId, path, text),
  chooseProjectFolder: () => ipcRenderer.invoke('studio:choose-project-folder'),
  forgetProjectFolder: token => ipcRenderer.invoke('studio:forget-project-folder', token),
  createProject: (template, input) => ipcRenderer.invoke('studio:create-project', template, input),
  duplicateProject: sessionId => ipcRenderer.invoke('studio:duplicate-project', sessionId),
  previewStart: sessionId => ipcRenderer.invoke('studio:preview-start', sessionId),
  previewFrame: (sessionId, input) => ipcRenderer.invoke('studio:preview-frame', sessionId, input),
  checkProject: (sessionId, target) => ipcRenderer.invoke('studio:check-project', sessionId, target),
  localizeLint: (sessionId, language) => ipcRenderer.invoke('studio:localize-lint', sessionId, language),
  localizeExport: (sessionId, language) => ipcRenderer.invoke('studio:localize-export', sessionId, language),
  localizePreview: (sessionId, language) => ipcRenderer.invoke('studio:localize-preview', sessionId, language),
  localizeApply: (sessionId, language, revision) => ipcRenderer.invoke('studio:localize-apply', sessionId, language, revision),
  assetReferences: (sessionId, asset, newLeaf) => ipcRenderer.invoke('studio:asset-references', sessionId, asset, newLeaf),
  assetRename: (sessionId, asset, newLeaf, revision) => ipcRenderer.invoke('studio:asset-rename', sessionId, asset, newLeaf, revision),
  sceneBoundaries: (sessionId, request) => ipcRenderer.invoke('studio:scene-boundaries', sessionId, request),
  startExport: (sessionId, target) => ipcRenderer.invoke('studio:start-export', sessionId, target),
  exportStatus: (sessionId, jobId) => ipcRenderer.invoke('studio:export-status', sessionId, jobId),
  cancelExport: (sessionId, jobId) => ipcRenderer.invoke('studio:cancel-export', sessionId, jobId),
  showExport: (sessionId, jobId) => ipcRenderer.invoke('studio:show-export', sessionId, jobId),
  exportWindows: sessionId => ipcRenderer.invoke('studio:export-windows', sessionId),
  exportWeb: sessionId => ipcRenderer.invoke('studio:export-web', sessionId),
})
