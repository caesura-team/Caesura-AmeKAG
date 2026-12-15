const assert = require('node:assert/strict')
const { spawn, spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { StudioProjects } = require('./projects.cjs')
const { WorkspaceWorker } = require('./workspace.cjs')

const hash = text => createHash('sha256').update(text).digest('hex')
const source = '\uFEFF*start\r\n[ch text="暴雨 🌧"]\r\n[end]\r\n'
const chapter = '第二章.ks'

test('draft membership is private to this project, bounded and cannot direct a read outside it',async t=>{
  const {projects,prior,original}=await fixture(t)
  const related=['story.ks',chapter]
  await projects.storeDraft(prior.sessionId,{...original,related})
  assert.deepEqual((await projects.loadDraft(prior.sessionId,original.path)).related,related)
  for (const invalid of [['story.ks','../foreign.ks'],['story.ks','new.ks'],[chapter],['story.ks','story.ks']]) {
    await assert.rejects(projects.storeDraft(prior.sessionId,{...original,related:invalid}),{code:'INVALID_PATH'})
  }
  assert.deepEqual((await projects.loadDraft(prior.sessionId,original.path)).related,related)
})

test('opens unresolved transactions for reading only and checks for new journals on old sessions', async t => {
  const { old, profile } = await fixture(t)
  let checked = 0
  const tx = { recover: async () => { checked++; throw Object.assign(Error('保留原件'),{code:'TEXT_RECOVERY_REQUIRED'}) } }
  const projects = new StudioProjects(profile,worker,undefined,undefined,tx)
  t.after(() => projects.dispose())
  const opened = await projects.open(old)
  assert.equal(checked,0)
  const dir = path.join(old,'.caesura-studio-transaction')
  await fs.mkdir(dir)
  await assert.rejects(projects.save(opened.sessionId,'story.ks','oops',hash(source)),{code:'TEXT_RECOVERY_REQUIRED'})
  const next = await projects.open(old)
  assert.equal(checked,1)
  assert.equal(next.recovery?.blocked,true)
  assert.equal((await projects.read(next.sessionId,'story.ks')).text,source)
  await assert.rejects(projects.verifyLaunch(next),{code:'TEXT_RECOVERY_REQUIRED'})
  await fs.rmdir(dir)
  await assert.rejects(projects.save(next.sessionId,'story.ks','oops',hash(source)),{code:'TEXT_RECOVERY_REQUIRED'})
  assert.equal((await projects.open(old)).recovery,undefined)
})

test('saves a whole set against the pinned folder and refreshes the entry revision', async t => {
  const { old, profile } = await fixture(t)
  const tx = { commit: async (folder, changes) => {
    assert.equal(folder.root, old)
    assert.ok(folder.folderId)
    for (const row of changes) await fs.writeFile(path.join(folder.root,row.path),row.text)
    return {status:'committed',files:changes.map(row => ({path:row.path,revision:hash(row.text)}))}
  } }
  const projects = new StudioProjects(profile,worker,undefined,undefined,tx)
  t.after(() => projects.dispose())
  const {sessionId} = await projects.open(old)
  const edits = [{path:'story.ks',text:'one',expectedRevision:hash(source)},
    {path:chapter,text:'two',expectedRevision:hash('[end]\n')}]
  await assert.rejects(projects.saveBatch(sessionId,[{...edits[0],path:'other.ks'}]),{code:'INVALID_PATH'})
  await assert.rejects(projects.saveBatch('expired',edits),{code:'STALE_SESSION'})
  assert.equal((await projects.saveBatch(sessionId,edits)).files.length,2)
  assert.equal(projects.require(sessionId).entryRevision,hash('one'))
})

async function writeProject(root) {
  await fs.mkdir(root)
  await fs.writeFile(path.join(root, 'caesura.project.json'), JSON.stringify({ name: '同名短篇', entry: 'story.ks' }))
  await fs.writeFile(path.join(root, 'story.ks'), source)
  await fs.writeFile(path.join(root, chapter), '[end]\n')
}

// Only the worker transport is substituted. The project, profile and all draft
// files are real. Repeat the core handoff with the native worker when provided.
function worker(root) {
  return {
    async request(method, params) {
      if (method === 'workspace.info') {
        const manifest = JSON.parse(await fs.readFile(path.join(root, 'caesura.project.json'), 'utf8'))
        return { root, ...manifest, documents: ['story.ks', chapter] }
      }
      assert.ok(['document.read', 'document.save'].includes(method))
      const file = path.join(root, params.path)
      if (method === 'document.save') await fs.writeFile(file, params.text)
      const text = await fs.readFile(file, 'utf8')
      return { path: params.path, text, revision: hash(text) }
    },
    async close() {},
  }
}

async function fixture(t, factory = worker) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'Studio 重定位 ')))
  const profile = path.join(base, 'profile')
  const old = path.join(base, '原稿')
  const moved = path.join(base, '搬迁后')
  const other = path.join(base, '另一份')
  const projects = new StudioProjects(profile, factory)
  t.after(async () => {
    await projects.dispose()
    await fs.rm(base, { recursive: true, force: true })
  })
  await writeProject(old)
  await writeProject(other)
  const prior = await projects.open(old)
  const entry = await projects.read(prior.sessionId, prior.entry)
  const original = { path: 'story.ks', text: source + '; 草稿', baseRevision: entry.revision }
  const secondary = { path: chapter, text: '第二章的草稿', baseRevision: hash('[end]\n') }
  return { projects, profile, prior, old, moved, other, original, secondary }
}

