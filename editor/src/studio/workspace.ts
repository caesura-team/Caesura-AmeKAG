import { useCallback, useEffect, useRef, useState } from 'react'
import { exportFinished, request, type StudioAssetReferenceReport, type StudioBridge, type StudioDocument, type StudioDraft, type StudioExportJob, type StudioRecentProject, type StudioResult, type StudioTemplate, type StudioWorkspace } from './bridge'
import { applySourceChanges, displaySource, type SourceChange } from './sourceText'
import type { ReplacementFile } from './searchReplace'
import type { OperationIssue, RunAction } from './RecoveryNotice'
import type { StudioCreation } from './bridge'
import type { Opening } from './launcher/intro'
import { revise } from './navigation/snapshot'
import { advanceHistory, type Direction, type Group, type History } from './navigation/proposal'
import { prepareGroup } from './navigation/operation'

export interface OpenDocument {
  version?: number
  saved: StudioDocument
  text: string
  saving: boolean
  draft?: StudioDraft
  conflict?: StudioDocument
  checkingDisk?: boolean
}

type ProjectAction = 'open' | 'import' | 'close' | 'window-close' | 'duplicate'
  | { template: StudioTemplate; input?: StudioCreation; opening?: Opening; created?: () => void }
  | (StudioRecentProject & { recentAction?: 'duplicate' | 'relocate' })

interface Workbench {
  history?: History
  // A settled operation remains undoable without linking future unrelated
  // saves. Keep only the id and path set for unpublished operations.
  pendingGroups?: {id:symbol;paths:string[];undo:boolean}[]
  project: StudioWorkspace | null
  recent: StudioRecentProject[]
  files: OpenDocument[]
  active: string | null
  reading?: string
  composing?: { owner: symbol; path: string; done: Promise<void>; finish: () => void }
  readError?: { path: string; message: string }
  busy: boolean
  switchRequest?: ProjectAction | { documentPath: string }
  error?: string | OperationIssue
  projectError?: OperationIssue
  draftError?: string
  projectOperation?: RunAction | 'workbench'
  workbenchOpened?: boolean
  projectResult?: { message: string; log?: string }
  exportJob?: StudioExportJob
  exportStatusError?: string
  exportActionError?: string
  exportCancelPending?: boolean
}

const empty: Workbench = { project: null, recent: [], files: [], active: null, busy: false }
const dirty = (file: OpenDocument) => file.text !== file.saved.text

function relatedTo(groups:Workbench['pendingGroups'],paths:string[]) {
  const names=new Set(paths)
  let count
  do {
    count=names.size
    for (const group of groups ?? []) {
      if (group.paths.some(path=>names.has(path))) for (const path of group.paths) names.add(path)
    }
  } while (names.size>count)
  return [...names].sort()
}

// A focus event may finish refreshing the desktop inventory during disk
// preflight. Only a changed identity, inventory or recovery state invalidates
// this operation. Buffer revisions are checked separately, by exact snapshot.
function sameInventory(before:StudioWorkspace,after:StudioWorkspace|null) {
  return before === after || (!!after && before.sessionId === after.sessionId && before.projectId === after.projectId &&
    before.root === after.root && before.entry === after.entry && before.name === after.name && !after.recovery?.blocked &&
    before.compatibility?.entryMode === after.compatibility?.entryMode && before.compatibility?.version === after.compatibility?.version &&
    before.documents.length === after.documents.length && before.documents.every((path,i) => after.documents[i] === path))
}

