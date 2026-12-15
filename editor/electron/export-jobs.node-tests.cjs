const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const path = require('node:path')
const { PassThrough, Writable } = require('node:stream')
const test = require('node:test')
const { StudioExportJobs } = require('./export-jobs.cjs')
const { verifyArtifact } = require('./export-jobs.cjs')
const fs = require('node:fs/promises')
const os = require('node:os')
const {createHash} = require('node:crypto')

test('rejects a completed event for the wrong directory, format, or duplicate name',async () => {
  const file = {name:'ok.zip',sha256:'f'.repeat(64),size:10}
  for (const fault of ['directory','duplicate','format','newline']) {
    const {jobs,root,gate,send,close} = fixture()
    const {jobId} = jobs.start('a',{},'native',root)
    for (const phase of ['building','verifying','publishing']) gate(phase)
    const name = fault === 'format' ? 'ok.exe' : fault === 'newline' ? 'a\nb.zip' : 'ok.zip'
    send({event:'complete',output:fault === 'directory' ? path.dirname(root) : root,
      artifacts:fault === 'duplicate' ? [file,file] : [{...file,name}]})
    close(0)
    assert.equal((await jobs.wait('a',jobId)).phase,'failed',fault)
  }
})

test('rechecks a ZIP receipt against the file before revealing or handing it to another builder',async t => {
  const output = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'Studio delivery ')))
  t.after(() => fs.rm(output,{recursive:true,force:true}))
  const bytes = Buffer.from('1234')
  const item = {name:'成品.zip',size:4,sha256:createHash('sha256').update(bytes).digest('hex')}
  const job = {phase:'succeeded',output,artifacts:[item]}
  const file = path.join(output,item.name)
  await fs.writeFile(file,bytes)
  assert.equal(await verifyArtifact(job),file)
  await fs.writeFile(file,'0000')
  await assert.rejects(verifyArtifact(job),{code:'ARTIFACT_CHANGED'})
  await assert.rejects(verifyArtifact({...job,phase:'publishing'}),{code:'EXPORT_PENDING'})
  await assert.rejects(verifyArtifact({...job,artifacts:[{...item,name:'../other.zip'}]}),{code:'ARTIFACT_CHANGED'})
})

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
