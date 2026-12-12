import Editor from '@monaco-editor/react'
import type * as monaco from 'monaco-editor'
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { registerKagLanguage } from '../ide/kagLanguage'
import type { StudioBridge, StudioTemplate } from './bridge'
import { displaySource } from './sourceText'
import { EngineFrameView } from './EngineFrameView'
import { ExportProgress } from './ExportProgress'
import { ProblemsView } from './ProblemsView'
import { QuickAccess, type QuickMode, type StudioCommand } from './QuickAccess'
import { TranslationView } from './TranslationView'
import { SceneComposer } from './SceneComposer'
import { StoryGraphView } from './StoryGraphView'
import { useSourceEditor } from './sourceEditor'
import { useStudioWorkspace } from './workspace'
import { WorkspaceExplorer } from './WorkspaceExplorer'
import { WorkspaceSearch } from './WorkspaceSearch'
import { PaneDivider, useWorkbenchLayout } from './WorkbenchLayout'
import './studio.css'

type WorkspaceState = ReturnType<typeof useStudioWorkspace>

function StudioEditor({ workspace, sessionId, onEditor, onPosition, wordWrap, minimap }: {
  workspace: WorkspaceState
  sessionId: string
  onEditor: (editor: monaco.editor.IStandaloneCodeEditor) => void
  onPosition: (position: monaco.IPosition | null) => void
  wordWrap: boolean
  minimap: boolean
}) {
  const instance = useRef<typeof monaco>()
  const prefix = `inmemory://caesura-studio/${encodeURIComponent(sessionId)}/`
  const { active, state } = workspace
  useEffect(() => () => {
    instance.current?.editor.getModels()
      .filter((model) => model.uri.toString().startsWith(prefix))
      .forEach((model) => model.dispose())
  }, [prefix])

  if (!active) return <div className="studio-empty">使用快速打开，或从左侧选择剧本。</div>
  const path = active.saved.path
  const encodedPath = path.split('/').map(encodeURIComponent).join('/')
  return (
    <Editor
      height="100%"
      path={prefix + encodedPath}
      language={path.toLowerCase().endsWith('.ks') ? 'kag' : 'lua'}
      keepCurrentModel
      value={displaySource(active.text)}
      theme="vs-dark"
      beforeMount={registerKagLanguage}
      onMount={(editor, monacoInstance) => {
        instance.current = monacoInstance
        const cursor = editor.onDidChangeCursorPosition((event) => onPosition(event.position))
        const model = editor.onDidChangeModel(() => onPosition(editor.getPosition()))
        editor.onDidDispose(() => { cursor.dispose(); model.dispose() })
        onEditor(editor)
        onPosition(editor.getPosition())
      }}
      onChange={(value, event) => {
        if (value !== undefined) workspace.edit(path, value, event?.changes)
      }}
      options={{
        ariaLabel: '剧本文本',
        readOnly: state.busy || !!state.switchRequest || !!active.draft || !!active.conflict,
        fontFamily: "'Caesura Studio CJK', Menlo, Consolas, 'Liberation Mono', 'DejaVu Sans Mono', monospace",
        fontSize: 15,
        minimap: { enabled: minimap },
        scrollBeyondLastLine: false,
        wordWrap: wordWrap ? 'on' : 'off',
        automaticLayout: true,
      }}
    />
  )
}

