const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { StudioTools } = require('./studio-tools.cjs')
const professional = path.resolve(__dirname, '../professional')
const runId = '7a715df0-f47b-4186-bb75-b02173059875'

function fixture() {
  const workspace = { root: path.resolve('test-project'), sessionId: 'demo', projectId: 'id',
    documents: ['story.ks', 'assets/script/next.ks', 'entry.lua'], entry: 'story.ks' }
  const active = { workspace }
  const logs = []
  let current = active
  let started = 0
  let signal
  let release
  const tasks = {
    engineRoot: path.resolve('engine'),
    startDebugRuntime(project, abort) {
      assert.equal(project, workspace)
      started++
      signal = abort
      return new Promise((resolve, reject) => { release = () => reject(new Error('native build failed')) })
    },
    async stopPreview() { logs.push('preview stopped') },
  }
  const projects = {
    require(id) {
      if (!current || id !== workspace.sessionId) throw new Error('expired')
      return current
    },
  }
  const services = new StudioTools({ projects, tasks: () => tasks, professional, publish: e => logs.push(e) })
  return { workspace, services, logs, get signal() { return signal }, get started() { return started },
    switchFolder() { current = null }, release() { release() } }
}

const options = { stopOnEntry: false, breakOnError: true, breakpoints: [], revisions: [] }

test('the desktop rejects invalid sessions, launch options and non-project breakpoints before invoking any tool', async () => {
  const host = fixture()
  const start = (changes) => host.services.start('demo', runId, { ...options, ...changes })
  await assert.rejects(host.services.start('wrong', runId, options))
  await assert.rejects(host.services.start('demo', '', options))
  for (const name of ['../story.ks', 'other.ks', 'entry.lua', 'C:/story.ks', 'story.ks\0']) {
    await assert.rejects(start({ breakpoints: [{ path: name, line: 1 }] }))
  }
  await assert.rejects(start({ breakpoints: [{ path: 'story.ks', line: 0 }] }))
  await assert.rejects(start({ breakpoints: [{ path: 'story.ks', line: 1, condition: 'x'.repeat(513) }] }))
  await assert.rejects(start({ revisions: [{ path: '../story.ks', revision: '0'.repeat(64) }] }))
  await assert.rejects(start({ executable: 'untrusted path' }))
  await assert.rejects(host.services.language('demo', { method: 'eval', text: 'return true', path: 'story.ks' }))
  assert.equal(host.started, 0)
  await host.services.retire('demo')
})

test('closing or replacing a project cancels launch; a stale command cannot control a replacement', async () => {
  const host = fixture()
  const attempt = host.services.start('demo', runId, options)
  while (!host.started) await new Promise(resolve => setImmediate(resolve))
  await assert.rejects(host.services.start('demo', runId, options))
  await assert.rejects(host.services.command('demo', runId, { command: 'eval', code: 'return true' }))
  await assert.rejects(host.services.command('demo', runId, { command: 'launch' }))
  await assert.rejects(host.services.command('demo', 'nope', { command: 'stop' }))
  assert.equal(host.signal.aborted, false)
  host.switchFolder()
  const stop = host.services.retire('demo')
  host.release()
  await assert.rejects(attempt)
  await stop
  assert.equal(host.signal.aborted, true)
  assert.ok(!host.logs.some(log => log.kind === 'stopped' || log.kind === 'frame'))
})

test('a failed build releases the run before the next start', async () => {
  const host = fixture()
  for (let i = 1; i <= 2; i++) {
    const attempt = host.services.start('demo', runId, options)
    while (host.started < i) await new Promise(resolve => setImmediate(resolve))
    host.release()
    await assert.rejects(attempt, /native build failed/)
  }
  assert.equal(host.logs.filter(e => e.kind === 'ended').length, 2)
  await host.services.retire('demo')
})

test('a pending integrity check can be stopped without launching stale debug code', async () => {
  const host = fixture()
  let allow
  host.services.checkDebug = () => new Promise(resolve => { allow = resolve })
  const attempt = host.services.start('demo', runId, options)
  assert.equal(host.started, 0)
  assert.equal(typeof allow, 'function')
  await host.services.command('demo', runId, { command: 'stop' })
  allow()
  await assert.rejects(attempt)
  assert.equal(host.started, 0)
  host.services.checkDebug = async () => { throw new Error('invalid tools') }
  await assert.rejects(host.services.start('demo', runId, options), /invalid tools/)
  assert.equal(host.started, 0)
})