export function useStudioWorkspace(bridge: StudioBridge) {
  const [state, setState] = useState(empty)
  const live = useRef(state)
  const [observe] = useState(revise)
  const initialLine = useRef<(Opening & { sessionId: string; entry: string })>()
  const draftsOnDisk = useRef(new Map<string, StudioDraft>())
  const pendingDrafts = useRef(new Map<string, Promise<boolean>>())
  const exportObservation = useRef(0)

  const update = useCallback((transform: (previous: Workbench) => Workbench) => {
    const prior = live.current
    const next = transform(prior)
    live.current = next.files === prior.files && prior.project?.sessionId === next.project?.sessionId ? next
      : { ...next, files: observe(next.project?.sessionId, next.files) }
    setState(live.current)
  }, [observe])

  const inventoryRequest = useRef(0)
  const refreshInventory = useCallback(async () => {
    const project = live.current.project
    if (!project || !bridge.refreshProject) return true
    const token = ++inventoryRequest.current
    const result = await request(() => bridge.refreshProject!(project.sessionId))
    if (token !== inventoryRequest.current || live.current.project !== project) return false
    if (!result.ok) {
      update(current => ({ ...current, projectError: { ...result.error, action: 'refresh', location: project.root } }))
      return false
    }
    if (result.value.sessionId !== project.sessionId) return false
    update(current => ({ ...current, project: result.value, projectError: undefined }))
    return true
  }, [bridge, update])

  useEffect(() => {
    if (!state.workbenchOpened && !bridge.debugStart) return
    let stopped = false
    let refreshing = false
    async function refreshSavedBuffers() {
      const { project, files, busy, switchRequest } = live.current
      if (stopped || refreshing || !project || busy || switchRequest || live.current.composing) return
      refreshing = true
      try {
        if (!await refreshInventory() || stopped) return
        const clean = files.filter((file) => !dirty(file) && !file.saving && !file.draft && !file.conflict && !file.checkingDisk)
        for (const { saved } of clean) {
          if (stopped || live.current.project?.sessionId !== project.sessionId) break
          const result = await request(() => bridge.readDocument(project.sessionId, saved.path))
          if (stopped || live.current.project?.sessionId !== project.sessionId) break
          if (!live.current.files.some(file => file.saved === saved && !file.checkingDisk && !file.saving)) continue
          if (!result.ok) {
            update((current) => ({ ...current, readError: { path: saved.path, message: result.error.message } }))
            continue
          }
          if (result.value.path !== saved.path) continue
          update((current) => {
            if (current.project?.sessionId !== project.sessionId || current.busy || current.switchRequest || current.composing) return current
            const readError = current.readError?.path === saved.path ? undefined : current.readError
            if (result.value.revision === saved.revision) return { ...current, readError }
            return { ...current, readError, files: current.files.map((file) => file.saved === saved &&
              !dirty(file) && !file.saving && !file.draft && !file.conflict
              ? { ...file, saved: result.value, text: result.value.text } : file) }
          })
        }
      } finally { refreshing = false }
    }
    window.addEventListener('focus', refreshSavedBuffers)
    return () => { stopped = true; window.removeEventListener('focus', refreshSavedBuffers) }
  }, [bridge, state.project?.sessionId, state.workbenchOpened, update, refreshInventory])

  const applyExportSnapshot = useCallback((job: StudioExportJob) => {
    const finished = exportFinished(job)
    update((current) => ({
      ...current,
      busy: !finished,
      projectOperation: finished ? undefined : current.projectOperation,
      exportJob: job,
      exportStatusError: undefined,
      exportActionError: finished ? undefined : current.exportActionError,
    }))
  }, [update])

  const exportSession = state.project?.sessionId
  const exportId = state.exportJob?.jobId
  const exportActive = !!state.exportJob && !exportFinished(state.exportJob)
  const observing = exportActive && !state.exportCancelPending
  useEffect(() => {
    const status = bridge.exportStatus
    if (!exportSession || !exportId || !observing || !status) return

    let stopped = false
    let timer = 0
    const observation = exportObservation.current
    const latest = () => !stopped && exportObservation.current === observation
      && live.current.project?.sessionId === exportSession
      && live.current.exportJob?.jobId === exportId
      && !live.current.exportCancelPending

    async function poll() {
      if (!latest()) return
      const reply = await request(() => status!(exportSession!, exportId!))
      if (!latest()) return
      if (reply.ok && reply.value.jobId === exportId) {
        applyExportSnapshot(reply.value)
        if (!exportFinished(reply.value)) timer = window.setTimeout(poll, 250)
      } else {
        update((current) => ({
          ...current,
          exportStatusError: reply.ok ? '导出任务身份已改变。' : reply.error.message,
        }))
        timer = window.setTimeout(poll, 500)
      }
    }

    timer = window.setTimeout(poll, 250)
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [bridge, exportSession, exportId, observing, applyExportSnapshot, update])

  function updateFile(path: string, transform: (file: OpenDocument) => OpenDocument) {
    update((current) => ({
      ...current,
      files: current.files.map((file) => file.saved.path === path ? transform(file) : file),
    }))
  }

  const recentRequest = useRef(0)
  const refreshRecent = useCallback(async () => {
    const requestId = ++recentRequest.current
    const result = await request(() => bridge.recentProjects())
    if (recentRequest.current !== requestId) return
    if (result.ok) update(current => ({ ...current, recent: result.value }))
    else update(current => ({ ...current, error: result.error.message }))
  }, [bridge, update])

  useEffect(() => {
    if (state.project || !bridge.relocateRecent) return
    const refresh = () => { if (!live.current.busy) void refreshRecent() }
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [state.project, bridge, refreshRecent])

  async function openDocument(path: string) {
    const { project, files, reading } = live.current
    if (!project || reading || live.current.composing) return
    if (files.some((file) => file.saved.path === path)) {
      update((current) => ({ ...current, active: path,
        readError: current.readError?.path === path ? current.readError : undefined }))
      return
    }

    update((current) => ({ ...current, reading: path, readError: undefined }))
    const [document, draft] = await Promise.all([
      request(() => bridge.readDocument(project.sessionId, path)),
      request(() => bridge.loadDraft(project.sessionId, path)),
    ])
    await waitForComposition()
    if (live.current.project?.sessionId !== project.sessionId) return

    if (!document.ok) {
      update((current) => ({ ...current, reading: undefined, readError: { path, message: document.error.message } }))
      return
    }

    // Edits immediately enqueue a draft write. Until the previous draft
    // has been read, opening the tab could overwrite the only recovery copy.
    if (!draft.ok) {
      update((current) => ({ ...current, reading: undefined, readError: { path, message: draft.error.message } }))
      return
    }

    const backup = draft.value
    const saved = document.value
    if (backup) draftsOnDisk.current.set(path, backup)
    const recovery = backup && backup.text !== saved.text ? backup : undefined
    const linked = recovery?.related
    update((current) => ({
      ...current,
      active: path,
      pendingGroups:linked && !current.pendingGroups?.some(group=>group.paths.length===linked.length &&
        group.paths.every(member=>linked.includes(member))) ?
        [...(current.pendingGroups??[]),{id:Symbol(),paths:linked,undo:false}] : current.pendingGroups,
      reading: undefined,
      files: [...current.files, { saved, text: saved.text, saving: false, draft: recovery }],
    }))
  }

  async function createDocument(path: string, text: string, recoveryCopy = false) {
    const { project, files, busy, reading, switchRequest } = live.current
    const create = bridge.createDocument
    if (!project || !create || busy || reading || switchRequest) throw new Error('请稍后再新建剧本。')
    if (project.documents.includes(path) || files.some(file => file.saved.path === path)) {
      throw new Error('同名剧本已存在，请选择其他名称。')
    }
    update(current => ({ ...current, busy: true, error: undefined }))
    try {
      const reply = await request(() => create(project.sessionId, path, text, recoveryCopy))
      if (live.current.project?.sessionId !== project.sessionId) throw new Error('工程已切换，请在原工程中核对文件。')
      if (!reply.ok) {
        const messages: Record<string, string> = {
          DOCUMENT_EXISTS: '同名文件已存在，未覆盖任何内容。', INVALID_PATH: '文件名无效或目录不可用。',
          DRAFT_EXISTS: '同名剧本有待恢复的草稿，请使用其他文件名。',
          ENTRY_WOULD_CHANGE: '此文件名会改变工程入口。请保留原文件名并在后面加上「_副本」。',
          PROJECT_CHANGED: '工程入口已变化。请先保留草稿并重新打开工程。',
          NOT_FOUND: '目录不存在。请选择已有目录或 assets/script。', WRITE_FAILED: '无法创建剧本，请检查目录写入权限。',
        }
        throw new Error(messages[reply.error.code] ?? reply.error.message)
      }
      const { entry = project.entry, documents, refreshFailed, ...saved } = reply.value
      if (saved.path !== path || saved.text !== text) throw new Error('新建结果不一致，请刷新工程。')
      update(current => ({ ...current, active: recoveryCopy ? current.active : path,
        readError: recoveryCopy ? current.readError : undefined,
        project: { ...project, entry, documents: documents ?? [...new Set([...project.documents, path])].sort() },
        error: refreshFailed ? '文件已创建，工程目录刷新失败。请重新打开工程以确认运行入口。' : undefined,
        files: [...current.files, { saved, text, saving: false }] }))
    } finally {
      if (live.current.project?.sessionId === project.sessionId) update(current => ({ ...current, busy: false }))
    }
  }

  async function runGroup(group:Group,direction:Direction,commit:(files:readonly ReplacementFile[]) => void) {
    const {project,files,history,busy,reading,switchRequest,composing} = live.current
    if (!project || project.recovery?.blocked || busy || reading || switchRequest || composing || files.some(f => f.saving)) {
      throw new Error('请先结束当前操作或处理工程恢复。')
    }
    const next = advanceHistory(history,group,direction)
    const related = relatedTo(live.current.pendingGroups,group.files.map(f=>f.path))
    if (related.length > 50) throw new Error('合并后的未保存组会超过 50 份文稿，请先核对并保存上一组。')
    update(current => ({...current,busy:true,error:undefined,projectResult:undefined}))
    try {
      const {models,updated} = await prepareGroup(bridge,project,files,group,direction)
      const latest = live.current
      if (!sameInventory(project,latest.project) || latest.projectError || latest.files !== files ||
          latest.switchRequest || latest.composing || latest.reading) {
        throw new Error('文稿在核对期间发生变化，请重新预览。')
      }
      commit(models)
      const added = [...updated.values()].filter(doc => !files.some(f => f.saved.path === doc.saved.path))
      const groups = latest.pendingGroups ?? []
      const pendingGroups = groups.some(row => row.id===group.id)
        ? groups.filter(row => row.id!==group.id)
        : [...groups,{id:group.id,paths:[...updated.keys()],undo:direction==='undo'}]
      update(current => ({...current,history:next,pendingGroups,
        active:current.active && updated.has(current.active) ? current.active : models[0].path,
        files:[...files.map(file => updated.get(file.saved.path) ?? file),...added],
        projectResult:{message:({apply:'已应用',undo:'已撤销',redo:'已重做'})[direction] + ' · ' + group.title +
          ' · ' + models.length + ' 份文稿。磁盘文件未更改。'}}))
      await Promise.all(related.map(path => queueDraft(project,path)))
    } catch (error) {
      update(current => ({...current,error:(error as Error).message}))
      throw error
    } finally {
      if (live.current.project?.sessionId === project.sessionId) update(current => ({...current,busy:false}))
    }
  }

  async function replaceDocuments(changes: readonly ReplacementFile[], commit: (files: readonly ReplacementFile[]) => void) {
    const { project, files, busy, reading, switchRequest } = live.current
    if (!project || project.recovery?.blocked || busy || reading || switchRequest || files.some(file => file.saving)) throw new Error('请先完成当前操作。')
    if (!changes.length || changes.length > 32 || new Set(changes.map(item => item.path)).size !== changes.length) {
      throw new Error('请重新选择需替换的文件。')
    }
    update(current => ({ ...current, busy: true, error: undefined, projectResult: undefined }))
    const prepared = new Map<string, OpenDocument>()
    try {
      for (const change of changes) {
        const { path, source, edits } = change
        const stale = () => new Error(path + ' 的内容已变化或包含未处理的草稿，请重新检查。')
        if (!project.documents.includes(path) || !edits.length) throw stale()
        const existing = files.find(file => file.saved.path === path)
        if (existing?.conflict || existing?.draft) throw stale()
        const disk = await request(() => bridge.readDocument(project.sessionId, path))
        if (!disk.ok || disk.value.path !== path || disk.value.revision !== (existing?.saved.revision ?? change.revision)) throw stale()
        if (!existing) {
          const draft = await request(() => bridge.loadDraft(project.sessionId, path))
          if (!draft.ok || (draft.value && draft.value.text !== disk.value.text)) throw stale()
        }
        const raw = existing?.text ?? disk.value.text
        if (displaySource(raw) !== source) throw stale()
        let end = 0, next = ''
        for (const edit of edits) {
          const { rangeOffset: start, rangeLength: length } = edit
          if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length) || length < 1 ||
              start < end || start + length > source.length) throw stale()
          next += source.slice(end, start) + edit.text
          end = start + length
        }
        const text = applySourceChanges(raw, next + source.slice(end), edits)
        if (new TextEncoder().encode(text).length > 2 * 1024 * 1024 || /[\u0000\uD800-\uDFFF]/u.test(text)) {
          throw new Error(path + ' 替换后超过 2 MiB 或包含无效字符。')
        }
        prepared.set(path, { saved: existing?.saved ?? disk.value, text, saving: false })
      }
      const latest = live.current
      if (latest.project?.sessionId !== project.sessionId || latest.switchRequest || latest.files !== files) {
        throw new Error('替换期间工作区已变化，请重新预览。')
      }
      // All reads and revision checks precede this synchronous edit group.
      // While busy, Monaco's change callbacks must not publish partial state.
      commit(changes)
      const added = [...prepared.values()].filter(item => !files.some(file => file.saved.path === item.saved.path))
      const count = changes.reduce((sum, item) => sum + item.edits.length, 0)
      update(current => ({ ...current, active: changes[0].path,
        files: [...files.map(file => prepared.get(file.saved.path) ?? file), ...added],
        projectResult: { message: '已在 ' + prepared.size + ' 个文件中替换 ' + count + ' 处，尚未保存。' } }))
      await Promise.all([...prepared.keys()].map(path => queueDraft(project, path)))
    } catch (error) {
      if (live.current.project?.sessionId === project.sessionId) {
        update(current => ({ ...current, error: (error as Error).message }))
      }
      throw error
    } finally {
      if (live.current.project?.sessionId === project.sessionId) update(current => ({ ...current, busy: false }))
    }
  }

  async function showProject(project: StudioWorkspace | null, opening?: Opening) {
    if (project?.sessionId === live.current.project?.sessionId) return

    draftsOnDisk.current.clear()
    pendingDrafts.current.clear()
    initialLine.current = project && opening
      ? { ...opening, sessionId: project.sessionId, entry: project.entry } : undefined
    update((current) => ({ ...empty, recent: current.recent, project, busy: current.busy,
      projectResult: project?.draftRemainder
        ? { message: '已保留未完成的草稿文件。当前只读取完整草稿，请在搬移工程前备份并检查 Studio 用户目录中的 drafts。' }
        : undefined }))
    if (project?.entry) await openDocument(project.entry)
  }

  useEffect(() => {
    let cancelled = false
    if (bridge.initialProject) {
      update((current) => ({ ...current, busy: true }))
      void request(() => bridge.initialProject!()).then(async (result) => {
        if (cancelled) return
        if (result.ok) await showProject(result.value)
        else update((current) => ({ ...current, error: { ...result.error, action: 'open' } }))
        if (!cancelled) {
          update((current) => ({ ...current, busy: false }))
          void refreshRecent()
        }
      })
    } else void refreshRecent()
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
      const related = relatedTo(live.current.pendingGroups,[path])
      const desired = dirty(file) ? { path, text: file.text, baseRevision: file.saved.revision,
        ...(related.length>1 && {related}) } : null
      if (stored?.text === desired?.text && stored?.baseRevision === desired?.baseRevision &&
          JSON.stringify(stored?.related)===JSON.stringify(desired?.related)) return true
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

  // Never replace or lock a model in the middle of an IME transaction.
  // The owning editor releases the wait on commit, cancellation or disposal.
  async function waitForComposition() {
    while (live.current.composing) await live.current.composing.done
  }

  function startComposition(owner: symbol, sessionId: string, path: string) {
    const current = live.current
    if (current.project?.sessionId !== sessionId || current.active !== path || current.busy || current.switchRequest) return
    current.composing?.finish()
    let finish!: () => void
    const done = new Promise<void>(resolve => { finish = resolve })
    update(state => ({ ...state, composing: { owner, path, done, finish } }))
  }

  function endComposition(owner: symbol, next?: string) {
    const { composing } = live.current
    if (composing?.owner !== owner) return
    update(state => ({ ...state, composing: undefined }))
    try {
      if (next !== undefined) edit(composing.path, next)
    } finally { composing.finish() }
  }

  function edit(path: string, next: string, changes?: readonly SourceChange[]) {
    const { project, busy } = live.current
    // Monaco mutates the shared model for every preedit. Keep the last
    // committed text (including any unsaved edits) until the IME settles.
    if (!project || project.recovery?.blocked || busy || live.current.switchRequest || live.current.composing?.path === path) return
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

  function groupReady(paths:ReadonlySet<string>) {
    const {pendingGroups=[],files} = live.current
    const pending = new Set<string>()
    for (const group of pendingGroups) {
      if (!group.paths.some(path=>paths.has(path))) continue
      for (const path of group.paths) {
        const member=files.find(f=>f.saved.path===path)
        if (!member || member.draft || member.conflict || member.checkingDisk || member.saving) pending.add(path)
      }
    }
    if (!pending.size) return true
    const first = files.find(f=>pending.has(f.saved.path))
    update(current=>({...current,active:first?.saved.path ?? current.active,
      error:'未写入任何文稿。请打开并核对同组的草稿、冲突和磁盘状态 · '+[...pending].join('、')}))
    return false
  }

  async function saveSet(selected:readonly OpenDocument[]) {
    const submit = bridge.saveBatch
    const { project,files,composing } = live.current
    if (!submit || !project || project.recovery?.blocked || composing || files.some(f => f.saving)) return false
    const pending = selected.filter(dirty)
    if (!pending.length) return true
    if (!groupReady(new Set(pending.map(file=>file.saved.path)))) return false
    if (pending.length > 50 || pending.some(f => !files.includes(f) || f.draft || f.conflict || f.checkingDisk)) {
      update(current => ({...current,error:'每次最多保存 50 份文稿，请先核对草稿及冲突。'}))
      return false
    }
    const submitted = new Map(pending.map(file => [file.saved.path,file]))
    const selectedNames = new Set(selected.map(file => file.saved.path))
    const links = live.current.pendingGroups ?? []
    const involved = links.filter(row => row.paths.some(path => submitted.has(path)))
    if (involved.some(row => row.paths.some(path => !selectedNames.has(path)))) {
      update(current => ({...current,error:'多组修改涉及同一文稿，请打开关联文件并使用「保存全部」。'}))
      return false
    }
    update(current => ({...current,error:undefined,projectResult:undefined,
      files:current.files.map(f => submitted.has(f.saved.path) ? {...f,saving:true} : f)}))
    // A hard exit during publication must have a recoverable draft even
    // when an earlier autosave was still queued behind another edit.
    const backedUp = await Promise.all(pending.map(f => queueDraft(project,f.saved.path)))
    const reply = backedUp.every(Boolean) ? await request(() => submit(project.sessionId,pending.map(f =>
      ({path:f.saved.path,text:f.text,expectedRevision:f.saved.revision})))) :
      {ok:false as const,error:{code:'DRAFT_FAILED',message:'无法保留全部草稿，尚未开始保存。'}}
    await waitForComposition()
    if (live.current.project?.sessionId !== project.sessionId) return false
    const receipts = new Map(reply.ok ? reply.value.files.map(f => [f.path,f.revision] as const) : [])
    const success = reply.ok && reply.value.status === 'committed' && receipts.size === pending.length &&
      pending.every(f => !!receipts.get(f.saved.path))
    const recovery = !reply.ok && ['TEXT_RECOVERY_REQUIRED','TEXT_TRANSACTION_BUSY'].includes(reply.error.code)
    update(current => ({...current,
      project:recovery ? {...project,recovery:{blocked:true,message:reply.error.message}} : current.project,
      error:success ? undefined : reply.ok ? '无法核对保存结果，请重新打开工程。' : reply.error.message,
      projectResult:success ? {message:'已将 ' + pending.length + ' 份文稿保存到磁盘。'} : undefined,
      pendingGroups:success ? current.pendingGroups?.filter(row=>!involved.includes(row)) : current.pendingGroups,
      files:current.files.map(file => {
        const path = file.saved.path
        const original = submitted.get(path)
        if (!original) return file
        return {...file,saving:false,saved:success ? {path,revision:receipts.get(path)!,text:original.text} : file.saved}
      })}))
    if (success) await Promise.all(pending.map(f => queueDraft(project,f.saved.path)))
    if (!reply.ok && /conflict|stale_revision|revision_mismatch/i.test(reply.error.code)) {
      for (const file of pending) await compareDisk(file.saved.path,true)
      update(current => {
        if (current.project?.sessionId !== project.sessionId) return current
        const conflicts = current.files.filter(f => submitted.has(f.saved.path) && f.conflict).map(f => f.saved.path)
        if (!conflicts.length) return current
        return {...current,active:conflicts[0],error:'未保存整组。磁盘版本已变化，请逐份核对 ' + conflicts.join('、') + '。'}
      })
    }
    return success
  }

  async function saveGroup(group:Group) {
    const {project,files,pendingGroups} = live.current
    if (project?.sessionId !== group.sessionId) return false
    const pending=pendingGroups?.find(row=>row.id===group.id)
    if (!pending) return false
    if (!groupReady(new Set(pending.paths))) return false
    const members = files.filter(file => group.files.some(plan => plan.path === file.saved.path))
    if (members.length !== group.files.length) {
      update(current => ({...current,error:'请先重新打开操作组中已关闭的文稿，核对后再保存。'}))
      return false
    }
    if (members.some(file => {
      const expected=group.files.find(plan=>plan.path===file.saved.path)!
      return file.text !== (pending.undo ? expected.before : expected.after)
    })) {
      update(current=>({...current,error:'应用操作后又编辑了文稿，请先核对差异，确认后使用「保存全部」。'}))
      return false
    }
    return saveSet(members)
  }

  async function save(path: string) {
    const { project, files } = live.current
    const file = files.find((doc) => doc.saved.path === path)
    if (!groupReady(new Set([path]))) return false
    if (!project || project.recovery?.blocked || !file || live.current.composing || file.saving || file.draft || file.conflict || file.checkingDisk) return false
    if (!dirty(file)) return true
    const groups=live.current.pendingGroups
    if (bridge.saveBatch && groups?.some(group => group.paths.includes(path) && group.paths.some(name =>
      name!==path && !files.some(sibling=>sibling.saved.path===name && !dirty(sibling))))) {
      update(current => ({...current,error:'此文稿属于未保存的操作组。请使用「保存整组」或「保存全部」。'}))
      return false
    }
    const submitted = file.text
    update((current) => ({ ...current, error: undefined, projectResult: undefined }))
    updateFile(path, (current) => ({ ...current, saving: true }))
    const result = await request(() => bridge.saveDocument(project.sessionId, path, submitted, file.saved.revision))
    if (live.current.project?.sessionId !== project.sessionId) return false
    if (result.ok) {
      const saved = result.value
      if (groups?.length) update(current=>({...current,
        pendingGroups:current.pendingGroups?.filter(group=>!group.paths.includes(path))}))
      updateFile(path, (current) => ({
        ...current,
        saved,
        text: current.text === submitted ? saved.text : current.text,
        saving: false,
      }))
      void queueDraft(project, path)
    } else {
      updateFile(path, (current) => ({ ...current, saving: false }))
      if (/conflict|stale_revision|revision_mismatch/i.test(result.error.code)) {
        await compareDisk(path)
      } else update((current) => ({ ...current, error: `${path} · ${result.error.message}` }))
    }
    return result.ok
  }

  async function saveAll() {
    if (live.current.composing) return false
    const { project, files } = live.current
    if (!groupReady(new Set(files.filter(dirty).map(f=>f.saved.path)))) return false
    if (bridge.saveBatch && files.filter(dirty).length > 1) return saveSet(files)
    for (const { saved } of files.filter(dirty)) {
      if (live.current.project?.sessionId !== project?.sessionId ||
          !live.current.files.some(file => file.saved === saved)) return false
      const { path } = saved
      if (!(await save(path))) {
        await waitForComposition()
        if (live.current.project?.sessionId !== project?.sessionId) return false
        update(current => {
          const failed = current.files.find(file => file.saved === saved)
          if (!failed) return current
          return { ...current, active: path,
            error: current.error ?? `保存全部已在 ${path} 停止。请先处理这份文稿，再保存剩余修改。` }
        })
        return false
      }
    }
    return true
  }

  async function compareDisk(path: string, checkingGroup = false) {
    const { project, files } = live.current
    const original = files.find(file => file.saved.path === path)
    if (!project || !original || original.saving || original.checkingDisk) return
    updateFile(path, file => ({ ...file, checkingDisk: true }))
    const result = await request(() => bridge.readDocument(project.sessionId, path))
    await waitForComposition()
    // A closed and reopened tab can have the same path and disk revision.
    // A retry belongs to the exact snapshot that requested it.
    if (live.current.project?.sessionId !== project.sessionId ||
        !live.current.files.some(file => file.saved === original.saved && file.checkingDisk)) return
    update(current => ({
      ...current,
      error: !checkingGroup && result.ok && result.value.revision === original.saved.revision && dirty(original)
        ? `${path} 的磁盘内容已恢复，本地修改仍未保存。请确认后重新保存。`
        : current.error,
      readError: !result.ok ? { path, message: result.error.message }
        : current.readError?.path === path ? undefined : current.readError,
      files: current.files.map(file => {
        if (file.saved !== original.saved) return file
        const checked = { ...file, checkingDisk: false }
        if (!result.ok) return checked
        const disk = result.value
        if (file.draft || !dirty(file)) return { ...checked, saved: disk, text: disk.text, conflict: undefined }
        return { ...checked, conflict: disk.revision === file.saved.revision ? undefined : disk }
      }),
    }))
  }

  function retryRead() {
    const path = live.current.readError?.path
    if (!path) return
    if (live.current.files.some(file => file.saved.path === path)) return compareDisk(path)
    return openDocument(path)
  }

  function resolveConflict(path: string, useLocal: boolean) {
    const project = live.current.project
    if (!project) return
    updateFile(path, (file) => {
      if (!file.conflict || file.checkingDisk) return file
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
      if (!file.draft || file.checkingDisk) return file
      return { ...file, text: restore ? file.draft.text : file.saved.text, draft: undefined }
    })
    void queueDraft(project, path)
  }

  async function changeProject(action: ProjectAction, resolution?: 'save' | 'draft') {
    const { project, files, busy } = live.current
    if (busy || live.current.composing || files.some((file) => file.saving)) return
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
        if (action === 'import') return bridge.importScript!()
        if (action === 'duplicate' && project) return bridge.duplicateProject!(project.sessionId)
        if (action === 'duplicate') return Promise.resolve({ ok: true as const, value: null })
        if ('projectId' in action) {
          if (action.recentAction === 'duplicate') return bridge.duplicateRecent!(action.projectId)
          if (action.recentAction === 'relocate') return bridge.relocateRecent!(action.projectId)
          return bridge.reopenProject(action.projectId)
        }
        return action.input ? bridge.createProject!(action.template, action.input) : bridge.createProject!(action.template)
      })
      if (result.ok && result.value) {
        const created = typeof action === 'object' && 'template' in action ? action : undefined
        created?.created?.()
        await showProject(result.value, created?.opening)
      }
      if (!result.ok && result.error.code !== 'CANCELLED') {
        const recent = typeof action === 'object' && 'projectId' in action ? action : undefined
        const issue: OperationIssue = {
          ...result.error, location: recent?.root,
          action: action === 'duplicate' || action === 'import' ? action :
            typeof action === 'object' && 'template' in action ? 'create' : 'open',
        }
        update((current) => ({ ...current, error: recent && 'recentAction' in recent ? result.error.message : issue }))
      }
      await refreshRecent()
    } finally {
      update((current) => ({ ...current, busy: false }))
    }
  }

  function askProjectAction(action: ProjectAction) {
    const { files, busy } = live.current
    if (busy || live.current.composing || files.some((file) => file.saving)) return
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
    if (busy || live.current.composing || switchRequest || !file) return
    if (dirty(file) || file.saving || file.draft) {
      update((current) => ({ ...current, switchRequest: { documentPath: path } }))
    } else void finishDocumentClose(path)
  }

  async function runProject(operation: RunAction) {
    const { project, busy, files } = live.current
    if (!project?.entry || busy || live.current.composing || live.current.projectError || live.current.switchRequest ||
        files.some((file) => dirty(file) || file.saving || file.draft || file.conflict || file.checkingDisk)) return
    const failed = (error: Pick<OperationIssue, 'code' | 'message'>) => {
      if (error.code === 'CANCELLED' || live.current.project?.sessionId !== project.sessionId) return
      if (bridge.refreshProject && ['INVALID_ENTRY', 'INVALID_MANIFEST', 'PROJECT_CHANGED'].includes(error.code)) {
        update(current => ({ ...current, projectError: { ...error, action: 'refresh', location: project.root } }))
        return
      }
      update(current => ({ ...current, error: { ...error, action: operation, location: project.entry } }))
    }
    const target = operation === 'export-windows'
      ? bridge.authorPlatform && bridge.authorPlatform !== 'win32' ? 'native' : 'windows'
      : operation === 'export-web' ? 'web' : null
    update((current) => ({
      ...current, busy: true, projectOperation: operation, error: undefined, projectResult: undefined,
      ...(target && { exportJob: undefined, exportStatusError: undefined, exportActionError: undefined }),
    }))
    try {
      if (operation === 'preview' && bridge.previewStart) {
        const result = await request(() => bridge.previewStart!(project.sessionId))
        if (live.current.project?.sessionId !== project.sessionId) return
        if (!result.ok) return failed(result.error)
        update(current => ({ ...current, projectResult: { message: result.value.running ? '预览已启动' : '预览未启动' } }))
      }
      if (target && bridge.startExport && bridge.exportStatus) {
        const result = await request(() => bridge.startExport!(project.sessionId, target))
        if (live.current.project?.sessionId !== project.sessionId) return
        if (result.ok && result.value) applyExportSnapshot(result.value)
        if (!result.ok) failed(result.error)
        return
      }
      const exporter = target === 'windows' ? bridge.exportWindows : target === 'web' ? bridge.exportWeb : undefined
      if (exporter) {
        const result = await request(() => exporter(project.sessionId))
        if (!result.ok) return failed(result.error)
        const output = result.value
        if (!output || live.current.project?.sessionId !== project.sessionId) return
        update(current => ({ ...current, projectResult: { message: `游戏包已导出到 ${output.output}`, log: output.log } }))
      }
    } finally {
      update((current) => {
        if (current.project?.sessionId !== project.sessionId) return current
        if (target && current.exportJob && !exportFinished(current.exportJob)) return current
        return { ...current, busy: false, projectOperation: undefined }
      })
    }
  }

  async function openWorkbench() {
    const launch = bridge.openWorkbench
    const { project, files, busy, reading, switchRequest } = live.current
    if (!launch || !project || busy || reading || switchRequest ||
        files.some((file) => dirty(file) || file.saving || file.draft || file.conflict)) return
    update((current) => ({ ...current, busy: true, projectOperation: 'workbench', error: undefined, projectResult: undefined }))
    const result = await request(() => launch(project.sessionId))
    if (live.current.project?.sessionId !== project.sessionId) return
    update((current) => ({ ...current, busy: false, projectOperation: undefined,
      ...(result.ok ? { workbenchOpened: true, projectResult: { message: '专业工作区已启动' } }
        : { error: result.error.code === 'WORKBENCH_UNAVAILABLE'
          ? '当前安装未包含专业工作区。请使用随附 Code-OSS 工作台的 Studio 安装包。' : result.error.message }),
    }))
  }

  async function cancelExport() {
    const { project, exportJob, exportCancelPending } = live.current
    if (!project || !exportJob || !exportJob.cancellable || exportCancelPending || !bridge.cancelExport) return
    ++exportObservation.current // an outstanding status response precedes cancellation
    update((current) => ({ ...current, exportCancelPending: true, exportActionError: undefined }))
    const result = await request(() => bridge.cancelExport!(project.sessionId, exportJob.jobId))
    if (live.current.project?.sessionId !== project.sessionId || live.current.exportJob?.jobId !== exportJob.jobId) return
    if (result.ok && result.value.jobId === exportJob.jobId) {
      applyExportSnapshot(result.value)
    } else {
      update((current) => ({
        ...current,
        exportActionError: result.ok ? '导出任务身份已改变。' : result.error.message,
        exportJob: !result.ok && result.error.code === 'EXPORT_COMMITTING'
          ? { ...exportJob, cancellable: false } : current.exportJob,
      }))
    }
    update((current) => ({ ...current, exportCancelPending: false }))
  }

  async function showExport() {
    const { project, exportJob } = live.current
    const reveal = bridge.showExport
    if (!project || exportJob?.phase !== 'succeeded' || !reveal) return
    const result = await request(() => reveal(project.sessionId, exportJob.jobId))
    if (live.current.project?.sessionId !== project.sessionId || live.current.exportJob?.jobId !== exportJob.jobId) return
    update((current) => ({ ...current, exportActionError: result.ok ? undefined : result.error.message }))
  }

  async function renameAsset(asset: string, leaf: string, revision: string): Promise<StudioResult<StudioAssetReferenceReport>> {
    const rename = bridge.assetRename
    const { project, busy, reading, files, switchRequest } = live.current
    if (!project || !rename || busy || reading || switchRequest || files.some((file) => dirty(file) || file.saving || file.draft || file.conflict)) {
      return { ok: false, error: { code: 'SOURCE_NOT_READY', message: '请先保存工程修改，再应用重命名。' } }
    }

    update((current) => ({ ...current, busy: true, error: undefined }))
    try {
      // A leftover backup can exactly match the old saved disk bytes.
      // Flush it before updating either files or their disk baselines.
      const flushed = await Promise.all(files.map((file) => queueDraft(project, file.saved.path)))
      if (flushed.some((success) => !success)) {
        return { ok: false, error: { code: 'DRAFT_SYNC_FAILED', message: '草稿同步失败，素材仍可重新预览。' } }
      }
      const result = await request(() => rename(project.sessionId, asset, leaf, revision))
      if (!result.ok || !result.value.applied || live.current.project?.sessionId !== project.sessionId) return result
      const changed = new Set(result.value.references.filter((item) => item.kind === 'rewrite').map((item) => item.path))
      const observed = await Promise.all(files.filter((file) => changed.has(file.saved.path)).map(async ({ saved }) => ({
        saved, result: await request(() => bridge.readDocument(project.sessionId, saved.path)),
      })))
      if (live.current.project?.sessionId !== project.sessionId) return result
      const byPath = new Map(observed.map((item) => [item.saved.path, item]))
      update((current) => {
        let readError = current.readError
        const refreshed = current.files.flatMap((file) => {
          const updateForFile = byPath.get(file.saved.path)
          if (!updateForFile || updateForFile.saved.revision !== file.saved.revision || dirty(file)) return [file]
          const reread = updateForFile.result
          if (reread.ok) return [{ ...file, saved: reread.value, text: reread.value.text }]
          // The old clean buffer no longer represents disk. Close it and
          // let the existing read-error action retry the rewritten file.
          readError = { path: file.saved.path, message: '素材已重命名，刷新剧本时遇到错误。' + reread.error.message }
          return []
        })
        const active = refreshed.some((file) => file.saved.path === current.active)
          ? current.active : refreshed.at(-1)?.saved.path ?? null
        return { ...current, files: refreshed, active, readError }
      })
      return result
    } finally {
      if (live.current.project?.sessionId === project.sessionId) update((current) => ({ ...current, busy: false }))
    }
  }

  const relatedDrafts = [...new Set((state.pendingGroups??[]).flatMap(row=>row.paths))]
    .filter(path=>!state.files.some(file=>file.saved.path===path))
  return {
    state, live, active: state.files.find((file) => file.saved.path === state.active), dirty,relatedDrafts,
    takeInitialLine(sessionId: string, path: string, text: string) {
      const requested = initialLine.current
      if (!requested || requested.sessionId !== sessionId || requested.entry !== path) return
      initialLine.current = undefined
      if (requested.story === text) return requested
    },
    openDocument, closeDocument, createDocument, replaceDocuments, edit, save, saveAll, saveGroup, runGroup,
    resolveDraft, compareDisk, retryRead, resolveConflict,
    startComposition, endComposition, refreshInventory, askProjectAction, runProject, openWorkbench, cancelExport, showExport, renameAsset,
    dismissError: () => update(current => ({ ...current, error: undefined })),
    dismissFailedExport: () => update(current => current.exportJob?.phase === 'failed'
      ? { ...current, exportJob: undefined, exportActionError: undefined } : current),
    previewStopped: () => update(current => ({ ...current, projectResult: { message: '预览已停止' } })),
    openGuide: async () => {
      if (!bridge.openGuide) return
      const result = await request(bridge.openGuide)
      if (!result.ok) update((current) => ({ ...current, error: result.error.message }))
    },
    requestWindowClose: () => {
      if (live.current.composing) return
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
