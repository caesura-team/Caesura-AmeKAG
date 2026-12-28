'use strict'

const { spawn } = require('node:child_process')
const { createHash, randomUUID } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { studioError } = require('./workspace.cjs')

const protocol = 'Caesura.Studio.Inspections/1'
const workerSha = '68a42bbc274e98fdae1202f28e7133b9093a186dda58fbaff754d5ad1c4446b7'
const hash = value => createHash('sha256').update(value).digest('hex')
const maxRules = 16
const maxFindings = 200
const maxManifest = 16 * 1024
const maxProfile = 512 * 1024
const blocked = ['CAPABILITY', 'INCOMPATIBLE', 'UNSUPPORTED_RULE']
const retired = ['CRASHED', 'TIMEOUT', 'INVALID_REPLY']
const ruleId = /^[a-z][a-z0-9.-]{2,63}$/u
const plain = (value, limit) => typeof value === 'string' && value.isWellFormed() &&
  value.trim().length > 0 && value.length <= limit && !/[\u0000-\u001f\u007f-\u009f]/u.test(value)
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const exact = (value, keys) => object(value) && Object.keys(value).length === keys.length &&
  keys.every(name => Object.hasOwn(value, name))

const examples = [
  ['builtin.placeholder', '未完成的 TODO', { kind: 'literal', value: 'TODO' }, '请检查此处是否仍有待补内容。'],
  ['builtin.trailing', '行尾空白', { kind: 'trailingSpace' }, '行尾有空格或制表符。'],
].map(([id, name, check, message]) => ({
  schema: 1, id, name, api: { min: 1, max: 1 }, capabilities: ['document.text.read'],
  extensions: ['.Ksn', '.ks', '.lua'], check, message, severity: 'info',
}))

function need(condition, code = 'INVALID_REQUEST', message = '检查请求无效，请重新打开只读检查。') {
  if (!condition) throw studioError(code, message)
}

function normalizeRule(value) {
  need(object(value) && typeof value.id === 'string' && ruleId.test(value.id) &&
    !value.id.startsWith('builtin.') && plain(value.name, 72), 'INVALID_RULE', '请提供唯一的小写英文规则 ID 和名称。')
  const { id, name, api, extensions, check, capabilities, message, severity } = value
  // Blocked inputs retain only a label and reason, never executable fields.
  const deny = reason => ({ id, name, reason, enabled: false })
  if (value.schema !== 1 || !exact(api, ['min', 'max']) || !Number.isInteger(api.min) || api.min !== 1 ||
      !Number.isSafeInteger(api.max) || api.max < 1) return deny('INCOMPATIBLE')
  if (!Array.isArray(capabilities) || capabilities.length !== 1 || capabilities[0] !== 'document.text.read') {
    return deny('CAPABILITY')
  }
  if (!exact(value, ['schema', 'id', 'name', 'api', 'capabilities', 'extensions', 'check', 'message', 'severity']) ||
      !Array.isArray(extensions) || !extensions.length || extensions.length > 3 ||
      new Set(extensions).size !== extensions.length || !extensions.every(ext => ['.ks', '.Ksn', '.lua'].includes(ext)) ||
      !['info', 'warning', 'error'].includes(severity) || !plain(message, 300)) return deny('UNSUPPORTED_RULE')

  const literal = exact(check, ['kind', 'value']) && check.kind === 'literal' && plain(check.value, 256)
  const length = exact(check, ['kind', 'limit']) && check.kind === 'lineLength' &&
    Number.isInteger(check.limit) && check.limit >= 1 && check.limit <= 10000
  const spaces = exact(check, ['kind']) && check.kind === 'trailingSpace'
  if (!literal && !length && !spaces) return deny('UNSUPPORTED_RULE')
  return { id, name, enabled: true, manifest: value }
}

