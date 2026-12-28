const assert = require('node:assert/strict')
const { test } = require('node:test')
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { StudioInspections } = require('./inspections.cjs')

const hash = value => createHash('sha256').update(value).digest('hex')
const rule = {
  schema: 1, id: 'author.todo', name: '本章占位词',
  api: { min: 1, max: 1 }, capabilities: ['document.text.read'], extensions: ['.ks'],
  check: { kind: 'literal', value: '待办' }, severity: 'warning', message: '此处还需补写。',
}
const run = { action: 'run', path: '章节/第二幕.ks', text: '\uFEFF甲🚃待办\r\n下一句待办\r\n' }

async function fixture(t, options) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'studio-check-')))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  const userData = path.join(base, 'profile')
  const root = path.join(base, '工作区')
  await fs.mkdir(userData)
  await fs.mkdir(path.join(root, '章节'), { recursive: true })
  const disk = path.join(root, run.path)
  await fs.writeFile(disk, 'saved bytes')
  const session = {
    workspace: { projectId: hash(root), sessionId: 'current', root, documents: [run.path, 'notes.lua'] },
    folder: { root, folderId: hash('folder') },
  }
  const projects = {
    require(id) {
      if (session.workspace.sessionId !== id) throw Object.assign(new Error('changed'), { code: 'STALE_SESSION' })
      return session
    },
    async activeDirectory(id) { return this.require(id).workspace.root },
  }
  const service = new StudioInspections(process.execPath, userData, options)
  t.after(() => service.dispose())
  const call = cmd => service.request(projects, 'current', cmd)
  const add = data => call({ action: 'add', json: JSON.stringify(data) })
  return { service, call, add, projects, session, disk, userData }
}

test('checks a .Ksn chapter with built-in and explicitly configured KAG Neo rules', async t => {
  const { session, add, call } = await fixture(t)
  const file = '章节/雪.Ksn'
  session.workspace.documents.push(file)
  await add({ ...rule, extensions:['.Ksn'] })
  const result = await call({action:'run',path:file,text:'TODO 待办'})
  assert.deepEqual(result.diagnostics.map(item => item.code).sort(), [rule.id, 'builtin.placeholder'])
  assert.ok(result.diagnostics.every(item => item.path === file))
})

test('isolated workers inspect only the supplied draft and report one-based UTF-16 columns', async t => {
  let launches = 0
  const { add, call, disk, userData } = await fixture(t, {
    spawn(node, args, options) {
      launches++
      assert.ok(args.includes('--permission'))
      assert.ok(args.includes('--disallow-code-generation-from-strings'))
      assert.ok(args.every(arg => !arg.startsWith('--allow-')))
      assert.ok(args.every(arg => !arg.includes('下一句') && !arg.includes(run.path)))
      assert.ok(!JSON.stringify(options.env).includes('secret-for-inspection'))
      assert.ok(!JSON.stringify(options.env).includes('工作区'))
      return spawn(node, args, options)
    },
  })
  const status = await call({ action: 'status' })
  assert.equal(status.protocol, 'Caesura.Studio.Inspections/1')
  assert.ok(status.rules.some(item => item.builtIn))
  assert.equal(launches, 0)
  await add(rule)
  const result = await call(run)
  assert.equal(result.sessionId, 'current')
  assert.equal(result.document.textSha256, hash('甲🚃待办\n下一句待办\n'))
  assert.ok(launches >= 2)
  const found = result.diagnostics.filter(item => item.code === rule.id)
  assert.deepEqual(found, [1, 2].map(line => ({
    code: rule.id, path: run.path, line, column: 4, endLine: line, endColumn: 6,
    severity: 'warning', message: rule.message,
  })))
  assert.equal(await fs.readFile(disk, 'utf8'), 'saved bytes')
  assert.deepEqual(await fs.readdir(path.dirname(disk)), [path.basename(disk)])
  const settings = path.join(userData, 'inspections')
  for (const name of await fs.readdir(settings)) {
    const saved = await fs.readFile(path.join(settings, name), 'utf8')
    assert.ok(!saved.includes('下一句') && !saved.includes(run.path))
  }
})