test('recents disambiguate names, expose no private metadata and never create a missing folder', async t => {
  const { projects, prior, old, moved, other } = await fixture(t)
  const current = await projects.open(other)
  await fs.rename(old, moved)
  assert.deepEqual(await projects.recentProjects(), [
    { name: prior.name, projectId: current.projectId, root: other, missing: false },
    { name: prior.name, projectId: prior.projectId, root: old, missing: true },
  ])
  assert.equal(await projects.recentDirectory(current.projectId), other)
  await assert.rejects(projects.recentDirectory(other), { code: 'NOT_FOUND' })
  await assert.rejects(projects.recentDirectory(prior.projectId), { code: 'PROJECT_OPEN_FAILED' })
  await assert.rejects(projects.reopen(prior.projectId), { code: 'PROJECT_OPEN_FAILED' })
  await assert.rejects(fs.stat(old), { code: 'ENOENT' })
  assert.equal(projects.require(current.sessionId).workspace, current)
})

async function handoff(t, factory) {
  const { projects, profile, prior, old, moved, other, original, secondary } = await fixture(t, factory)
  for (const draft of [original, secondary]) await projects.storeDraft(prior.sessionId, draft)
  const current = await projects.open(other)
  await fs.rename(old, moved)
  const recentBefore = await fs.readFile(projects.recentFile)
  const prompts = []
  for (const response of [false, 'yes']) {
    const cancelled = await projects.relocate(prior.projectId, moved, async event => {
      prompts.push(event)
      return response
    })
    assert.equal(cancelled, null)
    assert.deepEqual(await fs.readFile(projects.recentFile), recentBefore)
    assert.equal(projects.require(current.sessionId).workspace, current)
  }
  assert.deepEqual(prompts[0], {
    name: prior.name, oldRoot: old, newRoot: moved, draftCount: 2, verified: true,
  })
  const result = await projects.relocate(prior.projectId, moved, async () => true)
  assert.equal(result.projectId, hash(moved))
  assert.equal(result.root, moved)
  assert.equal(result.entry, prior.entry)
  assert.equal((await projects.read(result.sessionId, result.entry)).text, source)
  assert.equal(await fs.readFile(path.join(moved, 'story.ks'), 'utf8'), source)
  assert.deepEqual(await projects.loadDraft(result.sessionId, original.path), original)
  assert.deepEqual(await projects.loadDraft(result.sessionId, secondary.path), secondary)
  await assert.rejects(projects.reopen(prior.projectId), { code: 'NOT_FOUND' })
  assert.throws(() => projects.require(current.sessionId), { code: 'STALE_SESSION' })
  await projects.close(result.sessionId)
  await projects.ensureFreshCopyDestination(old)
  await writeProject(old)
  const newProject = await projects.open(old)
  assert.equal(await projects.loadDraft(newProject.sessionId, original.path), null)
  await projects.dispose()
  const next = new StudioProjects(profile, factory || worker)
  try {
    const reopened = await next.reopen(result.projectId)
    assert.deepEqual(await next.loadDraft(reopened.sessionId, secondary.path), secondary)
  } finally {
    await next.dispose()
  }
}

