const assert = require('node:assert/strict')
const test = require('node:test')
const path = require('node:path')
const { tokenPositions, Snapshot, sourceFiles, breakpoints } = require('./debug-model.cjs')

if (process.env.CAESURA_TEST_ENGINE) test('the real parser maps a large quoted dialogue and its adjacent cue within the service budget', async t => {
  const fs = require('node:fs/promises')
  const os = require('node:os')
  const { positions } = require('./debug-model.cjs')
  const game = await fs.mkdtemp(path.join(os.tmpdir(), 'caesura-long-dialogue-'))
  t.after(() => fs.rm(game, { recursive: true, force: true }))
  const file = { name: 'large.ks' }
  const dialogue = '[ch text="' + '月🌙abc[scene]'.repeat(80000) + '\\"你好\\""]'
  await fs.writeFile(path.join(game, file.name), dialogue + '[p]\n[end]\n')
  const index = await positions({ game, engine: path.resolve(process.env.CAESURA_TEST_ENGINE) }, file)
  assert.deepEqual(index, [{ line: 1, column: 1 }, { line: 1, column: dialogue.length + 1 }, { line: 2, column: 1 }])
})

test('validates advanced breakpoints independently, without executing user text', () => {
  const points = breakpoints([{ line: 1, column: 1 }], [
    { line: 1, condition: 'f.n > 1', hitCondition: '%2', logMessage: 'score {f.n}' },
    { line: 1, condition: 'f.n=3' }, { line: 1, hitCondition: '0' }, { line: 1, logMessage: '{os.exit()}' },
  ])
  assert.deepEqual(points.map(item => item.verified), [true, false, false, false])
  assert.deepEqual(points[0].hit, { op: '%', count: 2 })
})

test('only a bound scalar leaf in the correct frame can be edited', () => {
  let id = 0
  const view = new Snapshot({ frames: [{ lf: { n: 42 } }, { lf: { n: 7 } }], f: { a: { n: 4 } } }, () => ++id)
  const ref = view.scopes(2).find(item => item.name === 'lf').variablesReference
  const binding = view.binding({ variablesReference: ref, name: 'n' })
  assert.equal(binding.depth, 1)
  assert.deepEqual(binding.parts, ['lf', 'n'])
  assert.throws(() => view.binding({ variablesReference: ref, name: 'other' }))
  for (const expression of ['f.a', 'f.a.n + 1', 'f.__proto__', 'f.a.missing']) {
    assert.throws(() => view.binding({ expression, frameId: 1 }))
  }
  assert.equal(view.evaluate({ expression: 'lf.n + f.a.n', frameId: 2 }).result, '11')
})

test('integer watch values preserve the native 64-bit decimal digits', () => {
  const { parseSnapshot } = require('./debug-model.cjs')
  const data = parseSnapshot('{"frames":[{}],"f":{"score":9007199254740993}}')
  const view = new Snapshot(data, () => 1)
  assert.equal(view.evaluate({ expression: 'f.score' }).result, '9007199254740993')
})

test('map UTF-8 offsets to UTF-16 columns, including same-line commands', () => {
  const src = '; 注释\n\n🎬[p]\n[end]'
  const positions = tokenPositions(src, [10, 14, 18])
  assert.deepEqual(positions, [{ line: 3, column: 1 }, { line: 3, column: 3 }, { line: 4, column: 1 }])
  const requested = [{ line: 1 }, { line: 3 }, { line: 3, column: 3 }, { line: 4, condition: 'x' }]
  assert.deepEqual(breakpoints(positions, requested).map(b => b.index), [undefined, 1, 2, undefined])
  const stream = [null, null, { line: 1, column: 1 }, { line: 1, column: 1 }, null, { line: 1, column: 8 }, { line: 2, column: 9 }]
  assert.deepEqual(breakpoints(stream, [{ line: 1 }, { line: 1, column: 2 }, { line: 1, column: 9 }, { line: 2 }])
    .map(b => b.index), [3, 6, undefined, 7])
})

if (process.env.CAESURA_TEST_ENGINE) test('real debug locations agree with editor lines across lone CR, CRLF and LF', async t => {
  const fs = require('node:fs/promises')
  const os = require('node:os')
  const { positions } = require('./debug-model.cjs')
  const game = await fs.mkdtemp(path.join(os.tmpdir(), 'caesura-positions-'))
  t.after(() => fs.rm(game, { recursive: true, force: true }))
  const file = { name: '剧本.ks' }
  await fs.writeFile(path.join(game, file.name), '\uFEFF*entry\r[set f.x 2]\r\n🎬[p]\n[end]')
  const points = await positions({ game, engine: path.resolve(process.env.CAESURA_TEST_ENGINE) }, file)
  assert.deepEqual(points, [
    { line: 1, column: 1 }, { line: 2, column: 1 }, { line: 3, column: 1 },
    { line: 3, column: 3 }, { line: 4, column: 1 },
  ])
  assert.deepEqual(breakpoints(points, [{ line: 2 }, { line: 3, column: 3 }, { line: 4 }]).map(p => p.index), [2, 4, 5])
  const pair = { name: '同一行.ks' }
  await fs.writeFile(path.join(game, pair.name), '*start\n[set f.x 2][set f.x 3]\n[end]\n')
  await positions({ game, engine: path.resolve(process.env.CAESURA_TEST_ENGINE) }, pair)
  const snapshot = require('./debug-visual.cjs').visualModel(pair, 3, 'set', [])
  assert.deepEqual(snapshot.cues.map(({ cmd, index, line, column, current }) => [cmd, index, line, column, current]),
    [['set', 2, 2, 1, false], ['set', 3, 2, 12, true], ['end', 4, 3, 1, false]])
})

test('only declared build files resolve into the workspace, including the asset alias', () => {
  const root = path.resolve('project')
  const files = sourceFiles(root, { game: '中文', scenes: ['story.ks', 'assets/script/a.ks'] })
  assert.equal(files.get('projects/中文/story.ks').path, path.join(root, 'story.ks'))
  assert.equal(files.get('assets/script/a.ks'), files.get('projects/中文/assets/script/a.ks'))
  assert.equal(files.has('../a.ks'), false)
  for (const name of ['../out.ks', 'C:/out.ks', '/a.ks', '..\\bad.ks', 'x.lua']) {
    assert.throws(() => sourceFiles(root, { game: 'x', scenes: [name] }))
  }
})

test('frame-based watches never resolve inherited properties or run code', () => {
  let id = 0
  const view = new Snapshot({ frames: [{ lf: { a: 42 }, mp: {} }, { lf: { a: 0 }, mp: {} }],
    f: { array: { 1: { flag: false } } }, sf: {}, tf: {} }, () => ++id)
  const evaluate = (expression, frameId = 1) => view.evaluate({ expression, frameId })
  assert.equal(evaluate('lf.a').result, '42')
  assert.equal(evaluate('lf.a', 2).result, '0')
  assert.equal(evaluate('f.array[1].flag').result, 'false')
  assert.equal(evaluate('f.missing').result, 'nil')
  assert.equal(evaluate('f.toString').result, 'nil')
  const ref = evaluate('f.array').variablesReference
  assert.equal(view.variables(ref)[0].evaluateName, 'f.array[1]')
  for (const expression of ['f.a = 2', 'os.exit()', 'f.a()', 'lf.x;print(1)', 'f[foo()]']) {
    assert.throws(() => evaluate(expression))
  }
  assert.throws(() => evaluate('lf.a', 123))
})
