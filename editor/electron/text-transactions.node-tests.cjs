const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { TextTransactions, hasPendingTransaction } = require('./text-transactions.cjs')
const { directory } = require('./recent-projects.cjs')

const engine = path.resolve(__dirname, '../..')
const python = execFileSync(process.env.CAESURA_STUDIO_PYTHON ||
  (process.platform === 'win32' ? 'python' : 'python3'),
  ['-I', '-B', '-c', 'import sys;print(sys.executable)'], { encoding: 'utf8', windowsHide: true }).trim()
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

async function fixture(t) {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), '批量保存 ')))
  t.after(() => fs.rm(tmp, { force: true, recursive: true }))
  const root = path.join(tmp, '同名演出 🎵')
  const profile = path.join(tmp, 'settings')
  await fs.mkdir(root)
  await fs.mkdir(profile)
  const folder = await directory(root)
  const original = '\uFEFF*old\r\n; 未改字节 🌌\n'
  const changes = []
  for (const relative of ['story.ks', '第二章.lua']) {
    const old = original + relative
    await fs.writeFile(path.join(root, relative), old)
    changes.push({ path: relative, text: old.replace('*old', '*new'), expectedRevision: hash(old) })
  }
  return { folder, profile, changes, service: new TextTransactions(engine, python, profile) }
}

test('no journal needs neither a Python installation nor a recovery key', async t => {
  const { folder, profile } = await fixture(t)
  const tx = new TextTransactions(null, null, profile)
  assert.equal(await hasPendingTransaction(folder.root), false)
  assert.deepEqual(await tx.recover(folder), { status: 'clean', files: [] })
  assert.deepEqual(await fs.readdir(profile), [])
})

test('host binds a transaction to the selected folder and returns confirmed raw revisions only', async t => {
  const { folder, profile, changes, service } = await fixture(t)
  await assert.rejects(service.commit({ ...folder, folderId: '1'.repeat(64) }, changes), { code: 'PROJECT_CHANGED' })
  assert.equal(await hasPendingTransaction(folder.root), false)
  const batch = service.commit(folder, changes)
  await assert.rejects(service.commit(folder, changes), { code: 'TEXT_TRANSACTION_BUSY' })
  const receipt = await batch
  assert.equal(receipt.status, 'committed')
  assert.deepEqual(receipt.files, changes.map(item => ({ path: item.path, revision: hash(item.text) })))
  for (const change of changes) assert.equal(await fs.readFile(path.join(folder.root, change.path), 'utf8'), change.text)
  assert.equal(await hasPendingTransaction(folder.root), false)
  const next = new TextTransactions(engine, python, profile)
  await assert.rejects(next.commit(folder, changes), { code: 'REVISION_CONFLICT' })
  assert.equal(await hasPendingTransaction(folder.root), false)
})

test('a foreign journal blocks automatic writes without fabricating a new key', async t => {
  const { folder, profile, service, changes } = await fixture(t)
  const file = path.join(folder.root, '.caesura-studio-transaction')
  await fs.mkdir(file)
  await fs.writeFile(path.join(file, 'journal.json'), '{}')
  assert.equal(await hasPendingTransaction(folder.root), true)
  await assert.rejects(service.recover(folder), { code: 'TEXT_RECOVERY_REQUIRED' })
  await assert.rejects(service.commit(folder, changes), { code: 'TEXT_RECOVERY_REQUIRED' })
  assert.deepEqual(await fs.readdir(profile), [])
  assert.equal(await fs.readFile(path.join(file, 'journal.json'), 'utf8'), '{}')
  assert.equal(hash(await fs.readFile(path.join(folder.root, 'story.ks'))), changes[0].expectedRevision)
})

// This is a test-only, isolated host installation. Interrupt the real
// exchange in the child process without adding a production crash switch.
async function interruptedWorker(profile, at) {
  const host = path.join(profile, 'test-engine')
  await fs.mkdir(path.join(host, 'scripts'), { recursive: true })
  await fs.writeFile(path.join(host, 'scripts', 'studio_text_transaction.py'), [
    'import os, sys',
    'sys.path.insert(0, ' + JSON.stringify(path.join(engine, 'scripts')) + ')',
    'import studio_text_transaction as tx',
    'count = 0',
    'swap = tx._exchange',
    'def interrupt(*args):',
    '    global count',
    '    swap(*args)',
    '    count += 1',
    '    if count == ' + at + ': os._exit(86)',
    'tx._exchange = interrupt',
    'raise SystemExit(tx.main())',
  ].join('\n'))
  return new TextTransactions(host, python, profile)
}

