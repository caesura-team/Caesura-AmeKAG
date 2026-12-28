const assert = require('node:assert/strict')
const { execFileSync, spawn } = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { directory, digest } = require('./recent-projects.cjs')
const { StudioProjects } = require('./projects.cjs')
const { StudioGameTasks } = require('./game-tasks.cjs')
const { WorkspaceWorker } = require('./workspace.cjs')

async function fixture(t, options = {}) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'Studio Ksn 章节 ')))
  const source = path.join(base, '原稿')
  const target = source + '-Ksn'
  const profile = path.join(base, 'profile')
  const active = path.join(base, '其他工程')
  const text = '\ufeff*start\r\n[ch text="雪。"]\r\n'
  for (const folder of [active, source]) await fs.mkdir(folder)
  await fs.writeFile(path.join(active, 'story.Ksn'), 'ok')
  await fs.writeFile(path.join(source, 'story.ks'), text)
  const calls = []
  const closed = []
  // Only the native worker and Python process are substituted. Real directory
  // identities, draft files and recent project records go through Studio.
  const worker = options.worker ?? (root => ({
    async request(method) {
      assert.equal(method, 'workspace.info')
      const documents = (await fs.readdir(root)).filter(item => /\.(ksn?|lua)$/i.test(item))
      return { name: path.basename(root), entry: documents[0], documents }
    },
    async close() { closed.push(root) },
  }))
  const convert = async (folder, destination, parentId, ...extra) => {
    const file = (await fs.lstat(folder.root)).isFile()
    assert.equal(folder.folderId, (await directory(file ? path.dirname(folder.root) : folder.root)).folderId)
    assert.equal(parentId, (await directory(path.dirname(destination))).folderId)
    calls.push({ from: folder.root, to: destination })
    if (options.convert) return options.convert(folder, destination, parentId, ...extra)
    if (calls.length === 1) {
      await fs.mkdir(destination)
      await fs.writeFile(path.join(destination, 'story.Ksn'), text)
    }
    return { ok: true, folderId: (await directory(destination)).folderId }
  }
  const projects = new StudioProjects(profile, worker, undefined, undefined, options.transactions, convert)
  t.after(async () => {
    await projects.dispose()
    await fs.rm(base, { recursive: true, force: true })
  })
  return { base, source, target, text, active, worker, profile, calls, projects, closed }
}

test('opens the .Ksn copy, not the original, and reuses the edited destination on repeat open', async t => {
  const { source, target, text, active, calls, projects, closed } = await fixture(t)
  const prior = await projects.open(active)
  assert.deepEqual(calls, [])
  const result = await projects.open(source)
  assert.equal(result.root, target)
  assert.equal(result.entry, 'story.Ksn')
  assert.equal(result.imported?.source, source)
  assert.equal(result.imported?.draftCount, 0)
  assert.deepEqual(calls, [{ from: source, to: target }])
  assert.ok(closed.includes(source))
  assert.throws(() => projects.require(prior.sessionId), { code: 'STALE_SESSION' })
  await fs.writeFile(path.join(target, 'story.Ksn'), 'edited')
  assert.equal((await projects.open(source)).root, target)
  assert.equal((await projects.reopen(result.projectId)).root, target)
  assert.equal(calls.length, 2)
  assert.equal(await fs.readFile(path.join(target, 'story.Ksn'), 'utf8'), 'edited')
  assert.equal(await fs.readFile(path.join(source, 'story.ks'), 'utf8'), text)
  assert.deepEqual(await fs.readdir(source), ['story.ks'])
})