test('opening a published project checks the original folder before changing the active workspace', async t => {
  const { projects, prior, other } = await fixture(t)
  const stat = await fs.stat(other, { bigint: true })
  const published = hash(stat.dev + ':' + stat.ino)
  await fs.rename(other, other + '-published')
  await writeProject(other)
  await assert.rejects(projects.openPublished(other, published), { code: 'CREATED_NOT_OPENED' })
  assert.equal(projects.require(prior.sessionId).workspace, prior)
  assert.equal((await projects.recentProjects()).length, 1)
  const real = await projects.openPublished(other + '-published', published)
  assert.equal(real.root, other + '-published')
})

test('confirmed relocation transfers checked drafts once and releases the old path for reuse', t => handoff(t))

if (process.env.CAESURA_TEST_ENGINE) test('native workspace verifies entry and both draft revisions over a restart', t => {
  const engineRoot = path.resolve(process.env.CAESURA_TEST_ENGINE)
  const executable = path.join(engineRoot, process.platform === 'win32' ? 'CaesuraAmeKAG.exe' : 'CaesuraAmeKAG')
  return handoff(t, root => new WorkspaceWorker(spawn(executable, ['--studio-workspace', root], {
    cwd: engineRoot, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  })))
})

test('legacy recents require explicit unverified confirmation without opening a guessed project', async t => {
  const { projects, prior, old, moved } = await fixture(t)
  await projects.close(prior.sessionId)
  const legacy = [{ name: prior.name, root: old, projectId: prior.projectId }]
  await fs.writeFile(projects.recentFile, JSON.stringify(legacy))
  await fs.rename(old, moved)
  await assert.rejects(projects.relocate(old, moved, async () => true), { code: 'NOT_FOUND' })
  assert.equal(await projects.relocate(prior.projectId, null, () => assert.fail()), null)
  const result = await projects.relocate(prior.projectId, moved, async event => {
    assert.equal(event.verified, false)
    return true
  })
  assert.equal(result.root, moved)
})

test('a different project occupying the old directory cannot acquire the original drafts', async t => {
  const { projects, prior, old, moved, original } = await fixture(t)
  await projects.storeDraft(prior.sessionId, original)
  await projects.close(prior.sessionId)
  await fs.rename(old, moved)
  await writeProject(old)
  await assert.rejects(projects.recentDirectory(prior.projectId), { code: 'PROJECT_OPEN_FAILED' })
  await assert.rejects(projects.reopen(prior.projectId), { code: 'PROJECT_OPEN_FAILED' })
  await assert.rejects(projects.relocate(prior.projectId, moved, () => assert.fail()), { code: 'PROJECT_CHANGED' })
  await assert.rejects(projects.open(old), { code: 'DRAFT_EXISTS' })
  assert.equal(projects.active, null)
})