function parseRule(json) {
  need(typeof json === 'string' && json.isWellFormed() && Buffer.byteLength(json) <= maxManifest,
    'INVALID_RULE', '规则必须是 16 KiB 以内的 UTF-8 JSON 文件。')
  let data
  try { data = JSON.parse(json.replace(/^\uFEFF/u, '')) }
  catch { throw studioError('INVALID_RULE', '无法解析规则，请检查 JSON 语法。') }
  return normalizeRule(data)
}

function builtIns() {
  return examples.map(manifest => ({ id: manifest.id, name: manifest.name, manifest, enabled: true, builtIn: true }))
}

function readState(json) {
  const rules = builtIns()
  if (json === null) return { schema: 1, enabled: true, rules }
  try {
    const saved = JSON.parse(json)
    need(exact(saved, ['schema', 'enabled', 'rules']) && saved.schema === 1 && typeof saved.enabled === 'boolean')
    need(Array.isArray(saved.rules) && saved.rules.length <= maxRules)
    const seen = new Set()
    for (const entry of saved.rules) {
      need(object(entry) && typeof entry.enabled === 'boolean' && !seen.has(entry.id))
      seen.add(entry.id)
      let rule = rules.find(item => item.id === entry.id)
      if (!rule) {
        if (blocked.includes(entry.reason)) {
          need(!entry.enabled && typeof entry.id === 'string' && ruleId.test(entry.id) &&
            !entry.id.startsWith('builtin.') && plain(entry.name, 72))
          rules.push({ id: entry.id, name: entry.name, reason: entry.reason, enabled: false })
          continue
        }
        rule = normalizeRule(entry.manifest)
        need(rule.id === entry.id && !rule.reason)
        rules.push(rule)
      }
      need(entry.reason === undefined || (!entry.enabled && retired.includes(entry.reason)))
      rule.enabled = entry.enabled
      if (entry.reason) rule.reason = entry.reason
    }
    need(rules.length <= maxRules)
    return { schema: 1, enabled: saved.enabled, rules }
  } catch {
    throw studioError('PROFILE_READ_FAILED', '检查设置无法安全读取，本次没有运行规则。原文件已保留。')
  }
}

async function readProfile(file) {
  let handle
  try {
    const info = await fs.lstat(file, { bigint: true })
    need(info.isFile() && info.nlink === 1n && info.size > 0n && info.size <= BigInt(maxProfile))
    handle = await fs.open(file, 'r')
    const actual = await handle.stat({ bigint: true })
    need(actual.ino === info.ino && actual.dev === info.dev && actual.nlink === 1n)
    const bytes = Buffer.alloc(Number(info.size) + 1)
    need((await handle.read(bytes, 0, bytes.length, 0)).bytesRead === Number(info.size))
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, -1))
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw studioError('PROFILE_READ_FAILED', '无法读取本机检查设置，未运行任何规则。')
  } finally {
    await handle?.close()
  }
}

async function saveProfile(file, previous, state, current) {
  const folder = path.dirname(file)
  const stage = path.join(folder, randomUUID() + '.tmp')
  let writer
  let owned = false
  try {
    await fs.mkdir(folder, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error })
    need((await fs.lstat(folder)).isDirectory() && await fs.realpath(folder) === folder)
    writer = await fs.open(stage, 'wx', 0o600)
    owned = true
    const json = JSON.stringify(state)
    need(Buffer.byteLength(json) <= maxProfile)
    await writer.writeFile(json)
    await writer.sync()
    await writer.close()
    writer = null
    need(await readProfile(file) === previous, 'PROFILE_CHANGED', '其他窗口已修改检查设置，请重新打开后再试。')
    current()
    await fs.rename(stage, file)
    owned = false
  } catch (error) {
    if (['STALE_SESSION', 'CANCELLED', 'PROFILE_CHANGED'].includes(error.code)) throw error
    throw studioError('PROFILE_WRITE_FAILED', '无法保存本机检查设置，请检查用户配置目录权限。文稿未受影响。')
  } finally {
    await writer?.close().catch(() => {})
    if (owned && await fs.realpath(folder).catch(() => '') === folder) await fs.unlink(stage).catch(() => {})
  }
}

