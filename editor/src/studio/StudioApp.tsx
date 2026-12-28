import { isKagFile } from '../lib/kagFiles'
import Editor from '@monaco-editor/react'
import type * as monaco from 'monaco-editor'
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { registerKagLanguage } from '../ide/kagLanguage'
import { request, type StudioBridge, type StudioDiagnostic } from './bridge'
import { registerStudioLanguage } from './language'
import { bindDebugEditor } from './debug/editorBindings'
import { debugCommands, DebugControls, DebugDialogs, Icon } from './debug/Controls'
import { DebugSidebar } from './debug/DebugSidebar'
import { Stage } from './debug/Stage'
import { WorkbenchPanel } from './debug/WorkbenchPanel'
import { useKagDebugger, type Debugger, type Panel } from './debug/useKagDebugger'
import { displaySource } from './sourceText'
import { EngineFrameView } from './EngineFrameView'
import { ExportProgress } from './ExportProgress'
import { ImportNotice, RecoveryNotice } from './RecoveryNotice'
import { DocumentReview } from './DocumentReview'
import { StartCenter } from './launcher/StartCenter'
import { useSystemAppearance } from './appearance'
import { NewProject } from './launcher/NewProject'
import { ToolDialog, useToolCheck } from './launcher/ToolCheck'
import { McpDialog } from './launcher/McpDialog'
import { ToolLabel } from './ToolLabel'
import { bindEditorSession, bindPaneViews } from './editorSession'
import { ProblemsView } from './ProblemsView'
import { checkLabels, targets, useProjectChecks } from './projectChecks'
import { QuickAccess, type QuickMode, type StudioCommand } from './QuickAccess'
import { TranslationView } from './TranslationView'
import { SceneComposer } from './SceneComposer'
import { StoryGraphView } from './StoryGraphView'
import { CastPanel } from './cast/CastPanel'
import { SkinPanel } from './skin/SkinPanel'
import { InspectionsPanel } from './inspections/InspectionsPanel'
import { RoutePanel } from './routes/RoutePanel'
import type { RouteVisits } from './routes/visits'
import { BuildCenter } from './BuildCenter'
import { ProjectSymbols } from './navigation/ProjectSymbols'
import { useStoryIndex } from './navigation/useStoryIndex'
import { EditReview } from './navigation/EditReview'
import { useProjectEdits, type ProjectEdits } from './navigation/useProjectEdits'
import type { Target } from '../../professional/semantic-index.mjs'
import { useSourceEditor } from './sourceEditor'
import { EditorGroups, useEditorGroups, type EditorGroup } from './EditorGroups'
import { useStudioWorkspace } from './workspace'
import { WorkspaceExplorer } from './WorkspaceExplorer'
import { NewDocument } from './NewDocument'
import { SourceControlView } from './scm'
import { modelUri } from './modelEdits'
import { WorkspaceSearch } from './WorkspaceSearch'
import { LayoutSwitcher, PaneDivider, presetLabels, useWorkbenchLayout, type WorkbenchPreset } from './WorkbenchLayout'
import './studio.css'
import './debug/debug.css'

type WorkspaceState = ReturnType<typeof useStudioWorkspace>

function StudioEditor({ workspace, active, group, focused, sessionId, bridge, debug, onIssues, onEditor, onPosition, wordWrap, minimap, operations }: {
  operations: ProjectEdits
  workspace: WorkspaceState
  active: WorkspaceState['active']
  group: EditorGroup
  focused: boolean
  sessionId: string
  bridge: StudioBridge
  debug: Debugger
  onIssues: (items: StudioDiagnostic[]) => void
  onEditor: (editor: monaco.editor.IStandaloneCodeEditor, api: typeof monaco, group: EditorGroup) => void
  onPosition: (position: monaco.IPosition | null) => void
  wordWrap: boolean
  minimap: boolean
}) {
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor>()
  const apiRef = useRef<typeof monaco>()
  const edits = useRef(operations)
  edits.current = operations
  const appearance = useSystemAppearance()
  const requested = useRef(active)
  requested.current = active
  const selected = useRef(focused)
  selected.current = focused
  useEffect(() => {
    if (focused && editorRef.current) onPosition(editorRef.current.getPosition())
  }, [focused, onPosition])
  const current = useRef(debug)
  current.current = debug
  const bindings = useRef<ReturnType<typeof bindDebugEditor>>()
  useEffect(() => {
    bindings.current?.render()
  }, [debug.settings.points, debug.view.frames, debug.view.frameId, debug.view.reason, workspace.state.active, appearance])
  const { state } = workspace

  if (!active) return <div className="studio-empty">使用快速打开，或从左侧选择剧本。</div>
  const path = active.saved.path
  const readOnly = !!state.project?.recovery?.blocked || state.busy || !!state.switchRequest ||
    (!focused && state.active !== path) || !!active.draft || !!active.conflict
  const text = displaySource(active.text)
  const uri = modelUri(sessionId, path)
  // On a tab switch getModel() still points at the outgoing editor model.
  // The wrapper attaches the destination before applying a read-only value,
  // and even an identical setValue would discard that model's undo history.
  const api = readOnly ? apiRef.current : undefined
  const model = api?.editor.getModel(api.Uri.parse(uri))
  const synced = model && !model.isDisposed() && model.getValue() === text
  return (
    <Editor
      height="100%"
      path={uri}
      language={isKagFile(path) ? 'kag' : 'lua'}
      keepCurrentModel
      saveViewState={false}
      value={synced ? undefined : text}
      theme={appearance === 'dark' ? 'vs-dark' : 'vs'}
      beforeMount={registerKagLanguage}
      onMount={(editor, monacoInstance) => {
        // Monaco can finish creating a split after quick-open has switched
        // its tab. Reconcile the model before binding commands and navigation.
        const file = requested.current
        if (file && editor.getModel()?.uri.path !== '/' + sessionId + '/' + file.saved.path) {
          const target = file.saved.path
          const uri = monacoInstance.Uri.parse(modelUri(sessionId, target))
          const pending = monacoInstance.editor.getModel(uri) ?? monacoInstance.editor.createModel(
            displaySource(file.text), isKagFile(target) ? 'kag' : 'lua', uri)
          editor.setModel(pending)
        }
        editorRef.current = editor
        apiRef.current = monacoInstance
        const releaseViews = bindPaneViews(editor)
        const disposeSession = bindEditorSession(editor, workspace, sessionId, () => selected.current, group === 1)
        const cursor = editor.onDidChangeCursorPosition((event) => { if (selected.current) onPosition(event.position) })
        const model = editor.onDidChangeModel(() => { if (selected.current) onPosition(editor.getPosition()) })
        // Providers are registered once for all of this session's models.
        const language = group === 1 ? registerStudioLanguage(monacoInstance, sessionId, bridge, onIssues,
          (path, line, column) => void current.current.navigate({ path, line, column }),
          () => workspace.live.current.project?.documents ?? [],
          (path,line,column) => edits.current.allowLocalRename(path,line,column)) : undefined
        const debuggerBindings = current.current.supported
          ? bindDebugEditor(editor, monacoInstance, sessionId, () => current.current, group === 1) : undefined
        bindings.current = debuggerBindings
        editor.onDidDispose(() => {
          releaseViews()
          disposeSession()
          cursor.dispose()
          model.dispose()
          language?.dispose()
          if (editorRef.current === editor) {
            editorRef.current = undefined
            apiRef.current = undefined
          }
          debuggerBindings?.dispose()
          if (bindings.current === debuggerBindings) bindings.current = undefined
        })
        onEditor(editor, monacoInstance, group)
        if (selected.current) {
          onPosition(editor.getPosition())
          if (group === 2 && !document.querySelector('.studio-app [role="dialog"]')) editor.focus()
        }
      }}
      onChange={(value, event) => {
        const model = editorRef.current?.getModel()
        if (value === undefined || (model && model.uri.path !== '/' + sessionId + '/' + path)) return
        // Same-model panes receive the same event. For distinct models always
        // route the edit to its own tab, even if focus is changing.
        if (selected.current || workspace.live.current.active !== path) workspace.edit(path, value, event?.changes)
      }}
      options={{
        ariaLabel: '剧本文本',
        readOnly,
        // A late word suggestion must not replace the last line when a
        // writer presses Enter. KAG suggestions remain available via Tab.
        ...(isKagFile(path)
          ? {acceptSuggestionOnEnter:'off' as const,wordBasedSuggestions:'off' as const}
          : {acceptSuggestionOnEnter:'on' as const,wordBasedSuggestions:'matchingDocuments' as const}),
        fontFamily: "'Caesura Studio CJK', Menlo, Consolas, 'Liberation Mono', 'DejaVu Sans Mono', monospace",
        fontSize: 15,
        glyphMargin: debug.supported && isKagFile(path),
        lineNumbersMinChars: 3,
        padding: { top: 9 },
        fixedOverflowWidgets: true,
        minimap: { enabled: minimap },
        scrollBeyondLastLine: false,
        wordWrap: wordWrap ? 'on' : 'off',
        automaticLayout: true,
      }}
    />
  )
}

