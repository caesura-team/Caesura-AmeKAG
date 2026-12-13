const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')

test('Studio owns its debugger and language entry without an IDE host', async () => {
  const { KagDebugSession } = require('./session.cjs')
  const files = await fs.readdir(__dirname)
  for (const file of files.filter(name => /\.(cjs|lua)$/.test(name) && !name.endsWith('node-tests.cjs'))) {
    const source = await fs.readFile(path.join(__dirname, file), 'utf8')
    assert.doesNotMatch(source, /require\(['"]vscode['"]\)|workbench-extension|\bvscode\.(window|workspace|debug|Uri)/)
  }
  let closed = false
  const events = []
  const session = new KagDebugSession({
    ensure() {}, preview: { dispose() { closed = true } },
    onEvent: (type, body) => events.push({ type, body }),
    launch() { throw new Error('test launch refused') },
  })
  const caps = await session.request('initialize')
  assert.equal(caps.supportsStepBack, true)
  await assert.rejects(session.request('evaluate', { expression: 'f.x' }), /not paused/)
  await assert.rejects(session.request('eval', { code: 'not an operation' }), /Unsupported/)
  await assert.rejects(session.request('launch'), /test launch refused/)
  await session.dispose()
  assert.ok(closed)
  assert.equal(events.at(-1).type, 'terminated')
  assert.equal(events.filter(e => e.type === 'terminated').length, 1)
  await assert.rejects(session.request('continue'), /closed/i)
})

test('a stop during launch does not leave a runtime or emit a late initialisation', async () => {
  const { KagDebugSession } = require('./session.cjs')
  let release, began
  const started = new Promise(resolve => { began = resolve })
  const events = []
  let closed = 0
  const session = new KagDebugSession({
    ensure() {}, preview: { dispose() {} },
    onEvent: (type) => events.push(type),
    launch(signal) {
      began()
      return new Promise(resolve => {
        release = () => {
          assert.ok(signal.aborted)
          resolve({ close() { closed++ } })
        }
      })
    },
  })
  const launching = session.request('launch')
  await started
  const stop = session.dispose()
  release()
  await assert.rejects(launching)
  await stop
  assert.equal(closed, 1)
  assert.deepEqual(events, ['terminated'])
})
