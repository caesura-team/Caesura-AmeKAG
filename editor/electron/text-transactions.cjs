const { spawn } = require('node:child_process')
const { createHash, randomBytes } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { studioError } = require('./workspace.cjs')
const { directory } = require('./recent-projects.cjs')

const marker = '.caesura-studio-transaction'
const credential = 'studio-text-transactions.key'
const hex = /^[a-f0-9]{64}$/u
const maxFile = 2 * 1024 * 1024
const maxBatch = 32 * 1024 * 1024
const maxWire = 64 * 1024 * 1024
const maxReply = 1024 * 1024
const hash = text => createHash('sha256').update(text).digest('hex')
const pending = () => studioError('TEXT_RECOVERY_REQUIRED',
  '多文件保存尚待核对。请先备份整个工程，保留 .caesura-studio-transaction 下的日志和 01.old、01.new 等副本。' +
  '请用原电脑的 Studio 用户配置重新打开。若日志来自其他工程或已损坏，请核对全部文稿后再继续。')
const failed = () => studioError('WRITE_FAILED', '未能核对保存结果。请保留文稿，检查文件权限、磁盘空间后重新打开工程。')
const toolsMissing = () => studioError('TOOLS_NOT_FOUND', '无法启动多文件保存工具，请检查 Studio 安装和工具体检结果。')
const profileFailure = () => studioError('PROFILE_WRITE_FAILED', '无法使用本机恢复凭据。请检查 Studio 用户配置目录权限及磁盘空间，保留原有凭据。')

async function hasPendingTransaction(root) {
  try {
    await fs.lstat(path.join(root, marker))
    return true
  } catch (error) {
    // A redirect, an unreadable marker or a damaged transaction is not clean.
    return error.code !== 'ENOENT'
  }
}

function validPath(relative) {
  return typeof relative === 'string' && relative.isWellFormed() && Buffer.byteLength(relative) <= 4096 &&
    /\.(ksn?|lua)$/iu.test(relative) && !/[\\:\u0000-\u001f]/u.test(relative) &&
    relative.split('/').every(part => part && !part.startsWith('.'))
}

function snapshot(changes) {
  const invalid = () => studioError('INVALID_REQUEST', '请核对文稿、修订和有效的 UTF-8 文本，最多选择 50 个文件。')
  if (!Array.isArray(changes) || changes.length < 1 || changes.length > 50) throw invalid()
  let bytes = 0
  const seen = new Set()
  return Array.from(changes, change => {
    const { path: relative, text, expectedRevision } = change || {}
    if (!validPath(relative)) {
      if (!change) throw invalid()
      throw studioError('INVALID_PATH', '请选择工程内普通的 .Ksn 或 .lua 文件。')
    }
    if (seen.has(relative) || typeof text !== 'string' || !text.isWellFormed() || text.includes('\0') ||
        typeof expectedRevision !== 'string' || !hex.test(expectedRevision)) throw invalid()
    const size = Buffer.byteLength(text)
    bytes += size
    if (size > maxFile || bytes > maxBatch) {
      throw studioError('TOO_LARGE', '每份文稿最多 2 MiB，本次新文本总计最多 32 MiB。')
    }
    seen.add(relative)
    // Do not retain a mutable renderer request while waiting for filesystem IO.
    return { path: relative, text, expectedRevision }
  })
}

// The signing key belongs to the host profile. Never load it from a project,
// create it during recovery, pass it in argv, or include it in a reply.
async function profileKey(userData, root, create) {
  try {
    const home = await fs.realpath(userData)
    const relative = path.relative(root, home)
    if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)) throw profileFailure()
    const file = path.join(home, credential)
    if (create) {
      let writer
      try {
        writer = await fs.open(file, 'wx', 0o600)
        await writer.writeFile(randomBytes(32))
        await writer.sync()
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
      } finally {
        await writer?.close()
      }
    }
    const info = await fs.lstat(file, { bigint: true })
    if (!info.isFile() || info.nlink !== 1n || info.size !== 32n ||
        (process.platform !== 'win32' && ((info.mode & 0o077n) !== 0n || info.uid !== BigInt(process.getuid())))) {
      throw profileFailure()
    }
    const reader = await fs.open(file, 'r')
    try {
      const opened = await reader.stat({ bigint: true })
      if (opened.ino !== info.ino || opened.dev !== info.dev || opened.nlink !== 1n) throw profileFailure()
      const secret = Buffer.alloc(33)
      if ((await reader.read(secret, 0, secret.length, 0)).bytesRead !== 32) throw profileFailure()
      return secret.subarray(0, 32).toString('hex')
    } finally {
      await reader.close()
    }
  } catch {
    throw create ? profileFailure() : pending()
  }
}