export function StudioApp({ bridge }: { bridge: StudioBridge }) {
  const appearance = useSystemAppearance()
  const workspace = useStudioWorkspace(bridge)
  const tools = useToolCheck(bridge)
  const [inspecting, setInspecting] = useState(false)
  const [mcpSession, setMcpSession] = useState<string>()
  const { state, active, dirty, save, saveAll } = workspace
  const documentPath = active?.saved.path
  const hasDirty = state.files.some(dirty)
  const [creating, setCreating] = useState(false)
  const [newScript, setNewScript] = useState(false)
  const [replaceFocus, setReplaceFocus] = useState(0)
  const [showGraph, setShowGraph] = useState(false)
  const [showCast,setShowCast] = useState(false)
  const [showSkin,setShowSkin] = useState(false)
  const [showRoutes,setShowRoutes] = useState(false)
  const [routeVisits,setRouteVisits]=useState<RouteVisits>()
  const [showInspections,setShowInspections] = useState(false)
  const [showBuild,setShowBuild] = useState(false)
  const [symbolsOpen,setSymbolsOpen] = useState(false)
  const [symbol,setSymbol] = useState<Target>()
  const [showFrame, setShowFrame] = useState(false)
  const [showProblems, setShowProblems] = useState(false)
  const [showTranslation, setShowTranslation] = useState(false)
  const [quick, setQuick] = useState<{ mode: QuickMode; sequence: number } | null>(null)
  const quickSequence = useRef(0)
  const [navigator, setNavigator] = useState<'files' | 'search' | 'debug' | 'scm'>('files')
  const [panel, setPanel] = useState<Panel | null>(null)
  const lastPanel = useRef<Panel>()
  useEffect(() => { if (panel) lastPanel.current = panel }, [panel])
  const [issues, setIssues] = useState<StudioDiagnostic[]>([])
  const [previewRunning, setPreviewRunning] = useState(false)
  const [previewStopping, setPreviewStopping] = useState(false)
  const previewActive = previewRunning || state.projectOperation === 'preview' || previewStopping
  const [searchFocus, setSearchFocus] = useState(0)
  const [position, setPosition] = useState<monaco.IPosition | null>(null)
  const previousFocus = useRef<HTMLElement>()
  const recentFiles = useRef<{ sessionId?: string; paths: string[] }>({ paths: [] })
  const tabStrip = useRef<HTMLDivElement>(null)
  const [side, setSide] = useState<'left' | 'right'>('right')
  const { layout: preferred, compact, set: setLayout, reset: resetLayout, choose: chooseLayout, navigatorWidth, composerWidth,
    navigatorMax, composerMax, stageMax, stageWidth } = useWorkbenchLayout()
  const saving = state.files.some((file) => file.saving)

  const { live, requestWindowClose } = workspace
  useEffect(() => bridge.onCloseRequested?.(requestWindowClose), [bridge, requestWindowClose])
  useEffect(() => {
    const confirmClose = (event: BeforeUnloadEvent) => {
      if (!live.current.composing && !live.current.files.some((file) => file.saving || dirty(file))) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', confirmClose)
    return () => window.removeEventListener('beforeunload', confirmClose)
  }, [live, dirty])

  const { project } = state
  const storyIndex = useStoryIndex(bridge, project, state.files, documentPath)
  useEffect(()=>{ setRouteVisits(undefined) },[project?.sessionId,project?.projectId,project?.entry,hasDirty])
  useEffect(() => {
    const script = active ? (dirty(active) ? '● ' : '') + active.saved.path : undefined
    document.title = [script, project?.name, 'Caesura Studio'].filter(Boolean).join(' — ')
  }, [active, dirty, project?.name])
  const busy = state.busy || saving || !!state.switchRequest || !!state.composing
  const buffers = useMemo(() => new Map(state.files.map((file) => [
    file.saved.path, displaySource(file.text),
  ])), [state.files])
  const managedExport = !!bridge.startExport && !!bridge.exportStatus
  const switchRequest = state.switchRequest
  const closingTab = typeof switchRequest === 'object' && 'documentPath' in switchRequest
    ? state.files.find((file) => file.saved.path === switchRequest.documentPath) : undefined
  const groups = useEditorGroups(workspace)
  const sourceEditor = useSourceEditor(project?.sessionId, documentPath, workspace.openDocument,
    groups.selected, groups.enabled, groups.select, state.files.map(file => file.saved.path))
  const previousTab = useRef<{ sessionId?: string; path?: string }>({})
  useEffect(() => {
    const { sessionId, path } = previousTab.current
    previousTab.current = { sessionId: project?.sessionId, path: documentPath }
    if (path && sessionId === project?.sessionId && documentPath && path !== documentPath &&
        !state.files.some(item => item.saved.path === path)) sourceEditor.focusGroup(groups.selected)
  }, [documentPath, project?.sessionId, state.files, groups.selected, sourceEditor])
  function focusGroup(group: EditorGroup) {
    groups.select(group)
    sourceEditor.focusGroup(group)
  }
  const debug = useKagDebugger(bridge, workspace, sourceEditor, () => showNavigator('debug'), setPanel)
  const edits = useProjectEdits(storyIndex,workspace,sourceEditor,busy || !!state.reading || debug.started,
    target => { setSymbol(target);setSymbolsOpen(true) })
  const checks = useProjectChecks(bridge, workspace, debug.append)
  const issueCount = issues.length + checks.issues.length
  const canRun = !project?.recovery?.blocked && !debug.started && !busy && !hasDirty &&
    !state.files.some((file) => file.draft || file.conflict || file.checkingDisk)
  const canOpen = tools.available('workspace')
  const canCreate = canOpen && tools.available('native')
  const canPlay = canRun && canOpen && !!project?.entry && !state.projectError
  const canPreview = canPlay && tools.available('native')
  const canExportWeb = canPlay && tools.available('web')
  const canDebug = canOpen && tools.available('debug') && !state.projectError
  const checkTools = () => {
    setInspecting(true)
    void tools.inspect(true)
  }
  const connect = project && bridge.mcpConfig && !busy ? () => {
    setInspecting(false)
    setMcpSession(project.sessionId)
  } : undefined
  const issue = typeof state.error === 'object' ? state.error : undefined
  const retry = issue?.action
  const canRetry = !busy && !!retry && {
    open: canOpen, import: canCreate, create: canCreate, duplicate: canCreate, refresh: true,
    preview: canPreview && !previewActive, 'export-web': canExportWeb, 'export-windows': canPreview,
  }[retry]
  const inspectTools = tools.inspect
  useEffect(() => {
    if (issue && ['TOOLS_NOT_FOUND', 'ENGINE_NOT_FOUND', 'INSPECTION_FAILED'].includes(issue.code)) {
      void inspectTools(true)
    }
  }, [issue, inspectTools])
  function retryOperation() {
    if (!canRetry) return
    if (retry === 'refresh') void workspace.refreshInventory()
    else if (retry === 'create') setCreating(true)
    else if (retry === 'open' || retry === 'duplicate' || retry === 'import') workspace.askProjectAction(retry)
    else if (retry) void workspace.runProject(retry)
  }
  const isKag = isKagFile(documentPath)
  const hasSymbols = !!bridge.sceneBoundaries && isKag
  const hasComposer = hasSymbols && !debug.started
  // Compact mode changes only what fits on screen. Restoring the window
  // must recover both panels, their widths and the unsaved composer form.
  const oneSide = compact && preferred.navigatorVisible && (debug.started || (hasComposer && preferred.composerVisible))
  const layout = {
    ...preferred,
    navigatorVisible: preferred.navigatorVisible && (!oneSide || side === 'left'),
    composerVisible: preferred.composerVisible && (!oneSide || side === 'right'),
  }
  const stageVisible = !oneSide || side === 'right'
  const modal = creating || inspecting || newScript || showFrame || showGraph || showCast || showBuild || showSkin ||
    showRoutes || showInspections ||
    symbolsOpen || !!edits.review || showProblems || showTranslation || !!switchRequest ||
    !!debug.savePrompt || !!debug.writeback || !!debug.editingPoint
  const canSave = !busy && !project?.recovery?.blocked && !!active && dirty(active) && !active.draft && !active.conflict && !active.checkingDisk
  const fileBlocked = busy || !!state.reading
  const modifier = bridge.authorPlatform === 'darwin' ? '⌘' : 'Ctrl+'
  const fileShortcut = `${modifier}P`
  const commandShortcut = `${modifier}Shift+P`

  function openQuick(mode: QuickMode) {
    if (!quick && document.activeElement instanceof HTMLElement) previousFocus.current = document.activeElement
    setQuick({ mode, sequence: ++quickSequence.current })
  }

  function closeQuick(restoreFocus: boolean) {
    setQuick(null)
    if (restoreFocus) previousFocus.current?.focus()
  }

  function showNavigator(view: 'files' | 'search' | 'debug' | 'scm') {
    setSide('left')
    setNavigator(view)
    setLayout('navigatorVisible', true)
    if (view === 'search') setSearchFocus((current) => current + 1)
  }

  function changeLayout(preset?: WorkbenchPreset) {
    if (fileBlocked) return
    if (preset) chooseLayout(preset)
    else { groups.reset(); resetLayout() }
    setSide(preset === 'debug' ? 'left' : 'right')
    setNavigator(preset === 'debug' ? 'debug' : 'files')
    setPanel(preset === 'debug' ? 'console' : null)
  }

  useEffect(() => {
    const inspect = layout.preset === 'debug' && debug.supported
    setSide(inspect ? 'left' : 'right')
    setNavigator(inspect ? 'debug' : 'files')
    setNewScript(false)
    setPanel(inspect ? 'console' : null)
    lastPanel.current = undefined
    setIssues([])
    setPreviewRunning(false)
    setPreviewStopping(false)
  }, [project?.sessionId])

  useEffect(() => {
    if (!project || !bridge.previewStatus || !bridge.previewStop) return
    let cancel = false
    let timer: number | undefined
    const check = async () => {
      const reply = await request(() => bridge.previewStatus!(project.sessionId))
      if (cancel) return
      const running = reply.ok && reply.value.running
      setPreviewRunning(running)
      if (running) timer = window.setTimeout(check, 1200)
    }
    void check()
    return () => { cancel = true; window.clearTimeout(timer) }
  }, [bridge, project, state.projectResult])

  async function stopPreview() {
    if (!project || !bridge.previewStop || previewStopping) return
    setPreviewStopping(true)
    const reply = await request(() => bridge.previewStop!(project.sessionId))
    if (live.current.project?.sessionId !== project.sessionId) return
    setPreviewStopping(false)
    if (!reply.ok) debug.fail(reply.error.message)
    else { setPreviewRunning(false); workspace.previewStopped() }
  }

  useEffect(() => {
    if (state.projectResult) debug.append({ type: 'task', text: [state.projectResult.message, state.projectResult.log].filter(Boolean).join('\n') })
    if (state.error) debug.append({ type: 'error', text: typeof state.error === 'string' ? state.error : state.error.message })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.projectResult, state.error])

  useEffect(() => {
    const job = state.exportJob
    if (job && ['succeeded', 'failed', 'cancelled'].includes(job.phase)) {
      debug.append({ type: job.error ? 'error' : 'task', text: [job.output, job.error?.message, job.log].filter(Boolean).join('\n') })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.exportJob?.jobId, state.exportJob?.phase])

  function navigateFile(path: string, line?: number, column?: number) {
    if (fileBlocked) return
    if (line === undefined) void sourceEditor.focusFile(path)
    else void sourceEditor.navigateLine(path, line, column)
  }

  useEffect(() => {
    if (layout.navigatorVisible && navigator === 'search') {
      document.querySelector<HTMLInputElement>('#studio-navigator .studio-search-input')?.focus()
    }
  }, [layout.navigatorVisible, navigator, searchFocus])

  useEffect(() => {
    const current = recentFiles.current
    const sessionId = project?.sessionId
    const prior = current.sessionId === sessionId ? current.paths : []
    recentFiles.current = { sessionId,
      paths: documentPath ? [documentPath, ...prior.filter((path) => path !== documentPath)].slice(0, 50) : prior }
  }, [project?.sessionId, documentPath])

  useEffect(() => {
    const strip = tabStrip.current
    const selected = strip?.querySelector('[data-active="true"]')
    if (!strip || !selected) return
    const reveal = () => {
      const row = strip.getBoundingClientRect()
      const tab = selected.getBoundingClientRect()
      if (tab.left < row.left) strip.scrollLeft += tab.left - row.left
      else if (tab.right > row.right) strip.scrollLeft += tab.right - row.right
    }
    reveal()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(reveal)
    observer.observe(strip)
    observer.observe(selected)
    return () => observer.disconnect()
  }, [documentPath, navigatorWidth, composerWidth, layout.navigatorVisible, layout.composerVisible, hasComposer, project?.sessionId])

  const commands: StudioCommand[] = [
    { id: 'open', label: '打开工程', group: '工程', disabled: busy || !canOpen, run: () => workspace.askProjectAction('open') },
  ]
  if (bridge.importScript) commands.push({ id: 'import-script', label: '导入 .ks 剧本', group: '工程',
    disabled: busy || !canCreate, run: () => workspace.askProjectAction('import') })
  if (bridge.createProject) commands.push({ id: 'new', label: '新建工程', group: '工程', disabled: busy || !canCreate,
    run: () => { workspace.dismissError(); setCreating(true) } })
  if (bridge.toolReport) commands.push({ id: 'inspect', label: '工具体检', group: 'Studio', run: checkTools })
  if (connect) commands.push({ id: 'mcp', label: '连接 AI 助手 · MCP', group: '工程', run: connect })
  if (bridge.openGuide) commands.push({ id: 'help', label: '帮助', group: 'Studio', run: () => void workspace.openGuide() })
  if (project) {
    if (edits.undo) commands.push({ id:'undo-group',label:'撤销整组',group:'编辑',disabled:edits.disabled,run:() => edits.replay('undo') })
    if (edits.redo) commands.push({ id:'redo-group',label:'重做整组',group:'编辑',disabled:edits.disabled,run:() => edits.replay('redo') })
    if (edits.selected && bridge.saveBatch && state.pendingGroups?.some(row => row.id===edits.selected?.id)) commands.push({ id:'save-group',label:'保存整组',group:'编辑',
      disabled:edits.disabled || !state.files.some(file => dirty(file) && edits.selected!.files.some(row => row.path === file.saved.path)),
      run:() => void workspace.saveGroup(edits.selected!) })
    const point = (edit: boolean, inline = false) => {
      if (documentPath && isKag) debug.toggle(documentPath, position?.lineNumber ?? 1, edit, inline ? position?.column : 1)
    }
    commands.push(...debugCommands(debug, fileBlocked || !project.entry || !canDebug, point, isKag))
    if (bridge.createDocument) commands.push({ id: 'new-document', label: '新建剧本', group: '工程', shortcut: modifier + 'N',
      disabled: fileBlocked || debug.started, run: () => setNewScript(true) })
    if (bridge.sourceControl) commands.push({ id: 'scm', label: '源代码管理', group: 'Git',
      shortcut: modifier + 'Shift+G', run: () => showNavigator('scm') })
    if (bridge.terminal && bridge.onTerminalEvent) commands.push({ id: 'terminal', label: '切换终端', group: '视图',
      shortcut: modifier + '`', run: () => setPanel(panel === 'terminal' ? null : 'terminal') })
    commands.push({ id: 'replace', label: '工程替换', group: '编辑', shortcut: modifier + 'Shift+H', disabled: fileBlocked || debug.started,
      run: () => { showNavigator('search'); setReplaceFocus(value => value + 1) } })
    if (debug.supported) commands.push(
      { id: 'debug-view', label: '运行和调试', group: '视图', shortcut: modifier + 'Shift+D', run: () => showNavigator('debug') },
      { id: 'console', label: '调试控制台', group: '视图', run: () => setPanel('console') },
      { id: 'output', label: '显示输出', group: '视图', run: () => setPanel('output') },
      { id: 'issues', label: '实时问题', group: '视图', shortcut: modifier + 'Shift+M', run: () => setPanel('problems') },
      { id: 'bottom', label: panel ? '收起底部面板' : '显示底部面板', group: '布局', shortcut: modifier + 'J',
        run: () => setPanel(panel ? null : lastPanel.current ?? (debug.started ? 'console' : 'problems')) },
    )
    commands.push(
      { id: 'split', label: groups.enabled ? '合并编辑器组' : '拆分编辑器', group: '布局',
        shortcut: modifier + '\\', disabled: fileBlocked || !active, run: groups.toggle },
      ...([1, 2] as const).map(group => ({
        id: 'group-' + group, label: '聚焦编辑器组 ' + group, group: '布局', shortcut: modifier + group,
        disabled: fileBlocked || !active || (group === 2 && !groups.enabled), run: () => focusGroup(group),
      })),
      { id: 'quick-open', label: '快速打开剧本', group: '导航', shortcut: fileShortcut, disabled: fileBlocked, run: () => openQuick('files') },
      { id: 'line', label: '转到行', group: '导航', shortcut: `${modifier}G`, disabled: fileBlocked || !documentPath, run: () => openQuick('line') },
      { id: 'symbols', label: '转到场景', group: '导航', shortcut: `${modifier}Shift+O`, disabled: fileBlocked || !hasSymbols,
        run: () => openQuick('symbols') },
      { id: 'search', label: '搜索工程', group: '导航', shortcut: `${modifier}Shift+F`, run: () => showNavigator('search') },
      { id: 'save', label: '保存', group: '编辑', shortcut: `${modifier}S`, disabled: !canSave, run: () => { if (documentPath) void save(documentPath) } },
      { id: 'save-all', label: '保存全部', group: '编辑', shortcut: `${modifier}Shift+S`, disabled: !!project.recovery?.blocked || busy || !hasDirty, run: () => void saveAll() },
      { id: 'close', label: '关闭工程', group: '工程', disabled: busy, run: () => workspace.askProjectAction('close') },
      { id: 'navigator', label: layout.navigatorVisible ? '隐藏左侧栏' : '显示左侧栏', group: '布局', shortcut: `${modifier}B`,
        run: () => { setSide('left'); setLayout('navigatorVisible', !layout.navigatorVisible) } },
      { id: 'composer', label: layout.composerVisible ? '隐藏剧情制作栏' : '显示剧情制作栏', group: '布局',
        disabled: !hasComposer, run: () => { setSide('right'); setLayout('composerVisible', !layout.composerVisible) } },
      { id: 'word-wrap', label: layout.wordWrap ? '关闭自动换行' : '开启自动换行', group: '编辑器',
        run: () => setLayout('wordWrap', !layout.wordWrap) },
      { id: 'minimap', label: layout.minimap ? '隐藏编辑器缩略图' : '显示编辑器缩略图', group: '编辑器',
        run: () => setLayout('minimap', !layout.minimap) },
      ...(Object.keys(presetLabels) as WorkbenchPreset[]).map(preset => ({
        id: 'preset-' + preset, label: '切换到' + presetLabels[preset] + '布局', group: '布局',
        disabled: fileBlocked || (preset === 'debug' && !debug.supported), run: () => changeLayout(preset),
      })),
      { id: 'reset-layout', label: '还原工作台布局', group: '布局', disabled: fileBlocked, run: () => changeLayout() },
    )
    if (storyIndex.supported) commands.push({ id:'project-symbols',label:'工程导航',group:'剧情',shortcut:modifier + 'T',
      disabled:fileBlocked,run:() => {setSymbol(undefined);setSymbolsOpen(true)} })
    if (storyIndex.supported) commands.push({id:'cast',label:'角色与台词',group:'剧情',disabled:edits.disabled,
      run:() => setShowCast(true)})
    if (storyIndex.supported) commands.push({id:'skin',label:'游戏界面',group:'剧情',disabled:edits.disabled,
      run:() => setShowSkin(true)})
    if (bridge.exploreRoutes && bridge.cancelRoutes) commands.push({id:'routes',label:'路线探索',group:'核验',
      disabled:!canRun || !project.entry,run:()=>setShowRoutes(true)})
    if (bridge.inspections) commands.push({id:'inspections',label:'检查插件',group:'核验',
      disabled:fileBlocked,run:()=>setShowInspections(true)})
    if (managedExport && bridge.readIdentity) commands.push({id:'build-center',label:'构建中心',group:'导出',
      disabled:fileBlocked && !state.exportJob,run:() => setShowBuild(true)})
    if (bridge.sceneBoundaries) commands.push({ id: 'graph', label: '剧情图', group: '剧情', disabled: busy, run: () => {
      setSymbol(undefined);setShowGraph(true)
    } })
    if (bridge.checkProject) {
      commands.push({ id: 'problems', label: '问题检查', group: '核验', disabled: !canRun,
        run: () => { setShowProblems(true); void checks.run('native') } })
      for (const target of targets) commands.push({
        id: 'check-' + target, label: '检查工程 · ' + checkLabels[target], group: '核验',
        shortcut: target === 'native' ? modifier + 'Shift+B' : undefined,
        disabled: !canRun || checks.reports[target]?.pending,
        run: () => { setPanel('problems'); void checks.run(target) },
      })
    }
    if (bridge.localizeLint) commands.push({ id: 'translation', label: '翻译', group: '剧情', disabled: !canRun, run: () => setShowTranslation(true) })
    if (bridge.previewStart) commands.push({ id: 'preview', label: '运行预览', group: '运行', disabled: !canPreview || previewActive,
      shortcut: 'Ctrl+F5', run: () => void workspace.runProject('preview') })
    if (bridge.previewStop) commands.push({ id: 'stop-preview', label: previewStopping ? '正在停止预览…' : '停止预览',
      group: '运行', disabled: !previewActive || previewStopping, shortcut: debug.started ? undefined : 'Shift+F5',
      run: () => void stopPreview() })
    if (bridge.openWorkbench) commands.push({ id: 'workbench', label: debug.supported ? '外部编辑器' : '专业工作区', group: '工程',
      disabled: !canRun || fileBlocked, run: () => void workspace.openWorkbench() })
    if (bridge.previewFrame) commands.push({ id: 'frame', label: '查看引擎画面', group: '运行', disabled: !canPreview, run: () => setShowFrame(true) })
    if (bridge.duplicateProject) commands.push({ id: 'duplicate', label: '复制工程', group: '工程', disabled: busy || !canCreate, run: () => workspace.askProjectAction('duplicate') })
    if (managedExport || bridge.exportWindows) commands.push({ id: 'export-native', group: '导出', disabled: !canPreview,
      label: `导出 ${bridge.authorPlatform === 'linux' ? 'Linux' : bridge.authorPlatform === 'darwin' ? 'macOS' : 'Windows'} 游戏`,
      run: () => void workspace.runProject('export-windows') })
    if (managedExport || bridge.exportWeb) commands.push({ id: 'export-web', label: '导出 Web 游戏', group: '导出', disabled: !canExportWeb, run: () => void workspace.runProject('export-web') })
  }

  useEffect(() => {
    function shortcuts(event: KeyboardEvent) {
      if (event.isComposing || live.current.composing || modal ||
          document.querySelector('.studio-app [role="dialog"][aria-modal="true"]:not(.studio-quick)')) return
      const key = event.key.toLowerCase()
      if (event.target instanceof Element && event.target.closest('.studio-terminal') &&
          !((event.ctrlKey || event.metaKey) && (key === '`' || event.code === 'Backquote'))) return
      if (!quick && edits.handleKey(event)) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      if (debug.supported && project && !quick && /^f(5|6|9|10|11)$/.test(key)) {
        const name = (event.ctrlKey || event.metaKey ? 'Ctrl+' : '') + (event.altKey ? 'Alt+' : '') +
          (event.shiftKey ? 'Shift+' : '') + key.toUpperCase()
        const command = commands.find(item => item.shortcut === name)
        if (command) {
          event.preventDefault()
          event.stopPropagation()
          if (!command.disabled && !event.repeat) command.run()
          return
        }
      }
      if (event.altKey) return
      if (key === 'f1' && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        event.preventDefault()
        event.stopPropagation()
        openQuick('commands')
        return
      }
      if (!(event.ctrlKey || event.metaKey)) return
      if (!project && !quick && !event.shiftKey && (key === 'n' || key === 'o')) {
        const item = commands.find(command => command.id === (key === 'n' ? 'new' : 'open'))
        event.preventDefault()
        if (item && !item.disabled && !event.repeat) item.run()
        return
      }
      if (key === 'p' && (event.shiftKey || (project && !fileBlocked))) {
        event.preventDefault()
        event.stopPropagation()
        openQuick(event.shiftKey ? 'commands' : 'files')
        return
      }
      if (quick) return
      if (key === 'tab' && !fileBlocked && state.files.length > 1) {
        event.preventDefault()
        event.stopPropagation()
        const next = state.files.findIndex((file) => file.saved.path === documentPath) + (event.shiftKey ? -1 : 1)
        navigateFile(state.files[(next + state.files.length) % state.files.length].saved.path)
        return
      }
      const names: Record<string, string> = { '`': 'terminal', s: 'save', 'shift+s': 'save-all', 'shift+f': 'search',
        'shift+o': 'symbols', t:'project-symbols', b: 'navigator', g: 'line', j: 'bottom', 'shift+m': 'issues', 'shift+d': 'debug-view',
        n: 'new-document', 'shift+h': 'replace', 'shift+g': 'scm', 'shift+b': 'check-native',
        '\\': 'split', '1': 'group-1', '2': 'group-2' }
      const command = commands.find((item) => item.id === names[(event.shiftKey ? 'shift+' : '') +
        (event.code === 'Backquote' ? '`' : key)])
      if (!command) return
      event.preventDefault()
      event.stopPropagation()
      if (!command.disabled) command.run()
    }
    window.addEventListener('keydown', shortcuts, true)
    return () => window.removeEventListener('keydown', shortcuts, true)
  })

  function action(id: string, className?: string) {
    const command = commands.find((item) => item.id === id)
    if (command && (id === 'navigator' || id === 'composer')) {
      return <button type="button" disabled={command.disabled} aria-label={command.label} className="studio-layout-toggle"
        title={[command.label, command.shortcut].filter(Boolean).join(' · ')} onClick={command.run}>
        <Icon name={id === 'navigator' ? 'sidebarLeft' : 'sidebarRight'} size={16} />
        <span>{command.label}</span>
      </button>
    }
    const unavailable = (id === 'export-web' && !tools.available('web')) ||
      (['preview', 'frame', 'export-native', 'new', 'duplicate'].includes(id) && !tools.available('native')) ||
      (id === 'open' && !canOpen)
    if (!command) return null
    const hint = unavailable ? '请打开工具体检，检查此功能所需的组件'
        : state.projectError && ['preview', 'frame', 'export-native', 'export-web'].includes(id) ? '请重新检查工程'
        : !project?.entry && ['preview', 'frame', 'export-native', 'export-web'].includes(id)
        ? '先打开或新建入口剧本'
        : command.disabled && ['运行', '导出', '核验'].includes(command.group) ? '先保存工程修改' : undefined
    return <button key={id} type="button" disabled={command.disabled} className={className}
      aria-label={command.label} title={[command.label, command.shortcut, hint].filter(Boolean).join(' · ')}
      onClick={command.run}><ToolLabel id={id} label={command.label}/></button>
  }
  const exportProgress = state.exportJob && (
    <ExportProgress job={state.exportJob} statusError={state.exportStatusError} actionError={state.exportActionError}
      canRetry={state.exportJob.target === 'web' ? canExportWeb : canPreview} onDismiss={workspace.dismissFailedExport}
      onRetry={() => void workspace.runProject(state.exportJob?.target === 'web' ? 'export-web' : 'export-windows')}
      cancelling={!!state.exportCancelPending} onCancel={bridge.cancelExport ? () => void workspace.cancelExport() : undefined}
      onShow={bridge.showExport ? () => void workspace.showExport() : undefined} />
  )
  const buildBlocked = debug.started || previewActive ? '请先停止调试和预览。' : state.projectError?.message ??
    (state.files.some(f => f.conflict || f.draft || f.checkingDisk) ? '有草稿或冲突尚未处理，请回到编辑器核对。' : undefined)
  return (
    <main className="studio-app" aria-label="Caesura Studio" data-appearance={appearance} data-debug={debug.view.phase}>
      {project && <header className="studio-top">
        <div className="studio-titlebar">
          <div className="studio-brand">
            <img src="./studio-icon.png" width="22" height="22" alt="" />
            <h1>Caesura Studio</h1>
            {project && <span title={project.root}>{project.name}</span>}
          </div>
          <div className="studio-launchers">
            {project && <button type="button" className="studio-quick-launch" disabled={fileBlocked}
              title={fileShortcut} onClick={() => openQuick('files')}>快速打开 <kbd>{fileShortcut}</kbd></button>}
            <button type="button" title={commandShortcut} onClick={() => openQuick('commands')}>命令面板</button>
          </div>
          <div className="studio-title-actions">
            <LayoutSwitcher preset={layout.preset} choose={changeLayout} reset={() => changeLayout()}
              debug={debug.supported} disabled={fileBlocked} />
            {action('open')}{action('new')}{action('workbench')}{action('inspect')}{action('help')}
          </div>
        </div>
        {project && <nav className="studio-toolbar" aria-label="工程操作">
          <div className="studio-action-group">{action('save', 'studio-primary')}{action('save-all')}</div>
          <div className="studio-action-group">{action('project-symbols')}{action('graph')}{action('cast')}{action('skin')}{action('translation')}</div>
          <div className="studio-action-group">{action('problems')}{action('routes')}{action('inspections')}</div>
          {debug.supported && <DebugControls debug={debug} commands={commands} />}
          <div className="studio-action-group">{action(previewActive && bridge.previewStop ? 'stop-preview' : 'preview')}{action('frame')}</div>
          <div className="studio-action-group">{action('build-center')}{action('export-native')}{action('export-web')}</div>
          <div className="studio-action-group studio-project-actions">{action('duplicate')}{action('close')}</div>
        </nav>}
      </header>}

      {state.projectOperation && (!state.exportJob || state.projectOperation === 'preview' || state.projectOperation === 'workbench') && (
        <div className="studio-message" role="status">
          {{ preview: '正在启动预览…', workbench: '正在启动专业工作区…',
            'export-web': '正在导出 Web 游戏…', 'export-windows': '正在导出桌面游戏…' }[state.projectOperation]}
        </div>
      )}
      {!showBuild && exportProgress}
      {project?.imported && <ImportNotice key={project.sessionId} project={project} bridge={bridge} />}
      {project?.recovery && <div className="studio-message studio-warning" role={project.recovery.blocked ? 'alert' : 'status'}>
        {project.recovery.blocked && <strong>只读恢复</strong>} {project.recovery.message}
      </div>}
      {edits.pending && <div className="studio-message" role="status">正在索引工程，完成后继续{edits.pending === 'f2' ? '重命名' : '定位'}。按 Esc 取消。</div>}
      {edits.error && <div className="studio-message studio-error" role="alert">
        {edits.error} <button type="button" onClick={() => edits.notify('')}>关闭提示</button>
      </div>}
      {workspace.relatedDrafts.length>0 && project && <div className="studio-message studio-warning" role="status">
        <span>还有 {workspace.relatedDrafts.length} 份同组文稿待核对 · {workspace.relatedDrafts[0]}</span>
        {project.documents.includes(workspace.relatedDrafts[0]) ?
          <button type="button" disabled={fileBlocked} onClick={()=>navigateFile(workspace.relatedDrafts[0])}>打开下一份关联文稿</button> :
          <span>找不到关联文件，请先恢复到原位置。</span>}
      </div>}
      {edits.selected && !debug.started && <div className="studio-message studio-batch-actions">
        <span>{edits.selected.title} · {edits.selected.files.length} 份文稿</span>
        {action('undo-group')}{action('redo-group')}{action('save-group')}
      </div>}
      {debug.error && <div className="studio-message studio-error" role="alert">
        <span>{debug.error}</span><button type="button" onClick={() => debug.setError('')}>关闭提示</button>
      </div>}
      {state.projectResult && !debug.started && (
        <div className="studio-message studio-project-result" role="status">
          {state.projectResult.message}
          {state.projectResult.log && <details><summary>导出日志</summary><pre>{state.projectResult.log}</pre></details>}
        </div>
      )}
      {typeof state.error === 'string' && <div className="studio-message studio-error" role="alert">{state.error}</div>}
      {state.projectError && <RecoveryNotice issue={state.projectError} disabled={busy}
        onRetry={() => void workspace.refreshInventory()} />}
      {issue && !(creating && issue.action === 'create') && <RecoveryNotice issue={issue} onRetry={retryOperation} onDismiss={workspace.dismissError}
        disabled={!canRetry} />}
      {project && !project.documents.length && !issue && <section className="studio-message studio-empty-project" role="status">
        <span>此文件夹中没有剧本。请选择包含 .Ksn 剧本的工程目录，或在当前目录新建剧本。</span>
        <button type="button" disabled={busy} onClick={() => workspace.askProjectAction('open')}>重新选择工程</button>
      </section>}
      {state.draftError && (
        <div className="studio-message studio-warning" role="alert">
          草稿同步失败。{state.draftError}
          <button type="button" onClick={() => void workspace.retryDrafts()}>重试草稿同步</button>
        </div>
      )}

      {project ? (
        <div className="studio-workspace" style={{ '--studio-left': `${navigatorWidth}px`,
          '--studio-right': `${debug.started ? stageWidth : composerWidth}px` } as CSSProperties}>
          <nav className="studio-activity" aria-label="工作区视图">
            <button type="button" aria-pressed={layout.navigatorVisible && navigator === 'files'}
              onClick={() => showNavigator('files')}><Icon name="files" size={21} />剧本</button>
            <button type="button" aria-pressed={layout.navigatorVisible && navigator === 'search'}
              title={`${modifier}Shift+F`} onClick={() => showNavigator('search')}><Icon name="search" size={21} />搜索</button>
            {debug.supported && <button type="button" aria-pressed={layout.navigatorVisible && navigator === 'debug'}
              title={`${modifier}Shift+D`} onClick={() => showNavigator('debug')}><Icon name="debug" size={21} />调试</button>}
            {bridge.sourceControl && <button type="button" aria-pressed={layout.navigatorVisible && navigator === 'scm'}
              title={`源代码管理 · ${modifier}Shift+G`} onClick={() => showNavigator('scm')}><Icon name="git" size={21} />版本</button>}
            {debug.supported && <button type="button" aria-pressed={panel === 'output'} onClick={() => setPanel(panel === 'output' ? null : 'output')}>
              <Icon name="output" size={21} />输出</button>}
          </nav>
          <div className="studio-navigator" id="studio-navigator" hidden={!layout.navigatorVisible}>
            {navigator === 'debug' && <DebugSidebar debug={debug} canStart={!fileBlocked && !!project.entry && canDebug} />}
            {navigator === 'scm' && layout.navigatorVisible && <SourceControlView key={project.sessionId}
              project={project} bridge={bridge} busy={fileBlocked || debug.started}
              index={storyIndex} onPropose={edits.propose}
              dirtyPaths={new Set(state.files.filter(file => dirty(file) || file.draft || file.conflict).map(file => file.saved.path))}
              onNavigate={navigateFile} />}
            <aside className="studio-files" aria-label="工程剧本" hidden={navigator !== 'files'}>
              <div className="studio-pane-heading">
                <div className="studio-explorer-actions"><h2>工程剧本</h2>{action('new-document')}</div>
                <p className="studio-project-root" title={project.root}>{project.root}</p>
                {project.compatibility && <details className="studio-project-info">
                  <summary>工程信息</summary>
                  <div>{({ explicit: '清单指定入口', inferred: '按文件自动选择入口', unmanaged: '无清单，按文件自动选择入口' })[project.compatibility.entryMode]}</div>
                  <code>{project.entry || '尚无剧本'}</code>
                  {project.compatibility.version && <div>工程版本　{project.compatibility.version}</div>}
                  {tools.report?.engineVersion && <div>当前引擎　{tools.report.engineVersion}</div>}
                </details>}
              </div>
              <WorkspaceExplorer key={project.sessionId} documents={project.documents} activePath={state.active}
                busy={fileBlocked} onOpen={navigateFile} />
              {!project.documents.length && <p>此工程内没有找到剧本。</p>}
            </aside>
            <aside className="studio-files studio-search-pane" aria-label="工程搜索" hidden={navigator !== 'search'}>
              <div className="studio-pane-heading"><h2>工程搜索</h2></div>
              <WorkspaceSearch bridge={bridge} project={project} buffers={buffers}
                onReplace={plans => workspace.replaceDocuments(plans, sourceEditor.commitBatch)}
                replaceDisabled={debug.started || fileBlocked} replaceFocus={replaceFocus}
                disabled={fileBlocked || !layout.navigatorVisible || navigator !== 'search'} onNavigate={navigateFile} />
            </aside>
          </div>
          {layout.navigatorVisible && <PaneDivider pane="navigatorWidth" width={navigatorWidth} maximum={navigatorMax}
            onWidth={(width) => setLayout('navigatorWidth', width)} />}

          <section className="studio-document" aria-label="剧本编辑器">
            <div className="studio-document-bar">
            <div className="studio-tabs" aria-label="打开的剧本" ref={tabStrip}>
              {state.files.map((file) => (
                <div key={file.saved.path} className="studio-tab" data-active={file.saved.path === state.active}>
                  <button type="button" onClick={() => void workspace.openDocument(file.saved.path)} title={file.saved.path}>
                    {file.saved.path.split('/').at(-1)}{dirty(file) && <span aria-label="未保存"> ●</span>}
                    {(file.draft || file.conflict) && <span className="studio-warning" aria-label="有待比较的版本"> ◇</span>}
                  </button>
                  <button
                    type="button"
                    aria-label={`关闭 ${file.saved.path}`}
                    title="关闭标签"
                    disabled={state.busy || !!state.switchRequest}
                    onClick={() => void workspace.closeDocument(file.saved.path)}
                  >×</button>
                </div>
              ))}
            </div>
              <div className="studio-layout-actions" aria-label="布局操作">
                <button type="button" className="studio-split" aria-pressed={groups.enabled}
                  aria-label={groups.enabled ? '合并编辑器组' : '拆分编辑器'} disabled={fileBlocked || !active}
                  title={(groups.enabled ? '合并编辑器组 · ' : '拆分编辑器 · ') + modifier + '\\'} onClick={groups.toggle}>
                  <Icon name="split" size={16} />
                </button>
                {action('navigator')}{hasComposer && action('composer')}
                {debug.started && oneSide && <button type="button" onClick={() => setSide(stageVisible ? 'left' : 'right')}>
                  {stageVisible ? '显示侧栏' : '显示舞台'}
                </button>}
              </div>
            </div>

            {state.reading && <div className="studio-message" role="status">正在读取 {state.reading}</div>}
            {state.readError && (
              <div className="studio-message studio-error" role="alert">
                <span>{state.readError.path} · {state.readError.message}</span>
                <button type="button" disabled={fileBlocked} onClick={() => void workspace.retryRead()}>重试读取</button>
              </div>
            )}

            {documentPath && active && (active.draft || active.conflict ||
              (dirty(active) && state.readError?.path === documentPath)) && (
              <DocumentReview key={project.sessionId + '/' + documentPath}
                unreadable={!active.draft && !active.conflict}
                disk={active.conflict ?? active.saved} local={active.draft?.text ?? active.text} draft={active.draft}
                disabled={fileBlocked || !!active.checkingDisk} onRead={() => void workspace.compareDisk(documentPath)}
                onCopy={bridge.createDocument ? (path, text) => workspace.createDocument(path, text, true) : undefined}
                onChoose={keep => active.draft ? workspace.resolveDraft(documentPath, keep) : workspace.resolveConflict(documentPath, keep)} />
            )}

            <EditorGroups key={'groups:' + project.sessionId} groups={groups} focus={focusGroup} dirty={dirty}
              render={(group, file) => <StudioEditor active={file} group={group} focused={group === groups.selected}
                sessionId={project.sessionId} workspace={workspace}
                bridge={bridge} debug={debug} onIssues={setIssues} operations={edits}
                wordWrap={layout.wordWrap} minimap={layout.minimap} onPosition={setPosition}
                onEditor={sourceEditor.bindEditor} />} />
            {(debug.supported || !!bridge.terminal || !!bridge.checkProject) && <WorkbenchPanel key={'panel:' + project.sessionId} debug={debug} issues={issues}
              bridge={bridge} project={project} checks={checks} panel={panel} setPanel={setPanel} />}
            <footer className="studio-status">
              <span title={documentPath}>{documentPath}</span>
              {debug.supported && <div className="studio-status-items">
                <button type="button" onClick={() => setPanel(panel === 'problems' ? null : 'problems')}
                  aria-label="实时问题" data-issues={issueCount}>问题 {issueCount}</button>
                {debug.started && <button type="button" onClick={() => setPanel('console')}>{debug.status}</button>}
              </div>}
              {active && (
                <div className="studio-status-items">
                  {position && <button type="button" onClick={() => openQuick('line')} disabled={fileBlocked}
                    title={`${modifier}G`}>行 {position.lineNumber}，列 {position.column}</button>}
                  <span>{isKag ? 'KAG Neo' : 'Lua'}</span>
                  <span role="status">{state.composing ? '输入法选词中' : active.saving ? '正在保存' : dirty(active) ? '尚未保存' : '已保存'}</span>
                </div>
              )}
            </footer>
          </section>
          {debug.started && <>
            {stageVisible && <PaneDivider pane="stageWidth" width={stageWidth} maximum={stageMax} onWidth={width => setLayout('stageWidth', width)} />}
            <div id="studio-stage-dock" hidden={!stageVisible}>
              <Stage key={debug.runId} visual={debug.view.visual} png={debug.view.png} busy={debug.view.pending}
                onAction={debug.stage} />
            </div>
          </>}
          {hasComposer && layout.composerVisible && <PaneDivider pane="composerWidth" width={composerWidth} maximum={composerMax}
            onWidth={(width) => setLayout('composerWidth', width)} />}
          {hasComposer && active && documentPath && (
            <div className="studio-composer-dock" id="studio-composer-dock" hidden={!layout.composerVisible}>
            <SceneComposer key={project.sessionId + '/' + documentPath} bridge={bridge}
              performanceBlocked={storyIndex.supported && !storyIndex.view ? storyIndex.error ?? '正在索引剧本，完成后可预览修改。' : undefined}
              onPropose={storyIndex.supported ? edits.propose : undefined}
              sessionId={project.sessionId} path={documentPath} source={displaySource(active.text)}
              disabled={busy || !!project.recovery?.blocked || !!active.draft || !!active.conflict}
              onInsert={sourceEditor.insert} onChangeSource={sourceEditor.change} onNavigate={sourceEditor.navigate}
              projectDocuments={project.documents} savedForAssetChange={canRun && !state.projectError && !previewActive}
              onNavigateReference={sourceEditor.navigateLine} renameAsset={bridge.assetRename ? async (...args) => {
                const result = await workspace.renameAsset(...args)
                if (result.ok && result.value.applied && workspace.live.current.project?.sessionId === project.sessionId) {
                  setRouteVisits(undefined)
                  storyIndex.refresh() // A rename can also rewrite closed chapters.
                }
                return result
              } : undefined} />
            </div>
          )}
        </div>
      ) : (
        <StartCenter workspace={workspace} bridge={bridge} tools={tools}
          commands={() => openQuick('commands')} command={id => commands.find(item => item.id === id)} showChecks={checkTools} />
      )}

      <DebugDialogs debug={debug} />
      {inspecting && <ToolDialog tools={tools} bridge={bridge} close={() => setInspecting(false)} connect={connect} />}
      {project && project.sessionId === mcpSession && bridge.mcpConfig &&
        <McpDialog key={mcpSession} bridge={bridge} project={project} close={() => setMcpSession(undefined)} />}
      {newScript && project && <NewDocument project={project} busy={busy} close={() => setNewScript(false)}
        create={async (name, text) => {
          await workspace.createDocument(name, text)
          showNavigator('files')
          await sourceEditor.focusFile(name)
        }} />}
      {quick && <QuickAccess key={quick.sequence} mode={quick.mode} commands={active && !fileBlocked
        ? [...commands, ...sourceEditor.commands(debug.fail)] : commands}
        paths={fileBlocked ? [] : project?.documents ?? []}
        recent={fileBlocked ? [] : recentFiles.current.paths} activePath={fileBlocked ? undefined : documentPath}
        sceneBoundaries={bridge.sceneBoundaries} symbolContext={hasSymbols && project && active && !fileBlocked ? {
          path: active.saved.path, sessionId: project.sessionId, text: displaySource(active.text),
        } : undefined}
        onOpen={navigateFile} onSymbol={(path, text, offset) => void sourceEditor.navigate(path, text, offset)} onClose={closeQuick} />}

      {showTranslation && project && bridge.localizeLint && (
        <TranslationView key={project.sessionId} bridge={bridge} sessionId={project.sessionId}
          project={project} index={storyIndex}
          onPropose={(title,changes) => { edits.propose(title,changes);setShowTranslation(false) }}
          onNavigate={(path,source,start) => {setShowTranslation(false);void sourceEditor.navigate(path,source,start)}}
          onClose={() => setShowTranslation(false)} />
      )}
      {showProblems && project && bridge.checkProject && (
        <ProblemsView key={project.sessionId} checks={checks} project={project}
          onClose={() => setShowProblems(false)} onNavigate={(path, line, column) => {
            setShowProblems(false)
            void sourceEditor.navigateLine(path, line, column)
          }} />
      )}
      {showFrame && project && bridge.previewFrame && (
        <EngineFrameView key={project.sessionId} bridge={bridge} sessionId={project.sessionId}
          onPropose={storyIndex.supported ? (title,changes) => { edits.propose(title,changes);setShowFrame(false) } : undefined}
          source={active && !dirty(active) ? {
            path: active.saved.path, revision: active.saved.revision, text: displaySource(active.text),
          } : undefined}
          onChangeSource={(source, edits) => {
            if (busy || !active || dirty(active) || active.saved.revision !== source.revision) {
              throw new Error('剧本内容已变化，请重新采集引擎画面。')
            }
            sourceEditor.change(source.path, source.text, edits)
            setShowFrame(false)
          }}
          onClose={() => setShowFrame(false)} />
      )}
      {showRoutes && project && <RoutePanel key={JSON.stringify([project.sessionId,project.projectId,project.entry])}
        bridge={bridge} project={project} saved={canRun}
        onMeasured={setRouteVisits}
        onClose={()=>setShowRoutes(false)}
        onNavigate={(path,source,offset)=>{setShowRoutes(false);void sourceEditor.navigate(path,source,offset)}}/>}
      {showInspections && project && <InspectionsPanel bridge={bridge} project={project}
        document={active ? {path:active.saved.path,text:displaySource(active.text)} : undefined}
        onClose={()=>setShowInspections(false)}
        onReveal={(path,line,column)=>{setShowInspections(false);void sourceEditor.navigateLine(path,line,column)}}/>}
      {showSkin && project && <SkinPanel key={project.sessionId} bridge={bridge} project={project} index={storyIndex}
        onClose={() => setShowSkin(false)}
        onPropose={(title,changes) => { edits.propose(title,changes);setShowSkin(false) }}
        onNavigate={(path,source,start) => {setShowSkin(false);void sourceEditor.navigate(path,source,start)}}/>}
      {showCast && project && <CastPanel key={project.sessionId} bridge={bridge} project={project} index={storyIndex}
        routes={canRun ? routeVisits : undefined}
        activePath={documentPath} onClose={() => setShowCast(false)}
        onPropose={(title,changes,review) => { edits.propose(title,changes,review);setShowCast(false) }}
        onNavigate={(path,source,start) => {setShowCast(false);void sourceEditor.navigate(path,source,start)}}/>}
      {showBuild && project && <BuildCenter key={project.sessionId} bridge={bridge} project={project} tools={tools}
        blocked={buildBlocked} dirty={state.files.filter(dirty).length} busy={busy} onSave={() => void saveAll()} job={state.exportJob}
        onBuild={target => void workspace.runProject(target === 'web' ? 'export-web' : 'export-windows')}
        onNavigate={(path,line,column) => {setShowBuild(false);void sourceEditor.navigateLine(path,line,column)}}
        onClose={() => setShowBuild(false)} onInspect={() => {setShowBuild(false);checkTools()}}
        onRefresh={() => void workspace.refreshInventory()}
        progress={<>{exportProgress}
          {state.error && <p className="studio-error" role="alert">{typeof state.error === 'string' ? state.error : state.error.message}</p>}
        </>} />}
      {edits.review && <EditReview request={edits.review} current={storyIndex.current(edits.review.view)}
        onApply={edits.apply} onClose={() => { edits.close();sourceEditor.focusGroup(groups.selected) }} />}
      {symbolsOpen && project && <ProjectSymbols index={storyIndex} initial={symbol}
        onRename={edits.disabled ? undefined : target => {setSymbolsOpen(false);edits.rename(target)}}
        onClose={() => { setSymbolsOpen(false);sourceEditor.focusGroup(groups.selected) }}
        onGraph={bridge.sceneBoundaries ? target => { setSymbol(target);setSymbolsOpen(false);setShowGraph(true) } : undefined}
        onNavigate={(path,source,start) => { setSymbolsOpen(false);void sourceEditor.navigate(path,source,start) }} />}
      {showGraph && project && bridge.sceneBoundaries && (
        <StoryGraphView bridge={bridge} project={project} buffers={buffers} activePath={documentPath}
          onPropose={storyIndex.supported ? (title,changes) => { edits.propose(title,changes);setShowGraph(false) } : undefined}
          semantic={storyIndex} initial={symbol} onSymbols={target => { setSymbol(target);setShowGraph(false);setSymbolsOpen(true) }}
          onClose={() => setShowGraph(false)} onNavigate={(path, source, offset) => {
            setShowGraph(false)
            void sourceEditor.navigate(path, source, offset)
          }} onChangeSource={(path, source, edits) => {
            if (busy || active?.draft || active?.conflict) throw new Error('请先解决当前编辑冲突。')
            sourceEditor.change(path, source, edits)
          }} />
      )}
      {creating && <NewProject bridge={bridge} busy={state.busy} suspended={!!switchRequest}
        issue={issue?.action === 'create' ? issue.message : state.draftError ??
          (typeof state.error === 'string' ? state.error + ' 可再次点击创建工程并选择保留草稿。' : undefined)}
        close={() => { setCreating(false); if (issue?.action === 'create') workspace.dismissError() }}
        submit={(template, input, opening) => workspace.askProjectAction({
          template, input, opening, created: () => setCreating(false),
        })} />}
      {state.switchRequest && (
        <div className="studio-dialog-backdrop">
          <section className="studio-dialog" role="dialog" aria-modal="true" aria-labelledby="studio-switch-title">
            <h2 id="studio-switch-title">{closingTab ? '关闭剧本标签' : '工程有未保存的修改'}</h2>
            {closingTab && <p>{closingTab.saved.path}</p>}
            {closingTab?.saving && <p role="status">正在等待之前的保存完成…</p>}
            <p>保存到原文件，或保留可在下次打开时恢复的草稿。</p>
            <div className="studio-dialog-actions">
              <button type="button" autoFocus onClick={workspace.cancelSwitch}>取消</button>
              <button type="button" disabled={state.busy || (closingTab ? closingTab.saving : saving)}
                onClick={() => workspace.finishSwitch('draft')}>保留草稿</button>
              <button className="studio-primary" type="button"
                disabled={state.busy || (closingTab ? closingTab.saving || !!closingTab.draft || !!closingTab.conflict : saving)}
                onClick={() => workspace.finishSwitch('save')}>
                {closingTab ? '保存并关闭标签' : '保存全部并继续'}
              </button>
            </div>
          </section>
        </div>
      )}
    </main>
  )
}