test('capability escalation, executable fields and future protocols are quarantined without a worker', async t => {
  const { add, call } = await fixture(t, { spawn() { throw Error('must not run') } })
  for (const [id, extra] of [
    ['test.net', { capabilities: ['network'] }],
    ['test.write', { capabilities: ['document.text.read', 'workspace.write'] }],
    ['test.exec', { script: 'process.exit(1)' }],
    ['test.future', { api: { min: 2, max: 8 } }],
    ['test.reference', { check: { kind: 'literal', value: 'x', path: '../outside.ks' } }],
    ['test.regex', { check: { kind: 'regex', value: '(a+)+$' } }],
  ]) {
    const result = await add({ ...rule, ...extra, id })
    const row = result.rules.find(item => item.id === id)
    assert.ok(!row.enabled && row.blocked && row.reason)
    await assert.rejects(call({ action: 'enable', id, enabled: true }), { code: 'INSPECTION_BLOCKED' })
  }
  await assert.rejects(add({ ...rule, id: 'builtin.placeholder' }), { code: 'INVALID_RULE' })
  await assert.rejects(call({ action: 'add', json: '{invalid' }), { code: 'INVALID_RULE' })
  await assert.rejects(call({ ...run, path: '../outside.ks' }), { code: 'INVALID_PATH' })
  await assert.rejects(call({ ...run, path: 'not-in-inventory.ks' }), { code: 'INVALID_PATH' })
  await assert.rejects(call({ ...run, text: 'x'.repeat(2 * 1024 * 1024 + 1) }), { code: 'TOO_LARGE' })
  await assert.rejects(call({ ...run, command: 'run extra program' }), { code: 'INVALID_REQUEST' })
})

test('a disabled project stays off after restart and does not disable another project', async t => {
  const { add, call, projects, userData, session } = await fixture(t)
  await add(rule)
  await call({ action: 'setAll', enabled: false })
  const reopened = new StudioInspections(process.execPath, userData, { spawn() { throw Error('disabled') } })
  t.after(() => reopened.dispose())
  const report = await reopened.request(projects, 'current', run)
  assert.equal(report.enabled, false)
  assert.deepEqual(report.diagnostics, [])
  assert.ok(report.rules.some(r => r.id === rule.id))
  session.folder.folderId = hash('replaced')
  const other = await reopened.request(projects, 'current', { action: 'status' })
  assert.equal(other.enabled, true)
  assert.ok(!other.rules.some(r => r.id === rule.id))
})

test('a worker crash, deadline or forged result disables just that rule and preserves the project', async t => {
  for (const [program, reason] of [
    ['process.exit(17)', 'CRASHED'],
    ['setInterval(()=>{},5000)', 'TIMEOUT'],
    ['process.stdout.write(JSON.stringify({matches:[[1,90000,90001]],truncated:false}))', 'INVALID_REPLY'],
  ]) {
    let faults = 0
    const { add, call, projects, disk, userData } = await fixture(t, {
      timeoutMs: 350,
      spawn(node, args, options) {
        ++faults
        return spawn(node, ['--permission', '--eval', program], options)
      },
    })
    for (const item of (await call({ action: 'status' })).rules) {
      await call({ action: 'enable', id: item.id, enabled: false })
    }
    await add(rule)
    const report = await call(run)
    const row = report.rules.find(r => r.id === rule.id)
    assert.equal(row.reason, reason)
    assert.equal(row.enabled, false)
    await call(run)
    assert.equal(faults, 1)
    assert.equal(await fs.readFile(disk, 'utf8'), 'saved bytes')
    await fs.writeFile(disk, 'still writable')
    const normal = new StudioInspections(process.execPath, userData)
    t.after(() => normal.dispose())
    const restored = await normal.request(projects, 'current', { action: 'status' })
    assert.equal(restored.rules.find(r => r.id === rule.id).reason, reason)
    await normal.request(projects, 'current', { action: 'enable', id: rule.id, enabled: true })
    assert.equal((await normal.request(projects, 'current', run)).diagnostics.length, 2)
    assert.equal(await fs.readFile(disk, 'utf8'), 'still writable')
  }
})

