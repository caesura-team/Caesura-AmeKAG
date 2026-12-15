const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs/promises')
const { existsSync, writeFileSync } = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { SourceControl } = require('./source-control.cjs')

async function fixture(t) {
  const parent = await fs.realpath(os.tmpdir())
  const base = await fs.mkdtemp(path.join(parent, 'Caesura SCM '))
  const root = path.join(base, '中文 工程')
  const profile = path.join(base, 'home')
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(base)), parent)
    await fs.rm(base, { recursive: true, force: true })
  })
  await Promise.all([fs.mkdir(root), fs.mkdir(profile)])
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)))
  Object.assign(env, { GIT_CONFIG_GLOBAL: path.join(profile, '.gitconfig'), GIT_CONFIG_NOSYSTEM: '1',
    HOME: profile, USERPROFILE: profile, XDG_CONFIG_HOME: profile })
  function git(...args) {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe', windowsHide: true, env }).trim()
  }
  git('init', '-q', '-b', '剧情')
  git('config', 'user.name', 'Test Author')
  git('config', 'user.email', 'test@example.invalid')
  git('config', 'core.autocrlf', 'false')
  const workspace = { sessionId: randomUUID(), root, documents: ['story.ks', '-特殊 [1] #2.ks', 'chapter/一.lua'] }
  const scm = new SourceControl({ env })
  t.after(() => scm.retire(workspace.sessionId))
  const request = (input, check) => scm.request(workspace, input, check)
  const write = async (name, data) => {
    const file = path.join(root, name)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, data)
  }
  const status = () => request({ action: 'status' })
  const stage = async name => request({ action: 'stage', path: name, revision: (await status()).revision })
  const review = async message => request({ action: 'review', message, revision: (await status()).revision })
  const diff = async (name, staged) => request({ action: 'diff', path: name, staged, revision: (await status()).revision })
  const commit = async message => request({ action: 'commit', ticket: (await review(message)).ticket })
  return { base, root, workspace, scm, git, request, write, status, stage, diff, review, commit }
}

test('scene review distinguishes HEAD, index and worktree without touching their state', async t => {
  const {root,write,git,status,request} = await fixture(t)
  const name='story.ks'
  await write(name,'*station\n原稿\n[end]\n')
  git('add','--',name)
  git('commit','-qm','fixture baseline')
  await write(name,'*station\n已暂存\n[end]\n')
  git('add','--',name)
  await write(name,'*station\n正在编辑\n[end]\n')
  const fingerprint=await fs.readFile(path.join(root,'.git','index'))
  const {revision} = await status()
  const snapshots=staged => request({action:'scenes',path:name,revision,staged})
  const stage=await snapshots(true), work=await snapshots(false)
  assert.equal(stage.before,'*station\n原稿\n[end]\n')
  assert.equal(stage.after,'*station\n已暂存\n[end]\n')
  assert.equal(work.before,stage.after)
  assert.equal(work.after,'*station\n正在编辑\n[end]\n')
  assert.deepEqual(await fs.readFile(path.join(root,'.git','index')),fingerprint)
  await write(name,'*station\n新的外部编辑\n[end]\n')
  await assert.rejects(snapshots(false))
  await assert.rejects(request({action:'scenes',path:'../outside.ks',revision,staged:false}))
  await assert.rejects(request({action:'scenes',path:name,revision,staged:false,revisionName:'origin/main'}))
})