test('reopening an old recent keeps owner-pinned drafts intact and accessible only to that session', async t => {
  const { source, target, active, profile, worker, projects, text } = await fixture(t)
  const old = new StudioProjects(profile, worker)
  const previous = await old.open(source)
  await old.storeDraft(previous.sessionId, { path: 'story.ks', text: 'draft', baseRevision: digest(text) })
  const folder = old.draftDirectory(previous.projectId)
  const file = path.join(folder, digest('story.ks') + '.json')
  const snapshot = await fs.readFile(file)
  await fs.writeFile(path.join(folder, 'draft.tmp'), 'interrupted')
  await old.dispose()
  const opened = await projects.reopen(previous.projectId)
  assert.equal(opened.root, target)
  assert.equal(opened.imported.draftCount, 1)
  assert.equal(opened.imported.draftRemainder, true)
  assert.equal(await projects.originalDrafts(opened.sessionId), folder)
  assert.equal(await projects.loadDraft(opened.sessionId, 'story.Ksn'), null)
  await projects.open(active)
  await assert.rejects(projects.originalDrafts(opened.sessionId), { code: 'STALE_SESSION' })
  assert.deepEqual(await fs.readFile(file), snapshot)
  assert.equal(await fs.readFile(path.join(folder, 'draft.tmp'), 'utf8'), 'interrupted')
})

test('imports a picked .ks as a new sibling project and leaves selection cancellation inert', async t => {
  const { base, projects, calls, text } = await fixture(t)
  const file = path.join(base, '春日.KS')
  await fs.writeFile(file, text)
  assert.equal(await projects.importScript(null), null)
  const opened = await projects.importScript(file)
  assert.equal(opened.root, path.join(base, '春日-Ksn'))
  assert.deepEqual(calls, [{ from: file, to: opened.root }])
  assert.equal(await fs.readFile(file, 'utf8'), text)
  await assert.rejects(projects.importScript(path.join(base, '春日.lua')), { code: 'INVALID_PATH' })
  assert.equal(calls.length, 1)
})

test('never recovers a pending text transaction into a legacy source or replaces the prior session', async t => {
  let recover = 0
  const { projects, source, active, calls } = await fixture(t, { transactions: { recover: async () => { recover++ } } })
  const before = await projects.open(active)
  await fs.mkdir(path.join(source, '.caesura-studio-transaction'))
  await assert.rejects(projects.open(source), { code: 'TEXT_RECOVERY_REQUIRED' })
  assert.equal(recover, 0)
  assert.deepEqual(calls, [])
  assert.equal(projects.require(before.sessionId).workspace.root, active)
})

test('rejects a collision, leaves both folders intact, and does not switch away from an active project', async t => {
  const { projects, source, target, active, text } = await fixture(t, {
    convert: async () => { throw Object.assign(Error('collision'), { code: 'PROJECT_EXISTS' }) },
  })
  const current = await projects.open(active)
  await fs.mkdir(target)
  await fs.writeFile(path.join(target, 'story.Ksn'), 'unrelated')
  await assert.rejects(projects.open(source), { code: 'PROJECT_EXISTS' })
  assert.equal(projects.require(current.sessionId).workspace.root, active)
  assert.equal(await fs.readFile(path.join(target, 'story.Ksn'), 'utf8'), 'unrelated')
  assert.equal(await fs.readFile(path.join(source, 'story.ks'), 'utf8'), text)
})

test('does not bind the session to a replacement folder after the importer returns', async t => {
  const { projects, source, target } = await fixture(t, {
    convert: async (_folder, out) => {
      await fs.mkdir(out)
      const { folderId } = await directory(out)
      await fs.rename(out, out + '.moved')
      await fs.mkdir(out)
      await fs.writeFile(path.join(out, 'story.Ksn'), 'other')
      return { ok: true, folderId }
    },
  })
  await assert.rejects(projects.open(source), { code: 'PROJECT_CHANGED' })
  assert.equal(projects.active, null)
  assert.deepEqual(await projects.recentProjects(), [])
  assert.equal(await fs.readFile(path.join(target, 'story.Ksn'), 'utf8'), 'other')
})

test('normalizes .ksn casing through the importer and rejects a copy which still needs migration', async t => {
  const { projects, source, calls } = await fixture(t, {
    convert: async (_folder, out) => {
      await fs.mkdir(out)
      await fs.writeFile(path.join(out, 'story.ksn'), 'unexpected output')
      return { ok: true, folderId: (await directory(out)).folderId }
    },
  })
  await fs.rename(path.join(source, 'story.ks'), path.join(source, 'story.ksn'))
  await assert.rejects(projects.open(source), { code: 'KSN_INVALID' })
  assert.equal(calls.length, 1)
  assert.equal(projects.active, null)
})

