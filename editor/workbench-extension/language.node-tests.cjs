const assert = require('node:assert/strict')
const path = require('node:path')
const test = require('node:test')
const { registerLanguage } = require('./language.cjs')

// Only the editor API is substituted. Query the same packaged Lua runtime
// and index as the standalone authoring application.
if (process.env.CAESURA_TEST_ENGINE) test('the extension refuses incomplete macro renames but allows static targets', async t => {
  const prior = process.env.CAESURA_WORKBENCH_ENGINE_ROOT
  const context = { subscriptions: [] }
  t.after(() => {
    for (const registration of context.subscriptions) registration?.dispose?.()
    if (prior === undefined) delete process.env.CAESURA_WORKBENCH_ENGINE_ROOT
    else process.env.CAESURA_WORKBENCH_ENGINE_ROOT = prior
  })
  process.env.CAESURA_WORKBENCH_ENGINE_ROOT = path.resolve(process.env.CAESURA_TEST_ENGINE)
  const source = [
    '[macro gotoScene args="dest"]', '[jump target="%dest%"]', '[call target=*shared]',
    '[endmacro]', '[gotoScene dest="*ending"]', '*ending', '*shared', '[ch text="静态标签"]', '[end]',
  ]
  const folder = { uri: { fsPath: path.resolve('fixture'), toString: () => 'fixture' } }
  const document = {
    uri: { fsPath: path.join(folder.uri.fsPath, 'story.ks') }, version: 7,
    lineAt: ({ line }) => ({ text: source[line] }),
    getText: range => range ? source[range.start.line].slice(range.start.character, range.end.character) : source.join('\r\n'),
  }
  let rename, references, definition, symbols, completion, hover
  const noop = () => {}
  const vscode = {
    env: {},
    workspace: { isTrusted: true, textDocuments: [], getWorkspaceFolder: () => folder,
      onDidOpenTextDocument: noop, onDidChangeTextDocument: noop, onDidGrantWorkspaceTrust: noop,
      onDidChangeWorkspaceFolders: noop, onDidCloseTextDocument: noop },
    languages: { match: () => 1, createDiagnosticCollection: noop,
      registerCompletionItemProvider: (_, provider) => { completion = provider },
      registerHoverProvider: (_, provider) => { hover = provider },
      registerDocumentSymbolProvider: (_, provider) => { symbols = provider },
      registerDefinitionProvider: (_, provider) => { definition = provider },
      registerReferenceProvider: (_, provider) => { references = provider },
      registerRenameProvider: (_, provider) => { rename = provider } },
    Location: class { constructor(uri, range) { Object.assign(this, { uri, range }) } },
    CompletionItem: class { constructor(label, kind) { Object.assign(this, { label, kind }) } },
    CompletionItemKind: { Function: 1, Field: 2 },
    Hover: class { constructor(contents, range) { Object.assign(this, { contents, range }) } },
    DocumentSymbol: class { constructor(name) { this.name = name } },
    SymbolKind: { Function: 11 },
    Range: class {
      constructor(line, character, endLine, endCharacter) {
        this.start = { line, character }
        this.end = { line: endLine, character: endCharacter }
      }
      contains(p) { return p.line === this.start.line && p.character >= this.start.character && p.character <= this.end.character }
    },
    WorkspaceEdit: class {
      edits = []
      replace(uri, range, text) { this.edits.push([uri, range.start.line, text]) }
    },
  }
  registerLanguage(vscode, context)
  const token = { onCancellationRequested: noop, isCancellationRequested: false }
  const target = { line: 5, character: 2 }
  const shared = { line: 6, character: 2 }
  const commands = await completion.provideCompletionItems(document, { line: 2, character: 3 }, token)
  assert.equal(commands.find(item => item.label === 'call').range.start.character, 1)
  const fields = await completion.provideCompletionItems(document, { line: 7, character: 4 }, token)
  assert.equal(fields.find(item => item.label === 'text').insertText, 'text=')
  const hint = await hover.provideHover(document, { line: 7, character: 6 }, token)
  assert.equal(hint.contents[0], '[ch]')
  assert.equal(document.getText(hint.range), 'text')
  assert.deepEqual((await symbols.provideDocumentSymbols(document)).map(item => item.name), ['*ending', '*shared'])
  assert.equal((await definition.provideDefinition(document, target, token)).range.start.line, target.line)
  const uses = await references.provideReferences(document, shared, { includeDeclaration: false }, token)
  assert.deepEqual(uses.map(item => item.range.start.line), [2])
  assert.equal((await definition.provideDefinition(document, uses[0].range.start, token)).range.start.line, shared.line)
  await assert.rejects(rename.prepareRename(document, target, token), /宏/)
  await assert.rejects(rename.provideRenameEdits(document, target, 'finale', token), /宏/)
  assert.equal((await rename.prepareRename(document, shared, token)).start.line, shared.line)
  await assert.rejects(rename.provideRenameEdits(document, shared, 'ending', token), /同名/)
  await assert.rejects(rename.provideRenameEdits(document, shared, 'bad-name', token), /场景名/)
  const edit = await rename.provideRenameEdits(document, shared, 'music', token)
  assert.deepEqual(edit.edits, [[document.uri, 2, 'music'], [document.uri, 6, 'music']])
  assert.equal(await rename.provideRenameEdits(document, shared, 'music', { ...token, isCancellationRequested: true }), undefined)
  const late = rename.provideRenameEdits(document, shared, 'music', token)
  document.version++
  assert.equal(await late, undefined)
  vscode.workspace.isTrusted = false
  assert.deepEqual(await symbols.provideDocumentSymbols(document), [])
  assert.equal(await definition.provideDefinition(document, shared, token), undefined)
  await assert.rejects(rename.prepareRename(document, shared, token), /唯一定义/)
})