test('an identical template cannot inherit drafts after the original falls off the recent list', async t => {
  const { projects, prior, old, moved, original, profile } = await fixture(t)
  await projects.storeDraft(prior.sessionId, original)
  const draft = projects.draftFile(prior.sessionId, prior.entry)
  const snapshot = await fs.readFile(draft)
  for (let index = 0; index < 12; index++) {
    const another = path.join(path.dirname(old), '工程 ' + index)
    await writeProject(another)
    await projects.open(another)
  }
  assert.equal((await projects.recentProjects()).some(row => row.projectId === prior.projectId), false)
  await projects.dispose()
  await fs.rename(old, moved)
  await writeProject(old)
  const next = new StudioProjects(profile, worker, undefined, () => assert.fail('Known ownership cannot be bypassed'))
  t.after(() => next.dispose())
  await assert.rejects(next.open(old), { code: 'DRAFT_EXISTS' })
  assert.equal(next.active, null)
  assert.deepEqual(await fs.readFile(draft), snapshot)
  await fs.rename(old, old + '-unrelated')
  await fs.rename(moved, old)
  const restored = await next.open(old)
  assert.deepEqual(await next.loadDraft(restored.sessionId, prior.entry), original)
})

test('the active path and launch are rechecked before trusting a worker with a stale handle', async t => {
  const { projects, prior, old, moved } = await fixture(t)
  assert.equal(await projects.activeDirectory(prior.sessionId), old)
  await fs.rename(old, moved)
  await writeProject(old)
  const request = t.mock.method(projects.require(prior.sessionId).worker, 'request')
  await assert.rejects(projects.activeDirectory(prior.sessionId), { code: 'PROJECT_OPEN_FAILED' })
  await assert.rejects(projects.verifyLaunch(prior), { code: 'PROJECT_OPEN_FAILED' })
  assert.equal(request.mock.calls.length, 0)
})

test('a copy dialog pins its initial directory even if recents now describe a replacement at the same path', async t => {
  const { projects, prior, old, moved } = await fixture(t)
  const pending = await projects.recentSource(prior.projectId)
  assert.equal(await pending.check(), old)
  await projects.close(prior.sessionId)
  await fs.rename(old, moved)
  await writeProject(old)
  const newProject = await projects.open(old)
  assert.equal(newProject.projectId, prior.projectId)
  assert.equal(await projects.recentDirectory(prior.projectId), old)
  await assert.rejects(pending.check(), { code: 'PROJECT_OPEN_FAILED' })
})

test('legacy S02 draft upgrade is opt-in, checks the selected identity again and preserves rejected bytes', async t => {
  const { projects, prior, old, moved, original, other, profile } = await fixture(t)
  const file = projects.draftFile(prior.sessionId, prior.entry)
  await projects.dispose()
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify(original))
  await fs.writeFile(projects.recentFile, JSON.stringify([{ name: prior.name, root: old, projectId: prior.projectId }]))
  let accept = false
  const next = new StudioProjects(profile, worker, undefined, async prompt => {
    assert.deepEqual(prompt, { root: old, name: prior.name, draftCount: 1 })
    if (accept === 'swap') {
      await fs.rename(old, moved)
      await writeProject(old)
      return true
    }
    return accept
  })
  t.after(() => next.dispose())
  const active = await next.open(other)
  const history = await fs.readFile(next.recentFile)
  assert.equal(await next.reopen(prior.projectId), null)
  assert.equal(next.require(active.sessionId).workspace, active)
  assert.deepEqual(await fs.readFile(next.recentFile), history)
  accept = 'swap'
  await assert.rejects(next.open(old), { code: 'PROJECT_OPEN_FAILED' })
  assert.equal(await fs.readFile(file, 'utf8'), JSON.stringify(original))
  await fs.rename(old, old + '-replacement')
  await fs.rename(moved, old)
  accept = true
  const current = await next.open(old)
  assert.deepEqual(await next.loadDraft(current.sessionId, prior.entry), original)
  assert.match(JSON.parse(await fs.readFile(file)).folderId, /^[0-9a-f]{64}$/)
  await next.dispose()
  const again = new StudioProjects(profile, worker, undefined, () => assert.fail('Already approved'))
  t.after(() => again.dispose())
  const reopened = await again.reopen(prior.projectId)
  assert.deepEqual(await again.loadDraft(reopened.sessionId, prior.entry), original)
})

