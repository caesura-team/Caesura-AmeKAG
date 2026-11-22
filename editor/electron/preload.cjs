const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('caesuraStudio', {
  openGuide: () => ipcRenderer.invoke('studio:open-guide'),
  initialProject: () => ipcRenderer.invoke('studio:initial-project'),
  openProject: () => ipcRenderer.invoke('studio:open-project'),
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
  readDocument: (sessionId, path) => ipcRenderer.invoke('studio:read-document', sessionId, path),
  saveDocument: (sessionId, path, text, revision) =>
    ipcRenderer.invoke('studio:save-document', sessionId, path, text, revision),
  loadDraft: (sessionId, path) => ipcRenderer.invoke('studio:load-draft', sessionId, path),
  storeDraft: (sessionId, draft) => ipcRenderer.invoke('studio:store-draft', sessionId, draft),
  clearDraft: (sessionId, path, text) => ipcRenderer.invoke('studio:clear-draft', sessionId, path, text),
  createProject: template => ipcRenderer.invoke('studio:create-project', template),
  previewStart: sessionId => ipcRenderer.invoke('studio:preview-start', sessionId),
  previewFrame: sessionId => ipcRenderer.invoke('studio:preview-frame', sessionId),
  sceneBoundaries: (sessionId, request) => ipcRenderer.invoke('studio:scene-boundaries', sessionId, request),
  exportWindows: sessionId => ipcRenderer.invoke('studio:export-windows', sessionId),
  exportWeb: sessionId => ipcRenderer.invoke('studio:export-web', sessionId),
})
