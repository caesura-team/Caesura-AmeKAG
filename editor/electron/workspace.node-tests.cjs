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

test('a cancelled or failed switch leaves the current project usable and success invalidates it', async (t) => {
  const { one, two, userData } = await fixture(t)
  const canonicalOne = await fs.realpath(one)
  const canonicalTwo = await fs.realpath(two)
  const closed = []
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
  }))
  t.after(() => projects.dispose())
  const first = await projects.open(one)
  assert.equal(await projects.open(null), null)
  await assert.rejects(projects.open(two), /worker unavailable/)
  assert.equal((await projects.read(first.sessionId, 'story.ks')).text, '新台词')
  assert.deepEqual(closed, [canonicalTwo])
  rejectSecond = false
  const second = await projects.open(two)
  assert.notEqual(first.sessionId, second.sessionId)
  await assert.rejects(projects.read(first.sessionId, 'story.ks'), { code: 'STALE_SESSION' })
  assert.deepEqual(closed, [canonicalTwo, canonicalOne])
  assert.deepEqual((await projects.recentProjects()).map(item => item.root), [canonicalTwo, canonicalOne])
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
