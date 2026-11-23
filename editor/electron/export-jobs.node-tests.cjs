const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const path = require('node:path')
const { PassThrough, Writable } = require('node:stream')
const test = require('node:test')
const { StudioExportJobs } = require('./export-jobs.cjs')

function fixture() {
  const root = path.resolve('output directory')
  const replies = []
  const child = new EventEmitter()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.stdin = new Writable({
    write(chunk, _encoding, callback) {
      replies.push(chunk.toString())
      callback()
    },
  })
  const jobs = new StudioExportJobs(() => child)
  function send(event) { child.stdout.write(JSON.stringify(event) + '\n') }
  function gate(phase) { send({ event: 'gate', phase }) }
  function close(code) {
    child.stdout.end()
    child.stderr.end()
    child.stdin.destroy()
    child.emit('close', code)
  }
  return { jobs, root, replies, gate, send, close, log: text => child.stderr.write(text) }
}

test('one active export, live log, cancellation waits for the owned child', async () => {
  const { jobs, root, replies, gate, send, close, log } = fixture()
  const started = jobs.start('session', {}, 'web', root)
  assert.equal(started.phase, 'checking')
  assert.throws(() => jobs.start('session', {}, 'windows', root), { code: 'EXPORT_BUSY' })
  assert.throws(() => jobs.status('another session', started.jobId), { code: 'EXPORT_NOT_FOUND' })

  gate('building')
  assert.deepEqual(replies, ['continue\n'])
  log('Assembling package')
  assert.equal(jobs.cancel('session', started.jobId).phase, 'cancelling')
  assert.equal(jobs.status('session', started.jobId).log, 'Assembling package')
  assert.deepEqual(replies, ['continue\n'])
  gate('verifying')
  assert.deepEqual(replies, ['continue\n', 'cancel\n'])
  send({ event: 'error', code: 'CANCELLED', message: 'Export cancelled.' })
  close(1)

  const result = await jobs.wait('session', started.jobId)
  assert.equal(result.phase, 'cancelled')
  assert.equal(result.cancellable, false)
})

test('publication cannot be cancelled, successful output has verified artifact summary', async () => {
  const { jobs, root, replies, gate, send, close } = fixture()
  const { jobId } = jobs.start('session', {}, 'web', root)
  gate('building')
  gate('verifying')
  gate('publishing')
  assert.deepEqual(replies, ['continue\n', 'continue\n', 'continue\n'])
  assert.equal(jobs.status('session', jobId).cancellable, false)
  assert.throws(() => jobs.cancel('session', jobId), { code: 'EXPORT_COMMITTING' })
  const artifacts = [{ name: 'game.zip', sha256: 'f'.repeat(64), size: 42 }]
  send({ event: 'complete', output: root, artifacts })
  close(0)

  const state = await jobs.wait('session', jobId)
  assert.equal(state.phase, 'succeeded')
  assert.deepEqual(state.artifacts, artifacts)
  assert.equal(state.output, root)
})
