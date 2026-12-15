const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { StudioDiagnostics } = require('./diagnostics.cjs')

function report() {
  return { platform: 'windows-x64', studioVersion: '0.1.0', engineVersion: '1.2.1',
    checks: { workspace: [], native: [], web: [], debug: [], terminal: [] } }
}

test('shares in-flight inspection, reuses the result, and fails closed on an unavailable engine', async () => {
  let count = 0, release
  const service = new StudioDiagnostics(async () => {
    ++count
    if (count === 1) await new Promise(resolve => { release = resolve })
    const result = report()
    if (count > 1) result.checks.workspace = [{ code: 'CHANGED', component: 'engine' }]
    return result
  }, async () => false)
  const first = service.report()
  const second = service.report(true)
  release()
  assert.deepEqual(await first, await second)
  await service.require('workspace')
  assert.equal(count, 1)
  assert.deepEqual((await first).checks.git, [{ code: 'MISSING', component: 'git' }])
  await assert.rejects(service.require('workspace', true), { code: 'ENGINE_NOT_FOUND' })
  assert.equal(count, 2)
  await assert.rejects(service.require('workspace'), { code: 'ENGINE_NOT_FOUND' })
  await assert.rejects(service.require('arbitrary'), { code: 'INVALID_REQUEST' })
})

test('a failed inspection cannot reuse a stale success or publish the raw exception', async () => {
  let rejected = false
  const service = new StudioDiagnostics(async () => {
    if (rejected) throw new Error('secret install path')
    return report()
  }, async () => true)
  await service.require('web')
  rejected = true
  await assert.rejects(service.report(true), error => !error.message.includes('secret') && error.code === 'INSPECTION_FAILED')
  await assert.rejects(service.require('web'), { code: 'INSPECTION_FAILED' })
  rejected = false
  await service.require('web', true)
})

test('diagnostic export only writes the fixed report and never overwrites the selected file', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-诊断-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const dest = path.join(dir, '诊断.json')
  const probe = report()
  probe.secret = 'token'
  probe.checks.web.push({ code: 'MISSING', component: 'node', trace: 'confidential' })
  const service = new StudioDiagnostics(async () => probe, async () => true)
  await assert.rejects(service.require('web'), { code: 'TOOLS_NOT_FOUND' })
  await service.require('native')
  await service.write(dest)
  const bytes = await fs.readFile(dest, 'utf8')
  assert.equal(bytes.includes('token'), false)
  assert.equal(bytes.includes('confidential'), false)
  assert.equal(bytes.includes(dir), false)
  const json = JSON.parse(bytes)
  assert.deepEqual(json.checks.web, [{ code: 'MISSING', component: 'node' }])
  assert.deepEqual(json.checks.git, [])
  await assert.rejects(service.write(dest), { code: 'DIAGNOSTIC_WRITE_FAILED' })
  assert.equal(await fs.readFile(dest, 'utf8'), bytes)
})

test('an unknown issue or invalid version cannot place project paths in the diagnostic file', async () => {
  const probe = report()
  const service = new StudioDiagnostics(async () => probe, async () => false)
  probe.checks.debug.push({ code: 'MISSING', component: 'C:/private' })
  await assert.rejects(service.report(true), { code: 'INSPECTION_FAILED' })
  probe.checks.debug.length = 0
  probe.engineVersion = 'token'
  await assert.rejects(service.report(true), { code: 'INSPECTION_FAILED' })
})

test('a fresh Lua-only check blocks later calls without replacing the complete cached report', async () => {
  let full = 0, local = 0
  const service = new StudioDiagnostics(async () => {
    full++
    const result = report()
    result.checks.web.push({ component: 'node', code: 'MISSING' })
    return result
  }, async () => false, async () => {
    const val = report()
    if (++local === 2) val.checks.debug.push({ component: 'lua', code: 'CHANGED' })
    return val
  })
  await service.report()
  await service.requireLua()
  await assert.rejects(service.requireLua(), { code: 'TOOLS_NOT_FOUND' })
  await service.requireLua()
  await assert.rejects(service.require('web'), { code: 'TOOLS_NOT_FOUND' })
  assert.equal(full, 1)
  assert.equal(local, 3)
})