test('an interrupted temporary write does not hide a completed legacy draft or move unreviewed bytes', async t => {
  const { projects, profile, prior, old, moved, original } = await fixture(t)
  const file = projects.draftFile(prior.sessionId, prior.entry)
  await projects.dispose()
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify(original))
  const incomplete = file + '.4a84e225-8ad5-4a63-96a0-a74536565e44.tmp'
  const finder = path.join(path.dirname(file), '.DS_Store')
  await fs.writeFile(incomplete, '{"text":"未写完')
  await fs.writeFile(finder, 'not a draft')
  const next = new StudioProjects(profile, worker, undefined, ({ draftCount }) => draftCount === 1)
  t.after(() => next.dispose())
  const opened = await next.reopen(prior.projectId)
  assert.equal(opened.draftRemainder, true)
  assert.deepEqual(await next.loadDraft(opened.sessionId, prior.entry), original)
  await next.close(opened.sessionId)
  await fs.rename(old, moved)
  await assert.rejects(next.relocate(prior.projectId, moved, () => assert.fail()), { code: 'PROFILE_READ_FAILED' })
  await assert.rejects(next.ensureFreshCopyDestination(old), { code: 'DRAFT_EXISTS' })
  assert.equal(await fs.readFile(incomplete, 'utf8'), '{"text":"未写完')
  assert.equal(await fs.readFile(finder, 'utf8'), 'not a draft')
})

test('the previous draft survives a process exit just before publishing the upgraded file', async t => {
  const { projects, profile, prior, old, original } = await fixture(t)
  const file = projects.draftFile(prior.sessionId, prior.entry)
  await projects.dispose()
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify(original))
  const child = spawnSync(process.execPath, ['-e', `
    const [modulePath, profile, root, target] = process.argv.slice(1)
    const { StudioProjects } = require(modulePath)
    const fs = require('node:fs/promises')
    const rename = fs.rename
    fs.rename = async (from, to) => {
      if (to === target && from.endsWith('.tmp')) process.exit(86)
      return rename(from, to)
    }
    const stub = () => ({
      async request() { return { name: '同名短篇', entry: 'story.ks', documents: ['story.ks'] } },
      async close() {},
    })
    new StudioProjects(profile, stub, undefined, () => true).open(root)
  `, require.resolve('./projects.cjs'), profile, old, file], { windowsHide: true, timeout: 15000, encoding: 'utf8' })
  assert.equal(child.error, undefined)
  assert.equal(child.status, 86, child.stderr)
  assert.equal(await fs.readFile(file, 'utf8'), JSON.stringify(original))
  const backup = (await fs.readdir(path.join(profile, 'drafts'))).find(name =>
    name.startsWith('.draft-' + prior.projectId + '-' + path.basename(file)) && name.endsWith('.bak'))
  assert.ok(backup)
  assert.equal(await fs.readFile(path.join(profile, 'drafts', backup), 'utf8'), JSON.stringify(original))
  const next = new StudioProjects(profile, worker, undefined, () => true)
  t.after(() => next.dispose())
  const opened = await next.open(old)
  assert.equal(opened.draftRemainder, true)
  assert.deepEqual(await next.loadDraft(opened.sessionId, prior.entry), original)
})

test('moving across a physical copy rebinds only after the base and the location have been approved', async t => {
  const { projects, prior, old, moved, other, original } = await fixture(t)
  await projects.storeDraft(prior.sessionId, original)
  const before = JSON.parse(await fs.readFile(projects.draftFile(prior.sessionId, prior.entry)))
  await projects.close(prior.sessionId)
  await fs.rename(old, moved)
  const copied = await projects.relocate(prior.projectId, other, () => true)
  assert.deepEqual(await projects.loadDraft(copied.sessionId, prior.entry), original)
  const after = JSON.parse(await fs.readFile(projects.draftFile(copied.sessionId, prior.entry)))
  assert.notEqual(before.folderId, after.folderId)
  assert.match(after.folderId, /^[0-9a-f]{64}$/)
})

