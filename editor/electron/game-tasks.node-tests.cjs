const test = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs/promises')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { StudioGameTasks } = require('./game-tasks.cjs')
const { StudioTools } = require('./studio-tools.cjs')

const interpreter = process.env.CAESURA_STUDIO_PYTHON || process.env.PYTHON ||
  (process.platform === 'win32' ? 'python' : 'python3')
const python = execFileSync(interpreter, ['-I', '-B', '-X', 'utf8', '-c', 'import sys;print(sys.executable)'],
  { encoding: 'utf8', windowsHide: true }).trim()

async function within(pending, message) {
  let timer
  try {
    return await Promise.race([pending, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), 5000)
    })])
  } finally { clearTimeout(timer) }
}

async function fixture(t) {
  const parent = await fs.realpath(os.tmpdir())
  const directory = await fs.mkdtemp(path.join(parent, 'Studio build 终止-'))
  const root = path.join(directory, '工程')
  const scripts = path.join(directory, 'scripts')
  const cache = path.join(directory, 'cache')
  const lua = path.join(directory, 'external/lua')
  const project = { root, sessionId: 'owner', projectId: '8'.repeat(64), entry: 'story.ks', documents: ['story.ks'] }
  const tasks = new StudioGameTasks(directory, python, cache)
  const sockets = new Set()
  let connected, disconnected
  const ready = new Promise(resolve => { connected = resolve })
  const gone = new Promise(resolve => { disconnected = resolve })
  const server = net.createServer(socket => {
    sockets.add(socket)
    socket.on('error', () => {})
    socket.once('close', () => {
      sockets.delete(socket)
      if (sockets.size === 0) disconnected()
    })
    socket.resume()
    if (sockets.size === 2) connected()
  })
  t.after(async () => {
    for (const socket of sockets) socket.destroy()
    server.close()
    await tasks.dispose()
    assert.equal(path.dirname(await fs.realpath(directory)), parent)
    if (process.platform !== 'win32') await fs.chmod(scripts, 0o755)
    await fs.rm(directory, { recursive: true, force: true })
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  for (const dir of [root, scripts, lua]) await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(lua, process.platform === 'win32' ? 'lua.exe' : 'lua'), '')
  for (const name of ['validation_process.py', 'studio_preview_build.py']) {
    const file = path.resolve(__dirname, '../../scripts', name)
    await fs.copyFile(file, path.join(scripts, name))
  }
  // The fake CLI and a real child both block until the test releases their
  // sockets. Finishing earlier requires cancelling the entire owned build.
  await fs.writeFile(path.join(scripts, 'caesura.py'), [
    'import socket, sys, subprocess',
    'if "retry.ks" in sys.argv: sys.exit("fixture diagnostic")',
    'if sys.argv[1] == "build":',
    '    subprocess.Popen([sys.executable, "-I", "-B", __file__, "child"])',
    'with socket.create_connection(("127.0.0.1", ' + server.address().port + '), timeout=15) as s:',
    '    s.recv(1)',
    'sys.exit("released by test")',
  ].join('\n'))
  if (process.platform !== 'win32') await fs.chmod(scripts, 0o555)
  return { project, cache, scripts, tasks, ready, gone, sockets }
}

test('export identifies an absent bundled tool before starting a job and does not require Node for native export', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'Studio 缺工具-'))
  const project = { root: path.join(root, 'story'), sessionId: 'session', entry: 'story.ks' }
  const tasks = new StudioGameTasks(root, path.join(root, 'missing-python'), path.join(root, 'cache'))
  t.after(async () => {
    await tasks.dispose()
    await fs.rm(root, { recursive: true, force: true })
  })
  const start = target => tasks.startExport('session', project, target, path.join(root, 'exports'))
  const missing = (target, name) => {
    assert.throws(() => start(target), { code: 'TOOLS_NOT_FOUND', message: name })
    assert.equal(tasks.exportJobs.active, null)
  }
  const lua = path.join(root, 'external/lua', process.platform === 'win32' ? 'lua.exe' : 'lua')
  await fs.mkdir(path.dirname(lua), { recursive: true })
  await fs.mkdir(path.join(root, 'scripts'))
  const cli = path.join(root, 'scripts/studio_export.py')
  await fs.writeFile(cli, "print('{\"event\":\"error\",\"code\":\"TEST_TOOL_RUNNING\",\"message\":\"started\"}')")
  await fs.writeFile(lua, 'fixture')
  missing('web', /Python/)
  tasks.python = python
  missing('web', /Node/)
  const job = start('native')
  assert.equal((await tasks.exportJobs.wait('session', job.jobId)).error.code, 'TEST_TOOL_RUNNING')
  await fs.unlink(lua)
  missing('native', /Lua/)
  tasks.node = process.execPath
  missing('web', /Lua/)
  await fs.writeFile(lua, 'fixture')
  await fs.unlink(cli)
  missing('web', /studio_export\.py/)
})

