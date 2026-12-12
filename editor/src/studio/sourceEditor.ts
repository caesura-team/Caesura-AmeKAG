import type * as monaco from 'monaco-editor'
import { useRef } from 'react'
import { planSourceEdits, type PositionedEdit } from './positionedEdits'
import { sceneInsertion } from './sceneActions'
import type { SourceChange } from './sourceText'
import { commitModelEdits } from './modelEdits'
import type { ReplacementFile } from './searchReplace'

export function useSourceEditor(
  sessionId: string | undefined,
  activePath: string | undefined,
  openDocument: (path: string) => Promise<void>,
) {
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor>()
  const instance = useRef<typeof monaco>()
  const navigation = useRef<{ modelPath: string } &
    ({ source: string; offset: number } | { line: number; column: number } | { focusOnly: true })>()

  function navigateWhenReady() {
    const editor = editorRef.current
    const model = editor?.getModel()
    const pending = navigation.current
    if (!pending || !editor || !model || model.isDisposed() || model.uri.path !== pending.modelPath) return
    navigation.current = undefined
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

  function bindEditor(editor: monaco.editor.IStandaloneCodeEditor, api: typeof monaco) {
    editorRef.current = editor
    instance.current = api
    // The React wrapper restores the tab's saved view immediately after setModel.
    const listener = editor.onDidChangeModel(() => queueMicrotask(() => {
      if (editorRef.current === editor) navigateWhenReady()
    }))
    editor.onDidDispose(() => {
      listener.dispose()
      if (editorRef.current === editor) editorRef.current = undefined
    })
    navigateWhenReady()
  }

  function applyChanges(path: string, source: string, changes: SourceChange[]) {
    const editor = editorRef.current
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