test('a second user profile sees no drafts in a copy until explicitly relocating the verified original', async t => {
  const { projects, prior, old, moved, other, original, profile } = await fixture(t)
  await projects.storeDraft(prior.sessionId, original)
  const first = projects.draftFile(prior.sessionId, original.path)
  const originalBytes = await fs.readFile(first)
  await projects.dispose()
  const nextProfile = profile + '-second-user'
  await fs.cp(profile, nextProfile, { recursive: true })
  await fs.rename(old, moved)
  const next = new StudioProjects(nextProfile, worker)
  t.after(() => next.dispose())
  const copy = await next.open(other)
  assert.equal(await next.loadDraft(copy.sessionId, prior.entry), null)
  const confirmed = await next.relocate(prior.projectId, other, ({ draftCount, verified }) =>
    draftCount === 1 && verified)
  assert.deepEqual(await next.loadDraft(confirmed.sessionId, prior.entry), original)
  assert.deepEqual(await fs.readFile(first), originalBytes)
})

test('failed rebinding rolls all draft bytes back before restoring the original path', async t => {
  const { projects, prior, old, moved, other, original, secondary } = await fixture(t)
  const originals = new Map()
  for (const draft of [original, secondary]) {
    await projects.storeDraft(prior.sessionId, draft)
    const file = projects.draftFile(prior.sessionId, draft.path)
    originals.set(file, await fs.readFile(file))
  }
  await projects.close(prior.sessionId)
  await fs.rename(old, moved)
  const target = projects.draftDirectory(hash(other))
  const rename = fs.rename
  let writes = 0
  t.mock.method(fs, 'rename', async (from, to) => {
    if (from.endsWith('.tmp') && path.dirname(to) === target && ++writes === 2) {
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    }
    return rename(from, to)
  })
  await assert.rejects(projects.relocate(prior.projectId, other, () => true), { code: 'PROFILE_WRITE_FAILED' })
  assert.equal(writes, 2)
  for (const [file, bytes] of originals) assert.deepEqual(await fs.readFile(file), bytes)
  await projects.ensureFreshCopyDestination(other)
  assert.equal((await projects.recentProjects())[0].projectId, prior.projectId)
})

for (const [reason, file, text] of [
  ['changed manifest entry', 'caesura.project.json', JSON.stringify({ name: '同名短篇', entry: chapter })],
  ['different line endings', 'story.ks', source.replaceAll('\r\n', '\n')],
  ['changed non-entry draft base', chapter, '另一份内容'],
]) {
  test('relocation refuses ' + reason + ' before prompting', async t => {
    const { projects, prior, old, moved, secondary } = await fixture(t)
    await projects.storeDraft(prior.sessionId, secondary)
    const draft = projects.draftFile(prior.sessionId, secondary.path)
    const snapshot = await fs.readFile(draft)
    await projects.close(prior.sessionId)
    await fs.rename(old, moved)
    await fs.writeFile(path.join(moved, file), text)
    await assert.rejects(projects.relocate(prior.projectId, moved, () => assert.fail()), { code: 'PROJECT_CHANGED' })
    assert.deepEqual(await fs.readFile(draft), snapshot)
    assert.equal((await projects.recentProjects())[0].projectId, prior.projectId)
  })
}

