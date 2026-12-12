const { existsSync } = require('node:fs')
const fs = require('node:fs/promises')
const path = require('node:path')
const { StudioLanguage } = require(existsSync(path.join(__dirname, 'professional'))
  ? './professional/language.cjs' : '../professional/language.cjs')

function contains(entry, position) {
  return entry.range.contains(position) || (entry.kind !== 'file' &&
    entry.range.start.line === position.line && entry.range.start.character === position.character + 1)
}

function checkRename(entries) {
  const definitions = entries.filter(item => item.kind === 'definition')
  if (definitions.length !== 1) throw new Error('请选择当前剧本中唯一定义的静态场景标签。')
  if (definitions[0].renameBlocked) throw new Error('宏参数可能跳转到此标签。请同时检查并手动修改标签和宏调用。')
}

function registerLanguage(vscode, context) {
  const root = process.env.CAESURA_WORKBENCH_ENGINE_ROOT
  if (!root || !path.isAbsolute(root)) return
  const selector = { language: 'caesura-kag', scheme: 'file' }
  const services = new Map()
  const indexes = new WeakMap()
  const timers = new Map()
  const diagnostics = vscode.languages.createDiagnosticCollection('caesura-kag')
  let disposed = false

  function available(document) {
    if (disposed || document.isClosed || !vscode.workspace.isTrusted || vscode.env.remoteName ||
        document.uri.authority || !vscode.languages.match(selector, document)) return
    return vscode.workspace.getWorkspaceFolder(document.uri)
  }

  async function query(document, method, text, token, column) {
    const folder = available(document)
    if (!folder || token?.isCancellationRequested) return
    const key = folder.uri.toString()
    if (!services.has(key)) services.set(key, new StudioLanguage(root))
    const file = path.relative(folder.uri.fsPath, document.uri.fsPath).split(path.sep).join('/')
    const version = document.version
    const abort = new AbortController()
    const cancel = token?.onCancellationRequested(() => abort.abort())
    try {
      const result = await services.get(key).query({ documents: [file] }, { method, path: file, text, column }, abort.signal)
      if (!abort.signal.aborted && document.version === version && available(document)?.uri.toString() === key) return result
    } catch { /* An obsolete editor request is discarded. */ }
    finally { cancel?.dispose() }
  }

  function index(document) {
    if (!available(document)) return Promise.resolve([])
    const current = indexes.get(document)
    if (current?.version === document.version) return current.pending
    const pending = query(document, 'index', document.getText()).then(report => {
      if (!report && indexes.get(document)?.pending === pending) indexes.delete(document)
      return (report?.locations ?? []).map(({ kind, name, line, column, endColumn, renameBlocked }) => ({
        kind, name, renameBlocked, range: new vscode.Range(line - 1, column - 1, line - 1, endColumn - 1),
      }))
    })
    indexes.set(document, { version: document.version, pending })
    return pending
  }

  async function matches(document, position, token) {
    const entries = await index(document)
    if (token.isCancellationRequested) return []
    const subject = entries.find(entry => contains(entry, position))
    return subject ? entries.filter(entry => entry.name === subject.name) : []
  }

  function schedule(document) {
    if (!available(document)) return
    clearTimeout(timers.get(document))
    timers.set(document, setTimeout(async () => {
      timers.delete(document)
      const issues = (await query(document, 'diagnostics', document.getText()))?.issues
      if (!issues) return
      const items = issues.filter(issue => issue.line > 0 && issue.line <= document.lineCount).map(issue => {
        const range = new vscode.Range(issue.line - 1, issue.column - 1, issue.line - 1, issue.endColumn - 1)
        const severity = issue.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning
        const diagnostic = new vscode.Diagnostic(range, issue.message, severity)
        diagnostic.source = 'Caesura KAG'
        return diagnostic
      })
      diagnostics.set(document.uri, items)
    }, 350))
  }

  const { languages, workspace } = vscode
  context.subscriptions.push(
    diagnostics,
    languages.registerCompletionItemProvider(selector, {
      async provideCompletionItems(document, position, token) {
        const before = document.lineAt(position).text.slice(0, position.character)
        const result = await query(document, 'completion', before, token)
        return result?.items.map(item => {
          const entry = new vscode.CompletionItem(item.label,
            item.kind === 5 ? vscode.CompletionItemKind.Field : vscode.CompletionItemKind.Function)
          entry.detail = item.detail
          entry.insertText = item.insertText || item.label
          entry.range = new vscode.Range(position.line, result.startColumn - 1, position.line, result.endColumn - 1)
          return entry
        })
      },
    }, '[', ' '),
    languages.registerHoverProvider(selector, {
      async provideHover(document, position, token) {
        const line = document.lineAt(position).text
        const item = (await query(document, 'hover', line, token, position.character + 1))?.hover
        if (item) return new vscode.Hover([item.title, item.text],
          new vscode.Range(position.line, item.startColumn - 1, position.line, item.endColumn - 1))
      },
    }),
    languages.registerDocumentSymbolProvider(selector, {
      async provideDocumentSymbols(document) {
        const entries = await index(document)
        return entries.filter(entry => entry.kind === 'definition').map(({ name, range }) =>
          new vscode.DocumentSymbol('*' + name, '', vscode.SymbolKind.Function, range, range))
      },
    }),
    languages.registerDefinitionProvider(selector, {
      async provideDefinition(document, position, token) {
        const version = document.version
        const targets = await matches(document, position, token)
        const definitions = targets.filter(entry => entry.kind === 'definition')
        if (definitions.length === 1) return new vscode.Location(document.uri, definitions[0].range)
        const folder = available(document)
        if (targets[0]?.kind !== 'file' || !folder) return
        try {
          const base = await fs.realpath(folder.uri.fsPath)
          const target = path.join(base, 'assets/script', targets[0].name)
          if (path.relative(target, await fs.realpath(target)) || !(await fs.stat(target)).isFile()) return
          if (token.isCancellationRequested || version !== document.version || !available(document)) return
          return new vscode.Location(vscode.Uri.file(target), new vscode.Position(0, 0))
        } catch { return }
      },
    }),
    languages.registerReferenceProvider(selector, {
      async provideReferences(document, position, options, token) {
        const entries = await matches(document, position, token)
        return entries.filter(item => options.includeDeclaration || item.kind !== 'definition')
          .map(item => new vscode.Location(document.uri, item.range))
      },
    }),
    languages.registerRenameProvider(selector, {
      async prepareRename(document, position, token) {
        const entries = await matches(document, position, token)
        checkRename(entries)
        return entries.find(item => contains(item, position)).range
      },
      async provideRenameEdits(document, position, replacement, token) {
        const version = document.version
        const name = replacement.replace(/^\*/, '')
        if (!/^[A-Za-z_]\w*$/.test(name)) throw new Error('场景名需以字母或下划线开头，只能包含字母、数字和下划线。')
        const entries = await matches(document, position, token)
        if (token.isCancellationRequested || version !== document.version) return
        checkRename(entries)
        const all = await index(document)
        if (version !== document.version || token.isCancellationRequested) return
        if (entries[0].name !== name && all.some(item => item.kind === 'definition' && item.name === name)) {
          throw new Error('剧本中已有同名场景。')
        }
        const edit = new vscode.WorkspaceEdit()
        for (const entry of entries) {
          if (document.getText(entry.range) !== entry.name) throw new Error('剧本已更新，请重新选择标签。')
          edit.replace(document.uri, entry.range, name)
        }
        return edit
      },
    }),
    workspace.onDidOpenTextDocument(schedule),
    workspace.onDidChangeTextDocument(({ document }) => schedule(document)),
    workspace.onDidGrantWorkspaceTrust(() => workspace.textDocuments.forEach(schedule)),
    workspace.onDidChangeWorkspaceFolders(({ removed }) => {
      for (const folder of removed) {
        const key = folder.uri.toString()
        void services.get(key)?.dispose()
        services.delete(key)
      }
    }),
    workspace.onDidCloseTextDocument(document => {
      clearTimeout(timers.get(document))
      timers.delete(document)
      diagnostics.delete(document.uri)
    }),
    { dispose() {
      disposed = true
      for (const timer of timers.values()) clearTimeout(timer)
      for (const service of services.values()) void service.dispose()
      services.clear()
      timers.clear()
    } },
  )
  workspace.textDocuments.forEach(schedule)
}

module.exports = { registerLanguage }
