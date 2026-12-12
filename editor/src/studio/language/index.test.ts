import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Monaco from 'monaco-editor'
import type { StudioDiagnostic, StudioResult } from '../bridge'
import { applySourceChanges, displaySource } from '../sourceText'
import { registerStudioLanguage, type LanguageInput, type LanguageResult } from './index'

const position = (lineNumber: number, column: number) => ({ lineNumber, column }) as Monaco.Position
const token = { isCancellationRequested: false } as Monaco.CancellationToken
const ok = (value: LanguageResult): StudioResult<LanguageResult> => ({ ok: true, value })
const sample = '*start\n[ch text="🎬"] [jump target=*start]\n*end\n[call storage="章 2.ks"]'
const columns = sample.split('\n')[1].lastIndexOf('start') + 1
const rows: Extract<LanguageResult, { method: 'index' }> = {
  method: 'index',
  locations: [
    { kind: 'definition', name: 'start', line: 1, column: 2, endColumn: 7 },
    { kind: 'reference', name: 'start', line: 2, column: columns, endColumn: columns + 5 },
    { kind: 'definition', name: 'end', line: 3, column: 2, endColumn: 5 },
    { kind: 'file', name: '章 2.ks', line: 4, column: 16, endColumn: 22 },
  ],
}

class Range {
  constructor(public startLineNumber: number, public startColumn: number,
    public endLineNumber: number, public endColumn: number) {}
}
function model(filename: string, session = 'project') {
  let source = sample, version = 1
  const listeners = new Set<() => void>()
  const uri = { scheme: 'inmemory', authority: 'caesura-studio', path: '/' + session + '/' + filename,
    with(fields: object) { return { ...this, ...fields } } }
  const buffer = {
    uri, getVersionId: () => version, getLanguageId: () => 'kag', isDisposed: () => false,
    getLineCount: () => source.split('\n').length,
    getLineContent: (line: number) => source.split('\n')[line - 1],
    getValue: () => source,
    getValueInRange: (range: Range) => source.split('\n')[range.startLineNumber - 1].slice(range.startColumn - 1, range.endColumn - 1),
    onDidChangeContent: (fn: () => void) => {
      listeners.add(fn)
      return { dispose: () => listeners.delete(fn) }
    },
  }
  return { value: buffer as unknown as Monaco.editor.ITextModel,
    write: (text: string) => { source = text; version++; listeners.forEach(fn => fn()) } }
}

function studio() {
  const doc = model('章节/开场.ks'), other = model('other.ks'), stale = model('章节/开场.ks', 'another')
  const bridge = { languageQuery: vi.fn(async (_id: string, query: LanguageInput): Promise<StudioResult<LanguageResult>> => {
    if (query.method === 'index') return ok(rows)
    if (query.method === 'completion') return ok({ method: 'completion', startColumn: 2, endColumn: 4,
      items: [{ kind: 3, label: 'ch', insertText: 'ch ', detail: '台词' }] })
    if (query.method === 'hover') return ok({ method: 'hover',
      hover: { title: '[ch]', text: 'contract', startColumn: 2, endColumn: 4 } })
    return ok({ method: 'diagnostics', issues: query.text.includes('bad') ? [{ path: query.path,
      code: 'KAG', severity: 'error', line: 1, column: 3, endLine: 1, endColumn: 6, message: 'invalid' }] : [] })
  }) }
  const providers = {} as {
    completion: Monaco.languages.CompletionItemProvider
    hover: Monaco.languages.HoverProvider
    definition: Monaco.languages.DefinitionProvider
    symbol: Monaco.languages.DocumentSymbolProvider
    references: Monaco.languages.ReferenceProvider
    rename: Monaco.languages.RenameProvider
    opener: Monaco.editor.ICodeEditorOpener
    created: (doc: Monaco.editor.ITextModel) => void
    disposed: (doc: Monaco.editor.ITextModel) => void
  }
  const disposable = { dispose: vi.fn() }
  const record = (key: string) => (...args: unknown[]) => {
    Object.assign(providers, { [key]: args.at(-1) })
    return disposable
  }
  const markers = vi.fn()
  const api = { Range, MarkerSeverity: { Error: 8, Warning: 4 },
    editor: {
      getModels: () => [doc.value, stale.value], onDidCreateModel: record('created'),
      onWillDisposeModel: record('disposed'), onDidChangeModelLanguage: record('language'),
      registerEditorOpener: record('opener'), setModelMarkers: markers,
    },
    languages: {
      CompletionItemKind: { Function: 1, Field: 3 }, SymbolKind: { Function: 11 },
      registerCompletionItemProvider: record('completion'), registerHoverProvider: record('hover'),
      registerDefinitionProvider: record('definition'), registerReferenceProvider: record('references'),
      registerRenameProvider: record('rename'), registerDocumentSymbolProvider: record('symbol'),
    } } as unknown as typeof Monaco
  const reports: StudioDiagnostic[][] = []
  const navigate = vi.fn()
  const paths = ['章节/开场.ks', 'other.ks', 'assets/script/章 2.ks']
  const registration = registerStudioLanguage(api, 'project', bridge, issues => reports.push(issues), navigate, () => paths)
  return { doc, stale, other, bridge, markers, reports, providers, registration, navigate, paths }
}

