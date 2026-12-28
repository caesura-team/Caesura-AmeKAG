import { isKagFile } from '../lib/kagFiles'
import type * as Monaco from 'monaco-editor'
import type { ReplacementFile } from './searchReplace'

export function modelUri(sessionId: string, path: string) {
  return 'inmemory://caesura-studio/' + encodeURIComponent(sessionId) + '/' +
    path.split('/').map(encodeURIComponent).join('/')
}

// Prepare all ranges before exposing a single edit. No async work or file I/O
// is allowed between preflight and the end of this synchronous model group.
export function commitModelEdits(monaco: typeof Monaco, sessionId: string, plans: readonly ReplacementFile[]) {
  const created: Monaco.editor.ITextModel[] = []
  const modified: { model: Monaco.editor.ITextModel; source: string }[] = []
  try {
    const prepared = plans.map(({ path, source, edits }) => {
      const uri = monaco.Uri.parse(modelUri(sessionId, path))
      let model = monaco.editor.getModel(uri)
      if (!model) {
        model = monaco.editor.createModel(source, isKagFile(path) ? 'kag' : 'lua', uri)
        created.push(model)
      }
      if (model.isDisposed() || model.getValue() !== source) throw new Error(path + ' 已更改，未应用替换。')
      const operations = edits.map(change => ({
        range: monaco.Range.fromPositions(model.getPositionAt(change.rangeOffset),
          model.getPositionAt(change.rangeOffset + change.rangeLength)),
        text: change.text, forceMoveMarkers: true,
      }))
      return { model, source, operations }
    })
    for (const { model, source, operations } of prepared) {
      modified.push({ model, source })
      model.pushStackElement()
      model.pushEditOperations(null, operations, () => null)
      model.pushStackElement()
    }
  } catch (error) {
    for (const { model, source } of modified.reverse()) {
      if (!model.isDisposed() && model.getValue() !== source) {
        // Recover the old text even if Monaco refused to finish its undo group.
        model.setValue(source)
      }
    }
    for (const model of created) if (!model.isDisposed()) model.dispose()
    throw error
  }
}
