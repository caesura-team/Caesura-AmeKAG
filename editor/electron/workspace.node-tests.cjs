const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { StudioProjects } = require('./projects.cjs')
const { WorkspaceWorker } = require('./workspace.cjs')

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'Caesura 项目 '))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const one = path.join(root, '小说 一')
  const two = path.join(root, '小说 二')
  const userData = path.join(root, 'profile')
  await fs.mkdir(one)
  await fs.mkdir(two)
  return { one, two, userData }
}

test('creating a first KAG file asks the engine to reselect the entry and preserves acknowledged creation on a refresh fault', async t => {
  const { one, userData } = await fixture(t)
  const documents = ['entry.lua']
  const projects = new StudioProjects(userData, root => ({
    async request(method, params) {
      if (method === 'workspace.info') {
        if (documents.length > 2) throw new Error('refresh unavailable')
        return { root, name: '项目', entry: documents.at(-1), documents: documents.slice() }
      }
      assert.equal(method, 'document.create')
      documents.push(params.path)
      return { ...params, revision: 'a'.repeat(64) }
    },
    async close() {},
  }))
  t.after(() => projects.dispose())
  const { sessionId } = await projects.open(one)
  const first = await projects.createDocument(sessionId, 'story.ks', '*start\n')
  assert.equal(first.entry, 'story.ks')
  assert.equal(projects.require(sessionId).workspace.entry, 'story.ks')
  const extra = await projects.createDocument(sessionId, 'another.ks', '*more\n')
  assert.equal(extra.path, 'another.ks')
  assert.equal(extra.entry, 'story.ks')
  assert.ok(projects.require(sessionId).workspace.documents.includes('another.ks'))
})


test('a recovered copy takes its entry guard from the active host session', async t => {
  const { one, userData } = await fixture(t)
  const writes = []
  const projects = new StudioProjects(userData, root => ({
    async request(method, params) {
      if (method === 'workspace.info') return { root, name: '短篇', entry: 'chapter.ks',
        documents: ['chapter.ks', ...writes.map(write => write.path)] }
      assert.equal(method, 'document.create')
      writes.push(params)
      return { ...params, revision: 'a'.repeat(64) }
    },
    async close() {},
  }))
  t.after(() => projects.dispose())
  const { sessionId } = await projects.open(one)
  await projects.createDocument(sessionId, 'chapter_副本.ks', '文本', true)
  assert.deepEqual(writes, [{ path: 'chapter_副本.ks', text: '文本', expectedEntry: 'chapter.ks' }])
  await assert.rejects(projects.createDocument(sessionId, 'a.ks', '文本', 'story.ks'), { code: 'INVALID_REQUEST' })
  assert.equal(writes.length, 1)
})

test('a cancelled or failed switch leaves the current project usable and success invalidates it', async (t) => {
  const { one, two, userData } = await fixture(t)
  const canonicalOne = await fs.realpath(one)
  const canonicalTwo = await fs.realpath(two)
  const closed = []
  const retired = []
  let rejectSecond = true
  const projects = new StudioProjects(userData, (root) => ({
    async request(method, params) {
      if (method === 'workspace.info') {
        if (root === canonicalTwo && rejectSecond) throw new Error('worker unavailable')
        return { root, name: path.basename(root), entry: 'story.ks', documents: ['story.ks'] }
      }
      return { path: params.path, text: '新台词', revision: 'a'.repeat(64) }
    },
    close() { closed.push(root) },
  }), async id => { retired.push(id) })
  t.after(() => projects.dispose())
  const first = await projects.open(one)
  assert.equal(await projects.open(null), null)
  await assert.rejects(projects.open(two), /worker unavailable/)
  assert.equal((await projects.read(first.sessionId, 'story.ks')).text, '新台词')
  assert.deepEqual(closed, [canonicalTwo])
  assert.deepEqual(retired, [])
  rejectSecond = false
  const second = await projects.open(two)
  assert.notEqual(first.sessionId, second.sessionId)
  await assert.rejects(projects.read(first.sessionId, 'story.ks'), { code: 'STALE_SESSION' })
  assert.deepEqual(closed, [canonicalTwo, canonicalOne])
  assert.deepEqual(retired, [first.sessionId])
  assert.deepEqual((await projects.recentProjects()).map(item => item.root), [canonicalTwo, canonicalOne])
  await projects.close(second.sessionId)
  assert.deepEqual(retired, [first.sessionId, second.sessionId])
  const last = await projects.open(one)
  await projects.dispose()
  assert.deepEqual(retired, [first.sessionId, second.sessionId, last.sessionId])
})

