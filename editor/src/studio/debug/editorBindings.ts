import type * as Monaco from 'monaco-editor'
import type { Debugger } from './useKagDebugger'
import type { SourcePoint } from './types'

type CodeEditor = Monaco.editor.IStandaloneCodeEditor
type Model = Monaco.editor.ITextModel
type Decoration = Monaco.editor.IModelDeltaDecoration

export function bindDebugEditor(editor: CodeEditor, monaco: typeof Monaco, sessionId: string,
  current: () => Debugger, registerHover = true) {
  const prefix = '/' + sessionId + '/'
  const stops = editor.createDecorationsCollection()
  const position = editor.createDecorationsCollection()
  let placed: SourcePoint[] = []
  let rendered: Model | null = null
  let disposed = false
  let timer = 0

  function pathOf(model: Model | null) {
    if (!model || model.isDisposed() || model.uri.scheme !== 'inmemory' || model.uri.authority !== 'caesura-studio' ||
        !model.uri.path.startsWith(prefix) || model.getLanguageId() !== 'kag') return
    return model.uri.path.slice(prefix.length)
  }

  function render() {
    if (disposed) return
    const light = editor.getDomNode?.()?.closest('.studio-app')?.getAttribute('data-appearance') === 'light'
    const debug = current()
    const model = editor.getModel()
    const path = pathOf(model)
    rendered = model
    placed = []
    if (!model || !path) {
      stops.clear()
      position.clear()
      return
    }
    placed = debug.settings.points.filter(p => p.path === path && p.line <= model.getLineCount())
    stops.set(placed.map((point): Decoration => {
      const title = point.message || [point.condition, point.hitCondition && '命中 ' + point.hitCondition, point.logMessage]
        .filter(Boolean).join(' · ') || '断点'
      const kind = !point.enabled ? 'off' : point.verified === false ? 'unbound' : point.logMessage ? 'log' :
        point.hitCondition || point.condition ? 'conditional' : 'plain'
      const column = Math.min(point.column, model.getLineMaxColumn(point.line))
      return { range: new monaco.Range(point.line, column, point.line, column),
        options: {
          glyphMarginClassName: 'kag-point kag-point-' + kind,
          glyphMarginHoverMessage: { value: title + (column === 1 ? '\n\nShift + 点击编辑断点' :
            '\n\n第 ' + column + ' 列 · 在该列按 Alt+Shift+F9 编辑') },
          beforeContentClassName: column > 1 ? 'kag-inline-point kag-inline-' + kind : undefined,
          stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
          overviewRuler: { color: point.enabled ? light ? '#c02b25' : '#ff8580' : '#85858b', position: monaco.editor.OverviewRulerLane.Left },
        } }
    }))
    const frame = debug.view.frames.find(item => item.id === debug.view.frameId)
    if (!frame?.line || frame.path !== path || frame.line > model.getLineCount()) return position.clear()
    const top = debug.view.frames[0] === frame
    position.set([{
      range: new monaco.Range(frame.line, 1, frame.line, 1),
      options: {
        isWholeLine: true,
        className: debug.view.reason === 'exception' && top ? 'kag-exception-line' : top ? 'kag-current-line' : 'kag-caller-line',
        linesDecorationsClassName: 'kag-current-arrow',
        overviewRuler: { color: light ? '#956000' : '#f5d15b', position: monaco.editor.OverviewRulerLane.Full },
      },
    }, ...(frame.column > 1 && frame.column <= model.getLineMaxColumn(frame.line) ? [{
      range: new monaco.Range(frame.line, frame.column, frame.line, frame.column),
      options: { beforeContentClassName: 'kag-command-cursor' },
    }] : [])])
  }

  const subscriptions = [
    editor.onDidChangeModel(() => { window.clearTimeout(timer); render() }),
    editor.onDidChangeModelContent(() => {
      // Let Monaco move the tracked anchors as the author inserts or removes lines.
      if (!placed.length || !rendered || editor.getModel() !== rendered || current().started) return
      const next = placed.map((point, index) => {
        const range = stops.getRange(index)
        return range ? { ...point, line: range.startLineNumber, column: point.column === 1 ? 1 : range.startColumn,
          verified: undefined, message: undefined } : point
      })
      if (next.some((p, i) => p.line !== placed[i].line || p.column !== placed[i].column)) {
        const path = placed[0].path
        placed = next
        current().setPoints(path, next)
      }
    }),
    editor.onMouseDown(event => {
      if (event.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || !event.target.position ||
          !event.event.leftButton) return
      const path = pathOf(editor.getModel())
      if (path) current().toggle(path, event.target.position.lineNumber, event.event.shiftKey)
    }),
    editor.onDidChangeCursorPosition(event => {
      window.clearTimeout(timer)
      const path = pathOf(editor.getModel())
      const debug = current()
      if (!path || !debug.started || event.source === 'api') return
      const runId = debug.runId
      timer = window.setTimeout(() => {
        if (disposed || !runId || current().runId !== runId) return
        void current().send({ command: 'select', path, line: event.position.lineNumber,
          column: event.position.column }).catch(() => {})
      }, 55)
    }),
  ]
  if (registerHover) subscriptions.push(monaco.languages.registerHoverProvider({ language: 'kag', scheme: 'inmemory' }, {
      async provideHover(model, at, token) {
        const debug = current()
        if (!pathOf(model) || debug.view.phase !== 'paused' || !debug.view.frameId) return
        const line = model.getLineContent(at.lineNumber)
        const word = [...line.matchAll(/\b(?:f|sf|tf|lf|mp)(?:\.[\p{L}_][\p{L}\p{N}_]*|\[\d+\])+/gu)]
          .find(match => match.index! <= at.column - 1 && match.index! + match[0].length >= at.column - 1)
        if (!word) return
        try {
          const { result } = await debug.evaluate(word[0])
          if (token.isCancellationRequested || !pathOf(model) || debug.view.frameId !== current().view.frameId ||
              debug.runId !== current().runId) return
          const column = word.index! + 1
          return { range: new monaco.Range(at.lineNumber, column, at.lineNumber, column + word[0].length),
            contents: [{ value: '    ' + word[0] + ' = ' + result.replaceAll('\n', '\n    '), isTrusted: false }] }
        } catch { return }
      },
    }))
  render()
  return { render, dispose() {
    disposed = true
    window.clearTimeout(timer)
    subscriptions.forEach(item => item.dispose())
  } }
}
