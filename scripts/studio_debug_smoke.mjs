#!/usr/bin/env node
// Exercise the desktop service boundary without a renderer or an IDE.
// The packaged Lua, native player, project service and author tools are real.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { StudioProjects } from '../editor/electron/projects.cjs'
import { WorkspaceWorker } from '../editor/electron/workspace.cjs'
import { StudioGameTasks } from '../editor/electron/game-tasks.cjs'
import { StudioTools } from '../editor/electron/studio-tools.cjs'

const [engine, python, node, output, source] = process.argv.slice(2)
const professional = source || fileURLToPath(new URL('../editor/professional', import.meta.url))
assert.ok([engine, python, node, output, professional].every(value => value && path.isAbsolute(value)),
  'Supply absolute engine root, python, node, new output directory and optional services directory')
const executable = path.join(engine, process.platform === 'win32' ? 'CaesuraAmeKAG.exe' : 'CaesuraAmeKAG')
await mkdir(output)
const root = path.join(output, '夏日 · 调试')
const caches = path.join(output, 'cache')
await mkdir(root)
await writeFile(path.join(root, 'caesura.project.json'), JSON.stringify({ name: '夏日', entry: 'story.Ksn' }))
const text = '\uFEFF; 未改写 🎬\r\n*start\n[set f.score 1]\r\n' +
  '[csp name="夏音" layer=front x=210 y=40 storage="assets/fg/girl_uniform.png"]\r\n' +
  '[call target=award.Ksn]\n[ch text="领取奖励"]\r\n[assert exp="f.score == 9" msg="积分不符"]\n[end]\r\n'
