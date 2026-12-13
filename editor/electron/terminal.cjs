const { fork } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { studioError } = require('./workspace.cjs')

const invalid = () => studioError('TERMINAL_REQUEST', '终端请求无效。')
const expired = () => studioError('STALE_SESSION', '终端已关闭。')
const fields = Object.freeze({
  open: ['cols', 'rows'], resize: ['id', 'cols', 'rows'], input: ['id', 'data'], close: ['id'],
})

function validate(input) {
  if (!input || typeof input.action !== 'string' || !Object.hasOwn(fields, input.action)) throw invalid()
  const keys = fields[input.action]
  if (Object.keys(input).length !== keys.length + 1 || !keys.every(key => Object.hasOwn(input, key))) throw invalid()
  if (keys.includes('cols') && (!Number.isInteger(input.cols) || input.cols < 20 || input.cols > 500 ||
      !Number.isInteger(input.rows) || input.rows < 3 || input.rows > 200)) throw invalid()
  if (keys.includes('id') && typeof input.id !== 'string') throw invalid()
  if (keys.includes('data') && (typeof input.data !== 'string' || !input.data.isWellFormed() ||
      !input.data.length || Buffer.byteLength(input.data) > 32768)) throw invalid()
}

function terminalEnvironment() {
  // Don't pass editor control flags, preload commands or credentials injected
  // for the launcher's own Git process into the terminal worker.
  return Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(?:ELECTRON_|CAESURA_|NODE_OPTIONS$|NODE_PATH$|NODE_CHANNEL_|GIT_CONFIG_|GIT_ASKPASS$|SSH_ASKPASS$|BASH_ENV$|ENV$)/i.test(key)))
}

class StudioTerminal {
  constructor({ authorize, publish, worker, node }) {
    this.authorize = authorize
    this.publish = publish
    this.worker = worker
    this.node = node
    this.live = null
  }

  async request(workspace, input, ensure) {
    validate(input)
    ensure()
    if (input.action === 'open') return this.open(workspace, input, ensure)
    const live = this.live
    if (!live || live.sessionId !== workspace.sessionId || live.id !== input.id || !live.ready || live.closing) throw expired()
    if (input.action === 'close') await this.close(live)
    else await this.send(live, input)
    return null
  }

  send(run, event) {
    return new Promise((resolve, reject) => {
      if (!run.child?.connected || run.pending >= 256) return reject(invalid())
      ++run.pending
      run.child.send(event, error => {
        --run.pending
        if (error) reject(expired())
        else resolve()
      })
    })
  }

  async open(workspace, { cols, rows }, ensure) {
    if (this.live) throw studioError('TERMINAL_BUSY', '已有正在使用的终端。')
    const run = { sessionId: workspace.sessionId, id: randomUUID(), pending: 0 }
    this.live = run
    try {
      if (!await this.authorize(workspace)) {
        if (this.live === run) this.live = null
        return null
      }
      const root = await fs.realpath(workspace.root)
      if (!path.isAbsolute(root) || path.relative(workspace.root, root)) throw invalid()
      ensure()
      if (this.live !== run) throw expired()
      const binary = this.node()
      if (!path.isAbsolute(binary) || !path.isAbsolute(this.worker)) throw invalid()
      const child = run.child = fork(this.worker, [], {
        execPath: binary, execArgv: [], env: terminalEnvironment(), windowsHide: true,
        cwd: path.dirname(this.worker), stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      })
      let ready, rejectStart, resolveClose, code = -1
      const started = new Promise((resolve, reject) => { ready = resolve; rejectStart = reject })
      run.closed = new Promise(resolve => { resolveClose = resolve })
      const failed = () => rejectStart(studioError('TERMINAL_START', '无法启动本地终端，请检查系统 Shell 和安装文件。'))
      const timer = setTimeout(failed, 12000)
      const emit = message => {
        if (this.live === run) this.publish({ ...message, sessionId: run.sessionId, id: run.id })
      }
      child.on('error', failed)
      child.on('message', message => {
        if (message.kind === 'ready') ready(message.shell)
        if (message.kind === 'output' && typeof message.data === 'string') emit({ kind: 'output', data: message.data })
        if (message.kind === 'exit') code = message.code
        if (message.kind === 'failed') failed()
      })
      // stdio is ignored and IPC is the only channel. If a worker reports
      // a spawn failure and disconnects while the close request is in
      // flight, Node can deliver exit without a subsequent close. Failed
      // forks can instead report close without an exit.
      let finished = false
      const finish = () => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        failed()
        emit({ kind: 'exit', code })
        if (this.live === run) this.live = null
        resolveClose()
      }
      child.once('exit', finish)
      child.once('close', finish)
      this.send(run, { action: 'open', root, cols, rows }).catch(failed)
      const shell = await started.finally(() => clearTimeout(timer))
      ensure()
      if (this.live !== run || run.closing) throw expired()
      run.ready = true
      return { id: run.id, shell }
    } catch (error) {
      await this.close(run)
      throw error
    }
  }

  close(run) {
    if (!run.child) {
      if (this.live === run) this.live = null
      return Promise.resolve()
    }
    if (!run.closing) {
      run.closing = true
      this.send(run, { action: 'close' }).catch(() => { if (run.child.connected) run.child.disconnect() })
      const deadline = setTimeout(() => run.child.kill('SIGKILL'), 5000)
      run.closed.finally(() => clearTimeout(deadline))
    }
    return run.closed
  }

  async retire(id) {
    if (this.live?.sessionId === id) await this.close(this.live)
  }
}

module.exports = { StudioTerminal }