describe('Studio KAG language providers', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('completes and hovers on unsaved text, ignoring other sessions and cancelled requests', async () => {
    const { doc, stale, bridge, providers, registration } = studio()
    const complete = (model: Monaco.editor.ITextModel, cancellation = token) =>
      providers.completion.provideCompletionItems(model, position(1, 4), {} as Monaco.languages.CompletionContext, cancellation)
    await complete(stale.value)
    await complete(doc.value, { isCancellationRequested: true } as Monaco.CancellationToken)
    expect(bridge.languageQuery).not.toHaveBeenCalled()
    doc.write('[ch text="未保存"]')
    expect((await complete(doc.value))?.suggestions[0]).toMatchObject({ label: 'ch', insertText: 'ch ',
      range: new Range(1, 2, 1, 4) })
    expect(bridge.languageQuery).toHaveBeenCalledWith('project', { path: '章节/开场.ks', method: 'completion', text: '[ch' })
    const hover = await providers.hover.provideHover(doc.value, position(1, 2), token)
    expect(hover?.range).toEqual(new Range(1, 2, 1, 4))
    expect(hover?.contents.some(item => item.value.includes('contract'))).toBe(true)
    registration.dispose()
  })

  it('indexes the exact model once and renames matching static occurrences with the current version', async () => {
    const { doc, providers, bridge, registration } = studio()
    const p = position(2, columns - 1)
    const symbols = await providers.symbol.provideDocumentSymbols(doc.value, token)
    expect(symbols?.map(item => item.name)).toEqual(['*start', '*end'])
    expect(await providers.definition.provideDefinition(doc.value, p, token)).toMatchObject({ range: new Range(1, 2, 1, 7) })
    const refs = await providers.references.provideReferences(doc.value, p, { includeDeclaration: false }, token)
    expect(refs?.map(item => item.range)).toEqual([new Range(2, columns, 2, columns + 5)])
    const rename = (name: string) => providers.rename.provideRenameEdits(doc.value, p, name, token)
    expect((await providers.rename.resolveRenameLocation!(doc.value, p, token))?.text).toBe('start')
    const changes = await rename('*arrival')
    expect(changes?.edits).toEqual([1, 2].map((line, i) => ({
      resource: doc.value.uri, versionId: 1,
      textEdit: { range: new Range(line, i ? columns : 2, line, (i ? columns : 2) + 5), text: 'arrival' },
    })))
    for (const name of ['end', '../outside', '9chapter']) expect((await rename(name))?.rejectReason).toBeTruthy()
    expect(bridge.languageQuery).toHaveBeenCalledTimes(1)
    doc.write('*wrong\n' + sample.split('\n').slice(1).join('\n'))
    expect((await rename('newLabel'))?.rejectReason).toBeTruthy()
    registration.dispose()
  })

  it('opens only live, indexed chapter targets and never treats file names as local labels', async () => {
    const { doc, providers, paths, navigate, registration } = studio()
    const p = position(4, 18)
    const definition = () => providers.definition.provideDefinition(doc.value, p, token)
    const location = await definition() as Monaco.languages.Location
    expect(location.uri.path).toBe('/project/assets/script/章 2.ks')
    const source = { getModel: () => doc.value } as Monaco.editor.ICodeEditor
    const open = () => providers.opener.openCodeEditor(source, location.uri)
    expect(await open()).toBe(true)
    expect(navigate).toHaveBeenCalledWith('assets/script/章 2.ks', 1, 1)
    expect((await providers.rename.provideRenameEdits(doc.value, p, 'dest', token))?.rejectReason).toBeTruthy()
    paths.pop()
    expect(await definition()).toBeFalsy()
    expect(await open()).toBe(false)
    registration.dispose()
  })

  it('keeps original mixed line endings and the BOM through one undoable rename in the correct model', async () => {
    const { providers, doc, other, stale, registration } = studio()
    providers.created(other.value)
    const raw = '\uFEFF' + sample.replace('\n', '\r\n').replace('[jump target=*start]\n', '[jump target=*start]\r')
    const old = displaySource(raw)
    doc.write(old)
    const p = position(2, columns)
    const change = await providers.rename.provideRenameEdits(doc.value, p, 'harbor', token)
    const edits = change?.edits as Monaco.languages.IWorkspaceTextEdit[]
    const changes = edits.map(edit => {
      expect(edit.resource).toBe(doc.value.uri)
      expect(edit.versionId).toBe(doc.value.getVersionId())
      const { range, text } = edit.textEdit
      const previous = old.split('\n').slice(0, range.startLineNumber - 1).join('\n')
      return { rangeOffset: (previous ? previous.length + 1 : 0) + range.startColumn - 1,
        rangeLength: range.endColumn - range.startColumn, text }
    })
    expect(applySourceChanges(raw, old.replaceAll('*start', '*harbor'), changes))
      .toBe(raw.replaceAll('*start', '*harbor'))
    expect(other.value.getValue()).toBe(sample)
    expect((await providers.rename.provideRenameEdits(stale.value, p, 'copy', token))?.rejectReason).toBeTruthy()
    registration.dispose()
  })

  it('rejects ambiguous scene names and a version change during rename without producing partial edits', async () => {
    const { providers, bridge, doc, registration } = studio()
    const rename = () => providers.rename.provideRenameEdits(doc.value, position(1, 2), 'renamed', token)
    bridge.languageQuery.mockResolvedValueOnce(ok({ method: 'index', locations: [...rows.locations, rows.locations[0]] }))
    expect(await rename()).toMatchObject({ edits: [], rejectReason: expect.any(String) })
    doc.write(sample)
    let finish!: (value: StudioResult<LanguageResult>) => void
    bridge.languageQuery.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const pending = rename()
    doc.write(sample.replaceAll('*start', '*new'))
    finish(ok(rows))
    expect(await pending).toMatchObject({ edits: [], rejectReason: expect.any(String) })
    registration.dispose()
  })

  it('can still navigate to a macro target but cannot rename just its static occurrences', async () => {
    const { providers, bridge, doc, registration } = studio()
    const locations = rows.locations.map((item, i) => i === 0 ? { ...item, renameBlocked: true } : item)
    bridge.languageQuery.mockResolvedValueOnce(ok({ method: 'index', locations }))
    const p = position(2, columns)
    expect(await providers.definition.provideDefinition(doc.value, p, token)).toMatchObject({ range: new Range(1, 2, 1, 7) })
    expect((await providers.rename.resolveRenameLocation!(doc.value, p, token))?.rejectReason).toContain('宏')
    expect(await providers.rename.provideRenameEdits(doc.value, p, 'arrival', token))
      .toMatchObject({ edits: [], rejectReason: expect.stringContaining('宏') })
    expect((await providers.rename.provideRenameEdits(doc.value, position(3, 2), 'finale', token))?.edits).toHaveLength(1)
    registration.dispose()
  })

  it('preserves the newest marker after a slower diagnostic for the previous text arrives', async () => {
    const { bridge, doc, reports, markers, registration } = studio()
    let finish!: (value: StudioResult<LanguageResult>) => void
    bridge.languageQuery.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await vi.runAllTimersAsync()
    doc.write('🌙bad')
    await vi.runAllTimersAsync()
    const currentMarkers = markers.mock.calls.length
    finish(ok({ method: 'diagnostics', issues: [] }))
    await vi.runAllTimersAsync()
    expect(reports.at(-1)?.[0].message).toBe('invalid')
    expect(markers).toHaveBeenCalledTimes(currentMarkers)
    registration.dispose()
  })

  it('only reports diagnostics for live files when the document list changes', async () => {
    const { doc, providers, paths, registration, reports } = studio()
    paths.shift()
    doc.write('🌙bad')
    await vi.runAllTimersAsync()
    expect(reports.flat()).toEqual([])
    expect(await providers.symbol.provideDocumentSymbols(doc.value, token)).toEqual([])
    registration.dispose()
  })

  it('debounces per model, clears repaired diagnostics and disposes stale listeners and timers', async () => {
    const { doc, other, providers, bridge, reports, markers, registration } = studio()
    providers.created(other.value)
    doc.write('🌙bad')
    other.write('🌙bad')
    await vi.runAllTimersAsync()
    expect(reports.at(-1)?.map(issue => issue.path).sort()).toEqual(['other.ks', '章节/开场.ks'])
    expect(markers).toHaveBeenCalledWith(doc.value, expect.any(String),
      [expect.objectContaining({ startColumn: 3, endColumn: 6, severity: 8 })])
    doc.write('ok')
    await vi.runAllTimersAsync()
    expect(reports.at(-1)?.map(issue => issue.path)).toEqual(['other.ks'])
    providers.disposed(other.value)
    expect(reports.at(-1)).toEqual([])
    registration.dispose()
    const count = bridge.languageQuery.mock.calls.length
    doc.write('🌙bad')
    await vi.runAllTimersAsync()
    expect(bridge.languageQuery).toHaveBeenCalledTimes(count)
  })

  it('drops asynchronous replies for superseded text and released sessions', async () => {
    const { doc, bridge, providers, registration, reports } = studio()
    let finish!: (value: StudioResult<LanguageResult>) => void
    bridge.languageQuery.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const pending = providers.symbol.provideDocumentSymbols(doc.value, token)
    doc.write('updated')
    finish(ok(rows))
    expect(await pending).toEqual([])
    bridge.languageQuery.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await vi.runAllTimersAsync()
    registration.dispose()
    finish(ok({ method: 'diagnostics', issues: [{ message: 'obsolete', severity: 'error', code: 'KAG' }] }))
    await Promise.resolve()
    expect(reports.flat().some(issue => issue.message === 'obsolete')).toBe(false)
  })
})
