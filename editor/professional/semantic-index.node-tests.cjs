const assert = require('node:assert/strict')
const test = require('node:test')
const { createHash } = require('node:crypto')

const moduleUnderTest = () => import('./semantic-index.mjs')
const digest = value => createHash('sha256').update(value).digest('hex')
const shared = 'assets/script/开场.ks'
const local = 'story.ks'
function graph(definitions = [], edges = [], issues = []) {
  return { definitions: definitions.map(name => ({ name, start: 1, end: name.length + 1, expected: name })),
    edges, issues, tokens: [], assets: [], exits: [], schema: 1, bytes: 0, complete: !issues.length }
}
const jump = { kind: 'jump', mode: 'file', target: '开场.ks', path: shared, start: 5, end: 14 }
const self = { kind: 'call', mode: 'label', name: 'start', target: '*start', start: 20, end: 25 }
const dynamic = { kind: 'choice', mode: 'dynamic', target: '$f.next', start: 30, end: 37 }

async function fixture() {
  const { SemanticIndex } = await moduleUnderTest()
  const documents = new Map([[local,'story'],[shared,'side'],['开场.ks','other']])
  const parsed = []
  const index = new SemanticIndex()
  const read = async file => {
    const text = documents.get(file)
    if (!text) throw new Error('read failure')
    return { text, revision: digest(text) }
  }
  const parse = async (file, text) => {
    parsed.push(file)
    if (text === 'bad') throw new Error('damaged')
    return graph(text === 'dup' ? ['start','start'] : ['start'],
      file === local ? [jump, self, dynamic] : [self])
  }
  const sync = (more = {}) => index.sync({
    paths: [...documents.keys()], active: local, buffers: new Map(), read, parse, reload: true, ...more,
  })
  return { documents, index, parsed, parse, sync }
}

test('separates local names and exact runtime paths, distinguishing missing and unverified chapters', async () => {
  const f = await fixture()
  const view = await f.sync()
  assert.equal(f.parsed[0], local)
  assert.deepEqual(view.incoming(shared, null).map(r => r.file), [local])
  assert.equal(view.incoming('开场.ks', null).length, 0)
  assert.deepEqual(view.incoming(shared, 'start').map(r => r.file), [shared])
  assert.equal(view.resolve(local, jump).file, shared)
  assert.equal(view.resolve(local, self).file, local)
  assert.equal(view.resolve(local, dynamic).state, 'dynamic')
  f.documents.set(local,'dup')
  assert.equal((await f.sync()).resolve(local, self).state, 'ambiguous')
  f.documents.set(shared,'bad')
  assert.equal((await f.sync()).resolve(local, jump).state, 'unreadable')
  f.documents.delete(shared)
  assert.equal((await f.sync()).resolve(local, jump).state, 'missing')
  assert.equal(view.resolve(local, jump).state, 'resolved', 'earlier views stay immutable')
})

test('only reparses a changed leaf and refreshes reverse edges without stale duplicate counts', async () => {
  const f = await fixture()
  await f.sync()
  f.parsed.length = 0
  assert.equal((await f.sync()).stats.parsed, 0)
  f.documents.set(shared,'new')
  const view = await f.sync()
  assert.deepEqual(f.parsed, [shared])
  assert.deepEqual(view.affected.sort(), [local,shared].sort())
  assert.equal(view.incoming(shared, null).length, 1)
  const dirty = await f.sync({ buffers: new Map([[shared, { text: 'buffer', revision: 'disk', version: 9, dirty: true }]]) })
  assert.equal(dirty.files.get(shared).source, 'buffer')
  assert.equal(dirty.files.get(shared).dirty, true)
  assert.equal(dirty.files.get(shared).version, 9)
  const restored = await f.sync({ reload: false })
  assert.equal(restored.files.get(shared).source, 'new')
  assert.equal(restored.files.get(shared).dirty, false)
  for (let i=0; i<5; ++i) {
    const before = i % 2 ? 'moved.ks' : shared
    const next = i % 2 ? shared : 'moved.ks'
    f.documents.delete(before); f.documents.set(next, 'x' + i)
    const now = await f.sync()
    const g = await fixture()
    g.documents.clear()
    for (const [k,v] of f.documents) g.documents.set(k,v)
    const full = await g.sync()
    for (const p of [...now.files.keys(), shared]) {
      assert.deepEqual(now.incoming(p, 'start'), full.incoming(p, 'start'))
      assert.deepEqual(now.incoming(p, null), full.incoming(p, null))
    }
  }
})

test('late errors and cancelled generations cannot replace the new project view', async () => {
  const f = await fixture()
  const late = Promise.withResolvers()
  const started = Promise.withResolvers()
  const pending = f.sync({ parse: async () => { started.resolve(); return late.promise } })
  await started.promise
  const newView = await f.sync({ paths: [local] })
  late.reject(new Error('obsolete'))
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(f.index.view, newView)
  const aborted = new AbortController()
  aborted.abort()
  await assert.rejects(f.sync({ signal: aborted.signal }), { name: 'AbortError' })
  assert.equal(f.index.view, newView)
})

test('file-qualified labels resolve exactly without stealing a local homonym', async () => {
  const { sync } = await fixture()
  const cross = { ...self, path: shared, target: '开场.ks::*start', start: 70 }
  const view = await sync({ parse:async file => graph(['start'], file === local ? [self, cross] : []) })
  assert.equal(view.resolve(local, cross).file, shared)
  assert.deepEqual(view.incoming(shared, 'start'), [{ file: local, edge: cross }])
  assert.deepEqual(view.incoming(local, 'start'), [{ file: local, edge: self }])
  assert.equal(view.resolve(local, { ...cross, path: '../other.ks' }).state, 'invalid')
})