test('localization accepts multi-chapter reports and never echoes an oversized report as an error', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-large-translation-'))
  const tasks = new StudioGameTasks(root, python, path.join(root, 'cache'))
  t.after(async () => {
    await tasks.dispose()
    await fs.rm(root, { recursive: true, force: true })
  })
  const lua = path.join(root, 'external/lua', process.platform === 'win32' ? 'lua.exe' : 'lua')
  await fs.mkdir(path.dirname(lua), { recursive: true })
  await fs.writeFile(lua, '')
  await fs.mkdir(path.join(root, 'scripts'))
  // Capture the production child-process output and enforce separate budgets
  // for locale tables and the ordinary diagnostic channel.
  await fs.writeFile(path.join(root, 'scripts', 'caesura.py'), [
    'import json, sys',
    'size = (9 if "ja" in sys.argv else 5) * 1024**2',
    'print(json.dumps(dict(schema=1, language="en", revision="review", issues=[], target="native",',
    '    diagnostics=[], entries=[dict(source="x" * size + "private-dialogue"), dict(source="last")])))',
  ].join('\n'))
  const accepted = await tasks.localize({ root }, 'en')
  assert.equal(accepted.entries.at(-1).source, 'last')
  await assert.rejects(tasks.localize({ root }, 'ja'), { code: 'TRANSLATION_REPORT_LIMIT' })
  await assert.rejects(tasks.checkProject({ root }, 'native'))
})

test('an invalid refreshed entry blocks preview, debug and frame builds before staging', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-entry-'))
  const cache = path.join(root, 'cache')
  const project = { root, projectId: 'a'.repeat(64), sessionId: 'one', entry: 'old.ks' }
  let verified = 0
  const tasks = new StudioGameTasks(root, python, cache, null, null, async current => {
    assert.equal(current, project)
    ++verified
    throw Object.assign(new Error('missing script'), { code: 'INVALID_ENTRY' })
  })
  t.after(async () => { await tasks.dispose(); await fs.rm(root, { recursive: true, force: true }) })
  await assert.rejects(tasks.startPreview(project), { code: 'INVALID_ENTRY' })
  await assert.rejects(tasks.capturePreview(project), { code: 'INVALID_ENTRY' })
  await assert.rejects(tasks.startDebugRuntime(project, new AbortController().signal), { code: 'INVALID_ENTRY' })
  assert.equal(verified, 3)
  assert.equal(tasks.active, null)
  assert.deepEqual(await fs.readdir(root), [])
})

test('stop during debugger launch reaps the blocked CLI and its child before retry', async t => {
  const { project, tasks, cache, scripts, ready, gone } = await fixture(t)
  const events = []
  const tools = new StudioTools({
    professional: path.resolve(__dirname, '../professional'), tasks: () => tasks,
    projects: { require: () => ({ workspace: project }) }, publish: event => events.push(event),
  })
  const runId = '7a715df0-f47b-4186-bb75-b02173059875'
  const launch = () => tools.start(project.sessionId, runId,
    { stopOnEntry: false, breakOnError: true, breakpoints: [], revisions: [] })
  const pending = launch().catch(error => error)
  await within(Promise.race([ready, pending.then(error => { throw error })]), 'build did not start')
  const stop = tools.command(project.sessionId, runId, { command: 'stop' })
  await within(Promise.all([stop, gone]), 'debug stop did not finish its owned build tree')
  assert.equal((await pending).name, 'AbortError')
  assert.equal(events.filter(item => item.kind === 'ended').length, 1)
  assert.deepEqual(await fs.readdir(cache), [])
  project.entry = 'retry.ks'
  await assert.rejects(launch(), { code: 'BUILD_FAILED', message: /fixture diagnostic/ })
  assert.deepEqual(await fs.readdir(cache), [])
  assert.deepEqual((await fs.readdir(scripts)).sort(), ['caesura.py', 'studio_preview_build.py', 'validation_process.py'])
})

test('closing a project stops an unpublished ordinary preview without publishing a save location', async t => {
  const { project, tasks, cache, ready, gone } = await fixture(t)
  const other = await fixture(t)
  const pending = tasks.startPreview(project).catch(error => error)
  const independent = other.tasks.startPreview(other.project).catch(error => error)
  await within(Promise.race([ready, pending.then(error => { throw error })]), 'build did not start')
  await within(Promise.race([other.ready, independent.then(error => { throw error })]), 'second build did not start')
  await within(Promise.all([tasks.stopPreview(), gone]), 'preview stop did not finish its owned build tree')
  assert.equal((await pending).code, 'CANCELLED')
  assert.equal(tasks.active, null)
  assert.deepEqual(await fs.readdir(path.join(cache, project.projectId)), [])
  // The second build runs the same interpreter but belongs to another owner.
  assert.equal(other.sockets.size, 2)
  for (const socket of other.sockets) socket.end()
  const result = await within(independent, 'independent build stayed blocked')
  assert.equal(result.code, 'BUILD_FAILED')
  assert.match(result.message, /released by test/)
})
