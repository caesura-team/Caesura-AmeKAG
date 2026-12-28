import { isKagFile } from '../../lib/kagFiles'
import { useEffect, useRef, useState } from 'react'
import { request, type StudioBridge } from '../bridge'
import { planSourceEdits } from '../positionedEdits'
import { displaySource } from '../sourceText'
import type { useSourceEditor } from '../sourceEditor'
import type { useStudioWorkspace } from '../workspace'
import { pointKey, stopReasons, type ConsoleItem, type DebugCommand, type DebugEvent, type Evaluation,
  type Frame, type Location, type Move, type Phase, type SourcePoint, type WritebackPlan } from './types'
import type { DebugVisual, StageAction } from './stageTypes'

type Workspace = ReturnType<typeof useStudioWorkspace>
type Editor = ReturnType<typeof useSourceEditor>
type Run = { sessionId: string; runId: string; seq: number; baseline: Map<string, string> }
type Preferences = { points: SourcePoint[]; watches: string[]; breakOnError: boolean; stopOnEntry: boolean
  record:boolean; profile:boolean; seed:number }
export type Panel = 'problems' | 'output' | 'console' | 'terminal'
type View = {
  phase: Phase
  pauseId?: number
  reason?: string
  description?: string
  frames: Frame[]
  frameId?: number
  visual?: DebugVisual
  png?: string
  data: string[]
  change: number
  pending: boolean
}
const idle: View = { phase: 'idle', frames: [], change: 0, data: [], pending: false }
const defaults: Preferences = { points: [], watches: [], breakOnError: true, stopOnEntry: false,
  record:false,profile:false,seed:1 }
const storageKey = (project: string) => 'caesura.studio.debug.v1.' + project

function load(project?: string): Preferences {
  if (!project) return defaults
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey(project)) ?? 'null')
    if (!saved) return defaults
    const points = Array.isArray(saved.points) ? saved.points.filter((p: SourcePoint) => p &&
      typeof p.path === 'string' && Number.isSafeInteger(p.line) && p.line > 0 &&
      Number.isSafeInteger(p.column) && p.column > 0 && typeof p.enabled === 'boolean' &&
      [p.condition, p.hitCondition, p.logMessage].every(s => s === undefined || typeof s === 'string')).slice(0, 1024) : []
    const watches = Array.isArray(saved.watches)
      ? saved.watches.filter((w: string) => typeof w === 'string' && w.length <= 512).slice(0, 64) : []
    return { points, watches, breakOnError: saved.breakOnError !== false, stopOnEntry: saved.stopOnEntry === true,
      record:saved.record===true,profile:saved.profile===true,
      seed:Number.isSafeInteger(saved.seed) && saved.seed>0 && saved.seed<2147483647 ? saved.seed : 1 }
  } catch { return defaults }
}

function updatePoints(points: SourcePoint[], path: string, next: SourcePoint[]) {
  return [...points.filter(item => item.path !== path), ...next]
    .sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.column - b.column)
}

