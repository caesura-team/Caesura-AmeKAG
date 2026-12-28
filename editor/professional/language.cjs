const { execFile } = require('node:child_process')
const path = require('node:path')

const methods = new Set(['completion', 'hover', 'index', 'diagnostics', 'semantics'])
const maxBytes = 2 * 1024 * 1024
const failure = (code, message) => Object.assign(new Error(message), { code })
const cancelled = () => failure('LANGUAGE_CANCELLED', '语言请求已过期。')
const invalid = () => failure('INVALID_LANGUAGE_INPUT', '请选择当前工程内的 KAG 剧本。')
const unavailable = () => failure('LANGUAGE_UNAVAILABLE', '无法读取 KAG 语言分析结果。')

function validFile(name) {
  return typeof name === 'string' && /\.ksn?$/i.test(name) &&
    name.split('/').every(part => part && part !== '.' && part !== '..' && !/[\\:\u0000-\u001f]/.test(part))
}

// Find the active command on the cursor's line, skipping brackets inside
// quoted arguments. An unfinished command is normal during completion.
function commandAt(line, cursor) {
  let start = -1, quote = ''
  for (let i = 0; i < cursor; i++) {
    const ch = line[i]
    if (quote) {
      if (line.startsWith(quote, i)) { i += quote.length - 1; quote = '' }
      else if (ch === '\\' && quote.length === 1 && line[i + 1] === quote) i++
    } else if (ch === '[') {
      const long = start >= 0 && /^\[(=+)\[/.exec(line.slice(i))
      if (long) { quote = ']' + long[1] + ']'; i += long[0].length - 1 }
      else start = i
    } else if (start >= 0) {
      if (ch === '"' || ch === "'") quote = ch
      else if (ch === ']') start = -1
    } else if (ch === ';') return
  }
  if (start < 0) return
  const prefix = line.slice(start, cursor)
  if (quote && !/\bexp\s*=|\$\{[^}]*$/.test(prefix)) return
  return { start, prefix }
}

function prepare(workspace, input) {
  if (!input || !methods.has(input.method) || !validFile(input.path) ||
      !workspace?.documents?.includes(input.path) || typeof input.text !== 'string' ||
      !input.text.isWellFormed() || input.text.includes('\0')) throw invalid()
  if (Buffer.byteLength(input.text) > maxBytes) throw failure('LANGUAGE_TOO_LARGE', '语言分析支持 2 MiB 以内的剧本。')
  const { method, path: file } = input
  const text = input.text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (method === 'index' || method === 'diagnostics' || method === 'semantics') return { method, file, text }
  if (text.includes('\n') || (method === 'hover' && !Number.isSafeInteger(input.column))) throw invalid()
  const cursor = method === 'completion' ? text.length : input.column - 1
  if (!Number.isInteger(cursor) || cursor < 0 || cursor > text.length) throw invalid()
  // Keep interactive scans and suffix matching off very long pasted lines.
  if (text.length > 8192) return { empty: method === 'hover' ? { method } :
    { method, items: [], startColumn: cursor + 1, endColumn: cursor + 1 } }
  const tag = commandAt(text, cursor)
  if (method === 'completion') {
    const endColumn = cursor + 1
    const startColumn = endColumn - (/\w+$/.exec(tag?.prefix ?? '')?.[0].length ?? 0)
    if (!tag) return { empty: { method, items: [], startColumn, endColumn } }
    return { method, file, text: tag.prefix, startColumn, endColumn }
  }
  const head = tag && /^\[\s*([a-zA-Z_]\w*)/.exec(text.slice(tag.start))
  if (!head) return { empty: { method } }
  const end = tag.start + head[0].length
  let startColumn = end - head[1].length + 1, endColumn = end + 1, param = ''
  if (cursor > end) {
    const left = /\w*$/.exec(text.slice(end, cursor))[0]
    const right = /^\w*/.exec(text.slice(cursor))[0]
    if (left || right) {
      startColumn = cursor - left.length + 1
      endColumn = cursor + right.length + 1
      if (/^\s*=/.test(text.slice(endColumn - 1))) param = left + right
    }
  }
  if (head[1].length > 128 || param.length > 128) return { empty: { method } }
  return { method, file, text: head[1], param, startColumn, endColumn }
}

// The Lua tokenizer returns offsets in normalized UTF-8. Both editor hosts
// count UTF-16 units. Decode each intervening segment once, never slicing by
// byte offset in a JavaScript string or passing a byte column to the renderer.
function mapPositions(text, entries) {
  const bytes = Buffer.from(text)
  let cursor = 0, line = 1, column = 1
  return entries.map(({ offset, ...entry }) => {
    if (!Number.isSafeInteger(offset) || offset < cursor || offset >= bytes.length ||
        (bytes[offset] & 0xc0) === 0x80) throw unavailable()
    const parts = bytes.toString('utf8', cursor, offset).split('\n')
    line += parts.length - 1
    column = (parts.length === 1 ? column : 1) + parts.at(-1).length
    cursor = offset
    if (entry.kind) {
      const { kind, name } = entry
      if (!['definition', 'reference', 'file'].includes(kind) || typeof name !== 'string' ||
          (kind === 'file' ? !validFile(name) : (bytes[offset - 1] !== 42 || !/^[A-Za-z_]\w*$/.test(name))) ||
          bytes.toString('utf8', offset, offset + Buffer.byteLength(name)) !== name) throw unavailable()
      return { kind, name, line, column, endColumn: column + name.length,
        ...(entry.renameBlocked === true && { renameBlocked: true }) }
    }
    const command = /^\[\s*[\w_]*/.exec(bytes.toString('utf8', offset, offset + 130))?.[0]
    const width = command?.split('\n')[0].length || 1
    return { ...entry, line, column, endLine: line, endColumn: column + width }
  })
}

function checkSemantics(source, data) {
  const bytes = Buffer.from(source)
  if (!data || data.schema !== 1 || data.bytes !== bytes.length || typeof data.complete !== 'boolean') throw unavailable()
  const span = part => part && Number.isSafeInteger(part.start) && Number.isSafeInteger(part.end) &&
    part.start >= 0 && part.start <= part.end && part.end <= bytes.length &&
    (bytes[part.start] & 0xc0) !== 0x80 && (bytes[part.end] & 0xc0) !== 0x80
  if (data.cast !== undefined) {
    if (!Array.isArray(data.cast)) throw unavailable()
    for (const role of data.cast) {
      if (!span(role) || typeof role.cmd !== 'string' || !Number.isSafeInteger(role.token) || role.token < 0) throw unavailable()
      for (const part of [role.speaker,role.text,role.portrait,role.voice,role.lineId,
        role.voiceEn,role.voiceJa,role.voiceZh]) {
        if (part !== undefined && (!span(part) || typeof part.field !== 'string' ||
            bytes.toString('utf8',part.start,part.end) !== part.expected)) throw unavailable()
      }
    }
  }
  for (const kind of ['tokens', 'definitions', 'edges', 'assets', 'issues', 'exits']) {
    if (!Array.isArray(data[kind])) throw unavailable()
    for (const row of data[kind]) {
      const { start, end, token, cmd, expected } = row
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || end > bytes.length ||
          (bytes[start] & 0xc0) === 0x80 || (bytes[end] & 0xc0) === 0x80 ||
          !Number.isSafeInteger(token) || token < 0 || typeof cmd !== 'string' ||
          (kind !== 'tokens' && (typeof expected !== 'string' || bytes.toString('utf8', start, end) !== expected))) throw unavailable()
      if (kind === 'definitions' && (typeof row.name !== 'string' || row.name !== expected)) throw unavailable()
      if (kind === 'edges' && row.lineId !== undefined && typeof row.lineId?.field !== 'string') throw unavailable()
      if (kind === 'edges') for (const part of [row.caption,row.condition,row.lineId]) {
        if (part !== undefined && (!span(part) ||
            bytes.toString('utf8',part.start,part.end) !== part.expected)) throw unavailable()
      }
      if (kind === 'edges' && (!['next', 'jump', 'call', 'choice', 'link'].includes(row.kind) ||
          !['label', 'file', 'dynamic', 'invalid'].includes(row.mode) || typeof row.target !== 'string' ||
          (row.mode === 'file' && !validFile(row.path)) ||
          (row.mode === 'label' && (row.name !== expected || !/^[A-Za-z_]\w*$/.test(row.name) ||
            (row.path === undefined ? row.target !== '*' + row.name :
              !validFile(row.path) || (row.kind === 'choice'
                ? !/^(?:assets\/scripts?|scripts|demo|tests\/(?:scripts|projects)|projects)\//.test(row.path)
                : !row.path.startsWith('assets/script/')) ||
              (row.kind === 'choice' ? row.target : 'assets/script/' + row.target) !== row.path + '::*' + row.name))))) throw unavailable()
    }
  }
  return data
}

function decode(request, stdout) {
  const rows = JSON.parse(stdout)
  if (request.method === 'semantics') return { method: 'semantics', data: checkSemantics(request.text, rows) }
  if (!Array.isArray(rows)) throw unavailable()
  const { method, file, text, startColumn, endColumn } = request
  switch (method) {
    case 'completion':
      return { method, items: rows, startColumn, endColumn }
    case 'hover':
      return { method, hover: rows[0] && { ...rows[0], startColumn, endColumn } }
    case 'index':
      return { method, locations: mapPositions(text, rows) }
    case 'diagnostics': {
      const starts = [0]
      const bytes = Buffer.from(text)
      for (let i = 0; i < bytes.length; i++) if (bytes[i] === 10) starts.push(i + 1)
      // The tokenizer can report a truncated tail before visiting earlier
      // valid commands with semantic errors. Restore byte order first.
      const issues = rows.map(issue => ({
        offset: starts[issue.line - 1] + issue.col - 1, path: file,
        code: 'KAG', severity: issue.severity === 1 ? 'error' : 'warning', message: issue.message,
      })).sort((a, b) => a.offset - b.offset)
      return { method, issues: mapPositions(text, issues) }
    }
  }
}

// One owner per open project. The caller supplies a project descriptor, never
// executable paths, command-line options or a script to evaluate.
class StudioLanguage {
  constructor(engineRoot, launch = execFile) {
    if (!path.isAbsolute(engineRoot)) throw invalid()
    this.engineRoot = engineRoot
    this.lua = path.join(engineRoot, 'external/lua', process.platform === 'win32' ? 'lua.exe' : 'lua')
    this.launch = launch
    this.current = new Map()
    this.running = new Set()
    this.queue = []
    this.closed = false
  }

  async query(workspace, input, signal) {
    if (this.closed || signal?.aborted) throw cancelled()
    const request = prepare(workspace, input)
    const key = input.method + ':' + input.path
    this.current.get(key)?.cancel()
    if (request.empty) return request.empty
    if (this.queue.length >= 96) throw failure('LANGUAGE_BUSY', '语言分析任务较多，请稍后重试。')

    return new Promise((resolve, reject) => {
      const done = (error, stdout) => {
        this.running.delete(job)
        if (this.current.get(key) === job) this.current.delete(key)
        signal?.removeEventListener('abort', job.cancel)
        job.resolveClosed()
        if (job.cancelled) reject(cancelled())
        else if (error) reject(unavailable())
        else {
          try { resolve(decode(request, stdout)) } catch { reject(unavailable()) }
        }
        this.pump()
      }
      const job = { request, done, cancel: () => {
        if (job.cancelled) return
        job.cancelled = true
        if (job.child) job.child.kill('SIGKILL')
        else {
          this.queue.splice(this.queue.indexOf(job), 1)
          done()
        }
      } }
      job.closed = new Promise(finish => { job.resolveClosed = finish })
      this.current.set(key, job)
      signal?.addEventListener('abort', job.cancel, { once: true })
      this.queue.push(job)
      this.pump()
    })
  }

  pump() {
    while (!this.closed && this.running.size < 4 && this.queue.length) {
      const job = this.queue.shift()
      const { method, text, param } = job.request
      this.running.add(job)
      try {
        job.child = this.launch(this.lua, ['-E', path.join(__dirname, 'kag-service.lua'), method, param ?? ''], {
          cwd: this.engineRoot, encoding: 'utf8', shell: false, windowsHide: true,
          timeout: 8000, maxBuffer: (method === 'semantics' ? 12 : 4) * 1024 * 1024,
        }, job.done)
        job.child.stdin.on('error', () => job.child.kill('SIGKILL'))
        job.child.stdin.end(text)
      } catch (error) {
        job.done(error)
      }
    }
  }

  cancelIndex() {
    for (const [key, job] of this.current) if (key.startsWith('semantics:')) job.cancel()
  }

  async dispose() {
    this.closed = true
    for (const job of [...this.queue, ...this.running]) job.cancel()
    await Promise.all([...this.running].map(job => job.closed))
  }
}

module.exports = { StudioLanguage }