function receipt(code, output, changes) {
  let reply
  try { reply = JSON.parse(output) } catch { throw failed() }
  if (code === 1 && reply?.ok === false && typeof reply.code === 'string' && /^[A-Z_]{1,48}$/u.test(reply.code) &&
      typeof reply.message === 'string' && reply.message.length <= 8192) {
    throw studioError(reply.code, reply.message)
  }
  if (code !== 0 || reply?.ok !== true || !['clean', 'committed', 'rolled_back'].includes(reply.status) ||
      !Array.isArray(reply.files) || reply.files.length > 50 ||
      (reply.status === 'clean') !== (reply.files.length === 0)) throw failed()
  const expected = changes && new Map(changes.map(item => [item.path, hash(item.text)]))
  if (expected && (reply.status !== 'committed' || expected.size !== reply.files.length)) throw failed()
  const seen = new Set()
  const files = reply.files.map(row => {
    if (!validPath(row?.path) || seen.has(row.path) || typeof row.revision !== 'string' ||
        !hex.test(row.revision) || (expected && expected.get(row.path) !== row.revision)) throw failed()
    seen.add(row.path)
    return { path: row.path, revision: row.revision }
  })
  return { status: reply.status, files }
}

async function worker(python, engineRoot, script, request) {
  const input = Buffer.from(JSON.stringify(request))
  if (input.length > maxWire) throw studioError('TOO_LARGE', '本次文稿传输超过 64 MiB，请拆分后重试。')
  const child = spawn(python, ['-I', '-B', '-S', '-X', 'utf8', script], {
    cwd: engineRoot, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
  })
  return new Promise((resolve, reject) => {
    const chunks = []
    let bytes = 0
    let error
    function abort() {
      error ??= failed()
      child.kill()
    }
    const timer = setTimeout(abort, 120000)
    child.once('error', () => { error = toolsMissing() })
    child.stdin.on('error', () => { error ??= failed() })
    child.stdout.on('error', abort)
    child.stdout.on('data', chunk => {
      bytes += chunk.length
      if (bytes > maxReply) abort()
      else chunks.push(chunk)
    })
    child.once('close', code => {
      clearTimeout(timer)
      if (error) return reject(error)
      try { resolve(receipt(code, Buffer.concat(chunks).toString('utf8'), request.changes)) }
      catch (cause) { reject(cause) }
    })
    child.stdin.end(input)
  })
}

class TextTransactions {
  constructor(engineRoot, python, userData) {
    this.engineRoot = engineRoot
    this.python = python
    this.userData = userData
    this.busy = false
  }

  commit(workspace, changes) { return this.run('commit', workspace, changes) }
  recover(workspace) { return this.run('recover', workspace) }

  async run(op, { root, folderId }, input) {
    if (this.busy) throw studioError('TEXT_TRANSACTION_BUSY', '请等待当前多文件保存或恢复结束后重试。')
    this.busy = true
    try {
      const commit = op === 'commit'
      const changes = commit ? snapshot(input) : undefined
      const exists = await hasPendingTransaction(root)
      if (!commit && !exists) return { status: 'clean', files: [] }
      if (commit && exists) throw pending()
      const current = await directory(root)
      if (!folderId || current.folderId !== folderId || current.root !== root) {
        throw studioError('PROJECT_CHANGED', '工程目录已变更。请先保留本地文稿并重新打开工程。')
      }
      const script = this.engineRoot && path.join(this.engineRoot, 'scripts', 'studio_text_transaction.py')
      if (!script || !this.python || !path.isAbsolute(script) || !path.isAbsolute(this.python) ||
          !(await fs.stat(this.python).catch(() => null))?.isFile() || !(await fs.stat(script).catch(() => null))?.isFile()) {
        throw commit ? toolsMissing() : pending()
      }
      const key = await profileKey(this.userData, root, commit)
      try {
        const result = await worker(this.python, this.engineRoot, script, { schema: 1, op, root, folderId, key, changes })
        if (await hasPendingTransaction(root)) throw pending()
        return result
      } catch (error) {
        if (error.code === 'TEXT_RECOVERY_REQUIRED' || error.code === 'TEXT_TRANSACTION_BUSY') throw error
        if (!commit || await hasPendingTransaction(root)) throw pending()
        throw error
      }
    } finally {
      this.busy = false
    }
  }
}

module.exports = { TextTransactions, hasPendingTransaction }