// Exercise the actual Studio command, both directory identity checks and
// Python's publication/reuse policy. The UI must not guess a target by name.
async function withTools(t, native) {
  const options = {}
  if (native) {
    const engineRoot = path.resolve(process.env.CAESURA_TEST_ENGINE)
    const engine = path.join(engineRoot, process.platform === 'win32' ? 'CaesuraAmeKAG.exe' : 'CaesuraAmeKAG')
    options.worker = project => new WorkspaceWorker(spawn(engine, ['--studio-workspace', project], {
      cwd: engineRoot, windowsHide:true, stdio:['pipe','pipe','pipe'],
    }))
  }
  const data = await fixture(t, options)
  const interpreter = process.env.CAESURA_STUDIO_PYTHON || process.env.PYTHON ||
    (process.platform === 'win32' ? 'python' : 'python3')
  const python = execFileSync(interpreter, ['-I', '-B', '-X', 'utf8', '-c', 'import sys;print(sys.executable)'],
    { encoding: 'utf8', windowsHide: true }).trim()
  const root = native ? path.resolve(process.env.CAESURA_TEST_ENGINE) : path.join(data.base, 'engine')
  if (!native) {
    const scripts = path.join(root, 'scripts')
    const lua = path.join(root, 'external/lua')
    await fs.mkdir(scripts, {recursive: true})
    await fs.mkdir(lua, {recursive: true})
    // The CLI checks distribution layout. Import does not execute Lua.
    await fs.writeFile(path.join(lua, process.platform === 'win32' ? 'lua.exe' : 'lua'), '')
    for (const module of ['caesura', 'caesura_build', 'cubism_assets', 'studio_ksn', 'studio_export']) {
      const file = module + '.py'
      await fs.copyFile(path.resolve(__dirname, '../../scripts', file), path.join(scripts, file))
    }
  }
  const tasks = new StudioGameTasks(root, python, path.join(data.base, 'cache'))
  t.after(() => tasks.dispose())
  options.convert = tasks.importKs.bind(tasks)
  return data
}

async function roundTrip(t, native) {
  const { projects, source, target, base } = await withTools(t, native)
  const story = '\uFEFF*start\r\n[call target="雨天.ks::*later"]\n[ch text="雨天.ks"]\r\n'
  await fs.writeFile(path.join(source, 'story.ks'), story)
  await fs.mkdir(path.join(source, 'assets/script'), { recursive:true })
  await fs.writeFile(path.join(source, 'assets/script/雨天.ks'), '*later\n[return]\n')
  const result = await projects.open(source)
  assert.equal(result.root, target)
  assert.equal(result.entry, 'story.Ksn')
  assert.equal(await fs.readFile(path.join(source, 'story.ks'), 'utf8'), story)
  const expected = story.replace('雨天.ks::', '雨天.Ksn::')
  assert.equal(await fs.readFile(path.join(target, 'story.Ksn'), 'utf8'), expected)
  assert.equal(await fs.readFile(path.join(target, 'assets/script/雨天.Ksn'), 'utf8'), '*later\n[return]\n')
  if (native) {
    assert.ok(result.documents.includes('assets/script/雨天.Ksn'))
    const document = await projects.read(result.sessionId, result.entry)
    assert.equal(document.text, expected)
    await projects.save(result.sessionId, result.entry, 'edited', document.revision)
  } else await fs.writeFile(path.join(target, 'story.Ksn'), 'edited')
  assert.equal((await projects.open(source)).root, target)
  assert.equal(await fs.readFile(path.join(target, 'story.Ksn'), 'utf8'), 'edited')
  const one = path.join(base, '独立 剧本.ks')
  await fs.writeFile(one, '草稿\r\n')
  const single = await projects.importScript(one)
  assert.equal(single.entry, '独立 剧本.Ksn')
  assert.equal(await fs.readFile(one, 'utf8'), '草稿\r\n')
  await fs.writeFile(path.join(source, 'story.Ksn'), 'collision')
  await assert.rejects(projects.open(source), {code:'KSN_CONFLICT'})
  assert.equal(projects.require(single.sessionId).workspace.root, single.root)
  assert.equal(await fs.readFile(path.join(source, 'story.Ksn'), 'utf8'), 'collision')
}