const file = path.join(root, 'story.Ksn')
const second = 'assets/script/award.Ksn'
await writeFile(file, text)
await mkdir(path.join(root, 'assets/script'), { recursive: true })
await mkdir(path.join(root, 'assets/fg'), { recursive: true })
await copyFile(new URL('../assets/fg/girl_uniform.png', import.meta.url), path.join(root, 'assets/fg/girl_uniform.png'))
await writeFile(path.join(root, second), '*award\n[set lf.local 7]\n[inc var=f.score by=1]\n[return]\n')
const events = []
const tasks = new StudioGameTasks(engine, python, caches, node, executable)
const projects = new StudioProjects(path.join(output, 'profile'), directory => {
  return new WorkspaceWorker(spawn(executable, ['--studio-workspace', directory],
    { cwd: engine, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }))
}, id => tools.retire(id))
const tools = new StudioTools({ professional, projects, tasks: () => tasks, publish: event => events.push(event) })
const sha = value => createHash('sha256').update(value).digest('hex')
const checks = []
const receipt = { checks }
try {
  const project = await projects.open(root)
  const id = project.sessionId
  const doc = await projects.read(id, 'story.Ksn')
  assert.equal(doc.text, text)
  const query = async (method, text, column) => tools.language(id, { path: doc.path, method, text, column })
  assert.ok((await query('completion', '[c')).items.some(item => item.label === 'ch'))
  assert.match((await query('hover', '[ch text="夏"]', 2)).hover.title, /ch/i)
  assert.ok((await query('index', doc.text)).locations.some(item => item.kind === 'file' && item.name === 'award.Ksn'))
  assert.ok(!(await query('diagnostics', doc.text)).issues.some(issue => /missing required param/.test(issue.message)))
  assert.ok((await query('diagnostics', '[eval exp="f.n = ("]')).issues.length > 0)
  checks.push('built-in completion, hover, file definition, live diagnostics')
  let runId = randomUUID(), pauseId
  const request = (command, args = {}) => tools.command(id, runId, { command, pauseId, ...args })
  const config = {
    revisions: [{ path: doc.path, revision: doc.revision }], breakOnError: true, stopOnEntry: false,
    breakpoints: [
      { path: doc.path, line: 5, condition: 'f.score == 1' },
      { path: second, line: 2, logMessage: '奖励前 {f.score > 0 ? f.missing ?? f.score : 0}' },
      { path: second, line: 3, condition: 'lf.local == 7 ? f.score == 1 : false', hitCondition: '1' },
    ],
  }
  const take = async kind => {
    const deadline = Date.now() + 30000
    do {
      const index = events.findIndex(item => item.runId === runId && item.kind === kind)
      if (index >= 0) return events.splice(index, 1)[0]
      const errors = events.filter(event => event.runId === runId && event.error).map(event => event.text)
      if (events.some(item => item.runId === runId && item.kind === 'ended')) throw new Error('Debugging ended early: ' + errors)
      await delay(30)
    } while (Date.now() < deadline)
    throw new Error('Timeout waiting for ' + kind)
  }
  async function capture(line, waiting = false) {
    for (;;) {
      const event = await take('frame')
      if (!event.png || event.visual.running) continue
      assert.equal(event.visual.waiting, waiting)
      assert.equal(event.visual.current.line, line)
      assert.ok(event.png.startsWith('iVBOR'))
      return event
    }
  }
  async function stop(line, reason, name = 'story.Ksn') {
    const event = await take('stopped')
    pauseId = event.pauseId
    assert.equal(event.reason, reason)
    const frames = await request('stack')
    assert.equal(frames[0].line, line)
    assert.equal(frames[0].path, name)
    const { png, visual } = await capture(line)
    return { frames, png, visual }
  }
  const start = async () => {
    runId = randomUUID()
    await tools.start(id, runId, config)
    return stop(5, 'breakpoint')
  }
  const first = await start()
  const actor = first.visual.actors[0]
  assert.equal(actor.w, 840)
  assert.equal(actor.h, 980)
  const action = (event, action, params) => request('stage', { action: { action,
    key: actor.key, revision: event.visual.revision, ...params } })
  await action(first, 'adjust', { changes: { x: 450, y: 68 } })
  const changed = await capture(5)
  assert.notEqual(sha(first.png), sha(changed.png))
  await assert.rejects(action(first, 'adjust', { changes: { x: 99 } }))
  const plan = await action(changed, 'apply')
  assert.equal(plan.revision, doc.revision)
  assert.deepEqual(plan.edits.map(e => e.text), ['450', '68'])
  assert.equal(await readFile(file, 'utf8'), text)
  checks.push('natural sprite size, changed native pixels, stale edit refusal, writeback plan without disk edits')

  await request('continue')
  const nested = await stop(3, 'breakpoint', second)
  assert.equal(nested.visual.actors[0].source, doc.path)
  assert.equal(nested.frames[1].line, 5)
  assert.match((await take('output')).text, /奖励前 1/)
  const local = (await request('scopes', { frameId: pauseId })).find(scope => scope.name === 'lf')
  const vars = await request('variables', { variablesReference: local.variablesReference })
  assert.equal(vars.find(item => item.name === 'local').value, '7')
  await request('setVariable', { variablesReference: local.variablesReference, name: 'local', value: '21' })
  assert.equal((await request('evaluate', { frameId: pauseId, expression: 'lf.local * 2 + f.score' })).result, '43')
  assert.equal((await request('evaluate', { frameId: pauseId,
    expression: 'lf.local > 20 ? f.missing ?? 11 : 1' })).result, '11')
  await assert.rejects(request('evaluate', { frameId: pauseId, expression: 'f.score=42' }))
  await assert.rejects(request('evaluate', { frameId: pauseId, expression: 'true ? 11 : os.clock()' }))
  await request('watchData', { frameId: pauseId, paths: ['f.score'] })
  await request('continue')
  await stop(4, 'data breakpoint', second)
  await request('watchData', { frameId: pauseId, paths: [] })
  await request('stepBack')
  await stop(3, 'step', second)
  await request('reverseContinue')
  const restored = await stop(5, 'step')
  assert.equal(sha(restored.png), sha(changed.png))
  checks.push('conditional hits, logpoints, variables, data breakpoint, reverse across a call and exact image restoration')
  await request('points', { path: second, points: [] })
  await request('next')
  await stop(6, 'step')
  await request('continue')
  const waiting = await capture(6, true)
  await action(waiting, 'input', { x: 470, y: 210 })
  await stop(7, 'exception')
  await request('stepBack')
  await stop(7, 'step')
  await request('setExpression', { frameId: pauseId, expression: 'f.score', value: '9' })
  await request('continue')
  await take('ended')
  checks.push('wait, exception, rewind to failing command, correct expression and terminate')

  const again = await start()
  await action(again, 'adjust', { changes: { x: 111 } })
  const pending = await capture(5)
  await writeFile(file, text + '; external edit\n')
  await assert.rejects(action(pending, 'apply'), { code: 'STALE_SOURCE' })
  await projects.close(id)
  await assert.rejects(request('continue'), { code: 'STALE_SESSION' })
  assert.deepEqual(await readdir(caches), [])
  checks.push('disk drift, session retirement, clean child process and build disposal')
  receipt.passed = true
} catch (error) {
  receipt.error = error.stack
  throw error
} finally {
  await projects.dispose()
  await tasks.dispose()
  await writeFile(path.join(output, 'result.json'), JSON.stringify(receipt, null, 2))
  console.log(receipt)
}