function snapshot(workspace, command) {
  need(exact(command, ['action', 'path', 'text']))
  const name = command.path
  need(plain(name, 4096) && !/[\\:]/u.test(name) && !name.split('/').some(p => !p || p === '.' || p === '..') &&
    /\.(ksn?|lua)$/iu.test(name) && workspace.documents.includes(name), 'INVALID_PATH', '请选择当前工程内的剧本或 Lua 文稿。')
  need(typeof command.text === 'string' && command.text.isWellFormed() && !command.text.includes('\0'))
  need(Buffer.byteLength(command.text) <= 2 * 1024 * 1024, 'TOO_LARGE', '检查支持 2 MiB 以内的单份文稿。')
  const text = command.text.replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n')
  return { path: name, text, extension: /\.ksn$/i.test(name) ? '.Ksn' : path.extname(name).toLowerCase() }
}

function diagnostics(document, manifest, reply, limit) {
  const invalid = () => studioError('INVALID_REPLY', '检查结果的范围无效。')
  if (!exact(reply, ['matches', 'truncated']) || !Array.isArray(reply.matches) || reply.matches.length > limit ||
      typeof reply.truncated !== 'boolean' || (reply.truncated && reply.matches.length !== limit)) throw invalid()
  const text = document.text
  let line = 1
  let start = 0
  let last = 1
  let newline = text.indexOf('\n')
  return reply.matches.map(row => {
    if (!Array.isArray(row) || row.length !== 3 || !row.every(Number.isSafeInteger)) throw invalid()
    const [number, column, endColumn] = row
    if (number < line || number > text.length + 1) throw invalid()
    while (line < number) {
      if (newline < 0) throw invalid()
      start = newline + 1
      newline = text.indexOf('\n', start)
      line++
      last = 1
    }
    const end = newline < 0 ? text.length : newline
    if (column < last || endColumn <= column || endColumn > end - start + 1) throw invalid()
    const boundary = value => {
      const unit = text.charCodeAt(start + value - 1)
      return !(unit >= 0xdc00 && unit <= 0xdfff)
    }
    if (!boundary(column) || !boundary(endColumn)) throw invalid()
    last = endColumn
    return { code: manifest.id, path: document.path, severity: manifest.severity,
      line, column, endLine: line, endColumn, message: manifest.message }
  })
}

function execute(launch, node, source, text, check, limit, signal, timeoutMs) {
  return new Promise((resolve, reject) => {
    const env = process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}
    let child
    try {
      child = launch(node, [
        '--permission', '--no-addons', '--no-global-search-paths', '--max-old-space-size=64',
        '--disable-proto=throw', '--disallow-code-generation-from-strings', '--eval', source,
      ], { cwd: path.dirname(node), windowsHide: true, env, stdio: ['pipe', 'pipe', 'ignore'] })
    } catch {
      reject(studioError('CRASHED', '检查进程未能启动。'))
      return
    }
    let failure
    const bytes = []
    let size = 0
    function stop(code) {
      failure ??= code
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
    const abort = () => stop('CANCELLED')
    const timer = setTimeout(() => stop('TIMEOUT'), timeoutMs)
    signal.addEventListener('abort', abort, { once: true })
    child.once('error', () => { failure ??= 'CRASHED' })
    child.stdin.on('error', () => stop('CRASHED'))
    child.stdout.on('error', () => stop('CRASHED'))
    child.stdout.on('data', chunk => {
      size += chunk.length
      if (size > 32768) stop('INVALID_REPLY')
      else bytes.push(chunk)
    })
    child.once('close', code => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      if (failure || code !== 0) return reject(studioError(failure ?? 'CRASHED', '检查进程已停止。'))
      try { resolve(JSON.parse(Buffer.concat(bytes).toString('utf8'))) }
      catch { reject(studioError('INVALID_REPLY', '检查结果无效。')) }
    })
    if (signal.aborted) abort()
    else child.stdin.end(JSON.stringify({ text, check, limit }))
  })
}


