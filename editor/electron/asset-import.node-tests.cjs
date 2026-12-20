const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { AssetImports } = require('./asset-import.cjs')

const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const media = { path: 'assets/bg/夜.png', name: '夜.png', kind: 'bg' }
const source = path.resolve('author-only', media.name)
const bytes = Buffer.alloc(309000, 12)
const hash = digest(bytes)
const inspected = { ...media, existingRevision: '1'.repeat(64), sourceRevision: '2'.repeat(64),
  sourceSha256: '3'.repeat(64), existingSha256: hash }
const real = { sessionId: 'a', projectId: '4'.repeat(64), name: '月台' }

async function fixture(t, options = {}) {
  const userData = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'Studio import '))
  t.after(() => fs.rm(userData, { recursive: true, force: true }))
  const refs = { oldPath: media.path, passed: true, revision: '5'.repeat(64), issues: [],
    unproven: [], references: [{ path: 'story.ks', line: 4, column: 16, command: 'bg' }] }
  const updates = []
  const inputs = { report: refs, active: 'a', draft: false, content: bytes }
  const check = id => {
    if (inputs.active !== id) throw Object.assign(new Error('stale'), { code: 'STALE_SESSION' })
    return { workspace: real }
  }
  const projects = {
    require: check, activeDirectory: async id => check(id), userData,
    hasDrafts: async () => inputs.draft,
    importAsset: async (id, file, kind, intent) => {
      check(id)
      assert.equal(file, source)
      assert.equal(kind, 'bg')
      if (!intent && options.local === false) assert.fail('unexpected direct write')
      if (!intent) throw Object.assign(new Error('existing'), { code: 'ASSET_EXISTS' })
      updates.push(intent)
      return { ...media, name: intent.name, path: 'assets/bg/' + intent.name }
    },
    inspectImport: async () => ({ ...inspected, ...inputs.changed }),
    readAsset: async (id, name, options) => {
      check(id)
      assert.equal(name, media.path)
      assert.equal(options.expectedRevision, inspected.existingRevision)
      return { path: media.path, kind: media.kind, size: inputs.content.length, revision: inspected.existingRevision,
        bytes: inputs.content.subarray(options.offset, options.offset + options.length).toString('base64') }
    },
    listAssets: async () => ({ assets: options.local === false ? [] : [options.local ?? media] }),
  }
  const imports = new AssetImports(projects, async () => inputs.report, async () => options.shared ?? [])
  const choose = () => imports.begin('a', source, 'bg')
  return { userData, inputs, imports, choose, updates }
}

test('shared template paths and case-only aliases are protected on both the original and renamed paths', async t => {
  for (const local of [false, { ...media, name: '夜.PNG', path: 'assets/bg/夜.PNG' }]) {
    const { choose, imports, updates } = await fixture(t, { local, shared: ['夜.png', '公用.png'] })
    const prompt = await choose()
    assert.ok(prompt.blocked)
    assert.equal(prompt.protectedName, true)
    await assert.rejects(imports.resolve('a', prompt.token, 'replace'))
    await assert.rejects(imports.resolve('a', (await choose()).token, 'rename', '公用.PNG'))
    assert.deepEqual(updates, [])
    const answer = await imports.resolve('a', (await choose()).token, 'rename', '新夜.png')
    assert.equal(answer.name, '新夜.png')
    assert.equal(updates[0].resolution, 'copy')
  }
  const { choose, imports, updates } = await fixture(t, { shared: ['classroom.png'] })
  await assert.rejects(imports.resolve('a', (await choose()).token, 'rename', 'CLASSROOM.png'))
  assert.deepEqual(updates, [])
})

