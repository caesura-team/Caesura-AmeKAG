const { execFile } = require('node:child_process')
const path = require('node:path')

// Studio's tokenizer indexes UTF-8 bytes in an LF-only buffer. Decode each
// segment once so the resulting ranges use UTF-16 columns even in CRLF files.
function labelLocations(vscode, source, graph) {
  const bytes = Buffer.from(source)
  const entries = []
  for (const { label, offset } of graph.scenes) {
    if (label) entries.push({ label, offset, definition: true })
  }
  for (const { edit, target } of graph.links) {
    if (!edit || !edit.expected.includes(target)) continue
    const at = edit.start + Buffer.byteLength(edit.expected.slice(0, edit.expected.indexOf(target)))
    entries.push({ label: target, offset: at, definition: false })
  }
  let cursor = 0
  let line = 0
  let column = 0
  return entries.sort((a, b) => a.offset - b.offset).map(({ label, offset, definition }) => {
    const text = bytes.toString('utf8', cursor, offset)
    const parts = text.split('\n')
    line += parts.length - 1
    column = parts.length === 1 ? column + text.length : parts.at(-1).length
    cursor = offset
    if (bytes.toString('utf8', offset, offset + Buffer.byteLength(label)) !== label) {
      throw new Error('The KAG parser returned an inconsistent label range.')
    }
    return { label, definition, range: new vscode.Range(line, column + 1, line, column + label.length) }
  })
}