test('a saved revision replaces the original and a concurrent edit during confirmation aborts relocation', async t => {
  const { projects, prior, old, moved, other } = await fixture(t)
  const saved = await projects.save(prior.sessionId, prior.entry, source + '; 已保存', hash(source))
  const current = await projects.open(other)
  await fs.rename(old, moved)
  let prompted = false
  await assert.rejects(projects.relocate(prior.projectId, moved, async event => {
    prompted = true
    assert.equal(event.verified, true)
    await fs.writeFile(path.join(moved, prior.entry), source)
    return true
  }), { code: 'PROJECT_CHANGED' })
  assert.equal(prompted, true)
  assert.equal(projects.require(current.sessionId).workspace, current)
  await fs.writeFile(path.join(moved, prior.entry), saved.text)
  assert.equal((await projects.relocate(prior.projectId, moved, () => true)).root, moved)
})

test('a target with unrelated drafts blocks relocation and creating a fresh copy there', async t => {
  const { projects, prior, old, other, original } = await fixture(t)
  const target = await projects.open(other)
  await projects.storeDraft(target.sessionId, original)
  await projects.close(target.sessionId)
  await fs.rename(old, path.join(path.dirname(other), 'moved'))
  await assert.rejects(projects.relocate(prior.projectId, other, () => assert.fail()), { code: 'DRAFT_EXISTS' })
  await fs.rename(other, old)
  await assert.rejects(projects.ensureFreshCopyDestination(other), { code: 'DRAFT_EXISTS' })
  await assert.rejects(fs.stat(other), { code: 'ENOENT' })
})

test('failed profile publication rolls the draft directory back before reporting the error', async t => {
  const { projects, prior, old, moved, other, original } = await fixture(t)
  await projects.storeDraft(prior.sessionId, original)
  const draft = projects.draftFile(prior.sessionId, original.path)
  const snapshot = await fs.readFile(draft)
  const current = await projects.open(other)
  await fs.rename(old, moved)
  const originalHistory = await fs.readFile(projects.recentFile)
  const rename = fs.rename
  t.mock.method(fs, 'rename', async (from, to) => {
    if (to === projects.recentFile) throw Object.assign(new Error('write blocked'), { code: 'EACCES' })
    return rename(from, to)
  })
  await assert.rejects(projects.relocate(prior.projectId, moved, async () => true), { code: 'PROFILE_WRITE_FAILED' })
  assert.deepEqual(await fs.readFile(projects.recentFile), originalHistory)
  assert.deepEqual(await fs.readFile(draft), snapshot)
  assert.equal(projects.require(current.sessionId).workspace, current)
  await projects.ensureFreshCopyDestination(moved)
})

test('a new autosave while confirming is kept at the old path until explicitly reviewed', async t => {
  const { projects, prior, old, moved, original } = await fixture(t)
  await projects.storeDraft(prior.sessionId, original)
  await fs.rename(old, moved)
  const changed = { ...original, text: '确认中又写了一句' }
  await assert.rejects(projects.relocate(prior.projectId, moved, async () => {
    await projects.storeDraft(prior.sessionId, changed)
    return true
  }), { code: 'PROJECT_CHANGED' })
  assert.deepEqual(await projects.loadDraft(prior.sessionId, prior.entry), changed)
  await projects.ensureFreshCopyDestination(moved)
})

test('switching the selected directory during the prompt rejects even an identical copy', async t => {
  const { projects, prior, old, moved } = await fixture(t)
  await projects.close(prior.sessionId)
  await fs.rename(old, moved)
  await assert.rejects(projects.relocate(prior.projectId, moved, async () => {
    await fs.rename(moved, moved + '-original')
    await writeProject(moved)
    return true
  }), { code: 'PROJECT_OPEN_FAILED' })
  assert.equal((await projects.recentProjects())[0].projectId, prior.projectId)
})