test('exposes all three real merge versions and a locked working file, never stages or chooses a side', async t => {
  const {root,write,git,status,request,stage,review} = await fixture(t)
  const name='story.ks'
  for (const [branch,body] of [['','原稿'],['side','另一边'],['剧情','本地']]) {
    if (branch==='side') git('switch','-qc',branch)
    else if (branch) git('switch','-q',branch)
    await write(name,'*station\n'+body+'\n[end]\n')
    git('add','--',name)
    git('commit','-qm','fixture '+body)
  }
  assert.throws(() => git('merge','--no-commit','side'))
  const disk=await fs.readFile(path.join(root,name),'utf8')
  const fingerprint=await fs.readFile(path.join(root,'.git','index'))
  const view=await status()
  assert.ok(view.readOnly)
  assert.deepEqual(view.working,[{path:name,status:'U',conflict:'UU'}])
  const snapshot=await request({action:'scenes',path:name,revision:view.revision,staged:false})
  assert.equal(snapshot.before,'*station\n原稿\n[end]\n')
  assert.equal(snapshot.ours,'*station\n本地\n[end]\n')
  assert.equal(snapshot.theirs,'*station\n另一边\n[end]\n')
  assert.equal(snapshot.after,disk)
  await assert.rejects(stage(name))
  await assert.rejects(review('no'))
  assert.deepEqual(await fs.readFile(path.join(root,'.git','index')),fingerprint)
  assert.equal(await fs.readFile(path.join(root,name),'utf8'),disk)
})

test('cannot publish an intermediate version that disappeared again before the index lock', async t => {
  const { root, write, git, request, status } = await fixture(t)
  const name = 'story.ks'
  await write(name, 'original\n')
  const { revision } = await status()
  const originalOpen = fs.open
  let edited = false, reverted = false
  t.mock.method(fs, 'open', async (file, ...args) => {
    const handle = await originalOpen(file, ...args)
    if (file === path.join(root, name) && !edited) {
      const close = handle.close.bind(handle)
      handle.close = async () => {
        await close()
        edited = true
        await write(name, 'during temporary staging\n')
      }
    } else if (file === path.join(root, '.git', 'index.lock') && edited && !reverted) {
      reverted = true
      await write(name, 'original\n')
    }
    return handle
  })
  await assert.rejects(request({ action: 'stage', path: name, revision }), { code: 'SOURCE_CONTROL' })
  assert.ok(edited)
  assert.equal(git('ls-files'), '')
  assert.equal(existsSync(path.join(root, '.git/index.lock')), false)
})


test('isolated Git supports a first commit, literal names and separate index and disk versions', async t => {
  const { write, git, root, status, stage, diff, request, review, commit } = await fixture(t)
  const name = '-特殊 [1] #2.ks'
  await write(name, '*start\n第一句\n')
  await write('story.ks', '忽略的文件\n')
  await write('.gitignore', 'story.ks\n')
  await write('.env', 'SECRET=must-not-leak')
  const empty = await status()
  assert.equal(empty.kind, 'status')
  assert.equal(empty.branch, '剧情')
  assert.equal(empty.head, null)
  assert.deepEqual(empty.working.map(item => item.path), [name])
  assert.ok(!JSON.stringify(empty).includes('.env'))
  assert.match((await diff(name, false)).patch, /\+第一句/)
  const first = await stage(name)
  assert.deepEqual(first.staged.map(item => item.path), [name])
  assert.equal(git('show', ':' + name), '*start\n第一句')
  const undone = await request({ action: 'unstage', path: name, revision: first.revision })
  assert.equal(undone.staged.length, 0)
  assert.equal(await fs.readFile(path.join(root, name), 'utf8'), '*start\n第一句\n')
  await stage(name)
  const checked = await review('开场')
  assert.equal(checked.kind, 'review')
  assert.match(checked.patch, /第一句/)
  assert.equal(git('rev-list', '--all'), '')
  await request({ action: 'commit', ticket: checked.ticket })
  assert.equal(git('log', '-1', '--format=%s'), '开场')
  assert.equal(git('log', '-1', '--format=%an'), 'Test Author')
  await assert.rejects(request({ action: 'commit', ticket: checked.ticket }))
  await write(name, '*start\n第二句\n')
  await stage(name)
  await write(name, '*start\n第三句\n')
  assert.match((await diff(name, true)).patch, /-第一句\n\+第二句/)
  assert.match((await diff(name, false)).patch, /-第二句\n\+第三句/)
  const final = await commit('保存第二句')
  assert.equal(final.staged.length, 0)
  assert.equal(final.working[0].path, name)
  assert.equal(git('show', 'HEAD:' + name), '*start\n第二句')
  assert.equal(git('rev-list', '--count', 'HEAD'), '2')
})