// Diagnostics may still be reading a large installation when the panel
// closes. Retire the check before launching any worker and never keep
// "disable all" queued behind the slow diagnostics request.
function preflight(verify, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(studioError('CANCELLED', '检查已取消。'))
    if (signal.aborted) return abort()
    signal.addEventListener('abort', abort, { once: true })
    Promise.resolve().then(verify).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

class StudioInspections {
  constructor(node, userData, { worker = path.resolve(__dirname, '../professional/inspection-worker.cjs'),
    spawn: launch = spawn, timeoutMs = 1800, verify } = {}) {
    this.node = node
    this.home = userData
    this.worker = worker
    this.launch = launch
    this.verify = verify
    this.timeoutMs = timeoutMs
    this.queue = Promise.resolve()
    this.running = new Map()
    this.quarantine = new Map()
    this.disposed = false
  }

  retire(sessionId) {
    const job = this.running.get(sessionId)
    job?.controller.abort()
    return job?.finished.catch(() => {}) ?? Promise.resolve()
  }

  async dispose() {
    this.disposed = true
    for (const job of this.running.values()) job.controller.abort()
    await this.queue
  }

  async request(projects, sessionId, command) {
    need(!this.disposed, 'CANCELLED', '检查服务已关闭。')
    need(object(command) && ['status', 'run', 'add', 'remove', 'enable', 'setAll', 'cancel'].includes(command.action))
    const session = projects.require(sessionId)
    const input = { ...command }
    const document = input.action === 'run' ? snapshot(session.workspace, input) : null
    if (input.action !== 'status') void this.retire(sessionId)
    const controller = new AbortController()
    const current = () => {
      need(!this.disposed && !controller.signal.aborted, 'CANCELLED', '已停止本次检查。')
      need(projects.require(sessionId) === session, 'STALE_SESSION', '已切换工程。')
    }
    const operation = this.queue.then(async () => {
      current()
      await projects.activeDirectory(sessionId)
      current()
      const { workspace } = session
      const scope = hash(workspace.projectId + ':' + (session.folder?.folderId ?? ''))
      const { file, raw } = await this.profile(workspace, scope)
      const state = readState(raw)
      current()
      let changed = false
      const findings = []
      let truncated = false
      let checked = 0
      // Keep a fault quarantined even if a full/read-only profile stopped
      // the disk update. Document storage and the language server are separate.
      for (const rule of state.rules) {
        const reason = this.quarantine.get(scope + ':' + rule.id)
        if (reason && !rule.reason) Object.assign(rule, { enabled: false, reason })
      }
      if (document && state.enabled) {
        if (this.verify) await preflight(this.verify, controller.signal)
        current()
        const source = await this.program()
        const deadline = Date.now() + 8000
        for (const row of state.rules) {
          current()
          if (!row.enabled || !row.manifest?.extensions.includes(document.extension)) continue
          const limit = maxFindings - findings.length
          if (limit === 0 || Date.now() >= deadline) {
            truncated = true
            break
          }
          const { check } = row.manifest
          const instruction = check.kind === 'lineLength' ? { kind: 'lineLength', max: check.limit } : check
          try {
            const reply = await execute(this.launch, this.node, source, document.text, instruction,
              limit, controller.signal, this.timeoutMs)
            current()
            findings.push(...diagnostics(document, row.manifest, reply, limit))
            truncated ||= reply.truncated
            checked++
          } catch (error) {
            current()
            if (!retired.includes(error.code)) throw error
            row.enabled = false
            row.reason = error.code
            this.quarantine.set(scope + ':' + row.id, row.reason)
            changed = true
          }
        }
      } else if (!document && input.action !== 'status' && input.action !== 'cancel') {
        this.edit(state, input)
        changed = true
      } else if (!document) {
        need(exact(input, ['action']))
      }
      current()
      await projects.activeDirectory(sessionId)
      current()
      if (document) {
        need(session.workspace.documents.includes(document.path), 'STALE_SESSION', '文稿已从工程中移除。')
      }
      if (changed) {
        await saveProfile(file, raw, state, current)
        current()
        if (input.action === 'enable' || input.action === 'remove') this.quarantine.delete(scope + ':' + input.id)
      }
      const report = {
        protocol, sessionId, enabled: state.enabled, checked, truncated,
        rules: state.rules.map(rule => ({
          id: rule.id, name: rule.name, enabled: rule.enabled, builtIn: !!rule.builtIn,
          blocked: blocked.includes(rule.reason), ...(rule.reason ? { reason: rule.reason } : {}),
          extensions: rule.manifest?.extensions ?? [],
        })),
        diagnostics: findings,
      }
      if (document) report.document = { path: document.path, textSha256: hash(document.text) }
      return report
    })
    this.queue = operation.catch(() => {})
    if (document) this.running.set(sessionId, { controller, finished: operation })
    try { return await operation }
    finally {
      if (this.running.get(sessionId)?.controller === controller) this.running.delete(sessionId)
    }
  }

  edit(state, command) {
    switch (command.action) {
      case 'add': {
        need(exact(command, ['action', 'json']))
        const candidate = parseRule(command.json)
        need(!state.rules.some(rule => rule.id === candidate.id), 'RULE_EXISTS', '同一 ID 的规则已存在，请先移除旧规则。')
        need(state.rules.length < maxRules, 'RULE_LIMIT', '每个工程最多保留 16 条规则。')
        state.rules.push(candidate)
        break
      }
      case 'setAll':
        need(exact(command, ['action', 'enabled']) && typeof command.enabled === 'boolean')
        state.enabled = command.enabled
        break
      case 'remove':
      case 'enable': {
        const rule = state.rules.find(row => row.id === command.id)
        need(!!rule, 'MISSING_RULE', '此规则已不在当前工程。')
        if (command.action === 'remove') {
          need(exact(command, ['action', 'id']) && !rule.builtIn)
          state.rules = state.rules.filter(row => row !== rule)
        } else {
          need(exact(command, ['action', 'id', 'enabled']) && typeof command.enabled === 'boolean')
          need(!blocked.includes(rule.reason), 'INSPECTION_BLOCKED', '请移除不兼容的规则，修正后再导入。')
          rule.enabled = command.enabled
          delete rule.reason
        }
        break
      }
      default: need(false)
    }
  }

  async profile(workspace, scope) {
    try {
      const home = await fs.realpath(this.home)
      const relative = path.relative(workspace.root, home)
      need(path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep))
      const folder = path.join(home, 'inspections')
      const file = path.join(folder, scope + '.json')
      try {
        need((await fs.lstat(folder)).isDirectory() && await fs.realpath(folder) === folder)
      } catch (error) {
        if (error.code === 'ENOENT') return { file, raw: null }
        throw error
      }
      return { file, raw: await readProfile(file) }
    } catch {
      throw studioError('PROFILE_READ_FAILED', '无法安全读取本机检查设置。检查已暂停，文稿和原设置均未更改。')
    }
  }

  async program() {
    try {
      need(path.isAbsolute(this.node) && (await fs.stat(this.node)).isFile())
      const info = await fs.lstat(this.worker)
      need(info.isFile() && info.size <= 16384)
      const source = (await fs.readFile(this.worker, 'utf8')).replace(/\r\n/gu, '\n')
      need(hash(source) === workerSha)
      return source
    } catch {
      throw studioError('TOOLS_NOT_FOUND', '只读检查工具缺失或版本不匹配，请先进行 Studio 工具体检。')
    }
  }
}

module.exports = { StudioInspections }