export function useKagDebugger(bridge: StudioBridge, workspace: Workspace, editor: Editor,
  showDebug: () => void, openPanel: (panel: Panel) => void) {
  const { project, files } = workspace.state
  const { live } = workspace
  const supported = !!(bridge.debugStart && bridge.onDebugEvent && bridge.debugCommand)
  const run = useRef<Run>()
  const state = useRef<View>(idle)
  const prefs = useRef<Preferences>(defaults)
  const [view, show] = useState(idle)
  const [settings, showSettings] = useState(defaults)
  const [logs, setLogs] = useState<ConsoleItem[]>([])
  const [error, setError] = useState('')
  const [editingPoint, setEditingPoint] = useState<SourcePoint>()
  const [savePrompt, setSavePrompt] = useState<{ entry:boolean; replay:boolean }>()
  const [writeback, review] = useState<(WritebackPlan & { source: string; revisionId: number })>()
  const tools = useRef({ editor, showDebug, openPanel })
  tools.current = { editor, showDebug, openPanel }

  function update(patch: Partial<View>) {
    state.current = { ...state.current, ...patch }
    show(state.current)
  }

  function configure(patch: Partial<Preferences>) {
    const value = { ...prefs.current, ...patch }
    prefs.current = value
    showSettings(value)
    const id = live.current.project?.projectId
    if (id) {
      try {
        localStorage.setItem(storageKey(id), JSON.stringify({ ...value, points: value.points.map(point => ({
          path: point.path, line: point.line, column: point.column, enabled: point.enabled,
          condition: point.condition, hitCondition: point.hitCondition, logMessage: point.logMessage,
        })) }))
      } catch { /* Private profiles can still use session breakpoints. */ }
    }
  }

  function append(item: ConsoleItem) {
    setLogs(prior => [...prior.slice(-399), { ...item, text: item.text.slice(0, 8192) }])
  }

  function fail(message: string) {
    setError(message)
    append({ type: 'error', text: message })
  }

  function end(owner: Run) {
    if (owner !== run.current) return
    run.current = undefined
    update({ ...idle, pauseId: undefined, frameId: undefined, visual: undefined, png: undefined,
      description: undefined, reason: undefined })
    review(undefined)
    append({ type: 'task', text: '调试已结束' })
  }

  async function send<T>(command: DebugCommand): Promise<T> {
    const owner = run.current
    if (!owner || live.current.project?.sessionId !== owner.sessionId || !bridge.debugCommand) {
      throw new Error('调试会话已结束。')
    }
    const response = await request(() => bridge.debugCommand!(owner.sessionId, owner.runId, command))
    if (owner !== run.current) throw new Error('调试会话已结束。')
    if (!response.ok) throw new Error(response.error.message)
    return response.value as T
  }

  async function stop() {
    const owner = run.current
    if (!owner || state.current.phase === 'stopping') return false
    update({ phase: 'stopping', pending: true })
    const response = await request(() => bridge.debugCommand!(owner.sessionId, owner.runId, { command: 'stop' }))
    if (owner === run.current) end(owner)
    if (!response.ok && !run.current && live.current.project?.sessionId === owner.sessionId) fail(response.error.message)
    return response.ok
  }

  async function navigate(location: Partial<Location> & { revision?: string }) {
    const { path, line = 1, column = 1, revision } = location
    const current = live.current.project
    if (!current || !path || !current.documents.includes(path) || live.current.switchRequest) return
    await tools.current.editor.navigateLine(path, line, column)
    if (live.current.project?.sessionId !== current.sessionId || !revision || !run.current) return
    const file = live.current.files.find(item => item.saved.path === path)
    if (file && file.saved.revision !== revision) {
      fail('磁盘版本和正在执行的剧本不一致。请保存或重新加载后调试。')
      void stop()
    }
  }

  async function stopped(owner: Run, pauseId: number) {
    try {
      const frames = await send<Frame[]>({ command: 'stack', pauseId })
      if (owner !== run.current || state.current.pauseId !== pauseId || state.current.phase !== 'paused') return
      update({ frames, frameId: frames[0]?.id })
      if (frames[0]) await navigate(frames[0])
    } catch (e) { if (owner === run.current && state.current.pauseId === pauseId) fail((e as Error).message) }
  }

  function receive(event: DebugEvent) {
    const owner = run.current
    if (!owner || event.sessionId !== owner.sessionId || owner.sessionId !== live.current.project?.sessionId ||
        event.runId !== owner.runId || event.seq <= owner.seq) return
    owner.seq = event.seq
    if (event.kind === 'ended') return end(owner)
    if (state.current.phase === 'stopping') return
    switch (event.kind) {
      case 'output':
        append({ type: event.error ? 'error' : 'message', text: event.text.trimEnd(),
          location: event.path ? { path: event.path, line: event.line ?? 1, column: event.column ?? 1 } : undefined })
        if (event.error) setError(event.text.trimEnd())
        break
      case 'running':
        review(undefined)
        update({ phase: 'running', visual: undefined, png: undefined, pauseId: undefined, frames: [], frameId: undefined,
          reason: undefined, description: undefined })
        setError('')
        break
      case 'frame':
        // Metadata-only updates may reuse the image of this revision only.
        if (state.current.visual?.revision !== event.visual.revision) review(undefined)
        update({ visual: event.visual, png: event.png ??
          (state.current.visual?.revision === event.visual.revision ? state.current.png : undefined),
          ...(event.visual.waiting ? { phase: 'waiting' as const } : {}) })
        break
      case 'stopped':
        review(undefined)
        setError('')
        update({ phase: 'paused', reason: event.reason, pauseId: event.pauseId, frames: [], frameId: undefined,
          visual: undefined, png: undefined, description: event.description })
        if (event.reason === 'exception') tools.current.openPanel('console')
        void stopped(owner, event.pauseId)
        break
      case 'variables':
        update({ change: state.current.change + 1 })
        break
      case 'navigate':
        void navigate(event)
        break
      case 'bindings':
        configure({ points: updatePoints(prefs.current.points, event.path, event.points) })
        for (const point of event.points.filter(item => item.verified === false)) {
          append({ type: 'error', text: point.message || '断点未绑定', location: point })
        }
        break
    }
  }

  useEffect(() => {
    const id = project?.sessionId
    run.current = undefined
    state.current = idle
    show(idle)
    prefs.current = load(project?.projectId)
    showSettings(prefs.current)
    setLogs([])
    setError('')
    review(undefined)
    setEditingPoint(undefined)
    setSavePrompt(undefined)
    const unsubscribe = bridge.onDebugEvent?.(receive)
    return () => {
      unsubscribe?.()
      const previous = run.current
      run.current = undefined
      if (previous && previous.sessionId === id) {
        void request(() => bridge.debugCommand!(previous.sessionId, previous.runId, { command: 'stop' }))
      }
    }
    // The owner captures the bridge and reads document changes via live.current.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, project?.sessionId])

  useEffect(() => {
    const current = run.current
    if (!current || current.sessionId !== project?.sessionId || state.current.phase === 'stopping') return
    for (const file of files) {
      const { path, revision } = file.saved
      if (workspace.dirty(file) || file.draft || file.conflict ||
          (current.baseline.has(path) && current.baseline.get(path) !== revision)) {
        fail('剧本已变化，已停止调试。保存后可重新启动。')
        void stop()
        return
      }
      current.baseline.set(path, revision)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, project?.sessionId])

  async function start(entry = prefs.current.stopOnEntry, confirmed = false, replay = false) {
    if (!supported || run.current || (replay && !prefs.current.record)) return
    const before = live.current
    const project = before.project
    if (!project || before.reading || before.busy || before.composing || before.projectError ||
        before.switchRequest || before.files.some(f => f.saving || f.checkingDisk)) return
    if (before.files.some(f => f.draft || f.conflict)) return fail('请先处理草稿或磁盘冲突。')
    if (before.files.some(workspace.dirty)) {
      if (!confirmed) return setSavePrompt({ entry,replay })
      if (!await workspace.saveAll()) return
    }
    const current = live.current
    if (current.project?.sessionId !== project.sessionId || run.current || current.busy || current.reading ||
        current.switchRequest || current.files.some(f => workspace.dirty(f) || f.saving || f.draft || f.conflict)) return
    const revisions = current.files.map(({ saved }) => ({ path: saved.path, revision: saved.revision }))
    const owner = { runId: crypto.randomUUID(), sessionId: project.sessionId, seq: 0,
      baseline: new Map(revisions.map(doc => [doc.path, doc.revision])) }
    run.current = owner
    tools.current.showDebug()
    tools.current.openPanel('console')
    append({ type: 'task', text: (replay ? '选择路线并核对调试副本 · ' : '正在构建调试副本 · ') + project.entry })
    setError('')
    update({ ...idle, phase: 'starting' })
    const response = await request(() => bridge.debugStart!(project.sessionId, owner.runId, {
      breakpoints: prefs.current.points.filter(item => project.documents.includes(item.path)),
      ...(prefs.current.record && {trace:{seed:prefs.current.seed,maxBytes:8*1024*1024,profile:prefs.current.profile}}),
      ...(replay && {replay:true as const}),
      revisions, stopOnEntry: entry, breakOnError: prefs.current.breakOnError,
    }))
    if (live.current.project?.sessionId !== project.sessionId || (run.current && run.current !== owner)) return
    if (!response.ok && state.current.phase !== 'stopping') {
      if (owner === run.current) end(owner)
      if (response.error.code !== 'CANCELLED' && response.error.code !== 'STALE_SESSION') fail(response.error.message)
    } else if (owner === run.current && state.current.phase === 'starting') update({ phase: 'running' })
    if (replay && response.ok && owner === run.current) append({type:'task',text:'路线与停点状态已核对，可继续调试。'})
  }

  async function perform(action: () => Promise<unknown>) {
    const owner = run.current
    if (!owner || state.current.pending) return
    setError('')
    update({ pending: true })
    try { await action() }
    catch (e) { if (owner === run.current && state.current.phase !== 'stopping') fail((e as Error).message) }
    finally {
      if (owner === run.current && state.current.phase !== 'stopping') update({ pending: false })
    }
  }

  function move(command: Move | 'pause') {
    if (command === 'pause') return perform(() => send({ command }))
    const { pauseId, phase } = state.current
    if (phase === 'paused' && pauseId) return perform(() => send({ command, pauseId }))
  }

  function setPoints(path: string, points: SourcePoint[]) {
    if (!live.current.project?.documents.includes(path)) return
    if (!run.current) configure({ points: updatePoints(prefs.current.points, path, points) })
    else void perform(() => send({ command: 'points', path, points }))
  }

  function updatePoint(target: Location, next?: SourcePoint) {
    const points = prefs.current.points.filter(item => item.path === target.path && pointKey(item) !== pointKey(target))
    if (next) points.push({ ...next, verified: undefined, message: undefined })
    setPoints(target.path, points)
  }

  function toggle(path: string, line: number, edit = false, column = 1) {
    if (!isKagFile(path) || !live.current.project?.documents.includes(path)) return
    const existing = prefs.current.points.find(point => point.path === path && point.line === line && point.column === column)
    const target = existing ?? { path, line, column, enabled: true }
    if (edit) setEditingPoint(target)
    else updatePoint(target, existing ? undefined : target)
  }

  function chooseFrame(frame: Frame) {
    update({ frameId: frame.id })
    void navigate(frame)
  }

  function dataBreakpoint(path: string) {
    const { pauseId, frameId, data } = state.current
    if (!pauseId || !frameId) return
    const paths = data.includes(path) ? data.filter(x => x !== path) : [...data, path]
    void perform(async () => {
      await send({ command: 'watchData', pauseId, frameId, paths })
      if (state.current.pauseId === pauseId) update({ data: paths })
    })
  }

  async function evaluate(expression: string) {
    const { pauseId, frameId } = state.current
    if (!pauseId || !frameId) throw new Error('请先暂停并选择调用帧。')
    return send<Evaluation>({ command: 'evaluate', frameId, expression, pauseId })
  }

  function stage(action: StageAction) {
    const owner = run.current
    if (!owner || state.current.visual?.revision !== action.revision) return
    // Revealing source only changes the selection. The host orders requests,
    // so a following step can be submitted before the reveal reply arrives.
    if (action.action === 'reveal') {
      void send({ command: 'stage', action }).catch(error => {
        const current = state.current
        if (owner === run.current && !current.pending && current.phase !== 'stopping' &&
            current.visual?.revision === action.revision) fail((error as Error).message)
      })
      return
    }
    void perform(async () => {
      if (action.action !== 'apply') return send({ command: 'stage', action })
      const plan = await send<WritebackPlan>({ command: 'stage', action })
      await navigate(plan)
      const file = live.current.files.find(f => f.saved.path === plan.path)
      if (run.current !== owner || state.current.visual?.revision !== action.revision) return
      if (!file || file.saved.revision !== plan.revision || workspace.dirty(file) ||
          file.draft || file.conflict || live.current.active !== plan.path) throw new Error('请先确认立绘来源文件的版本。')
      const source = displaySource(file.text)
      planSourceEdits(source, plan.edits)
      review({ ...plan, source, revisionId: action.revision })
    })
  }

  async function applyPlacement() {
    const owner = run.current
    const plan = writeback
    if (!owner || !plan) return
    review(undefined)
    const read = await request(() => bridge.readDocument(owner.sessionId, plan.path))
    if (owner !== run.current) return
    if (!read.ok || read.value.revision !== plan.revision || displaySource(read.value.text) !== plan.source ||
        state.current.phase !== 'paused' || state.current.visual?.revision !== plan.revisionId) {
      return fail('剧本或画面已变化，未应用调整。')
    }
    if (!await stop() || live.current.project?.sessionId !== owner.sessionId) return
    const file = live.current.files.find(item => item.saved.path === plan.path)
    if (!file || workspace.dirty(file) || file.draft || file.conflict || file.saved.revision !== plan.revision ||
        live.current.active !== plan.path || live.current.busy || live.current.switchRequest || run.current) {
      return fail('剧本已更改，未应用调整。')
    }
    try {
      tools.current.editor.change(plan.path, plan.source, plan.edits)
      append({ type: 'task', text: '已写入编辑器，可撤销。保存后生效。', location: { path: plan.path, line: plan.line, column: 1 } })
    } catch (e) { fail((e as Error).message) }
  }

  return { supported, view, runId: run.current?.runId, started: view.phase !== 'idle', settings,
    recording: view.phase!=='idle' && settings.record,
    saveTrace:(pauseId:number) => perform(async () => {
      if (await send<boolean>({command:'exportRoute',pauseId})) append({type:'task',text:'已导出路线记录，包括来源摘要和输入位置。'})
    }),
    status: view.phase === 'paused' ? stopReasons.get(view.reason ?? '') ?? '暂停' :
      { idle: '就绪', running: '运行中', starting: '准备中', stopping: '停止中', waiting: '等待输入' }[view.phase],
    editingPoint, setEditingPoint, configure, setPoints, updatePoint, toggle, start, stop, move, chooseFrame,
    stage, writeback, review, applyPlacement, savePrompt, setSavePrompt, error, setError,
    evaluate, fail, logs, append, clearLogs: () => setLogs([]), navigate, perform, send, dataBreakpoint,
    exceptions(enabled: boolean) {
      if (!run.current) configure({ breakOnError: enabled })
      else void perform(async () => { await send({ command: 'exceptions', enabled }); configure({ breakOnError: enabled }) })
    },
  }
}

export type Debugger = ReturnType<typeof useKagDebugger>
