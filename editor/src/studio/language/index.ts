import { isKagFile } from '../../lib/kagFiles'
import type * as Monaco from 'monaco-editor'
import type { Semantics } from '../../../professional/semantic-index.mjs'
import { request, type StudioDiagnostic, type StudioResult } from '../bridge'

type Model = Monaco.editor.ITextModel
type Token = Monaco.CancellationToken
type Location = {
  kind: 'definition' | 'reference' | 'file'
  renameBlocked?: boolean
  name: string
  line: number
  column: number
  endColumn: number
}
type Span = { startColumn: number; endColumn: number }
type Item = { label: string; kind: number; detail?: string; insertText?: string }

export type LanguageInput = { path: string; text: string } & (
  | { method: 'completion' | 'index' | 'diagnostics' | 'semantics' }
  | { method: 'hover'; column: number }
)
export type LanguageResult =
  | { method: 'semantics'; data: Semantics }
  | ({ method: 'completion'; items: Item[] } & Span)
  | { method: 'hover'; hover?: { title: string; text: string } & Span }
  | { method: 'index'; locations: Location[] }
  | { method: 'diagnostics'; issues: StudioDiagnostic[] }

interface LanguageBridge {
  languageQuery?(sessionId: string, input: LanguageInput): Promise<StudioResult<LanguageResult>>
}

function inLocation(item: Location, position: Monaco.IPosition) {
  // The leading star selects a label too, but renaming replaces only the name.
  const start = item.column - (item.kind === 'file' ? 0 : 1)
  return position.lineNumber === item.line && position.column >= start && position.column <= item.endColumn
}

const noLabel = '请选择当前剧本中唯一定义的静态场景标签。'
const macroTarget = '宏参数可能跳转到此标签。请同时检查并手动修改标签和宏调用。'

