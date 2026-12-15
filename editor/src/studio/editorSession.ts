import type * as monaco from 'monaco-editor'
import type { useStudioWorkspace } from './workspace'

type Workspace = ReturnType<typeof useStudioWorkspace>
type Editor = monaco.editor.IStandaloneCodeEditor

// Monaco React's default view cache is keyed only by URI. Split panes share
// a model (including undo) but must not steal each other's caret or viewport.
export function bindPaneViews(editor: Editor) {
  const views = new WeakMap<monaco.editor.ITextModel, monaco.editor.ICodeEditorViewState>()
  const before = editor.onWillChangeModel(() => {
    const outgoing = editor.getModel()
    if (!outgoing || outgoing.isDisposed()) return
    const state = editor.saveViewState()
    if (state) views.set(outgoing,state)
  })
  const after = editor.onDidChangeModel(() => {
    const model = editor.getModel()
    const state = model && !model.isDisposed() && views.get(model)
    if (state) editor.restoreViewState(state)
  })
  return () => { before.dispose(); after.dispose() }
}

// Only positions and local document identity are stored, never document text.
const storageKey = 'caesura.studio.selections.v1'
const fields = ['selectionStartLineNumber', 'selectionStartColumn', 'positionLineNumber', 'positionColumn'] as const
interface RecordEntry {
  project: string
  path: string
  revision: string
  selection: monaco.ISelection
}

function selections(): RecordEntry[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    if (!Array.isArray(raw)) return []
    return raw.slice(0, 64).filter(item => typeof item?.project === 'string' &&
      typeof item.path === 'string' && typeof item.revision === 'string' &&
      fields.every(field => Number.isSafeInteger(item.selection?.[field]) && item.selection[field] > 0))
  } catch { return [] }
}

function store(entry: RecordEntry) {
  const previous = selections().filter(row => row.project !== entry.project || row.path !== entry.path)
  try {
    localStorage.setItem(storageKey, JSON.stringify([entry, ...previous.slice(0, 63)]))
  } catch { /* private or full profile: editing remains available */ }
}

export function bindEditorSession(
  editor: Editor, workspace: Workspace, sessionId: string, focused: () => boolean, primary: boolean,
) {
  const owner = Symbol()
  const file = () => {
    const model = editor.getModel()
    const state = workspace.live.current
    if (!model || model.isDisposed() || state.project?.sessionId !== sessionId) return
    const doc = state.files.find(file => model.uri.path === '/' + sessionId + '/' + file.saved.path)
    if (doc) return { model, doc, project: state.project.projectId }
  }
  let composing: monaco.editor.ITextModel | undefined
  const begin = editor.onDidCompositionStart(() => {
    const active = file()
    if (!active || !focused()) return
    composing = active.model
    workspace.startComposition(owner, sessionId, active.doc.saved.path)
  })
  const end = editor.onDidCompositionEnd(() => {
    const model = composing
    composing = undefined
    const active = file()
    workspace.endComposition(owner, active && active.model === model ? active.model.getValue() : undefined)
  })

  let timer: number | undefined
  let pending: (Omit<RecordEntry, 'revision'> & { text: string }) | undefined
  function flush() {
    window.clearTimeout(timer)
    if (!pending) return
    const { project, path, text, selection } = pending
    const state = workspace.live.current
    const doc = state.files.find(file => file.saved.path === path)
    // A selection can precede the save acknowledgement. Keep it in memory
    // until this exact text has a confirmed revision, never persist the text.
    if (state.project?.sessionId !== sessionId || !doc || doc.text !== text ||
        workspace.dirty(doc) || doc.draft || doc.conflict) return
    store({ project, path, selection, revision: doc.saved.revision })
    pending = undefined
  }

  const restored = new Set<string>()
  function restore() {
    if (!primary || !focused() || document.querySelector('.studio-app [role="dialog"]')) return
    const current = file()
    if (!current || current.doc.draft || current.doc.conflict || workspace.dirty(current.doc)) return
    const { model, doc: { saved }, project } = current
    if (restored.has(saved.path)) return
    restored.add(saved.path)
    const opening = workspace.takeInitialLine(sessionId, saved.path, model.getValue())
    if (opening) {
      const first = model.getPositionAt(opening.start)
      const last = model.getPositionAt(opening.end)
      editor.setSelection({ selectionStartLineNumber: first.lineNumber, selectionStartColumn: first.column,
        positionLineNumber: last.lineNumber, positionColumn: last.column })
      editor.revealPositionInCenterIfOutsideViewport(first)
      editor.focus()
      return
    }
    const data = selections().find(row => row.project === project && row.path === saved.path && row.revision === saved.revision)
    if (!data) return
    const selection = data.selection
    const valid = (line: number, column: number) =>
      line <= model.getLineCount() && column <= model.getLineMaxColumn(line)
    if (!valid(selection.selectionStartLineNumber, selection.selectionStartColumn) ||
        !valid(selection.positionLineNumber, selection.positionColumn)) return
    editor.setSelection(selection)
    editor.revealPositionInCenterIfOutsideViewport({ lineNumber: selection.positionLineNumber, column: selection.positionColumn })
    editor.focus()
  }

  // Bind before the explicit navigation callback so Go To Line, breakpoints
  // and the split-merge view state retain the final say.
  restore()
  const change = editor.onDidChangeModel(() => {
    flush()
    queueMicrotask(restore)
  })
  const moved = editor.onDidChangeCursorSelection(({ selection, source }) => {
    if (!focused() || composing || source === 'modelChange' || source === 'restoreState') return
    const current = file()
    if (!current || current.doc.draft || current.doc.conflict) return
    const { project, doc } = current
    const { selectionStartLineNumber, selectionStartColumn, positionLineNumber, positionColumn } = selection
    pending = { project, path: doc.saved.path, text: doc.text,
      selection: { selectionStartLineNumber, selectionStartColumn, positionLineNumber, positionColumn } }
    window.clearTimeout(timer)
    timer = window.setTimeout(flush, 180)
  })
  // The desktop host may tear down the renderer before pagehide is sent.
  window.addEventListener('beforeunload', flush)
  window.addEventListener('pagehide', flush)
  return () => {
    begin.dispose()
    end.dispose()
    change.dispose()
    moved.dispose()
    window.removeEventListener('beforeunload', flush)
    window.removeEventListener('pagehide', flush)
    workspace.endComposition(owner)
    flush()
  }
}
