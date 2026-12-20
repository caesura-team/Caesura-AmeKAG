import type * as monaco from 'monaco-editor'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { planSourceEdits, type PositionedEdit } from './positionedEdits'
import { sceneInsertion } from './sceneActions'
import type { SourceChange } from './sourceText'
import { commitModelEdits } from './modelEdits'
import type { ReplacementFile } from './searchReplace'
import type { EditorGroup } from './EditorGroups'
import { sourceCommands } from './sourceCommands'

export function useSourceEditor(
  sessionId: string | undefined,
  activePath: string | undefined,
  openDocument: (path: string) => Promise<void>,
  group: EditorGroup,
  split: boolean,
  select: (group: EditorGroup) => void,
  tabs: string[],
) {
  const editors = useRef(new Map<EditorGroup, monaco.editor.IStandaloneCodeEditor>())
  const selected = useRef(group)
  selected.current = group
  const instance = useRef<typeof monaco>()
  // Run in the parent, after *both* editor groups have detached their old
  // models. Ordinary tab switches must retain the shared undo stack.
  const paths = JSON.stringify(tabs)
  useEffect(() => {
    if (!sessionId) return
    const open = new Set<string>(JSON.parse(paths))
    const root = '/' + sessionId + '/'
    for (const model of instance.current?.editor.getModels() ?? []) {
      const uri = model.uri
      if (uri.scheme === 'inmemory' && uri.authority === 'caesura-studio' && uri.path.startsWith(root) &&
          !open.has(uri.path.slice(root.length)) && !model.isAttachedToEditor()) model.dispose()
    }
  }, [sessionId, paths])
  useEffect(() => () => {
    if (!sessionId) return
    const root = '/' + sessionId + '/'
    for (const model of instance.current?.editor.getModels() ?? []) {
      const { uri } = model
      if (uri.scheme === 'inmemory' && uri.authority === 'caesura-studio' && uri.path.startsWith(root)) model.dispose()
    }
  }, [sessionId])
  const navigation = useRef<{ modelPath: string } &
    ({ source: string; offset: number } | { line: number; column: number } | { focusOnly: true } |
      { view: monaco.editor.ICodeEditorViewState | null })>()
  const prior = useRef({ sessionId, split, group })

  // Read the outgoing pane before Monaco's passive cleanup. A shared model
  // need not change during a merge, so waiting for a model event alone loses
  // the active selection and keyboard focus.
  useLayoutEffect(() => {
    const last = prior.current
    prior.current = { sessionId, split, group }
    if (!last.split || split || !activePath || !sessionId || last.sessionId !== sessionId) return
    const from = editors.current.get(last.group)
    const modelPath = '/' + sessionId + '/' + activePath
    navigation.current = from?.getModel()?.uri.path === modelPath
      ? { modelPath, view: from.saveViewState() } : { modelPath, focusOnly: true }
    queueMicrotask(navigateWhenReady)
  }, [sessionId, split, group, activePath])

  function navigateWhenReady(editor = editors.current.get(selected.current)) {
    const model = editor?.getModel()
    const pending = navigation.current
    if (!pending || !editor || !model || model.isDisposed() || model.uri.path !== pending.modelPath) return
    navigation.current = undefined
    if ('view' in pending) {
      if (pending.view) editor.restoreViewState(pending.view)
      editor.focus()
      return
    }
    if ('focusOnly' in pending) {
      editor.focus()
      return
    }
    if ('source' in pending && model.getValue() !== pending.source) return
    const position = 'source' in pending
      ? model.getPositionAt(sceneInsertion(pending.source, pending.offset, '').position)
      : model.validatePosition({ lineNumber: pending.line, column: pending.column })
    editor.setPosition(position)
    editor.revealPositionInCenterIfOutsideViewport(position)
    editor.focus()
  }

  function bindEditor(editor: monaco.editor.IStandaloneCodeEditor, api: typeof monaco, pane: EditorGroup) {
    editors.current.set(pane, editor)
    instance.current = api
    // The React wrapper restores the tab's saved view immediately after setModel.
    const listener = editor.onDidChangeModel(() => queueMicrotask(() => {
      if (editors.current.get(selected.current) === editor) navigateWhenReady()
    }))
    editor.onDidDispose(() => {
      listener.dispose()
      if (editors.current.get(pane) === editor) editors.current.delete(pane)
    })
    navigateWhenReady()
  }

  function applyChanges(path: string, source: string, changes: SourceChange[]) {
    const editor = editors.current.get(selected.current)
    const model = editor?.getModel()
    if (!sessionId || activePath !== path || !editor || !model || model.isDisposed()
      || model.uri.path !== '/' + sessionId + '/' + path || model.getValue() !== source) {
      throw new Error('剧本位置已变化，请重试。')
    }
    const operations = changes.map((change) => {
      const start = model.getPositionAt(change.rangeOffset)
      const end = model.getPositionAt(change.rangeOffset + change.rangeLength)
      return {
        range: {
          startLineNumber: start.lineNumber, startColumn: start.column,
          endLineNumber: end.lineNumber, endColumn: end.column,
        },
        text: change.text,
      }
    })
    editor.pushUndoStop()
    if (!editor.executeEdits('caesura-studio', operations)) {
      throw new Error('无法编辑当前剧本。')
    }
    editor.pushUndoStop()
    if (operations[0]) editor.revealLineInCenterIfOutsideViewport(operations[0].range.startLineNumber)
  }

  return {
    bindEditor,
    position: () => editors.current.get(selected.current)?.getPosition(),
    // Monaco registers definition and reference navigation as commands.
    // Replay a shortcut held during indexing through the full dispatcher.
    runAction: (name: 'editor.action.revealDefinition' | 'editor.action.goToReferences' | 'editor.action.rename') =>
      editors.current.get(selected.current)?.trigger('keyboard', name, {}),
    hasFocus: () => !!editors.current.get(selected.current)?.hasTextFocus(),
    commands: (report: (error: string) => void) => sourceCommands(() => editors.current.get(selected.current), report),
    focusGroup: (pane: EditorGroup) => editors.current.get(pane)?.focus(),
    commitBatch: (plans: readonly ReplacementFile[]) => {
      if (!sessionId || !instance.current) throw new Error('请先打开剧本编辑器。')
      commitModelEdits(instance.current, sessionId, plans)
    },
    focusFile: async (path: string) => {
      if (!sessionId) return
      navigation.current = { modelPath: '/' + sessionId + '/' + path, focusOnly: true }
      await openDocument(path)
      navigateWhenReady()
    },
    navigate: async (path: string, source: string, offset: number) => {
      if (!sessionId) return
      navigation.current = { modelPath: '/' + sessionId + '/' + path, source, offset }
      await openDocument(path)
      navigateWhenReady()
    },
    navigateLine: async (path: string, line: number, column = 1) => {
      if (!sessionId) return
      navigation.current = { modelPath: '/' + sessionId + '/' + path, line, column }
      const other = selected.current === 1 ? 2 : 1
      const pane = editors.current.get(other)
      if (split && activePath !== path && pane?.getModel()?.uri.path === navigation.current.modelPath) {
        select(other)
        navigateWhenReady(pane)
        return
      }
      await openDocument(path)
      navigateWhenReady()
    },
    insert: (path: string, source: string, offset: number, statement: string) => {
      const edit = sceneInsertion(source, offset, statement)
      applyChanges(path, source, [{ rangeOffset: edit.position, rangeLength: 0, text: edit.text }])
    },
    change: (path: string, source: string, edits: readonly PositionedEdit[]) => {
      const changes = planSourceEdits(source, edits)
      applyChanges(path, source, changes)
    },
  }
}