/** Install providers for this Studio session's in-memory buffers only. */
export function registerStudioLanguage(
  monaco: typeof Monaco, sessionId: string, bridge: LanguageBridge,
  onIssues?: (issues: StudioDiagnostic[]) => void,
  navigate?: (path: string, line: number, column: number) => void,
  documents?: () => readonly string[],
  allowLocalRename?: (path:string,line:number,column:number) => boolean,
): Monaco.IDisposable {
  const invoke = bridge.languageQuery
  if (!invoke) return { dispose() {} }
  const prefix = '/' + sessionId + '/'
  const owner = 'studio-kag-' + sessionId
  const selector = { language: 'kag', scheme: 'inmemory' }
  const { editor, languages } = monaco
  const listeners = new Map<Model, Monaco.IDisposable>()
  const timers = new Map<Model, ReturnType<typeof setTimeout>>()
  const issues = new Map<Model, StudioDiagnostic[]>()
  const indexes = new WeakMap<Model, { version: number; pending: Promise<Location[]> }>()
  let disposed = false

  function localPath(uri: Monaco.Uri) {
    if (uri.scheme !== 'inmemory' || uri.authority !== 'caesura-studio' || !uri.path.startsWith(prefix) ||
        uri.query || uri.fragment) return
    const path = uri.path.slice(prefix.length)
    if (!isKagFile(path) || path.split('/').some(part => !part || part === '.' || part === '..' ||
      /[\\:\u0000-\u001f]/.test(part))) return
    return path
  }

  function pathOf(model: Model) {
    if (disposed || model.isDisposed() || model.getLanguageId() !== 'kag') return
    const path = localPath(model.uri)
    if (path && (!documents || documents().includes(path))) return path
  }

  function valid(model: Model, version: number, token?: Token) {
    return !token?.isCancellationRequested && pathOf(model) && model.getVersionId() === version
  }

  function range(item: Location) {
    return new monaco.Range(item.line, item.column, item.line, item.endColumn)
  }

  function index(model: Model): Promise<Location[]> {
    const path = pathOf(model)
    if (!path) return Promise.resolve([])
    const version = model.getVersionId()
    const cached = indexes.get(model)
    if (cached?.version === version) return cached.pending
    const pending = request(() => invoke!(sessionId, { method: 'index', path, text: model.getValue() })).then(reply => {
      if (!valid(model, version)) return []
      if (reply.ok && reply.value.method === 'index') return reply.value.locations
      if (indexes.get(model)?.version === version) indexes.delete(model)
      return []
    })
    indexes.set(model, { version, pending })
    return pending
  }

  async function lookup(model: Model, position: Monaco.IPosition, token: Token) {
    if (token.isCancellationRequested) return
    const version = model.getVersionId()
    const all = await index(model)
    if (!valid(model, version, token)) return
    const subject = all.find(item => inLocation(item, position))
    if (!subject) return
    const matches = all.filter(item => item.name === subject.name)
    const definitions = matches.filter(item => item.kind === 'definition')
    return { all, matches, subject, definition: definitions.length === 1 ? definitions[0] : undefined }
  }

  function clear(model: Model) {
    clearTimeout(timers.get(model))
    timers.delete(model)
    indexes.delete(model)
    if (issues.delete(model)) {
      if (!model.isDisposed()) editor.setModelMarkers(model, owner, [])
      if (!disposed) onIssues?.([...issues.values()].flat())
    }
  }

  function schedule(model: Model) {
    clear(model)
    const path = pathOf(model)
    if (!path) return
    const version = model.getVersionId()
    timers.set(model, setTimeout(async () => {
      timers.delete(model)
      const result = await request(() => invoke!(sessionId, { method: 'diagnostics', path, text: model.getValue() }))
      if (!valid(model, version) || !listeners.has(model)) return
      if (!result.ok && result.error.code === 'LANGUAGE_CANCELLED') return
      const items: StudioDiagnostic[] = result.ok
        ? result.value.method === 'diagnostics' ? result.value.issues : []
        : [{ path, line: 1, column: 1, code: result.error.code, severity: 'warning', message: result.error.message }]
      if (!items.length) return
      issues.set(model, items)
      editor.setModelMarkers(model, owner, items.map(issue => ({
        source: 'Caesura KAG', code: issue.code, message: issue.message,
        severity: issue.severity === 'error' ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning,
        startLineNumber: issue.line ?? 1, startColumn: issue.column ?? 1,
        endLineNumber: issue.endLine ?? issue.line ?? 1, endColumn: issue.endColumn ?? (issue.column ?? 1) + 1,
      })))
      onIssues?.([...issues.values()].flat())
    }, 320))
  }

  function detach(model: Model) {
    listeners.get(model)?.dispose()
    listeners.delete(model)
    clear(model)
  }

  function attach(model: Model) {
    if (!pathOf(model) || listeners.has(model)) return
    listeners.set(model, model.onDidChangeContent(() => schedule(model)))
    schedule(model)
  }

  const subscriptions = [
    languages.registerCompletionItemProvider(selector, {
      triggerCharacters: ['[', ' '],
      async provideCompletionItems(model, position, _context, token) {
        const path = pathOf(model)
        if (!path || token.isCancellationRequested) return
        const version = model.getVersionId()
        const text = model.getLineContent(position.lineNumber).slice(0, position.column - 1)
        if (!text.includes('[')) return
        const reply = await request(() => invoke(sessionId, { method: 'completion', path, text }))
        if (!valid(model, version, token) || !reply.ok || reply.value.method !== 'completion') return
        const { items, startColumn, endColumn } = reply.value
        const replace = new monaco.Range(position.lineNumber, startColumn, position.lineNumber, endColumn)
        return { suggestions: items.map(item => ({
          label: item.label, detail: item.detail, insertText: item.insertText ?? item.label, range: replace,
          kind: item.kind === 5 ? languages.CompletionItemKind.Field : languages.CompletionItemKind.Function,
        })) }
      },
    }),
    languages.registerHoverProvider(selector, {
      async provideHover(model, position, token) {
        const path = pathOf(model)
        if (!path || token.isCancellationRequested) return
        const version = model.getVersionId()
        const text = model.getLineContent(position.lineNumber)
        if (!text.includes('[')) return
        const reply = await request(() => invoke(sessionId, { method: 'hover', path, text, column: position.column }))
        if (!valid(model, version, token) || !reply.ok || reply.value.method !== 'hover') return
        const hover = reply.value.hover
        if (hover) return {
          range: new monaco.Range(position.lineNumber, hover.startColumn, position.lineNumber, hover.endColumn),
          contents: [{ value: '**' + hover.title + '**' }, { value: hover.text.replace(/\n/g, '  \n') }],
        }
      },
    }),
    languages.registerDocumentSymbolProvider(selector, {
      async provideDocumentSymbols(model, token) {
        if (token.isCancellationRequested) return []
        const version = model.getVersionId()
        const entries = await index(model)
        if (!valid(model, version, token)) return []
        return entries.filter(item => item.kind === 'definition').map(item => ({
          name: '*' + item.name, detail: '', kind: languages.SymbolKind.Function, tags: [],
          range: range(item), selectionRange: range(item),
        }))
      },
    }),
    languages.registerDefinitionProvider(selector, {
      async provideDefinition(model, position, token) {
        const entry = await lookup(model, position, token)
        if (entry?.definition) return { uri: model.uri, range: range(entry.definition) }
        if (entry?.subject.kind !== 'file' || !navigate) return
        const path = 'assets/script/' + entry.subject.name
        if (!documents?.().includes(path)) return
        const uri = model.uri.with({ path: prefix + path })
        if (localPath(uri) === path) return { uri, range: new monaco.Range(1, 1, 1, 1) }
      },
    }),
    editor.registerEditorOpener({
      openCodeEditor(source, resource, selection) {
        const model = source.getModel()
        const path = localPath(resource)
        if (!model || !pathOf(model) || !path || path === pathOf(model) || !navigate || !documents?.().includes(path)) return false
        const line = selection && ('startLineNumber' in selection ? selection.startLineNumber : selection.lineNumber)
        const column = selection && ('startColumn' in selection ? selection.startColumn : selection.column)
        navigate(path, line ?? 1, column ?? 1)
        return true
      },
    }),
    languages.registerReferenceProvider(selector, {
      async provideReferences(model, position, context, token) {
        const entry = await lookup(model, position, token)
        return (entry?.matches ?? []).filter(item => context.includeDeclaration || item.kind !== 'definition')
          .map(item => ({ uri: model.uri, range: range(item) }))
      },
    }),
    languages.registerRenameProvider(selector, {
      async resolveRenameLocation(model, position, token) {
        const entry = await lookup(model, position, token)
        if (entry?.definition && !entry.definition.renameBlocked) return { range: range(entry.subject), text: entry.subject.name }
        return { range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column),
          text: '', rejectReason: entry?.definition?.renameBlocked ? macroTarget : noLabel }
      },
      async provideRenameEdits(model, position, replacement, token) {
        const version = model.getVersionId()
        const path = pathOf(model)
        if (path && allowLocalRename && !allowLocalRename(path,position.lineNumber,position.column)) {
          return { edits:[],rejectReason:'请在工程导航中选择标签，预览所有章节的引用后再改名。' }
        }
        const name = replacement.replace(/^\*/, '')
        if (!/^[A-Za-z_]\w*$/.test(name)) return { edits: [], rejectReason: '场景名需以字母或下划线开头，只能包含字母、数字和下划线。' }
        const entry = await lookup(model, position, token)
        if (!entry?.definition) return { edits: [], rejectReason: noLabel }
        if (entry.definition.renameBlocked) return { edits: [], rejectReason: macroTarget }
        if (entry.subject.name !== name && entry.all.some(item => item.kind === 'definition' && item.name === name)) {
          return { edits: [], rejectReason: '剧本中已有同名场景。' }
        }
        if (!valid(model, version, token) || entry.matches.some(item => model.getValueInRange(range(item)) !== item.name)) {
          return { edits: [], rejectReason: '剧本已更新，请重新选择标签。' }
        }
        return { edits: entry.matches.map(item => ({
          resource: model.uri, versionId: version, textEdit: { range: range(item), text: name },
        })) }
      },
    }),
    editor.onDidCreateModel(attach),
    editor.onDidChangeModelLanguage(({ model }) => { detach(model); attach(model) }),
    editor.onWillDisposeModel(detach),
  ]
  editor.getModels().forEach(attach)
  return {
    dispose() {
      disposed = true
      subscriptions.forEach(subscription => subscription.dispose())
      for (const model of listeners.keys()) detach(model)
      onIssues?.([])
    },
  }
}