test('turning off a running project retires its own child without reporting a crash', async t => {
  let started
  const ready = new Promise(resolve => { started = resolve })
  const { call } = await fixture(t, {
    spawn(node, args, options) {
      const child = spawn(node, ['--permission', '--eval', 'setInterval(()=>{},5000)'], options)
      started(child)
      return child
    },
  })
  const scanning = call(run)
  const child = await ready
  const disabling = call({ action: 'setAll', enabled: false })
  await assert.rejects(scanning, { code: 'CANCELLED' })
  const next = await disabling
  assert.equal(next.enabled, false)
  assert.ok(next.rules.every(item => !item.reason))
  assert.ok(child.exitCode !== null || child.signalCode !== null)
})

test('old sessions and duplicate rule ids never replace a selected rule', async t => {
  const { add, call, session } = await fixture(t)
  await add(rule)
  await assert.rejects(add({ ...rule, check: { kind: 'lineLength', limit: 1 } }), { code: 'RULE_EXISTS' })
  const out = await call({ ...run, path: 'notes.lua', text: '待办' })
  assert.ok(!out.diagnostics.some(item => item.code === rule.id))
  const removed = await call({ action: 'remove', id: rule.id })
  assert.ok(!removed.rules.some(item => item.id === rule.id))
  session.workspace.sessionId = 'other'
  await assert.rejects(call(run), { code: 'STALE_SESSION' })
})

test('findings are bounded and a line length rule counts symbols rather than UTF-16 halves', async t => {
  const { call, add } = await fixture(t)
  await add({ ...rule, check: { kind: 'lineLength', limit: 2 } })
  const symbols = await call({ ...run, text: '甲🚃A' })
  const finding = symbols.diagnostics.find(item => item.code === rule.id)
  assert.equal(finding.column, 4)
  assert.equal(finding.endColumn, 5)
  const many = await call({ ...run, text: 'TODO\n'.repeat(350) })
  assert.equal(many.diagnostics.length, 200)
  assert.equal(many.truncated, true)
})


test('retirement during preflight cannot launch after the user dismissed the panel', async t => {
  let ready, finish
  const waiting = new Promise(resolve => { ready = resolve })
  const scanning = new Promise(resolve => { finish = resolve })
  let attempted = 0
  const { call } = await fixture(t, {
    verify: async () => { ready(); await scanning },
    spawn() { attempted++; throw Error('retired before process creation') },
  })
  const check = call(run)
  const entered = await Promise.race([waiting.then(() => true), check.then(() => false, () => false)])
  assert.equal(entered, true)
  try {
    const cancelled = call({ action: 'cancel' })
    await assert.rejects(check, { code: 'CANCELLED' })
    const status = await cancelled
    assert.equal(status.enabled, true)
    assert.ok(status.rules.every(r => !r.reason))
  } finally { finish() }
  assert.equal(attempted, 0)
})

test('a changed interpreter cannot run, while status and disable still work', async t => {
  const marker = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'changed-tool-')))
  t.after(() => fs.rm(marker, { recursive: true, force: true }))
  const worker = path.join(marker, 'worker.cjs')
  await fs.writeFile(worker, 'throw new Error("wrong tool")')
  let invoked = false
  const { call } = await fixture(t, { worker, spawn() { invoked = true } })
  await assert.rejects(call(run), { code: 'TOOLS_NOT_FOUND' })
  assert.equal((await call({ action: 'setAll', enabled: false })).enabled, false)
  assert.equal(invoked, false)
})


test('the published JSON example round-trips through the host and the real interpreter', async t => {
  const { add, call, session } = await fixture(t)
  const guide = await fs.readFile(path.resolve(__dirname, '../../docs/guides/studio-inspections.md'), 'utf8')
  const sample = JSON.parse(guide.match(/^\x60{3}json\r?\n([\s\S]+?)^\x60{3}/mu)[1])
  await add(sample)
  const scene = '章节/第一幕.Ksn'
  session.workspace.documents.push(scene)
  for (const path of [run.path, scene]) {
    const result = await call({ ...run, path, text: '甲🚃待补' })
    assert.deepEqual(result.diagnostics, [{
      code: 'story.draft', path, line: 1, column: 4, endLine: 1, endColumn: 6,
      severity: 'warning', message: '请补写此句对白。',
    }])
  }
})