test('stale review or disk, unreviewed staged content and a competing index lock abort without touching HEAD', async t => {
  const { root, write, git, status, stage, request, review } = await fixture(t)
  await write('story.ks', 'A')
  const stale = await status()
  await write('story.ks', 'B')
  await assert.rejects(request({ action: 'stage', path: 'story.ks', revision: stale.revision }))
  assert.equal(git('ls-files'), '')
  await stage('story.ks')
  const approved = await review('第一句')
  await write('story.ks', 'C')
  git('add', 'story.ks')
  await assert.rejects(request({ action: 'commit', ticket: approved.ticket }))
  assert.equal(git('rev-list', '--all'), '')
  await write('other.txt', 'private')
  git('add', 'other.txt')
  const mixed = await status()
  assert.ok(mixed.hiddenStaged > 0)
  assert.ok(!JSON.stringify(mixed).includes('other.txt'))
  await assert.rejects(review('拒绝提交隐藏变更'))
  await write('.git/index.lock', 'busy')
  await assert.rejects(request({ action: 'unstage', path: 'story.ks', revision: mixed.revision }))
  assert.equal(await fs.readFile(path.join(root, '.git/index.lock'), 'utf8'), 'busy')
  assert.equal(git('show', ':story.ks'), 'C')
})

test('never runs configured filters, external diff, fsmonitor or hooks; refuses unsafe writes', async t => {
  const { root, write, git, status, stage, diff, review } = await fixture(t)
  await write('story.ks', 'A\n')
  git('add', 'story.ks')
  git('commit', '-qm', 'base')
  await write('story.ks', 'B\n')
  await write('.gitattributes', '*.ks filter=custom diff=custom\n')
  for (const key of ['filter.custom.clean', 'diff.custom.command', 'diff.custom.textconv', 'core.fsmonitor']) {
    git('config', key, 'touch should-not-exist')
  }
  await write('.git/hooks/pre-commit', '#!/bin/sh\ntouch should-not-exist\n')
  await fs.chmod(path.join(root, '.git/hooks/pre-commit'), 0o755)
  const result = await status()
  assert.ok(result.readOnly)
  assert.match((await diff('story.ks', false)).patch, /\+B/)
  await assert.rejects(stage('story.ks'))
  await assert.rejects(review('test'))
  await assert.rejects(fs.stat(path.join(root, 'should-not-exist')), { code: 'ENOENT' })
})

test('rejects unknown operations, arbitrary paths, invalid text and files outside a self-contained project repository', async t => {
  const { base, scm, workspace, write, request, status, stage } = await fixture(t)
  await write('story.ks', Buffer.from([0, 3, 255]))
  const { revision } = await status()
  await assert.rejects(request({ action: 'push' }))
  await assert.rejects(request({ action: 'status', executable: 'git' }))
  await assert.rejects(request({ action: 'commit', ticket: randomUUID() }))
  for (const name of ['../other.ks', 'C:/story.ks', 'other.ks', '.git/config', ':!story.ks', 'story.ks\0']) {
    await assert.rejects(request({ action: 'diff', path: name, staged: false, revision }))
  }
  await assert.rejects(stage('story.ks'))
  await assert.rejects(request({ action: 'diff', path: 'story.ks', staged: false, revision }))
  const separate = { ...workspace, root: base, sessionId: randomUUID() }
  assert.equal((await scm.request(separate, { action: 'status' })).kind, 'unavailable')
  await fs.writeFile(path.join(base, '.git'), 'gitdir: ' + workspace.root)
  assert.equal((await scm.request(separate, { action: 'status' })).kind, 'unavailable')
  await scm.retire(separate.sessionId)
  await assert.rejects(request({ action: 'status' }, () => { throw new Error('expired') }), /expired/)
})

