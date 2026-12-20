const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { CreationTarget } = require('./creation-target.cjs')

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'Studio 新作 ')))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const parent = path.join(root, '中文 位置')
  await fs.mkdir(parent)
  const reserved = path.join(root, 'settings')
  await fs.mkdir(reserved)
  const service = new CreationTarget([reserved])
  const chosen = await service.select(parent)
  return { root, parent, reserved, service, chosen }
}

test('creation is limited to the last native folder choice and one portable project name', async t => {
  const { parent, reserved, service, chosen } = await fixture(t)
  assert.equal(chosen.root, parent)
  const submit = (name, token = chosen.token) => service.use({ token, name }, file => file)
  const invalid = { code: 'INVALID_PROJECT_NAME' }
  for (const bad of ['..', 'a/b', '..\\saves', 'nul.png', 'COM2', 'x:y', 'a\u0001', '   ', ' A', 'Z.', 't ', '字'.repeat(41), '\udabc']) {
    await assert.rejects(submit(bad), invalid)
  }
  await assert.rejects(submit('hello', reserved), { code: 'LOCATION_CHANGED' })
  await assert.rejects(service.select(reserved), { code: 'INVALID_PATH' })
  await assert.rejects(submit('unexpected'), { code: 'LOCATION_CHANGED' })
  const replacement = await service.select(parent)
  await assert.rejects(submit('hello'), { code: 'LOCATION_CHANGED' })
  assert.equal(await submit('-车站 🏡', replacement.token), path.join(parent, '-车站 🏡'))
  await assert.rejects(submit('again', replacement.token), { code: 'LOCATION_CHANGED' })
  assert.deepEqual(await fs.readdir(parent), [])
})

test('a replaced parent and a reused token cannot redirect a pending project', async t => {
  const { parent, service, chosen } = await fixture(t)
  await fs.rename(parent, parent + '-old')
  await fs.mkdir(parent)
  const create = () => service.use({ token: chosen.token, name: '夏天' }, () => assert.fail('unexpected write'))
  await assert.rejects(create(), { code: 'LOCATION_CHANGED' })
  const next = await service.select(parent)
  service.forget(next.token)
  await assert.rejects(service.use({ token: next.token, name: '夏天' }, () => assert.fail()), { code: 'LOCATION_CHANGED' })
  assert.deepEqual(await fs.readdir(parent), [])
})

test('a name collision leaves the choice reusable and two submissions cannot publish in parallel', async t => {
  const { parent, service, chosen } = await fixture(t)
  const intent = { token: chosen.token, name: '约定' }
  const existing = path.join(parent, intent.name)
  await fs.mkdir(existing)
  await assert.rejects(service.use(intent, () => assert.fail()), { code: 'PROJECT_EXISTS' })
  const ready = Promise.withResolvers()
  const release = Promise.withResolvers()
  intent.name = '约定 副本'
  const first = service.use(intent, async output => { ready.resolve(); await release.promise; return output })
  await ready.promise
  await assert.rejects(service.use(intent, () => assert.fail()), { code: 'BUSY' })
  release.resolve()
  assert.equal(await first, path.join(parent, intent.name))
  assert.deepEqual(await fs.readdir(existing), [])
})
