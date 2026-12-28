// Native Studio source control. Git receives a private, short-lived admin
// directory for status, diff, staging and commit construction. In particular,
// opening a project must never run a cleaner, hook, diff driver or fsmonitor.
const { execFile } = require('node:child_process')
const { createHash, randomUUID } = require('node:crypto')
const fs = require('node:fs/promises')
const { constants } = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const maxScript = 2 * 1024 * 1024
const maxIndex = 32 * 1024 * 1024
const maxPatch = 2 * 1024 * 1024
const maxPaths = 512
const bad = message => Object.assign(new Error(message), { code: 'SOURCE_CONTROL' })
const changed = () => bad('版本或文件已变化，请刷新后重新检查。')
const unavailable = message => ({ kind: 'unavailable', message })
const invalid = () => bad('无效的版本操作。')
const hex = /^[a-f0-9]{40}$/
const utf8 = bytes => {
  try {
    if (bytes.includes(0)) throw new Error()
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch { throw bad('无法查看二进制或非 UTF-8 文件。') }
}
const fields = Object.freeze({
  status: [], diff: ['revision', 'path', 'staged'], scenes: ['revision', 'path', 'staged'], stage: ['revision', 'path'],
  unstage: ['revision', 'path'], review: ['revision', 'message'], commit: ['ticket'],
})

function scriptName(name) {
  return typeof name === 'string' && name.length <= 4096 && /\.(ksn?|lua)$/i.test(name) &&
    name.split('/').every(segment => segment && !segment.startsWith('.') &&
      !/[\\:\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(segment))
}

function validate(input) {
  if (!input || typeof input.action !== 'string' || !Object.hasOwn(fields, input.action)) throw invalid()
  const keys = fields[input.action]
  if (Object.keys(input).length !== keys.length + 1 || !keys.every(key => Object.hasOwn(input, key))) throw invalid()
  if (keys.includes('revision') && (typeof input.revision !== 'string' || !/^[a-f0-9]{64}$/.test(input.revision))) throw invalid()
  if (keys.includes('path') && !scriptName(input.path)) throw invalid()
  if (keys.includes('staged') && typeof input.staged !== 'boolean') throw invalid()
  if (keys.includes('message') && (typeof input.message !== 'string' || !input.message.trim() ||
      input.message.length > 4096 || !input.message.isWellFormed() || input.message.includes('\0'))) throw invalid()
  if (keys.includes('ticket') && typeof input.ticket !== 'string') throw invalid()
}

async function inspect(name) {
  try { return await fs.lstat(name) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
}

async function regular(file, limit, optional = false) {
  const stat = await inspect(file)
  if (optional && !stat) return
  if (!stat?.isFile() || stat.nlink !== 1) throw bad('不支持重定向或非普通文件。')
  if (stat.size > limit) throw bad('文件过大，请使用外部 Git 客户端检查。')
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const current = await handle.stat()
    if (current.ino !== stat.ino || current.dev !== stat.dev || current.size !== stat.size) throw changed()
    const bytes = await handle.readFile()
    if (bytes.length !== stat.size) throw changed()
    return bytes
  } finally { await handle.close() }
}

// Never let PATH or Windows' executable search resolve git from a project.
async function client(root, env) {
  const win = process.platform === 'win32'
  const candidates = (env.PATH ?? env.Path ?? '').split(path.delimiter)
  if (win && env.ProgramFiles) candidates.push(path.join(env.ProgramFiles, 'Git', 'cmd'))
  if (!win) candidates.push('/usr/bin', '/usr/local/bin', '/opt/homebrew/bin')
  for (const directory of candidates) {
    if (!path.isAbsolute(directory) || (win && /^[\\/]{2}/.test(directory))) continue
    const file = await fs.realpath(path.join(directory, win ? 'git.exe' : 'git')).catch(() => null)
    if (!file) continue
    const relative = path.relative(root, file)
    if (!path.isAbsolute(relative) && !relative.startsWith('..' + path.sep)) continue
    if (await fs.access(file, constants.X_OK).then(() => true, () => false)) return file
  }
}

function requestGit(binary, cwd, env, ensure, args, input, allowOne = false, limit = maxPatch) {
  ensure()
  return new Promise((resolve, reject) => {
    const child = execFile(binary, args, {
      cwd, env, shell: false, windowsHide: true, timeout: 15000, maxBuffer: limit, encoding: 'buffer',
    }, (error, stdout) => {
      if (error && !(allowOne && error.code === 1)) {
        // stderr may contain arbitrary configuration, file contents or private paths.
        return reject(bad(error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
          ? 'Git 结果超过显示限制，请在外部客户端中查看。'
          : 'Git 无法完成操作。请检查仓库状态、访问权限和 Git 版本。'))
      }
      resolve(stdout)
    })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}

const diffFlags = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--ignore-submodules=none']
const newline = buffer => utf8(buffer).replace(/\r?\n$/, '')
const scriptsOnly = '仅支持以工程目录为根的普通本地 Git 仓库。'
const restricted = '存在自定义 Git 配置、过滤器或仓库操作，仅供查看。'
const configKey = '^(user\\.(name|email)|core\\.(filemode|autocrlf|ignorecase|eol|safecrlf|hookspath|attributesfile|excludesfile|symlinks|splitindex|sparsecheckout)|commit\\.gpgsign|hook\\..+\\.event)$'

async function checkStorage(dir, branch) {
  for (const entry of await fs.readdir(path.join(dir, 'objects'), { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw bad(scriptsOnly)
  }
  if (!branch) return
  if (branch.split('/').some(part => !part || part.startsWith('.') || /[\s\\:"\x00-\x1f]/.test(part))) throw bad(scriptsOnly)
  for (const location of ['logs/HEAD', 'refs/heads/' + branch, 'logs/refs/heads/' + branch]) {
    const parts = location.split('/')
    let target = dir
    for (const part of parts) {
      target = path.join(target, part)
      const entry = await inspect(target)
      if (!entry) break
      if (entry.isSymbolicLink() || (entry.isFile() && entry.nlink !== 1)) throw bad(scriptsOnly)
    }
  }
}

class Repository {
  constructor(binary, workspace, temp, env, ensure) {
    this.root = workspace.root
    this.dir = path.join(this.root, '.git')
    this.temp = temp
    this.ensure = ensure
    this.documents = new Set(workspace.documents)
    const clean = Object.fromEntries(Object.entries(env).filter(([key]) => !/^GIT_/i.test(key)))
    Object.assign(clean, { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1',
      GIT_NO_REPLACE_OBJECTS: '1', GIT_LITERAL_PATHSPECS: '1', LC_ALL: 'C' })
    const commands = ['--no-pager', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=' + path.join(temp, 'hooks'),
      '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', '-c', 'protocol.allow=never', '-c', 'core.quotePath=false']
    // Only query plain metadata on the actual repository. The sole write
    // here is the final compare-and-swap of a reviewed local branch ref.
    this.metadata = (args, input, allowOne) => requestGit(binary, temp, clean, ensure,
      [...(args[0] === 'config' ? ['--no-pager'] : commands), '-C', this.root, ...args], input, allowOne)
    const isolated = { ...clean, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(temp, 'isolated-config'),
      GIT_DIR: temp, GIT_WORK_TREE: this.root, GIT_OBJECT_DIRECTORY: path.join(this.dir, 'objects') }
    const options = []
    this.setting = (key, value) => options.push('-c', key + '=' + value)
    this.git = (args, input, allowOne) => requestGit(binary, temp, isolated, ensure,
      [...commands, ...options, '-C', this.root, ...args], input, allowOne)
  }

  async prepare() {
    const file = name => path.join(this.dir, name)
    for (const name of ['objects', 'refs', 'refs/heads', 'objects/info', 'info', 'hooks']) {
      const item = await inspect(file(name))
      if (item && !item.isDirectory()) throw bad(scriptsOnly)
    }
    for (const name of ['config', 'HEAD', 'packed-refs']) {
      const item = await inspect(file(name))
      if (item && !item.isFile()) throw bad(scriptsOnly)
    }
    for (const name of ['commondir', 'objects/info/alternates', 'objects/info/http-alternates']) {
      if (await inspect(file(name))) throw bad(scriptsOnly)
    }
    const keys = (await this.metadata(['config', '--local', '--no-includes', '--list', '--name-only', '-z']))
      .toString().toLowerCase().split('\0')
    if (keys.some(key => /^(?:include(?:if)?\.|extensions\.|core\.worktree$)/.test(key))) throw bad(scriptsOnly)
    if (keys.some(key => /^(?:filter\.|hook\.|diff\.external$|diff\..+\.(command|textconv)$|core\.fsmonitor$)/.test(key))) {
      this.readOnly = restricted
    }
    const top = newline(await this.metadata(['rev-parse', '--show-toplevel']))
    if (path.relative(this.root, top)) throw bad(scriptsOnly)
    const config = new Map()
    const values = await this.metadata(['config', '-z', '--get-regexp', configKey], undefined, true)
    for (const row of values.toString().split('\0')) {
      if (!row) continue
      const split = row.indexOf('\n')
      config.set(row.slice(0, split).toLowerCase(), row.slice(split + 1))
    }
    for (const key of ['core.filemode', 'core.autocrlf', 'core.ignorecase', 'core.eol', 'core.safecrlf', 'core.symlinks']) {
      const value = config.get(key)?.toLowerCase()
      if (value && /^(?:true|false|yes|no|on|off|1|0|input|warn|native|lf|crlf)$/.test(value)) this.setting(key, value)
    }
    if (config.has('core.splitindex') || config.has('core.sparsecheckout')) throw bad(scriptsOnly)
    if (config.has('core.attributesfile') || config.has('core.excludesfile') || await inspect(file('info/attributes'))) this.readOnly = restricted
    if (config.has('core.hookspath') || [...config.keys()].some(key => key.startsWith('hook.')) ||
        ((await inspect(file('hooks'))) && (await fs.readdir(file('hooks'))).some(name => !name.endsWith('.sample')))) {
      this.readOnly = '此仓库使用自定义钩子，请使用外部 Git 客户端暂存和提交。'
    }
    if (!/^(?:false|off|0|no)$/i.test(config.get('commit.gpgsign') ?? 'false')) {
      this.commitBlocked = '此仓库要求提交签名，请在外部 Git 客户端提交。'
    }
    for (const name of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-apply', 'rebase-merge',
      'sequencer', 'BISECT_LOG', 'info/sparse-checkout', 'index.lock']) {
      if (await inspect(file(name))) this.readOnly = restricted
    }
    this.author = { name: config.get('user.name'), email: config.get('user.email') }
    if (!Object.values(this.author).every(value => value && !/[\r\n<>]/.test(value))) {
      this.commitBlocked = '请先在 Git 中设置自己的 user.name 和 user.email。'
    }
    const head = newline(await regular(file('HEAD'), 4096))
    this.branch = head.startsWith('ref: refs/heads/') ? head.slice(16) : null
    await checkStorage(this.dir, this.branch)
    if (!this.branch) {
      if (!hex.test(head)) throw bad(scriptsOnly)
      this.commitBlocked = '当前未检出本地分支。'
    }
    this.head = newline(await this.metadata(['rev-parse', '--verify', '--quiet', 'HEAD'], undefined, true)) || null
    if (this.head && !hex.test(this.head)) throw bad(scriptsOnly)
    this.index = await regular(file('index'), maxIndex, true)
    await Promise.all(['refs', 'info', 'hooks'].map(name => fs.mkdir(path.join(this.temp, name))))
    await fs.writeFile(path.join(this.temp, 'HEAD'), (this.head || 'ref: refs/heads/empty') + '\n')
    if (this.index) {
      const copy = path.join(this.temp, 'index')
      await fs.writeFile(copy, this.index)
      // A newly written index would mask same-tick, same-size file edits.
      // Preserve the real index timestamp, rounded down, so Git keeps its
      // own racy-clean stat check for files edited right after a stage.
      const mtime = Math.floor((await fs.stat(file('index'))).mtimeMs / 1000)
      await fs.utimes(copy, mtime, mtime)
    }
    const exclude = await regular(file('info/exclude'), maxScript, true)
    if (exclude) await fs.writeFile(path.join(this.temp, 'info/exclude'), exclude)
  }

  async disk(name) {
    const file = path.join(this.root, name)
    if (path.relative(this.root, file).split(path.sep).join('/') !== name) throw invalid()
    const resolved = await fs.realpath(file)
    if (path.relative(file, resolved)) throw bad('不支持跳转到其他位置的文件。')
    return regular(file, maxScript)
  }

  async status() {
    const report = await this.git(['status', '--porcelain=v2', '-z', '--no-renames', '-uall',
      '--ignore-submodules=all', '--no-ahead-behind'])
    const hash = createHash('sha256').update(JSON.stringify([this.branch, this.head])).update(this.index ?? '').update(report)
    const working = [], staged = []
    let hiddenWorking = 0, hiddenStaged = 0
    this.rows = new Map()
    for (const record of report.toString().split('\0')) {
      if (!record) continue
      const row = /^1 (.)(.) (\S+) ([0-7]+) ([0-7]+) ([0-7]+) ([0-9a-f]+) ([0-9a-f]+) ([\s\S]+)$/.exec(record)
      // Unmerged v2 records contain three index stages and one worktree
      // mode. Keep the repository locked even when the path is not exposed.
      const merge = /^u (DD|AU|UD|UA|DU|AA|UU) (\S+) ([0-7]{6}) ([0-7]{6}) ([0-7]{6}) ([0-7]{6}) ([0-9a-f]{40}) ([0-9a-f]{40}) ([0-9a-f]{40}) ([\s\S]+)$/.exec(record)
      if (merge) this.readOnly = '存在未解决的 Git 冲突。请在外部客户端完成合并并刷新。'
      if (!row && !merge && !record.startsWith('? ')) {
        this.readOnly = '请先在 Git 中处理冲突或特殊索引。'
        hiddenStaged++
        continue
      }
      const name = row ? row[9] : merge ? merge[10] : record.slice(2)
      const x = row ? row[1] : '.', y = row ? row[2] : merge ? 'U' : '?'
      const deleted = merge ? merge[6] === '000000' : y === 'D' || (x === 'D' && y === '.')
      const modes = row ? row.slice(4, 7) : merge ? merge.slice(3,7) : []
      const shown = scriptName(name) && !name.includes('\ufffd') && (deleted || this.documents.has(name)) &&
        modes.every(mode => ['000000', '100644', '100755'].includes(mode))
      if (!shown) {
        if (x !== '.') hiddenStaged++
        if (y !== '.') hiddenWorking++
        continue
      }
      if (this.rows.size >= maxPaths) throw bad('脚本变更过多，请在 Git 中分批处理。')
      if (x !== '.') staged.push({ path: name, status: x })
      if (y !== '.') working.push({ path: name, status: y, ...(merge && {conflict:merge[1]}) })
      if (!deleted && y !== '.') {
        const stat = await fs.lstat(path.join(this.root, name), { bigint: true })
        hash.update([stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':'))
      }
      const old = this.rows.get(name) ?? {}
      this.rows.set(name, { ...old, ...(row && { original:row[7], indexed:row[8], mode:row[4] }),
        ...(merge && {original:merge[7],ours:merge[8],theirs:merge[9],conflict:merge[1]}),
        untracked:!row && !merge, deleted })
    }
    if (hiddenStaged) this.commitBlocked = '暂存区含有未在此列出的文件，请先在外部 Git 中处理。'
    this.report = { kind: 'status', revision: hash.digest('hex'), head: this.head, branch: this.branch,
      working, staged, hiddenWorking, hiddenStaged, readOnly: this.readOnly, commitBlocked: this.commitBlocked }
    return this.report
  }

  async patch(name, staged) {
    const group = staged ? this.report.staged : this.report.working
    const item = group.find(entry => entry.path === name)
    if (!item) throw changed()
    if (item.status === '?') {
      const text = utf8(await this.disk(name))
      const lines = text.replace(/\n$/, '').split('\n')
      return text ? '@@ -0,0 +1,' + lines.length + ' @@\n+' + lines.join('\n+') + '\n' : ''
    }
    const patch = utf8(await this.git(['diff', ...diffFlags, ...(staged ? ['--cached'] : []), '--', name]))
    if (/^Binary files /m.test(patch)) throw bad('暂不支持二进制差异。')
    if (!patch) throw changed()
    return patch
  }

  async scenes(name, staged) {
    const group = staged ? this.report.staged : this.report.working
    if (!/\.ksn?$/i.test(name) || !group.some(item => item.path === name)) throw changed()
    const row = this.rows.get(name)
    const blob = async oid => {
      if (!oid || /^0{40}$/.test(oid)) return ''
      if (!hex.test(oid)) throw invalid()
      // Only read the blob Git just reported. A caller can never supply a
      // revision expression, external diff driver, filename or config here.
      return utf8(await this.git(['cat-file','blob',oid]))
    }
    const before = await blob(staged || row.conflict ? row.original : row.indexed)
    const after = staged ? await blob(row.indexed) : row.deleted ? '' : utf8(await this.disk(name))
    const sides = row.conflict ? {
      conflict:row.conflict,ours:await blob(row.ours),theirs:await blob(row.theirs),
    } : {}
    const revision = this.report.revision
    await this.checkCurrent()
    if ((await this.status()).revision !== revision) throw changed()
    return {kind:'scenes',path:name,staged,revision,before,after,...sides}
  }

  async checkCurrent() {
    await checkStorage(this.dir, this.branch)
    const index = await regular(path.join(this.dir, 'index'), maxIndex, true)
    if (this.index ? !index?.equals(this.index) : index) throw changed()
    const head = newline(await regular(path.join(this.dir, 'HEAD'), 4096))
    if (head !== (this.branch ? 'ref: refs/heads/' + this.branch : this.head)) throw changed()
    const oid = newline(await this.metadata(['rev-parse', '--verify', '--quiet', 'HEAD'], undefined, true))
    if (oid !== (this.head ?? '')) throw changed()
  }

  async indexLock(action) {
    this.ensure()
    // Respect Git's own index lock. Publish exactly the Git-generated index
    // only if no other application has replaced the one used by the panel.
    const lock = path.join(this.dir, 'index.lock')
    const handle = await fs.open(lock, 'wx', 0o600)
    let published = false
    try {
      await this.checkCurrent()
      await action(async bytes => {
        await handle.writeFile(bytes)
        await handle.sync()
        await handle.close()
        this.ensure()
        await fs.rename(lock, path.join(this.dir, 'index'))
        published = true
      })
    } finally {
      await handle.close()
      if (!published) await fs.unlink(lock)
    }
  }

  async stage(name, remove) {
    if (this.readOnly) throw bad(this.readOnly)
    const row = this.rows.get(name)
    const group = remove ? this.report.staged : this.report.working
    const item = group.find(entry => entry.path === name)
    if (!row || !item) throw changed()
    let disk
    if (remove) {
      const mode = row.mode === '000000' ? '0' : row.mode
      await this.git(['update-index', '-z', '--index-info'], mode + ' ' + row.original + '\t' + name + '\0')
    } else {
      if (item.status !== 'D') {
        disk = await this.disk(name)
        utf8(disk)
        const attrs = (await this.git(['check-attr', '-z', 'filter', '--', name])).toString().split('\0')
        if (!['unspecified', 'unset'].includes(attrs[2])) throw bad(restricted)
      }
      await this.git(['add', '--', name])
      // "git add" opens the path again. Check the private index against the
      // original bytes, including Git's own path-specific EOL conversion.
      // A transient save followed by undo must never stage the intervening file.
      const record = await this.git(['ls-files', '--stage', '-z', '--', name])
      if (disk) {
        const oid = newline(await this.git(['hash-object', '--path=' + name, '--stdin'], disk))
        if (!hex.test(oid) || !['100644', '100755'].some(mode =>
          record.equals(Buffer.from(mode + ' ' + oid + ' 0\t' + name + '\0')))) throw changed()
      } else if (record.length) throw changed()
    }
    const prepared = await regular(path.join(this.temp, 'index'), maxIndex)
    await this.indexLock(async publish => {
      if (!remove && (disk ? !disk.equals(await this.disk(name)) : await inspect(path.join(this.root, name)))) throw changed()
      await publish(prepared)
    })
  }

  async review(message) {
    if (!this.report.staged.length) throw bad('暂存区为空。')
    if (this.readOnly || this.commitBlocked) throw bad(this.readOnly || this.commitBlocked)
    // The reviewed list must account for every changed path, even submodules
    // and non-script paths omitted from the normal sidebar.
    const names = (await this.git(['diff', '--cached', ...diffFlags, '--name-only', '-z'])).toString().split('\0')
    const shown = new Set(this.report.staged.map(item => item.path))
    if (names.length !== shown.size + 1 || names.pop() !== '' || names.some(name => !shown.delete(name))) throw changed()
    const patch = utf8(await this.git(['diff', '--cached', ...diffFlags]))
    if (!patch || /^Binary files /m.test(patch)) throw bad('暂存区含有无法完整预览的差异，请使用外部 Git 客户端。')
    const revision = this.report.revision
    return { kind: 'review', message, revision, patch, ticket: randomUUID(), files: names }
  }

  async commit(review) {
    if (review.revision !== this.report.revision || review.patch !== (await this.review(review.message)).patch) throw changed()
    const tree = newline(await this.git(['write-tree']))
    if (!hex.test(tree)) throw invalid()
    this.setting('user.name', this.author.name)
    this.setting('user.email', this.author.email)
    const item = newline(await this.git(['commit-tree', tree, ...(this.head ? ['-p', this.head] : []), '-F', '-'], review.message + '\n'))
    if (!hex.test(item)) throw invalid()
    // The index, HEAD target and expected parent are checked before updating
    // a local branch. This transaction cannot write to the remote.
    await this.indexLock(async () => {
      const ref = 'refs/heads/' + this.branch
      await this.metadata(['update-ref', '--no-deref', '-m', 'commit: Caesura Studio', ref, item,
        this.head || '0'.repeat(40)])
    })
  }
}

class SourceControl {
  constructor({ env = process.env } = {}) {
    this.env = env
    this.sessions = new Map()
  }

  async available(root) {
    return !!(await client(root, this.env))
  }

  async retire(id) {
    const session = this.sessions.get(id)
    if (session) {
      session.closed = true
      await session.queue
      this.sessions.delete(id)
    }
  }

  async request(workspace, input, current = () => {}) {
    validate(input)
    current()
    const { sessionId, root } = workspace
    const session = this.sessions.get(sessionId) ?? { root, queue: Promise.resolve(), closed: false }
    if (session.closed || session.root !== root) throw changed()
    this.sessions.set(sessionId, session)
    const ensure = () => {
      if (session.closed) throw changed()
      current()
    }
    const work = session.queue.then(async () => {
      ensure()
      try {
        const result = await this.run(session, workspace, input, ensure)
        ensure()
        return result
      } catch (error) {
        ensure()
        if (error.code === 'SOURCE_CONTROL') throw error
        throw bad('无法访问 Git 仓库，请确认文件权限并刷新。')
      }
    })
    session.queue = work.catch(() => {})
    return work
  }

  async run(session, workspace, input, ensure) {
    const { root } = workspace
    const action = input.action
    const reviewed = session.review
    if (action !== 'diff' && action !== 'scenes') session.review = null
    if (action === 'commit' && (!reviewed || reviewed.ticket !== input.ticket)) throw changed()
    if (!path.isAbsolute(root) || /^[\\/]{2}/.test(root) || path.relative(root, await fs.realpath(root)) ||
        !(await inspect(path.join(root, '.git')))?.isDirectory()) return unavailable(scriptsOnly)
    const binary = await client(root, this.env)
    if (!binary) return unavailable('请安装 Git 并重新启动 Studio。')
    const parent = await fs.realpath(os.tmpdir())
    const temporary = await fs.mkdtemp(path.join(parent, 'caesura-git-'))
    try {
      const repo = new Repository(binary, workspace, temporary, this.env, ensure)
      await repo.prepare()
      const status = await repo.status()
      if (action === 'status') return status
      if (action !== 'commit' && input.revision !== status.revision) throw changed()
      if (action === 'scenes') return await repo.scenes(input.path,input.staged)
      if (action === 'diff') {
        const patch = await repo.patch(input.path, input.staged)
        return { kind: 'diff', path: input.path, staged: input.staged, patch }
      }
      if (action === 'review') {
        const review = await repo.review(input.message.trim())
        session.review = review
        return review
      }
      if (action === 'commit') await repo.commit(reviewed)
      else await repo.stage(input.path, action === 'unstage')
    } finally {
      if (path.dirname(temporary) === parent && path.basename(temporary).startsWith('caesura-git-')) {
        await fs.rm(temporary, { recursive: true, force: true })
      }
    }
    return this.run(session, workspace, { action: 'status' }, ensure)
  }
}

module.exports = { SourceControl }