test('commit requires identity and protects repositories with existing commit hooks', async t => {
  const { write, git, stage, review } = await fixture(t)
  await write('story.ks', 'A')
  await stage('story.ks')
  git('config', '--unset', 'user.email')
  await assert.rejects(review('no identity'))
  git('config', 'user.email', 'test@example.invalid')
  await write('.git/hooks/pre-commit', '#!/bin/sh\nexit 1\n')
  await assert.rejects(review('has custom hooks'))
  assert.equal(git('rev-list', '--all'), '')
})

test('a saved file changed while staging cannot publish a stale script', async t => {
  const { root, git, request, write, status } = await fixture(t)
  await write('story.ks', 'first draft')
  const { revision } = await status()
  let edited = false
  await assert.rejects(request({ action: 'stage', revision, path: 'story.ks' }, () => {
    if (!edited && existsSync(path.join(root, '.git/index.lock'))) {
      edited = true
      writeFileSync(path.join(root, 'story.ks'), 'other draft')
    }
  }))
  assert.equal(edited, true)
  assert.equal(git('ls-files'), '')
  assert.equal(existsSync(path.join(root, '.git/index.lock')), false)
})

test('hook policy and detached checkouts cannot be silently bypassed', async t => {
  const { write, git, status, stage, review } = await fixture(t)
  await write('story.ks', 'first')
  await stage('story.ks')
  git('config', 'core.hooksPath', 'custom')
  assert.ok((await status()).readOnly)
  await assert.rejects(review('hook policy'))
  git('config', '--unset', 'core.hooksPath')
  git('config', 'hook.custom.event', 'pre-commit')
  git('config', 'hook.custom.command', 'exit 1')
  assert.ok((await status()).readOnly)
  await assert.rejects(review('hook policy'))
  git('config', '--remove-section', 'hook.custom')
  git('config', 'commit.gpgSign', 'true')
  await assert.rejects(review('signature policy'))
  git('config', 'commit.gpgSign', 'false')
  git('commit', '-qm', 'base')
  git('switch', '--detach', '-q')
  await write('story.ks', 'new')
  const view = await status()
  assert.equal(view.branch, null)
  assert.ok(view.commitBlocked)
})

test('primary object repository and index references stay inside the project', async t => {
  const { write, status, root, base } = await fixture(t)
  await write('story.ks', 'one')
  const external = path.join(base, 'outside')
  await fs.mkdir(external)
  const redirected = path.join(root, '.git/objects/ff')
  await fs.symlink(external, redirected, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(status())
  assert.deepEqual(await fs.readdir(external), [])
})

test('unstaging a tracked change restores the parent blob while keeping the edited script', async t => {
  const { write, git, root, stage, request, diff, status } = await fixture(t)
  const name = 'chapter/一.lua'
  await write(name, 'return 7\n')
  git('add', '--', name)
  git('commit', '-qm', 'base')
  await write(name, 'return 12\n')
  const staged = await stage(name)
  const after = await request({ action: 'unstage', path: name, revision: staged.revision })
  assert.equal(after.staged.length, 0)
  assert.equal(git('show', ':' + name), 'return 7')
  assert.equal(await fs.readFile(path.join(root, name), 'utf8'), 'return 12\n')
  assert.match((await diff(name, false)).patch, /\+return 12/)
  await fs.unlink(path.join(root, name))
  assert.equal((await status()).working[0].status, 'D')
  assert.equal((await stage(name)).staged[0].status, 'D')
  await assert.rejects(fs.stat(path.join(root, name)), { code: 'ENOENT' })
})

test('retiring a session before publication preserves the index and releases the owned lock', async t => {
  const { root, git, request, write, status } = await fixture(t)
  await write('story.ks', 'third draft')
  const { revision } = await status()
  let current = true
  await assert.rejects(request({ action: 'stage', revision, path: 'story.ks' }, () => {
    if (existsSync(path.join(root, '.git/index.lock'))) current = false
    if (!current) throw new Error('retired')
  }), /retired/)
  assert.equal(current, false)
  assert.equal(git('ls-files'), '')
  assert.equal(existsSync(path.join(root, '.git/index.lock')), false)
})