export function StudioApp({ bridge }: { bridge: StudioBridge }) {
  const workspace = useStudioWorkspace(bridge)
  const { state, active, dirty, save, saveAll } = workspace
  const documentPath = active?.saved.path
  const hasDirty = state.files.some(dirty)
  const [creating, setCreating] = useState(false)
  const [showGraph, setShowGraph] = useState(false)
  const [showFrame, setShowFrame] = useState(false)
  const [showProblems, setShowProblems] = useState(false)
  const [showTranslation, setShowTranslation] = useState(false)
  const [template, setTemplate] = useState<StudioTemplate>('basic')
  const [quick, setQuick] = useState<{ mode: QuickMode; sequence: number } | null>(null)
  const quickSequence = useRef(0)
  const [navigator, setNavigator] = useState<'files' | 'search'>('files')
  const [searchFocus, setSearchFocus] = useState(0)
  const [position, setPosition] = useState<monaco.IPosition | null>(null)
  const previousFocus = useRef<HTMLElement>()
  const recentFiles = useRef<{ sessionId?: string; paths: string[] }>({ paths: [] })
  const tabStrip = useRef<HTMLDivElement>(null)
  const { layout, set: setLayout, reset: resetLayout, navigatorWidth, composerWidth,
    navigatorMax, composerMax } = useWorkbenchLayout()
  const saving = state.files.some((file) => file.saving)

  const { live, requestWindowClose } = workspace
  useEffect(() => bridge.onCloseRequested?.(requestWindowClose), [bridge, requestWindowClose])
  useEffect(() => {
    const confirmClose = (event: BeforeUnloadEvent) => {
      if (!live.current.files.some((file) => file.saving || dirty(file))) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', confirmClose)
    return () => window.removeEventListener('beforeunload', confirmClose)
  }, [live, dirty])

  const { project } = state
  const busy = state.busy || saving || !!state.switchRequest
  const buffers = useMemo(() => new Map(state.files.map((file) => [
    file.saved.path, displaySource(file.text),
  ])), [state.files])
  const canRun = !busy && !hasDirty && !state.files.some((file) => file.draft || file.conflict)
  const managedExport = !!bridge.startExport && !!bridge.exportStatus
  const switchRequest = state.switchRequest
  const closingTab = typeof switchRequest === 'object' && 'documentPath' in switchRequest
    ? state.files.find((file) => file.saved.path === switchRequest.documentPath) : undefined
  const sourceEditor = useSourceEditor(project?.sessionId, documentPath, workspace.openDocument)
  const hasComposer = !!bridge.sceneBoundaries && !!documentPath?.toLowerCase().endsWith('.ks')
  const modal = creating || showFrame || showGraph || showProblems || showTranslation || !!switchRequest
  const canSave = !busy && !!active && dirty(active) && !active.draft && !active.conflict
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

  function showNavigator(view: 'files' | 'search') {
    setNavigator(view)
    setLayout('navigatorVisible', true)
    if (view === 'search') setSearchFocus((current) => current + 1)
  }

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
    const row = strip.getBoundingClientRect()
    const tab = selected.getBoundingClientRect()
    if (tab.left < row.left) strip.scrollLeft += tab.left - row.left
    else if (tab.right > row.right) strip.scrollLeft += tab.right - row.right
  }, [documentPath, navigatorWidth, composerWidth, layout.navigatorVisible, layout.composerVisible, hasComposer])

  const commands: StudioCommand[] = [
    { id: 'open', label: '打开工程', group: '工程', disabled: busy, run: () => workspace.askProjectAction('open') },
  ]
  if (bridge.createProject) commands.push({ id: 'new', label: '新建工程', group: '工程', disabled: busy, run: () => setCreating(true) })
  if (bridge.openGuide) commands.push({ id: 'help', label: '帮助', group: 'Studio', run: () => void workspace.openGuide() })
  if (project) {
    commands.push(
      { id: 'quick-open', label: '快速打开剧本', group: '导航', shortcut: fileShortcut, disabled: fileBlocked, run: () => openQuick('files') },
      { id: 'line', label: '转到行', group: '导航', shortcut: `${modifier}G`, disabled: fileBlocked || !documentPath, run: () => openQuick('line') },
      { id: 'symbols', label: '转到场景', group: '导航', shortcut: `${modifier}Shift+O`, disabled: fileBlocked || !hasComposer,
        run: () => openQuick('symbols') },
      { id: 'search', label: '搜索工程', group: '导航', shortcut: `${modifier}Shift+F`, run: () => showNavigator('search') },
      { id: 'save', label: '保存', group: '编辑', shortcut: `${modifier}S`, disabled: !canSave, run: () => { if (documentPath) void save(documentPath) } },
      { id: 'save-all', label: '保存全部', group: '编辑', shortcut: `${modifier}Shift+S`, disabled: busy || !hasDirty, run: () => void saveAll() },
      { id: 'close', label: '关闭工程', group: '工程', disabled: busy, run: () => workspace.askProjectAction('close') },
      { id: 'navigator', label: layout.navigatorVisible ? '隐藏左侧栏' : '显示左侧栏', group: '布局', shortcut: `${modifier}B`,
        run: () => setLayout('navigatorVisible', !layout.navigatorVisible) },
      { id: 'composer', label: layout.composerVisible ? '隐藏剧情制作栏' : '显示剧情制作栏', group: '布局',
        disabled: !hasComposer, run: () => setLayout('composerVisible', !layout.composerVisible) },
      { id: 'word-wrap', label: layout.wordWrap ? '关闭自动换行' : '开启自动换行', group: '编辑器',
        run: () => setLayout('wordWrap', !layout.wordWrap) },
      { id: 'minimap', label: layout.minimap ? '隐藏编辑器缩略图' : '显示编辑器缩略图', group: '编辑器',
        run: () => setLayout('minimap', !layout.minimap) },
      { id: 'reset-layout', label: '还原工作台布局', group: '布局', run: resetLayout },
    )
    if (bridge.sceneBoundaries) commands.push({ id: 'graph', label: '剧情图', group: '剧情', disabled: busy, run: () => setShowGraph(true) })
    if (bridge.checkProject) commands.push({ id: 'problems', label: '问题检查', group: '核验', disabled: !canRun, run: () => setShowProblems(true) })
    if (bridge.localizeLint) commands.push({ id: 'translation', label: '翻译', group: '剧情', disabled: !canRun, run: () => setShowTranslation(true) })
    if (bridge.previewStart) commands.push({ id: 'preview', label: '运行预览', group: '运行', disabled: !canRun, run: () => void workspace.runProject('preview') })
    if (bridge.openWorkbench) commands.push({ id: 'workbench', label: '专业工作区', group: '工程',
      disabled: !canRun || fileBlocked, run: () => void workspace.openWorkbench() })
    if (bridge.previewFrame) commands.push({ id: 'frame', label: '查看引擎画面', group: '运行', disabled: !canRun, run: () => setShowFrame(true) })
    if (bridge.duplicateProject) commands.push({ id: 'duplicate', label: '复制工程', group: '工程', disabled: busy, run: () => workspace.askProjectAction('duplicate') })
    if (managedExport || bridge.exportWindows) commands.push({ id: 'export-native', group: '导出', disabled: !canRun,
      label: `导出 ${bridge.authorPlatform === 'linux' ? 'Linux' : bridge.authorPlatform === 'darwin' ? 'macOS' : 'Windows'} 游戏`,
      run: () => void workspace.runProject('export-windows') })
    if (managedExport || bridge.exportWeb) commands.push({ id: 'export-web', label: '导出 Web 游戏', group: '导出', disabled: !canRun, run: () => void workspace.runProject('export-web') })
  }

  useEffect(() => {
    function shortcuts(event: KeyboardEvent) {
      if (event.isComposing || event.altKey || modal ||
          document.querySelector('.studio-app [role="dialog"][aria-modal="true"]:not(.studio-quick)')) return
      const key = event.key.toLowerCase()
      if (key === 'f1' && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        event.preventDefault()
        event.stopPropagation()
        openQuick('commands')
        return
      }
      if (!(event.ctrlKey || event.metaKey)) return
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
      const names: Record<string, string> = { s: 'save', 'shift+s': 'save-all', 'shift+f': 'search',
        'shift+o': 'symbols', b: 'navigator', g: 'line' }
      const command = commands.find((item) => item.id === names[(event.shiftKey ? 'shift+' : '') + key])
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
    return command && <button key={id} type="button" disabled={command.disabled} className={className}
      title={command.shortcut ?? (command.disabled && ['运行', '导出', '核验'].includes(command.group) ? '先保存工程修改' : undefined)}
      onClick={command.run}>{command.label}</button>
  }
  return (
    <main className="studio-app" aria-label="Caesura Studio">
      <header className="studio-top">
        <div className="studio-titlebar">
          <div className="studio-brand">
            <h1>Caesura Studio</h1>
            {project && <span title={project.root}>{project.name}</span>}
          </div>
          <div className="studio-launchers">
            {project && <button type="button" className="studio-quick-launch" disabled={fileBlocked}
              title={fileShortcut} onClick={() => openQuick('files')}>快速打开 <kbd>{fileShortcut}</kbd></button>}
            <button type="button" title={commandShortcut} onClick={() => openQuick('commands')}>命令面板</button>
          </div>
          <div className="studio-title-actions">
            {action('open')}{action('new')}{action('workbench')}{action('help')}
          </div>
        </div>
        {project && <nav className="studio-toolbar" aria-label="工程操作">
          <div className="studio-action-group">{action('save', 'studio-primary')}{action('save-all')}</div>
          <div className="studio-action-group">{action('graph')}{action('problems')}{action('translation')}</div>
          <div className="studio-action-group">{action('preview')}{action('frame')}</div>
          <div className="studio-action-group">{action('export-native')}{action('export-web')}</div>
          <div className="studio-action-group studio-project-actions">{action('duplicate')}{action('close')}</div>
        </nav>}
      </header>

      {state.projectOperation && (!state.exportJob || state.projectOperation === 'preview' || state.projectOperation === 'workbench') && (
        <div className="studio-message" role="status">
          {{ preview: '正在启动预览…', workbench: '正在启动专业工作区…',
            'export-web': '正在导出 Web 游戏…', 'export-windows': '正在导出桌面游戏…' }[state.projectOperation]}
        </div>
      )}
      {state.exportJob && (
        <ExportProgress job={state.exportJob} statusError={state.exportStatusError} actionError={state.exportActionError}
          cancelling={!!state.exportCancelPending} onCancel={bridge.cancelExport ? () => void workspace.cancelExport() : undefined}
          onShow={bridge.showExport ? () => void workspace.showExport() : undefined} />
      )}
      {state.projectResult && (
        <div className="studio-message studio-project-result" role="status">
          {state.projectResult.message}
          {state.projectResult.log && <details><summary>导出日志</summary><pre>{state.projectResult.log}</pre></details>}
        </div>
      )}
      {state.error && <div className="studio-message studio-error" role="alert">{state.error}</div>}
      {state.draftError && (
        <div className="studio-message studio-warning" role="alert">
          草稿同步失败。{state.draftError}
          <button type="button" onClick={() => void workspace.retryDrafts()}>重试草稿同步</button>
        </div>
      )}

      {project ? (
        <div className="studio-workspace" style={{ '--studio-left': `${navigatorWidth}px`,
          '--studio-right': `${composerWidth}px` } as CSSProperties}>
          <nav className="studio-activity" aria-label="工作区视图">
            <button type="button" aria-pressed={layout.navigatorVisible && navigator === 'files'}
              onClick={() => showNavigator('files')}>剧本</button>
            <button type="button" aria-pressed={layout.navigatorVisible && navigator === 'search'}
              title={`${modifier}Shift+F`} onClick={() => showNavigator('search')}>搜索</button>
          </nav>
          <div className="studio-navigator" id="studio-navigator" hidden={!layout.navigatorVisible}>
            <aside className="studio-files" aria-label="工程剧本" hidden={navigator !== 'files'}>
              <div className="studio-pane-heading">
                <h2>工程剧本</h2>
                <p className="studio-project-root" title={project.root}>{project.root}</p>
              </div>
              <WorkspaceExplorer key={project.sessionId} documents={project.documents} activePath={state.active}
                busy={fileBlocked} onOpen={navigateFile} />
              {!project.documents.length && <p>此工程内没有找到剧本。</p>}
            </aside>
            <aside className="studio-files studio-search-pane" aria-label="工程搜索" hidden={navigator !== 'search'}>
              <div className="studio-pane-heading"><h2>工程搜索</h2></div>
              <WorkspaceSearch bridge={bridge} project={project} buffers={buffers}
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
                {action('navigator')}{hasComposer && action('composer')}
              </div>
            </div>

            {state.reading && <div className="studio-message" role="status">正在读取 {state.reading}</div>}
            {state.readError && (
              <div className="studio-message studio-error" role="alert">
                <span>{state.readError.path} · {state.readError.message}</span>
                <button type="button" onClick={() => { if (state.readError) void workspace.openDocument(state.readError.path) }}>重试读取</button>
              </div>
            )}

            {active?.draft && documentPath && (
              <div className="studio-review studio-warning">
                <p>找到未保存的草稿。</p>
                {active.draft.baseRevision !== active.saved.revision && (
                  <>
                    <p>草稿创建后，磁盘版本发生了变化。请比较两版再决定。</p>
                    <VersionColumns disk={active.saved.text} local={active.draft.text} />
                  </>
                )}
                <button type="button" onClick={() => workspace.resolveDraft(documentPath, true)}>恢复草稿</button>
                <button type="button" onClick={() => workspace.resolveDraft(documentPath, false)}>丢弃草稿</button>
              </div>
            )}
            {active?.conflict && documentPath && (
              <div className="studio-review studio-warning">
                <p>磁盘版本已经更新，请选择要继续编辑的内容。</p>
                <VersionColumns disk={active.conflict.text} local={active.text} />
                <button type="button" onClick={() => workspace.resolveConflict(documentPath, true)}>保留我的内容</button>
                <button type="button" onClick={() => workspace.resolveConflict(documentPath, false)}>载入磁盘版本</button>
              </div>
            )}

            <div className="studio-editor">
              <StudioEditor key={project.sessionId} sessionId={project.sessionId} workspace={workspace}
                wordWrap={layout.wordWrap} minimap={layout.minimap} onPosition={setPosition}
                onEditor={sourceEditor.bindEditor} />
            </div>
            <footer className="studio-status">
              <span title={documentPath}>{documentPath}</span>
              {active && (
                <div className="studio-status-items">
                  {position && <button type="button" onClick={() => openQuick('line')} disabled={fileBlocked}
                    title={`${modifier}G`}>行 {position.lineNumber}，列 {position.column}</button>}
                  <span>{documentPath?.toLowerCase().endsWith('.ks') ? 'KAG' : 'Lua'}</span>
                  <span role="status">{active.saving ? '正在保存' : dirty(active) ? '尚未保存' : '已保存'}</span>
                </div>
              )}
            </footer>
          </section>
          {hasComposer && layout.composerVisible && <PaneDivider pane="composerWidth" width={composerWidth} maximum={composerMax}
            onWidth={(width) => setLayout('composerWidth', width)} />}
          {hasComposer && active && documentPath && (
            <div className="studio-composer-dock" id="studio-composer-dock" hidden={!layout.composerVisible}>
            <SceneComposer key={project.sessionId + '/' + documentPath} bridge={bridge}
              sessionId={project.sessionId} path={documentPath} source={displaySource(active.text)}
              disabled={busy || !!active.draft || !!active.conflict}
              onInsert={sourceEditor.insert} onChangeSource={sourceEditor.change} onNavigate={sourceEditor.navigate}
              projectDocuments={project.documents} savedForAssetChange={canRun}
              onNavigateReference={sourceEditor.navigateLine} renameAsset={bridge.assetRename ? workspace.renameAsset : undefined} />
            </div>
          )}
        </div>
      ) : (
        <section className="studio-welcome">
          <h2>最近工程</h2>
          {state.recent.length ? (
            <ul>
              {state.recent.map((recent) => (
                <li key={recent.projectId}>
                  <button type="button" disabled={busy} onClick={() => workspace.askProjectAction(recent)}>
                    <strong>{recent.name}</strong>
                    <span>{recent.root}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p>选择包含剧本的工程目录开始编辑。</p>
          )}
        </section>
      )}

      {quick && <QuickAccess key={quick.sequence} mode={quick.mode} commands={commands}
        paths={fileBlocked ? [] : project?.documents ?? []}
        recent={fileBlocked ? [] : recentFiles.current.paths} activePath={fileBlocked ? undefined : documentPath}
        sceneBoundaries={bridge.sceneBoundaries} symbolContext={hasComposer && project && active && !fileBlocked ? {
          path: active.saved.path, sessionId: project.sessionId, text: displaySource(active.text),
        } : undefined}
        onOpen={navigateFile} onSymbol={(path, text, offset) => void sourceEditor.navigate(path, text, offset)} onClose={closeQuick} />}

      {showTranslation && project && bridge.localizeLint && (
        <TranslationView key={project.sessionId} bridge={bridge} sessionId={project.sessionId}
          onClose={() => setShowTranslation(false)} />
      )}
      {showProblems && project && bridge.checkProject && (
        <ProblemsView key={project.sessionId} bridge={bridge} project={project}
          onClose={() => setShowProblems(false)} onNavigate={(path, line, column) => {
            setShowProblems(false)
            void sourceEditor.navigateLine(path, line, column)
          }} />
      )}
      {showFrame && project && bridge.previewFrame && (
        <EngineFrameView key={project.sessionId} bridge={bridge} sessionId={project.sessionId}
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
      {showGraph && project && bridge.sceneBoundaries && (
        <StoryGraphView bridge={bridge} project={project} buffers={buffers} activePath={documentPath}
          onClose={() => setShowGraph(false)} onNavigate={(path, source, offset) => {
            setShowGraph(false)
            void sourceEditor.navigate(path, source, offset)
          }} onChangeSource={(path, source, edits) => {
            if (busy || active?.draft || active?.conflict) throw new Error('请先解决当前编辑冲突。')
            sourceEditor.change(path, source, edits)
          }} />
      )}
      {creating && (
        <div className="studio-dialog-backdrop">
          <form className="studio-dialog" role="dialog" aria-modal="true" aria-labelledby="studio-create-title"
            onSubmit={(event) => {
              event.preventDefault()
              setCreating(false)
              workspace.askProjectAction({ template })
            }}>
            <h2 id="studio-create-title">新建工程</h2>
            <label className="studio-template">选择模板
              <select autoFocus value={template} onChange={(event) => setTemplate(event.target.value as StudioTemplate)}>
                <option value="basic">入门短篇</option>
                <option value="blank">空白工程</option>
                <option value="showcase">功能示例</option>
              </select>
            </label>
            <div className="studio-dialog-actions">
              <button type="button" onClick={() => setCreating(false)}>取消</button>
              <button className="studio-primary" type="submit">选择工程位置</button>
            </div>
          </form>
        </div>
      )}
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

function VersionColumns({ disk, local }: { disk: string; local: string }) {
  return (
    <div className="studio-versions">
      <section><h3>磁盘内容</h3><pre>{displaySource(disk)}</pre></section>
      <section><h3>我的内容</h3><pre>{displaySource(local)}</pre></section>
    </div>
  )
}
