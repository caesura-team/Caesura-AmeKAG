import { useCallback, useEffect, useRef, useState } from 'react'
import { request, type StudioBridge, type StudioDocument, type StudioDraft, type StudioRecentProject, type StudioTemplate, type StudioWorkspace } from './bridge'
import { applySourceChanges, displaySource, type SourceChange } from './sourceText'

interface OpenDocument {
  saved: StudioDocument
  text: string
  saving: boolean
  draft?: StudioDraft
  conflict?: StudioDocument
}

type ProjectAction = 'open' | 'close' | 'window-close' | StudioRecentProject | { template: StudioTemplate }

interface Workbench {
  project: StudioWorkspace | null
  recent: StudioRecentProject[]
  files: OpenDocument[]
  active: string | null
  reading?: string
  readError?: { path: string; message: string }
  busy: boolean
  switchRequest?: ProjectAction | { documentPath: string }
  error?: string
  draftError?: string
  projectOperation?: 'preview' | 'export-windows' | 'export-web'
  projectResult?: { message: string; log?: string }
}

const empty: Workbench = { project: null, recent: [], files: [], active: null, busy: false }
const dirty = (file: OpenDocument) => file.text !== file.saved.text

export function useStudioWorkspace(bridge: StudioBridge) {
  const [state, setState] = useState(empty)
  const live = useRef(state)
  const draftsOnDisk = useRef(new Map<string, StudioDraft>())
  const pendingDrafts = useRef(new Map<string, Promise<boolean>>())

  const update = useCallback((transform: (previous: Workbench) => Workbench) => {
    live.current = transform(live.current)
    setState(live.current)
  }, [])

  function updateFile(path: string, transform: (file: OpenDocument) => OpenDocument) {
    update((current) => ({
      ...current,
      files: current.files.map((file) => file.saved.path === path ? transform(file) : file),
    }))
  }

  async function refreshRecent() {
    const result = await request(() => bridge.recentProjects())
    if (result.ok) update((current) => ({ ...current, recent: result.value }))
  }

  async function openDocument(path: string) {
    const { project, files, reading } = live.current
    if (!project || reading) return
    if (files.some((file) => file.saved.path === path)) {
      update((current) => ({ ...current, active: path, readError: undefined }))
      return
    }

    update((current) => ({ ...current, reading: path, readError: undefined }))
    const [document, draft] = await Promise.all([
      request(() => bridge.readDocument(project.sessionId, path)),
      request(() => bridge.loadDraft(project.sessionId, path)),
    ])
    if (live.current.project?.sessionId !== project.sessionId) return

    if (!document.ok) {
      update((current) => ({ ...current, reading: undefined, readError: { path, message: document.error.message } }))
      return
    }

    const backup = draft.ok ? draft.value : null
    const saved = document.value
    if (backup) draftsOnDisk.current.set(path, backup)
    const recovery = backup && backup.text !== saved.text ? backup : undefined
    update((current) => ({
      ...current,
      active: path,
      reading: undefined,
      draftError: draft.ok ? current.draftError : draft.error.message,
      files: [...current.files, { saved, text: saved.text, saving: false, draft: recovery }],
    }))
  }

  async function showProject(project: StudioWorkspace | null) {
    if (project?.sessionId === live.current.project?.sessionId) return

    draftsOnDisk.current.clear()
    pendingDrafts.current.clear()
    update((current) => ({ ...empty, recent: current.recent, project, busy: current.busy }))
    if (project?.entry) await openDocument(project.entry)
  }

  useEffect(() => {
    let cancelled = false
    void refreshRecent()
    if (bridge.initialProject) {
      update((current) => ({ ...current, busy: true }))
      void request(() => bridge.initialProject!()).then(async (result) => {
        if (cancelled) return
        if (result.ok) await showProject(result.value)
        else update((current) => ({ ...current, error: result.error.message }))
        if (!cancelled) update((current) => ({ ...current, busy: false }))
      })
    }
    return () => { cancelled = true }
    // The preload bridge is fixed for this renderer's lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, update])

  function queueDraft(project: StudioWorkspace, path: string) {
    const queue = pendingDrafts.current
    const previous = queue.get(path) ?? Promise.resolve(true)
    const pending = previous.then(async () => {
      if (queue.get(path) !== pending) return true
      if (project.sessionId !== live.current.project?.sessionId) return true
      const file = live.current.files.find((doc) => doc.saved.path === path)
      if (!file || file.draft) return true
      const stored = draftsOnDisk.current.get(path)
      const desired = dirty(file) ? { path, text: file.text, baseRevision: file.saved.revision } : null
      if (stored?.text === desired?.text && stored?.baseRevision === desired?.baseRevision) return true
      const result = desired
        ? await request(() => bridge.storeDraft(project.sessionId, desired))
        : await request(() => bridge.clearDraft(project.sessionId, path, stored!.text))
      if (project.sessionId !== live.current.project?.sessionId) return false
      if (result.ok) {
        if (desired) draftsOnDisk.current.set(path, desired)
        else draftsOnDisk.current.delete(path)
      } else {
        update((current) => ({ ...current, draftError: `${path} · ${result.error.message}` }))
      }
      return result.ok
    })
    queue.set(path, pending)
    void pending.then(() => { if (queue.get(path) === pending) queue.delete(path) })
    return pending
  }

  function edit(path: string, next: string, changes?: readonly SourceChange[]) {
    const { project, busy } = live.current
    if (!project || busy || live.current.switchRequest) return
    updateFile(path, (file) => {
      if (file.draft || file.conflict) return file
      const normalized = next.replace(/\r\n?/g, '\n')
      const text = normalized === displaySource(file.saved.text)
        ? file.saved.text
        : applySourceChanges(file.text, normalized, changes)
      return { ...file, text }
    })
    void queueDraft(project, path)
  }

  async function save(path: string) {
    const { project, files } = live.current
    const file = files.find((doc) => doc.saved.path === path)
    if (!project || !file || file.saving || file.draft || file.conflict) return false
    if (!dirty(file)) return true
    const submitted = file.text
    update((current) => ({ ...current, error: undefined }))
    updateFile(path, (current) => ({ ...current, saving: true }))
    const result = await request(() => bridge.saveDocument(project.sessionId, path, submitted, file.saved.revision))
    if (live.current.project?.sessionId !== project.sessionId) return false
    if (result.ok) {
      const saved = result.value
      updateFile(path, (current) => ({
        ...current,
        saved,
        text: current.text === submitted ? saved.text : current.text,
        saving: false,
      }))
      void queueDraft(project, path)
    } else {
      updateFile(path, (current) => ({ ...current, saving: false }))
      update((current) => ({ ...current, error: `${path} · ${result.error.message}` }))
      if (/conflict|stale_revision|revision_mismatch/i.test(result.error.code)) await compareDisk(path)
    }
    return result.ok
  }

  async function saveAll() {
    const paths = live.current.files.filter(dirty).map((file) => file.saved.path)
    for (const path of paths) {
      if (!(await save(path))) return false
    }
    return true
  }

  async function compareDisk(path: string) {
    const project = live.current.project
    if (!project) return
    const result = await request(() => bridge.readDocument(project.sessionId, path))
    if (live.current.project?.sessionId !== project.sessionId) return
    if (result.ok) {
      updateFile(path, (file) => file.saved.revision === result.value.revision
        ? file : { ...file, conflict: result.value })
    } else {
      update((current) => ({ ...current, error: `${path} · ${result.error.message}` }))
    }
  }

  function resolveConflict(path: string, useLocal: boolean) {
    const project = live.current.project
    if (!project) return
    updateFile(path, (file) => {
      if (!file.conflict) return file
      const saved = file.conflict
      return { ...file, saved, conflict: undefined, text: useLocal ? file.text : saved.text }
    })
    update((current) => ({ ...current, error: undefined }))
    void queueDraft(project, path)
  }

  function resolveDraft(path: string, restore: boolean) {
    const project = live.current.project
    if (!project) return
    updateFile(path, (file) => {
      if (!file.draft) return file
      return { ...file, text: restore ? file.draft.text : file.saved.text, draft: undefined }
    })
    void queueDraft(project, path)
  }

  async function changeProject(action: ProjectAction, resolution?: 'save' | 'draft') {
    const { project, files, busy } = live.current
    if (busy || files.some((file) => file.saving)) return
    update((current) => ({ ...current, busy: true, error: undefined, switchRequest: undefined }))
    try {
      if (resolution === 'save' && !(await saveAll())) return
      if (project) {
        const flushed = await Promise.all(files.map((file) => queueDraft(project, file.saved.path)))
        if (flushed.some((success) => !success)) return
      }
      if (action === 'window-close') {
        const result = await request(() => bridge.confirmWindowClose!())
        if (!result.ok) update((current) => ({ ...current, error: result.error.message }))
        return
      }
      if (action === 'close') {
        if (!project) return
        const result = await request(() => bridge.closeProject(project.sessionId))
        if (result.ok) await showProject(null)
        else update((current) => ({ ...current, error: result.error.message }))
        return
      }
      const result = await request(() => {
        if (action === 'open') return bridge.openProject()
        if ('projectId' in action) return bridge.reopenProject(action.projectId)
        return bridge.createProject!(action.template)
      })
      if (result.ok && result.value) await showProject(result.value)
      if (!result.ok) update((current) => ({ ...current, error: result.error.message }))
      await refreshRecent()
    } finally {
      update((current) => ({ ...current, busy: false }))
    }
  }

  function askProjectAction(action: ProjectAction) {
    const { files, busy } = live.current
    if (busy || files.some((file) => file.saving)) return
    if (files.some(dirty)) update((current) => ({ ...current, switchRequest: action }))
    else void changeProject(action)
  }

  async function finishDocumentClose(path: string, resolution?: 'save' | 'draft') {
    const { project, files, busy } = live.current
    const file = files.find((doc) => doc.saved.path === path)
    if (!project || !file || busy || file.saving) return

    // Pause edits while saving or flushing the final draft. The document
    // remains open until the requested operation settles successfully.
    update((current) => ({ ...current, busy: true, switchRequest: undefined }))
    try {
      if (resolution === 'save' && !(await save(path))) {
        update((current) => ({ ...current, active: path }))
        return
      }
      if (!(await queueDraft(project, path))) return
      if (live.current.project?.sessionId !== project.sessionId) return
      update((current) => {
        const latest = current.files.find((doc) => doc.saved.path === path)
        if (!latest || latest.saving || (resolution !== 'draft' && (dirty(latest) || latest.draft))) return current
        const remaining = current.files.filter((doc) => doc.saved.path !== path)
        return { ...current, files: remaining, active: current.active === path ? remaining.at(-1)?.saved.path ?? null : current.active }
      })
    } finally {
      update((current) => ({ ...current, busy: false }))
    }
  }

  function closeDocument(path: string) {
    const { files, busy, switchRequest } = live.current
    const file = files.find((doc) => doc.saved.path === path)
    if (busy || switchRequest || !file) return
    if (dirty(file) || file.saving || file.draft) {
      update((current) => ({ ...current, switchRequest: { documentPath: path } }))
    } else void finishDocumentClose(path)
  }

  async function runProject(operation: 'preview' | 'export-windows' | 'export-web') {
    const { project, busy, files } = live.current
    if (!project || busy || files.some((file) => dirty(file) || file.saving || file.draft)) return
    update((current) => ({ ...current, busy: true, projectOperation: operation, error: undefined, projectResult: undefined }))
    try {
      if (operation === 'preview' && bridge.previewStart) {
        const result = await request(() => bridge.previewStart!(project.sessionId))
        update((current) => result.ok
          ? { ...current, projectResult: { message: result.value.running ? '预览已启动' : '预览未启动' } }
          : { ...current, error: result.error.message })
      }
      const exporter = operation === 'export-windows' ? bridge.exportWindows : operation === 'export-web' ? bridge.exportWeb : undefined
      if (exporter) {
        const result = await request(() => exporter(project.sessionId))
        if (result.ok && result.value === null) return
        update((current) => result.ok
          ? { ...current, projectResult: { message: `游戏包已导出到 ${result.value!.output}`, log: result.value!.log } }
          : { ...current, error: result.error.message })
      }
    } finally {
      update((current) => ({ ...current, busy: false, projectOperation: undefined }))
    }
  }

  return {
    state, live, active: state.files.find((file) => file.saved.path === state.active), dirty,
    openDocument, closeDocument, edit, save, saveAll, resolveDraft, compareDisk, resolveConflict,
    askProjectAction, runProject,
    openGuide: async () => {
      if (!bridge.openGuide) return
      const result = await request(bridge.openGuide)
      if (!result.ok) update((current) => ({ ...current, error: result.error.message }))
    },
    requestWindowClose: () => {
      const { busy, files } = live.current
      if (busy || files.some((file) => file.saving || dirty(file))) {
        update((current) => ({ ...current, switchRequest: 'window-close' }))
      } else void changeProject('window-close')
    },
    retryDrafts: async () => {
      const { project, files } = live.current
      if (!project) return
      update((current) => ({ ...current, draftError: undefined }))
      await Promise.all(files.map((file) => queueDraft(project, file.saved.path)))
    },
    finishSwitch: (resolution: 'save' | 'draft') => {
      const action = live.current.switchRequest
      if (typeof action === 'object' && 'documentPath' in action) {
        void finishDocumentClose(action.documentPath, resolution)
      } else if (action) void changeProject(action, resolution)
    },
    cancelSwitch: () => update((current) => ({ ...current, switchRequest: undefined })),
  }
}
