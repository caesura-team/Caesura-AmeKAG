const fs = require('node:fs/promises')
const path = require('node:path')
const { studioError } = require('./workspace.cjs')

const groups = ['workspace', 'native', 'web', 'debug', 'terminal']
const components = new Set(['manifest', 'studio', 'engine', 'runtime', 'lua', 'python', 'node', 'scripts',
  'templates', 'web', 'debug', 'terminal'])
const codes = new Set(['MISSING', 'CHANGED', 'INVALID', 'ARCHITECTURE', 'VERSION', 'PROTOCOL', 'PLATFORM',
  'UNREADABLE', 'NOT_BUNDLED'])
const platforms = new Set(['windows-x64', 'linux-x64', 'macos-arm64', 'unsupported'])
const version = value => typeof value === 'string' && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(value)

// Only canonical identifiers cross the IPC/export boundary. Never serialize
// the manifest, user configuration, exception text or process environment.
function sanitize({ studioVersion, engineVersion, platform, checks }, git) {
  if (!version(studioVersion) || !(engineVersion === null || version(engineVersion)) ||
      !platforms.has(platform)) throw new Error('invalid identity')
  const result = {}
  for (const group of groups) {
    if (!Array.isArray(checks[group])) throw new Error('invalid check')
    result[group] = checks[group].map(({ code, component }) => {
      if (!codes.has(code) || !components.has(component)) throw new Error('invalid issue')
      return { code, component }
    })
  }
  result.git = git === true ? [] : [{ code: 'MISSING', component: 'git' }]
  return { studioVersion, engineVersion, platform, checks: result }
}

class StudioDiagnostics {
  constructor(inspect, hasGit, inspectLua) {
    this.inspect = inspect
    this.hasGit = hasGit
    this.inspectLua = inspectLua
  }

  report(refresh = false) {
    if (this.pending) return this.pending
    if (this.current && !refresh) return Promise.resolve(this.current)
    this.current = undefined
    this.pending = this.scan().finally(() => { this.pending = undefined })
    return this.pending
  }

  async scan() {
    try {
      const [tools, git] = await Promise.all([this.inspect(), this.hasGit().catch(() => false)])
      this.current = sanitize(tools, git)
      return this.current
    } catch {
      throw studioError('INSPECTION_FAILED', '无法检查安装内容。请确认目录可读，再打开工具体检。')
    }
  }

  async require(group, refresh = false) {
    if (!groups.includes(group)) throw studioError('INVALID_REQUEST', '未知检查项。')
    const report = await this.report(refresh)
    const [problem] = report.checks[group]
    if (problem) {
      if (group === 'workspace') throw studioError('ENGINE_NOT_FOUND', '引擎或运行库不可用。请查看工具体检。')
      throw studioError('TOOLS_NOT_FOUND', '此操作需要的工具未通过校验。请查看工具体检。')
    }
  }

  async requireLua() {
    // A language or outline request can spawn a fresh Lua process. Share
    // only concurrent reads, never a completed report or the full UI cache.
    if (!this.inspectLua) return this.require('debug', true)
    this.pendingLua ??= this.inspectLua().finally(() => { this.pendingLua = undefined })
    let local
    try { local = sanitize(await this.pendingLua, false) }
    catch { throw studioError('INSPECTION_FAILED', '无法检查随附的 Lua 服务。') }
    if (local.checks.debug.length) {
      throw studioError('TOOLS_NOT_FOUND', 'Lua 服务未通过检查，请查看工具体检。')
    }
  }

  async write(file) {
    const report = await this.report()
    if (!path.isAbsolute(file) || !file.toLowerCase().endsWith('.json')) {
      throw studioError('INVALID_PATH', '请为诊断选择新的 JSON 文件。')
    }
    try {
      await fs.writeFile(file, JSON.stringify({ schema: 1, ...report }, null, 2) + '\n',
        { flag: 'wx', mode: 0o600, encoding: 'utf8' })
    } catch {
      throw studioError('DIAGNOSTIC_WRITE_FAILED', '请选择可写目录中的新文件名。')
    }
  }
}

module.exports = { StudioDiagnostics }