function registerLanguage(vscode, context) {
  const root = process.env.CAESURA_WORKBENCH_ENGINE_ROOT
  if (!root || !path.isAbsolute(root)) return
  const lua = path.join(root, 'external/lua', process.platform === 'win32' ? 'lua.exe' : 'lua')
  const service = path.join(__dirname, 'kag-service.lua')
  const selector = { language: 'caesura-kag', scheme: 'file' }
  const processes = new Set()
  const indexes = new WeakMap()
  const timers = new Map()
  const diagnostics = vscode.languages.createDiagnosticCollection('caesura-kag')
  let disposed = false

  function available(document) {
    return !disposed && !document.isClosed && vscode.workspace.isTrusted && !vscode.env.remoteName &&
      vscode.languages.match(selector, document) && vscode.workspace.getWorkspaceFolder(document.uri)
  }

  async function query(document, method, text, token, param = '') {
    if (!available(document) || token?.isCancellationRequested || Buffer.byteLength(text) > 2 * 1024 * 1024) return
    const version = document.version
    return new Promise(resolve => {
      const child = execFile(lua, ['-E', service, method, param], {
        cwd: root, windowsHide: true, timeout: 8000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8',
      }, (error, stdout) => {
        processes.delete(child)
        cancel?.dispose()
        if (error || token?.isCancellationRequested || !available(document) || version !== document.version) return resolve()
        try { resolve(JSON.parse(stdout)) } catch { resolve() }
      })
      processes.add(child)
      const cancel = token?.onCancellationRequested(() => child.kill())
      child.stdin.on('error', () => child.kill())
      child.stdin.end(text)
    })
  }

  function index(document) {
    if (!available(document)) return Promise.resolve([])
    const current = indexes.get(document)
    if (current?.version === document.version) return current.pending
    const source = document.getText().replace(/\r\n?/g, '\n')
    const pending = query(document, 'index', source).then(graph => {
      if (!graph && indexes.get(document)?.pending === pending) indexes.delete(document)
      return graph ? labelLocations(vscode, source, graph) : []
    })
    indexes.set(document, { version: document.version, pending })
    return pending
  }

  async function matches(document, position, token) {
    const entries = await index(document)
    if (token.isCancellationRequested) return []
    const subject = entries.find(entry => entry.range.contains(position))
    return subject ? entries.filter(entry => entry.label === subject.label) : []
  }

  function schedule(document) {
    if (!available(document)) return
    clearTimeout(timers.get(document))
    timers.set(document, setTimeout(async () => {
      timers.delete(document)
      const issues = await query(document, 'diagnostics', document.getText().replace(/\r\n?/g, '\n'))
      if (!issues) return
      const items = issues.filter(issue => issue.line > 0 && issue.line <= document.lineCount).map(issue => {
        const line = document.lineAt(issue.line - 1)
        const severity = issue.severity === 1 ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning
        const diagnostic = new vscode.Diagnostic(line.range, issue.message, severity)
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
        const fragment = before.slice(before.lastIndexOf('['))
        if (!fragment.startsWith('[') || fragment.includes(']') || /^\s*;/.test(before)) return
        const items = await query(document, 'completion', fragment, token)
        return items?.map(item => {
          const entry = new vscode.CompletionItem(item.label,
            item.kind === 5 ? vscode.CompletionItemKind.Field : vscode.CompletionItemKind.Function)
          entry.detail = item.detail
          entry.insertText = item.insertText || item.label
          return entry
        })
      },
    }, '[', ' '),
    languages.registerHoverProvider(selector, {
      async provideHover(document, position, token) {
        const line = document.lineAt(position).text
        const start = line.lastIndexOf('[', position.character)
        if (start < 0 || /^\s*;/.test(line) || line.slice(start, position.character).includes(']')) return
        const command = /^\[([A-Za-z_]\w*)/.exec(line.slice(start))?.[1]
        if (!command) return
        const range = document.getWordRangeAtPosition(position, /[a-zA-Z_]\w*/)
        const param = range && range.start.character > start + command.length ? document.getText(range) : ''
        const items = await query(document, 'hover', command, token, param)
        if (items?.length) return new vscode.Hover([items[0].title, items[0].text], range)
      },
    }),
    languages.registerDocumentSymbolProvider(selector, {
      async provideDocumentSymbols(document) {
        const entries = await index(document)
        return entries.filter(entry => entry.definition).map(({ label, range }) =>
          new vscode.DocumentSymbol(label, '', vscode.SymbolKind.Function, range, range))
      },
    }),
    languages.registerDefinitionProvider(selector, {
      async provideDefinition(document, position, token) {
        const entry = (await matches(document, position, token)).find(item => item.definition)
        return entry && new vscode.Location(document.uri, entry.range)
      },
    }),
    languages.registerReferenceProvider(selector, {
      async provideReferences(document, position, options, token) {
        const entries = await matches(document, position, token)
        return entries.filter(item => options.includeDeclaration || !item.definition)
          .map(item => new vscode.Location(document.uri, item.range))
      },
    }),
    languages.registerRenameProvider(selector, {
      async prepareRename(document, position, token) {
        const entries = await matches(document, position, token)
        if (!entries.some(item => item.definition)) throw new Error('请选择当前剧本中已定义的静态场景标签。')
        return entries.find(item => item.range.contains(position)).range
      },
      async provideRenameEdits(document, position, replacement, token) {
        const version = document.version
        const name = replacement.replace(/^\*/, '')
        if (!/^[A-Za-z_]\w*$/.test(name)) throw new Error('场景名需以字母或下划线开头，只能包含字母、数字和下划线。')
        const entries = await matches(document, position, token)
        if (!entries.some(item => item.definition)) return
        const all = await index(document)
        if (version !== document.version || token.isCancellationRequested) return
        if (entries[0].label !== '*' + name && all.some(item => item.definition && item.label === '*' + name)) {
          throw new Error('剧本中已有同名场景。')
        }
        const edit = new vscode.WorkspaceEdit()
        for (const entry of entries) {
          if (document.getText(entry.range) !== entry.label.slice(1)) throw new Error('剧本已更新，请重新选择标签。')
          edit.replace(document.uri, entry.range, name)
        }
        return edit
      },
    }),
    workspace.onDidOpenTextDocument(schedule),
    workspace.onDidChangeTextDocument(({ document }) => schedule(document)),
    workspace.onDidGrantWorkspaceTrust(() => workspace.textDocuments.forEach(schedule)),
    workspace.onDidCloseTextDocument(document => {
      clearTimeout(timers.get(document))
      timers.delete(document)
      diagnostics.delete(document.uri)
    }),
    { dispose() {
      disposed = true
      for (const timer of timers.values()) clearTimeout(timer)
      for (const child of processes) child.kill()
      timers.clear()
    } },
  )
  workspace.textDocuments.forEach(schedule)
}

module.exports = { registerLanguage }