test('a collision returns only project context and a single-use choice to keep, cancel or rename', async t => {
  const { choose, imports, updates } = await fixture(t)
  const prompt = await choose()
  assert.equal(prompt.conflict, true)
  assert.equal(prompt.asset.path, media.path)
  assert.equal(prompt.references[0].line, 4)
  assert.ok(!JSON.stringify(prompt).includes('author-only'))
  assert.deepEqual(await imports.resolve('a', prompt.token, 'keep'), media)
  assert.deepEqual(updates, [])
  await assert.rejects(imports.resolve('a', prompt.token, 'replace'), { code: 'ASSET_REVIEW_STALE' })
  const other = await choose()
  assert.equal(await imports.resolve('a', other.token, 'cancel'), null)
  await assert.rejects(imports.resolve('a', other.token, 'rename', '夏天.png'), { code: 'ASSET_REVIEW_STALE' })
  const renamed = await imports.resolve('a', (await choose()).token, 'rename', '夏天.png')
  assert.equal(renamed.path, 'assets/bg/夏天.png')
  assert.equal(updates[0].sourceSha256, inspected.sourceSha256)
  assert.equal(updates[0].existingRevision, inspected.existingRevision)
  assert.equal(updates.length, 1)
})

test('replacement reads every old byte before commit and stores a verified recovery copy outside the work', async t => {
  const { choose, imports, userData, updates } = await fixture(t)
  const prompt = await choose()
  assert.equal(prompt.blocked, undefined)
  const [one, two] = await Promise.allSettled([
    imports.resolve('a', prompt.token, 'replace'), imports.resolve('a', prompt.token, 'replace'),
  ])
  assert.equal(one.status, 'fulfilled', String(one.reason))
  assert.equal(two.status, 'rejected')
  assert.deepEqual(one.value, media)
  assert.equal(updates.length, 1)
  assert.equal(updates[0].resolution, 'replace')
  const backup = await imports.backup('a', media.path)
  assert.ok(backup.startsWith(path.join(userData, 'asset-backups', real.projectId) + path.sep))
  assert.deepEqual(await fs.readFile(backup), bytes)
  imports.retire('a')
  await assert.rejects(imports.backup('a', media.path))
})

test('unknown references and matching media allow reuse or rename, never implicit overwrites', async t => {
  const { choose, imports, inputs, updates } = await fixture(t)
  inputs.report.unproven.push({ path: 'unsafe.ks', reason: 'dynamic', line: 22 })
  const prompt = await choose()
  assert.match(prompt.blocked, /引用/)
  await assert.rejects(imports.resolve('a', prompt.token, 'replace'), { code: 'ASSET_REVIEW_STALE' })
  inputs.report = null
  const unavailable = await choose()
  assert.ok(unavailable.blocked)
  inputs.changed = { sourceSha256: hash }
  const same = await choose()
  assert.equal(same.identical, true)
  assert.ok(same.blocked)
  assert.equal(updates.length, 0)
})

test('changing a script, source, active session, any backup byte or draft after review blocks the write', async t => {
  for (const cause of ['script', 'source', 'session', 'backup', 'draft']) {
    const { choose, imports, inputs, updates } = await fixture(t)
    const prompt = await choose()
    if (cause === 'script') inputs.report = { ...inputs.report, revision: '9'.repeat(64) }
    if (cause === 'source') inputs.changed = { sourceRevision: '9'.repeat(64) }
    if (cause === 'session') inputs.active = 'b'
    if (cause === 'backup') inputs.content = Buffer.alloc(bytes.length, 23)
    if (cause === 'draft') inputs.draft = true
    await assert.rejects(imports.resolve('a', prompt.token, 'replace'))
    assert.deepEqual(updates, [], cause)
  }
})

test('another import, retirement or unreviewed filename invalidates the previous selection', async t => {
  const { choose, imports, updates } = await fixture(t)
  const previous = await choose()
  const current = await choose()
  await assert.rejects(imports.resolve('a', previous.token, 'keep'))
  await assert.rejects(imports.resolve('a', current.token, 'rename', '../夜.png'))
  const pending = await choose()
  imports.retire('a')
  await assert.rejects(imports.resolve('a', pending.token, 'replace'))
  assert.deepEqual(updates, [])
})
