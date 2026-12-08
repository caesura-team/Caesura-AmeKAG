const path = require('node:path')

const maxReply = 16 * 1024 * 1024
const timeoutMs = 15000

function studioError(code, message) {
  return Object.assign(new Error(message), { code })
}

class WorkspaceWorker {
  constructor(child, { runtime = false } = {}) {
    this.child = child
    this.runtime = runtime
    this.receivingRuntime = false
    this.nextId = 0
    this.pending = new Map()
    this.buffer = ''
    this.stderr = ''
    this.failure = null
    this.closing = false
    this.closed = new Promise(resolve => {
      child.once('close', (code) => {
        this.fail(studioError('WORKER_EXITED',
          this.stderr.trim() || 'The project service exited (' + code + ').'))
        resolve()
      })
    })
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => this.consume(chunk))
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', chunk => { this.stderr = (this.stderr + chunk).slice(-2048) })
    child.on('error', error => this.terminate(studioError('WORKER_FAILED', error.message)))
    child.stdin.on('error', error => this.terminate(studioError('WORKER_FAILED', error.message)))
  }

  async request(method, params = {}) {
    if (this.failure) throw this.failure
    const id = ++this.nextId
    const request = JSON.stringify({ id, method, params }) + '\n'
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.terminate(studioError('WORKER_TIMEOUT', 'The project service did not finish ' + method + '.'))
      }, timeoutMs)
      this.pending.set(id, { timer, resolve, reject })
      try {
        this.child.stdin.write(request)
      } catch (error) {
        this.terminate(studioError('WORKER_FAILED', error.message))
      }
    })
  }

  consume(chunk) {
    if (this.failure) return
    this.buffer += chunk
    let newline = this.buffer.indexOf('\n')
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline)
      this.buffer = this.buffer.slice(newline + 1)
      this.receive(line)
      if (this.failure) return
      newline = this.buffer.indexOf('\n')
    }
    if (this.buffer.length > maxReply) this.protocolError()
  }

  receive(line) {
    if (Buffer.byteLength(line) > maxReply) return this.protocolError()
    // The runtime writes a startup banner before handing stdout to RPC.
    if (this.runtime && !this.receivingRuntime && !line.startsWith('{')) return
    let reply
    try { reply = JSON.parse(line) } catch { return this.protocolError() }
    if (this.runtime) {
      this.receivingRuntime = true
      if (reply?.event === 'log') return
    }
    const client = this.pending.get(reply?.id)
    if (!client) return this.protocolError()

    if (reply.error && typeof reply.error.code === 'string' && typeof reply.error.message === 'string') {
      client.reject(studioError(reply.error.code, reply.error.message))
    } else if (this.runtime && typeof reply.error === 'string') {
      client.reject(studioError(reply.code || 'PREVIEW_FAILED', reply.error))
    } else if (this.runtime && !Object.hasOwn(reply, 'error')) {
      client.resolve(reply)
    } else if (Object.hasOwn(reply, 'result') && !Object.hasOwn(reply, 'error')) {
      client.resolve(reply.result)
    } else {
      return this.protocolError()
    }
    clearTimeout(client.timer)
    this.pending.delete(reply.id)
  }

  protocolError() {
    this.terminate(studioError('WORKER_PROTOCOL', 'The project service sent an invalid response.'))
  }

  fail(error) {
    if (this.failure) return
    this.failure = error
    for (const client of this.pending.values()) {
      clearTimeout(client.timer)
      client.reject(error)
    }
    this.pending.clear()
  }

  terminate(error) {
    this.fail(error)
    if (!this.closing) {
      this.closing = true
      this.child.kill('SIGKILL')
    }
  }

  async close() {
    this.fail(studioError('STALE_SESSION', 'This project session has closed.'))
    if (this.closing) return this.closed
    this.closing = true
    this.child.stdin.end()
    const timeout = setTimeout(() => this.child.kill('SIGKILL'), 1250)
    try { await this.closed } finally { clearTimeout(timeout) }
  }
}

function engineCandidates(resourcesPath, editorRoot, packaged, developmentOverride, platform = process.platform) {
  const binary = platform === 'win32' ? 'CaesuraAmeKAG.exe' : 'CaesuraAmeKAG'
  const bundled = [
    path.join(resourcesPath, 'engine', binary),
    path.join(resourcesPath, 'engine', 'CaesuraAmeKAG.app', 'Contents', 'MacOS', binary),
  ]
  if (packaged) return bundled
  return [
    developmentOverride,
    path.join(editorRoot, '..', 'build', 'Debug', binary),
    path.join(editorRoot, '..', 'build', 'Release', binary),
    path.join(editorRoot, '..', 'build', binary),
    ...bundled,
  ].filter(Boolean)
}

module.exports = { WorkspaceWorker, engineCandidates, studioError }
