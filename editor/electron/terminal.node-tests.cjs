const assert = require('node:assert/strict')
const test = require('node:test')
const path = require('node:path')
const fs = require('node:fs/promises')
const os = require('node:os')
const { StudioTerminal } = require('./terminal.cjs')

const open = { action: 'open', cols: 100, rows: 25 }
const worker = path.resolve(__dirname, '../professional/terminal-worker.cjs')
function fixture(authorize, publish = () => {}) {
  const project = { sessionId: 'abc', root: process.cwd() }
  const terminal = new StudioTerminal({ authorize, publish, worker, node: () => process.execPath })
  return { project, terminal, request: input => terminal.request(project, input, () => {}) }
}

test('never spawns for a cancelled or malformed request, executable or folder override', async () => {
  let prompts = 0
  const { request } = fixture(() => { ++prompts; return false })
  for (const input of [null, {}, { ...open, cwd: '../' }, { ...open, shell: 'x' }, { ...open, args: [] },
    { ...open, cols: 0 }, { ...open, rows: 9999 }, { action: 'input', id: 'bad', data: 'whoami' }]) {
    await assert.rejects(request(input))
  }
  assert.equal(prompts, 0)
  assert.equal(await request(open), null)
  assert.equal(prompts, 1)
})

test('a late native approval never starts a shell for a closed project', async () => {
  let resolve, begin
  const started = new Promise(done => { begin = done })
  const { request, terminal } = fixture(() => new Promise(done => { resolve = done; begin() }))
  const pending = request(open)
  await started
  await assert.rejects(request(open))
  await terminal.retire('abc')
  resolve(true)
  await assert.rejects(pending)
})

test('a worker that disconnects after a spawn failure releases the session exactly once', { timeout: 10000 }, async t => {
  const events = []
  const { project, terminal, request } = fixture(() => true, event => events.push(event))
  project.root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'studio-failed-worker-'))
  terminal.worker = path.join(project.root, 'worker.cjs')
  t.after(async () => {
    await terminal.retire(project.sessionId)
    await fs.rm(project.root, { recursive: true, force: true })
  })
  await fs.writeFile(terminal.worker, `
    process.once('message', () => process.send({kind:'failed'}, () => {
      if (process.connected) process.disconnect()
    }))
  `)
  await assert.rejects(request(open), { code: 'TERMINAL_START' })
  assert.equal(terminal.live, null)
  assert.deepEqual(events.map(e => e.kind), ['exit'])
  await assert.rejects(request(open), { code: 'TERMINAL_START' })
  assert.deepEqual(events.map(e => e.kind), ['exit', 'exit'])
})

if (process.platform !== 'win32') test('the macOS PTY helper gets an executable mode without following links', async t => {
  const { prepareDarwinHelper } = require('../prepare-terminal.cjs')
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'studio-pty-helper-'))
  t.after(() => fs.rm(root, {recursive:true,force:true}))
  const built = path.join(root, 'prebuilds/darwin-arm64')
  await fs.mkdir(built, {recursive:true})
  await fs.writeFile(path.join(built, 'pty.node'), 'fixture')
  const helper = path.join(built, 'spawn-helper')
  await fs.writeFile(helper, 'fixture', {mode:0o644})
  prepareDarwinHelper(root, 'arm64')
  assert.equal((await fs.stat(helper)).mode & 0o777, 0o755)
  const other = path.join(root, 'other')
  await fs.writeFile(other, 'untouched', {mode:0o644})
  await fs.unlink(helper)
  await fs.symlink(other, helper)
  assert.throws(() => prepareDarwinHelper(root, 'arm64'))
  assert.equal((await fs.stat(other)).mode & 0o111, 0)
})

test('isolated terminal runs an interactive shell in the selected scratch folder and releases it on close', { timeout: 30000 }, async t => {
  let transcript = ''
  const { terminal, request, project } = fixture(() => true, event => {
    if (event.kind === 'output') transcript += event.data
    if (event.kind === 'exit') exited(event.id)
  })
  let exited
  const exit = new Promise(done => { exited = done })
  project.root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'studio 终端-'))
  t.after(async () => {
    await terminal.retire('abc')
    await fs.rm(project.root, { recursive: true, force: true })
  })
  const { id, shell } = await request(open)
  assert.ok(id && shell)
  await assert.rejects(request({ action: 'input', id: 'other', data: 'a' }))
  await assert.rejects(request({ action: 'input', id, data: '字'.repeat(20000) }))
  await assert.rejects(request({ action: 'resize', id, cols: 0, rows: 4 }))
  await request({ action: 'resize', id, cols: 90, rows: 20 })
  const command = process.platform === 'win32'
    ? '[System.IO.File]::WriteAllText((Join-Path (Get-Location) "ok.txt"),(20+22).ToString()); Write-Output (500+231)'
    : 'echo $((20+22)) > ok.txt; echo $((500+231))'
  await request({ action: 'input', id, data: command + '\r' })
  const until = Date.now() + 12000
  while (Date.now() < until && !transcript.includes('731')) await new Promise(resolve => setTimeout(resolve, 30))
  assert.ok(transcript.includes('731'))
  assert.equal((await fs.readFile(path.join(project.root, 'ok.txt'), 'utf8')).trim(), '42')
  await request({ action: 'close', id })
  assert.equal(await exit, id)
  await assert.rejects(request({ action: 'input', id, data: command + '\r' }))
})