test('the Studio importer preserves source bytes and separately opened .Ksn edits', t => roundTrip(t, false))
if (process.env.CAESURA_TEST_ENGINE) test('the packaged workspace opens and edits the imported copy only', t => roundTrip(t, true))

test('duplicate a legacy recent directly into a chosen fresh target, never a second automatic copy', async t => {
  const { projects, source, base, target, text } = await withTools(t, false)
  const destination = path.join(base, '已保存的副本')
  const parent = await directory(base)
  const original = await directory(source)
  const duplicate = () => assert.fail('raw duplicate would leave two projects')
  const copied = await projects.copySaved(original, destination, async () => parent.folderId, duplicate)
  assert.equal(copied.root, destination)
  assert.equal(copied.entry, 'story.Ksn')
  assert.equal(await fs.readFile(path.join(destination, copied.entry), 'utf8'), text)
  await assert.rejects(fs.stat(destination + '-Ksn'), { code: 'ENOENT' })
  await assert.rejects(fs.stat(target), { code: 'ENOENT' })
  await assert.rejects(projects.copySaved(original, destination, async () => parent.folderId, duplicate), {code:'PROJECT_EXISTS'})
  assert.equal(projects.require(copied.sessionId).workspace.root, destination)
})

test('duplicate a canonical project using the normal byte-preserving command', async t => {
  const { projects, base, active, calls } = await fixture(t)
  const source = await directory(active)
  const { folderId } = await directory(base)
  const destination = path.join(base, '新副本')
  const result = await projects.copySaved(source, destination, async () => folderId, async (from, to, parentId) => {
    assert.deepEqual(from, source)
    assert.equal(parentId, folderId)
    await fs.mkdir(to)
    await fs.copyFile(path.join(from.root, 'story.Ksn'), path.join(to, 'story.Ksn'))
    return {ok:true,folderId:(await directory(to)).folderId}
  })
  assert.equal(result.root, destination)
  assert.deepEqual(calls, [])
})

test('an arriving edited copy cannot be accepted as a newly duplicated project', async t => {
  const { projects, base, source, active } = await withTools(t, false)
  const before = await projects.open(active)
  const destination = path.join(base, '并行副本')
  const parent = await directory(base)
  const publish = projects.importKs
  projects.importKs = async (folder, output, parentId, fresh) => {
    // Publish a matching sibling after the preflight, before --fresh.
    await publish(folder, output, parentId, false)
    await fs.writeFile(path.join(output, 'story.Ksn'), 'another author')
    return publish(folder, output, parentId, fresh)
  }
  const original = await directory(source)
  await assert.rejects(projects.copySaved(original, destination, async () => parent.folderId, assert.fail), {code:'PROJECT_EXISTS'})
  assert.equal(projects.require(before.sessionId).workspace.root, active)
  assert.equal(await fs.readFile(path.join(destination, 'story.Ksn'), 'utf8'), 'another author')
})

test('a missing destination with orphaned drafts cannot be adopted by a new conversion', async t => {
  const { projects, source, target, calls } = await fixture(t)
  const drafts = projects.draftDirectory(digest(target))
  await fs.mkdir(drafts, {recursive:true})
  const file = path.join(drafts, 'retained.json')
  await fs.writeFile(file, 'keep')
  await assert.rejects(projects.open(source), {code:'DRAFT_EXISTS'})
  assert.deepEqual(calls, [])
  assert.equal(await fs.readFile(file, 'utf8'), 'keep')
  await assert.rejects(fs.lstat(target), {code:'ENOENT'})
})

test('a stale archive cannot replace an edited copy after source text changes', async t => {
  const { projects, source, target } = await withTools(t, false)
  const result = await projects.open(source)
  await fs.writeFile(path.join(source, 'story.ks'), 'later')
  await fs.writeFile(path.join(target, 'story.Ksn'), 'different edits')
  await assert.rejects(projects.open(source), {code:'PROJECT_CHANGED'})
  assert.equal(projects.require(result.sessionId).workspace.root, target)
  assert.equal(await fs.readFile(path.join(target, 'story.Ksn'), 'utf8'), 'different edits')
  assert.equal(await fs.readFile(path.join(source, 'story.ks'), 'utf8'), 'later')
})