test('a redirected draft directory is neither read nor migrated', async t => {
  const { projects, profile, prior, old, moved, original } = await fixture(t)
  await projects.storeDraft(prior.sessionId, original)
  const file = projects.draftFile(prior.sessionId, original.path)
  const snapshot = await fs.readFile(file)
  await projects.close(prior.sessionId)
  await fs.rename(old, moved)
  const host = path.join(profile, 'unrelated')
  await fs.rename(path.dirname(file), host)
  await fs.symlink(host, path.dirname(file), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(projects.relocate(prior.projectId, moved, () => assert.fail()), { code: 'PROFILE_READ_FAILED' })
  assert.deepEqual(await fs.readFile(path.join(host, path.basename(file))), snapshot)
  await projects.ensureFreshCopyDestination(moved)
})

test('a profile directory replaced after opening cannot redirect draft reads, writes or clearing', async t => {
  const { projects, profile, prior, original } = await fixture(t)
  await projects.storeDraft(prior.sessionId, original)
  const file = projects.draftFile(prior.sessionId, original.path)
  const saved = await fs.readFile(file)
  const outside = path.join(profile, 'other-account')
  await fs.rename(path.dirname(file), outside)
  await fs.symlink(outside, path.dirname(file), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(projects.loadDraft(prior.sessionId, prior.entry), { code: 'PROFILE_READ_FAILED' })
  await assert.rejects(projects.storeDraft(prior.sessionId, original), { code: 'PROFILE_READ_FAILED' })
  await assert.rejects(projects.clearDraft(prior.sessionId, prior.entry, original.text), { code: 'PROFILE_READ_FAILED' })
  assert.deepEqual(await fs.readFile(path.join(outside, path.basename(file))), saved)
})

test('a malformed draft cannot be transferred under an unrelated file name', async t => {
  const { projects, prior, old, moved, original } = await fixture(t)
  await projects.storeDraft(prior.sessionId, original)
  const file = projects.draftFile(prior.sessionId, original.path)
  const invalid = JSON.stringify({ ...original, path: chapter })
  await fs.writeFile(file, invalid)
  await projects.close(prior.sessionId)
  await fs.rename(old, moved)
  await assert.rejects(projects.relocate(prior.projectId, moved, () => assert.fail()), { code: 'PROFILE_READ_FAILED' })
  assert.equal(await fs.readFile(file, 'utf8'), invalid)
})

test('damaged UTF-8 in a draft is not silently decoded into a replacement character', async t => {
  const { projects, prior, old, moved, original } = await fixture(t)
  await projects.storeDraft(prior.sessionId, original)
  const file = projects.draftFile(prior.sessionId, original.path)
  const bytes = await fs.readFile(file)
  const offset = bytes.indexOf('草稿')
  assert.ok(offset > 0)
  bytes[offset] = 255
  await fs.writeFile(file, bytes)
  await projects.close(prior.sessionId)
  await fs.rename(old, moved)
  await assert.rejects(projects.relocate(prior.projectId, moved, () => assert.fail()), { code: 'PROFILE_READ_FAILED' })
  assert.deepEqual(await fs.readFile(file), bytes)
})

test('an autosave queued behind relocation cannot recreate a vacated draft folder', async t => {
  const { projects, prior, old, moved, original } = await fixture(t)
  await projects.storeDraft(prior.sessionId, original)
  await fs.rename(old, moved)
  const rename = fs.rename
  let late
  t.mock.method(fs, 'rename', async (from, to) => {
    if (to === projects.recentFile) {
      late = assert.rejects(projects.storeDraft(prior.sessionId, original), { code: 'STALE_SESSION' })
    }
    return rename(from, to)
  })
  const relocated = await projects.relocate(prior.projectId, moved, async () => true)
  assert.ok(late)
  await late
  await projects.ensureFreshCopyDestination(old)
  assert.deepEqual(await projects.loadDraft(relocated.sessionId, original.path), original)
})

test('closing Studio while the confirmation is open cannot commit a late affirmative response', async t => {
  const { projects, prior, old, moved } = await fixture(t)
  await fs.rename(old, moved)
  const before = await fs.readFile(projects.recentFile)
  let closing
  const result = await projects.relocate(prior.projectId, moved, () => {
    closing = projects.dispose()
    return true
  })
  await closing
  assert.equal(result, null)
  assert.deepEqual(await fs.readFile(projects.recentFile), before)
})
