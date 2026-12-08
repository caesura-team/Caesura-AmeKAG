import Editor from '@monaco-editor/react'
import type * as monaco from 'monaco-editor'
import { useEffect, useMemo, useRef, useState } from 'react'
import { registerKagLanguage } from '../ide/kagLanguage'
import type { StudioBridge, StudioTemplate } from './bridge'
import { displaySource } from './sourceText'
import { EngineFrameView } from './EngineFrameView'
import { ExportProgress } from './ExportProgress'
import { ProblemsView } from './ProblemsView'
import { TranslationView } from './TranslationView'
import { SceneComposer } from './SceneComposer'
import { StoryGraphView } from './StoryGraphView'
import { useSourceEditor } from './sourceEditor'
import { useStudioWorkspace } from './workspace'
import './studio.css'

type WorkspaceState = ReturnType<typeof useStudioWorkspace>

function StudioEditor({ workspace, sessionId, onEditor }: {
  workspace: WorkspaceState
  sessionId: string
  onEditor: (editor: monaco.editor.IStandaloneCodeEditor) => void
}) {
  const instance = useRef<typeof monaco>()
  const prefix = `inmemory://caesura-studio/${encodeURIComponent(sessionId)}/`
  const { active, state } = workspace
  useEffect(() => () => {
    instance.current?.editor.getModels()
      .filter((model) => model.uri.toString().startsWith(prefix))
      .forEach((model) => model.dispose())
  }, [prefix])

  if (!active) return <div className="studio-empty">从左侧打开剧本</div>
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
        onEditor(editor)
      }}
      onChange={(value, event) => {
        if (value !== undefined) workspace.edit(path, value, event?.changes)
      }}
      options={{
        ariaLabel: '剧本文本',
        readOnly: state.busy || !!state.switchRequest || !!active.draft || !!active.conflict,
        fontFamily: "'Caesura Studio CJK', Menlo, Consolas, 'Liberation Mono', 'DejaVu Sans Mono', monospace",
        fontSize: 15,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        wordWrap: 'on',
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
  const saving = state.files.some((file) => file.saving)

  useEffect(() => {
    const shortcuts = (event: KeyboardEvent) => {
      if (event.altKey || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return
      event.preventDefault()
      event.stopPropagation()
      if (state.busy || state.switchRequest || saving) return
      if (event.shiftKey) void saveAll()
      else if (documentPath) void save(documentPath)
    }
    window.addEventListener('keydown', shortcuts, true)
    return () => window.removeEventListener('keydown', shortcuts, true)
  }, [documentPath, save, saveAll, saving, state.busy, state.switchRequest])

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
  return (
    <main className="studio-app" aria-label="Caesura Studio">
      <header className="studio-top">
        <div>
          <h1>Caesura Studio</h1>
          {bridge.openGuide && (
            <button className="studio-help" type="button" onClick={() => void workspace.openGuide()}>帮助</button>
          )}
          {project && <span title={project.root}>{project.name}</span>}
        </div>
        <div className="studio-top-actions">
          <button type="button" disabled={busy} onClick={() => workspace.askProjectAction('open')}>打开工程</button>
          {project && bridge.sceneBoundaries && (
            <button type="button" disabled={busy} onClick={() => setShowGraph(true)}>剧情图</button>
          )}
          {bridge.createProject && (
            <button type="button" disabled={busy} onClick={() => setCreating(true)}>新建工程</button>
          )}
          {project && bridge.checkProject && (
            <button type="button" disabled={!canRun} onClick={() => setShowProblems(true)}
              title={!canRun ? '先保存工程修改' : undefined}>问题检查</button>
          )}
          {project && bridge.localizeLint && (
            <button type="button" disabled={!canRun} title={!canRun ? '先保存工程修改' : undefined}
              onClick={() => setShowTranslation(true)}>翻译</button>
          )}
          {project && bridge.previewStart && (
            <button type="button" disabled={!canRun} title={!canRun ? '先保存工程修改' : undefined}
              onClick={() => void workspace.runProject('preview')}>运行预览</button>
          )}
          {project && bridge.previewFrame && (
            <button type="button" disabled={!canRun} title={!canRun ? '先保存工程修改' : undefined}
              onClick={() => setShowFrame(true)}>查看引擎画面</button>
          )}
          {project && (managedExport || bridge.exportWindows) && (
            <button type="button" disabled={!canRun} title={!canRun ? '先保存工程修改' : undefined}
              onClick={() => void workspace.runProject('export-windows')}>导出 {bridge.authorPlatform === 'linux' ? 'Linux' : bridge.authorPlatform === 'darwin' ? 'macOS' : 'Windows'} 游戏</button>
          )}
          {project && (managedExport || bridge.exportWeb) && (
            <button type="button" disabled={!canRun} title={!canRun ? '先保存工程修改' : undefined}
              onClick={() => void workspace.runProject('export-web')}>导出 Web 游戏</button>
          )}
          {project && <button type="button" disabled={busy} onClick={() => workspace.askProjectAction('close')}>关闭工程</button>}
          {project && bridge.duplicateProject &&
            <button type="button" disabled={busy} onClick={() => workspace.askProjectAction('duplicate')}>复制工程</button>}
          {project && <button type="button" disabled={busy || !hasDirty} onClick={() => void saveAll()} title="Ctrl / ⌘ + Shift + S">保存全部</button>}
          {project && (
            <button
              type="button"
              className="studio-primary"
              disabled={busy || !active || !dirty(active) || !!active.draft || !!active.conflict}
              onClick={() => { if (documentPath) void save(documentPath) }}
              title="Ctrl / ⌘ + S"
            >保存</button>
          )}
        </div>
      </header>

      {state.projectOperation && (state.projectOperation === 'preview' || !state.exportJob) && (
        <div className="studio-message" role="status">
          {state.projectOperation === 'preview' ? '正在启动预览…' : state.projectOperation === 'export-web' ? '正在导出 Web 游戏…' : '正在导出桌面游戏…'}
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
        <div className="studio-workspace">
          <aside className="studio-files" aria-label="工程剧本">
            <h2>工程剧本</h2>
            <p className="studio-project-root" title={project.root}>{project.root}</p>
            {project.documents.map((path) => (
              <button
                type="button"
                key={path}
                aria-current={state.active === path ? 'page' : undefined}
                disabled={state.busy || !!state.reading}
                onClick={() => void workspace.openDocument(path)}
              >{path}</button>
            ))}
            {project.documents.length === 0 && <p>此工程内没有找到剧本。</p>}
          </aside>

          <section className="studio-document" aria-label="剧本编辑器">
            <div className="studio-tabs" aria-label="打开的剧本">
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
                onEditor={sourceEditor.bindEditor} />
            </div>
            <footer className="studio-status" role="status">
              <span>{documentPath}</span>
              {active && (
                <span>{active.saving ? '正在保存' : dirty(active) ? '尚未保存' : '已保存'}</span>
              )}
            </footer>
          </section>
          {bridge.sceneBoundaries && active && documentPath?.toLowerCase().endsWith('.ks') && (
            <SceneComposer key={project.sessionId + '/' + documentPath} bridge={bridge}
              sessionId={project.sessionId} path={documentPath} source={displaySource(active.text)}
              disabled={busy || !!active.draft || !!active.conflict}
              onInsert={sourceEditor.insert} onChangeSource={sourceEditor.change} onNavigate={sourceEditor.navigate}
              projectDocuments={project.documents} savedForAssetChange={canRun}
              onNavigateReference={sourceEditor.navigateLine} renameAsset={bridge.assetRename ? workspace.renameAsset : undefined} />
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