test('a fresh host can recover a real interrupted save only with its own profile and folder', async t => {
  for (const at of [1, 2]) {
    const { folder, profile, changes } = await fixture(t)
    const interrupted = await interruptedWorker(profile, at)
    await assert.rejects(interrupted.commit(folder, changes), { code: 'TEXT_RECOVERY_REQUIRED' })
    assert.equal(await hasPendingTransaction(folder.root), true)
    const journal = path.join(folder.root, '.caesura-studio-transaction', 'journal.json')
    const prior = await fs.readFile(journal)
    const host = new TextTransactions(engine, python, profile)
    const copied = path.join(profile, 'copy')
    await fs.cp(folder.root, copied, { recursive: true })
    await assert.rejects(host.recover(await directory(copied)), { code: 'TEXT_RECOVERY_REQUIRED' })
    assert.deepEqual(await fs.readFile(path.join(copied, '.caesura-studio-transaction', 'journal.json')), prior)
    const foreign = new TextTransactions(engine, python, path.dirname(profile))
    await assert.rejects(foreign.recover(folder), { code: 'TEXT_RECOVERY_REQUIRED' })
    assert.deepEqual(await fs.readFile(journal), prior)
    const result = await host.recover(folder)
    assert.equal(result.status, at === 1 ? 'rolled_back' : 'committed')
    for (const change of changes) {
      const revision = at === 1 ? change.expectedRevision : hash(change.text)
      assert.equal(hash(await fs.readFile(path.join(folder.root, change.path))), revision)
      assert.equal(result.files.find(item => item.path === change.path).revision, revision)
    }
    assert.equal(await hasPendingTransaction(folder.root), false)
    assert.deepEqual(await host.recover(folder), { status: 'clean', files: [] })
  }
})

test('the recovery credential never enters the project or follows a linked key', async t => {
  const { folder, profile, changes } = await fixture(t)
  const local = new TextTransactions(engine, python, folder.root)
  const before = await fs.readdir(folder.root)
  await assert.rejects(local.commit(folder, changes), { code: 'PROFILE_WRITE_FAILED' })
  assert.deepEqual(await fs.readdir(folder.root), before)
  const key = path.join(profile, 'studio-text-transactions.key')
  const external = path.join(path.dirname(profile), 'private')
  await fs.writeFile(external, Buffer.alloc(32, 7), { mode: 0o600 })
  await fs.link(external, key)
  const host = new TextTransactions(engine, python, profile)
  await assert.rejects(host.commit(folder, changes), { code: 'PROFILE_WRITE_FAILED' })
  assert.equal(await hasPendingTransaction(folder.root), false)
  assert.deepEqual(await fs.readFile(external), Buffer.alloc(32, 7))
})

test('a failed launch cannot be treated as a successful commit', async t => {
  const { folder, profile, changes } = await fixture(t)
  const service = new TextTransactions(engine, path.join(profile, 'no-python'), profile)
  await assert.rejects(service.commit(folder, changes), { code: 'TOOLS_NOT_FOUND' })
  assert.equal(await hasPendingTransaction(folder.root), false)
})

test('invalid UTF-16 and overlarge renderer requests never reach the writer', async t => {
  const { folder, profile, changes, service } = await fixture(t)
  for (const invalid of [[], Array(51).fill(changes[0]), [{ ...changes[0], text: '\ud800' }],
    [null], [{ ...changes[0], expectedRevision: 'bad' }]]) {
    await assert.rejects(service.commit(folder, invalid), { code: 'INVALID_REQUEST' })
  }
  await assert.rejects(service.commit(folder, [{ ...changes[0], text: 'a'.repeat(2 * 1024 * 1024 + 1) }]),
    { code: 'TOO_LARGE' })
  assert.equal(await hasPendingTransaction(folder.root), false)
  assert.deepEqual(await fs.readdir(profile), [])
})