test('drafts survive restart and conditional clear cannot delete newer typing', async (t) => {
  const { one, userData } = await fixture(t)
  function worker(root) {
    return {
      async request() { return { root, name: path.basename(root), entry: 'story.ks', documents: ['story.ks'] } },
      close() {},
    }
  }
  const projects = new StudioProjects(userData, worker)
  const workspace = await projects.open(one)
  const draft = { path: 'story.ks', text: '新草稿\r\n', baseRevision: 'a'.repeat(64) }
  const pendingStore = projects.storeDraft(workspace.sessionId, draft)
  const pendingClear = projects.clearDraft(workspace.sessionId, draft.path, '旧草稿\r\n')
  await Promise.all([pendingStore, pendingClear])
  await projects.dispose()

  const next = new StudioProjects(userData, worker)
  t.after(() => next.dispose())
  const reopened = await next.reopen(workspace.projectId)
  assert.deepEqual(await next.loadDraft(reopened.sessionId, draft.path), draft)
  await next.clearDraft(reopened.sessionId, draft.path, draft.text)
  assert.equal(await next.loadDraft(reopened.sessionId, draft.path), null)
})

test('stdio correlates replies and passes through a typed conflict', async (t) => {
  const child = spawn(process.execPath, ['-e', [
    'const readline = require("node:readline")',
    'readline.createInterface({ input: process.stdin }).on("line", line => {',
    '  const request = JSON.parse(line)',
    '  const reply = request.method === "document.read"',
    '    ? { id: request.id, result: { text: "新😀台词\\r\\n" } }',
    '    : { id: request.id, error: { code: "REVISION_CONFLICT", message: "changed" } }',
    '  console.log(JSON.stringify(reply))',
    '})',
  ].join('\n')], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  const worker = new WorkspaceWorker(child)
  t.after(() => worker.close())
  const saved = worker.request('document.read', {})
  const conflict = worker.request('document.save', {})
  await Promise.all([
    saved.then(result => assert.equal(result.text, '新😀台词\r\n')),
    assert.rejects(conflict, { code: 'REVISION_CONFLICT', message: 'changed' }),
  ])
})

test('a document reply arriving after project switch is rejected', async (t) => {
  const { one, two, userData } = await fixture(t)
  let resolveRead
  const delayedRead = new Promise(resolve => { resolveRead = resolve })
  const projects = new StudioProjects(userData, root => ({
    async request(method) {
      if (method === 'workspace.info') {
        return { root, name: path.basename(root), entry: 'story.ks', documents: ['story.ks'] }
      }
      return delayedRead
    },
    close() {},
  }))
  t.after(() => projects.dispose())
  const first = await projects.open(one)
  const read = projects.read(first.sessionId, 'story.ks')
  await projects.open(two)
  resolveRead({ path: 'story.ks', text: 'Old story', revision: 'a'.repeat(64) })
  await assert.rejects(read, { code: 'STALE_SESSION' })
})

test('invalid protocol reply closes the owned child', async (t) => {
  const child = spawn(process.execPath, ['-e', [
    'process.stdin.once("data", () => {',
    '  console.log("unexpected log on stdout")',
    '  setInterval(() => {}, 1000)',
    '})',
  ].join('\n')], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  const worker = new WorkspaceWorker(child)
  t.after(() => worker.close())
  await assert.rejects(worker.request('workspace.info', {}), { code: 'WORKER_PROTOCOL' })
  await worker.closed
  assert.equal(child.killed, true)
})

test('refreshes the authorized document inventory without switching the project or accepting escaped paths', async t => {
  const { one, two, userData } = await fixture(t)
  let documents = ['story.ks']
  const projects = new StudioProjects(userData, root => ({
    async request() { return { root, entry: 'story.ks', name: '故事', documents } },
    close() {},
  }))
  t.after(() => projects.dispose())
  const first = await projects.open(one)
  documents = ['story.ks', '后续/new.ks']
  assert.deepEqual(await projects.refresh(first.sessionId), { ...first, documents })
  documents = ['story.ks', '../escaped.ks']
  await assert.rejects(projects.refresh(first.sessionId), { code: 'INVALID_PATH' })
  assert.deepEqual(projects.require(first.sessionId).workspace.documents, ['story.ks', '后续/new.ks'])
  documents = ['story.ks']
  await projects.open(two)
  await assert.rejects(projects.refresh(first.sessionId), { code: 'STALE_SESSION' })
})

test('starting a game rechecks the entry without authorizing an unseen or invalid manifest', async t => {
  const { one, two, userData } = await fixture(t)
  let entry = 'story.ks'
  const projects = new StudioProjects(userData, root => ({
    async request(method) {
      assert.equal(method, 'workspace.info')
      if (!entry) throw Object.assign(new Error('bad manifest'), { code: 'INVALID_ENTRY' })
      return { root, entry, name: '故事', documents: ['story.ks', 'new.ks'] }
    },
    close() {},
  }))
  t.after(() => projects.dispose())
  const first = await projects.open(one)
  entry = ''
  await assert.rejects(projects.verifyLaunch(first), { code: 'INVALID_ENTRY' })
  entry = 'new.ks'
  await assert.rejects(projects.verifyLaunch(first), { code: 'PROJECT_CHANGED' })
  assert.equal(projects.require(first.sessionId).workspace.entry, 'story.ks')
  const approved = await projects.refresh(first.sessionId)
  await projects.verifyLaunch(approved)
  await assert.rejects(projects.verifyLaunch(first), { code: 'PROJECT_CHANGED' })
  await projects.open(two)
  await assert.rejects(projects.verifyLaunch(approved), { code: 'STALE_SESSION' })
})

test('asset import uses the current session and returns only scoped paths', async (t) => {
  const { one, two, userData } = await fixture(t)
  const calls = []
  const firstAsset = { path: 'assets/bg/樱花.png', name: '樱花.png', kind: 'bg' }
  const selected = path.join(path.dirname(one), '外部素材', firstAsset.name)
  const projects = new StudioProjects(userData, root => ({
    async request(method, params) {
      calls.push({ method, params, root })
      if (method === 'workspace.info') {
        return { root, name: path.basename(root), entry: 'story.ks', documents: ['story.ks'] }
      }
      if (method === 'assets.list') return { assets: [firstAsset] }
      return firstAsset
    },
    close() {},
  }))
  t.after(() => projects.dispose())
  const first = await projects.open(one)
  assert.deepEqual(await projects.listAssets(first.sessionId), { assets: [firstAsset] })
  assert.deepEqual(await projects.importAsset(first.sessionId, selected, 'bg'), firstAsset)
  assert.deepEqual(calls.at(-1), {
    method: 'assets.import', params: { source: selected, kind: 'bg' }, root: await fs.realpath(one),
  })
  await assert.rejects(projects.importAsset(first.sessionId, selected, 'other'), { code: 'INVALID_ASSET' })
  await projects.open(two)
  await assert.rejects(projects.importAsset(first.sessionId, selected, 'bg'), { code: 'STALE_SESSION' })
  assert.equal(calls.filter(call => call.method === 'assets.import').length, 1)
})
