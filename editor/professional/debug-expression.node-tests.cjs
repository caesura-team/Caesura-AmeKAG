const assert = require('node:assert/strict')
const test = require('node:test')
const { compileExpression, evaluateExpression, compileHit, compileLog } = require('./debug-expression.cjs')

const scopes = {
  f: { score: 7, items: { 1: { name: '苹果' } }, empty: '', zero: 0, big: 9007199254740993n },
  sf: { chapter: 2 }, tf: { locked: false }, lf: { count: 3 }, mp: { 作者: '小蓝' },
}
const roundTrip = text => JSON.parse(JSON.stringify(compileExpression(text)))
const evaluate = text => evaluateExpression(roundTrip(text), scopes)

test('nested conditions use the runtime and/or rewrite without allowing calls or assignments', () => {
  assert.deepEqual(roundTrip('f.score ? 1 : 2'), roundTrip('(f.score and 1) or 2'))
  assert.equal(evaluate('f.missing ?? f.score == 7 ? "命中" : "未命中"'), '命中')
  assert.equal(evaluate('f.score ? f.missing ?? 0 : 1 / 0'), 0)
  assert.equal(evaluate('true ? false : "fallback"'), 'fallback')
  assert.equal(evaluate('false ? 1 / 0 : f.score == 7 ? 2 : 3'), 2)
  assert.equal(evaluate('(true ? false ? 1 : 2 : 3) * 5'), 10)
  assert.equal(evaluateExpression(compileLog('{f.score > 5 ? "a:b" : "?"}')[1], scopes), 'a:b')
  for (const bad of ['f.x ? 1', 'f.x : 1', 'f.x ? : 2', 'f.x ? f.y = 2 : 3',
    'true ? 1 : os.clock()', 'f.x ? 1 : 2 : 3', '1?1:'.repeat(30) + '1']) {
    assert.throws(() => compileExpression(bad))
  }
})


test('conditions use JSON data, typed path segments and Lua precedence', () => {
  assert.deepEqual(roundTrip('f.items[1].name != "梨"'), {
    op: '~=', a: { op: 'path', parts: ['f', 'items', 1, 'name'] }, b: { op: 'literal', value: '梨' },
  })
  assert.deepEqual(roundTrip('!tf.locked'), { op: 'not', a: { op: 'path', parts: ['tf', 'locked'] } })
  assert.deepEqual(roundTrip('-lf.count'), { op: 'neg', a: { op: 'path', parts: ['lf', 'count'] } })
  assert.deepEqual(roundTrip('nil'), { op: 'nil' })
  assert.equal(evaluate('f.score + sf.chapter * lf.count'), 13)
  assert.equal(evaluate('-(f.score + sf.chapter) / lf.count'), -3)
  assert.equal(evaluate('9 - 2 - 3'), 4)
  assert.equal(evaluate('mp.作者 == "小蓝" && f.items[1].name ~= \'梨\' and not tf.locked'), true)
  assert.equal(evaluate('f.score >= 7 or false and false'), true)
  assert.equal(evaluate('f.score < 9 and f.zero > 0'), false)
  assert.equal(evaluate('tf.locked and f.score'), false)
  assert.equal(evaluate('true and 1.5 * 4 + 0.5 - 0.25'), 6.25)
  assert.equal(evaluate('tf.locked || 2.25e1 > 21'), true)
  assert.equal(evaluate('f.score == "7"'), false)
  assert.equal(evaluate('f.score <= 6'), false)
  assert.equal(evaluate('"🎬" > "苹"'), true)
  assert.equal(evaluate('f.zero or 8'), 0)
  assert.equal(evaluate('f.empty ?? 8'), '')
  assert.equal(evaluate('false and (1 / 0)'), false)
  assert.equal(evaluate('f.missing.name == nil'), true)
  assert.equal(evaluate('f.missing or f'), scopes.f)
  assert.equal(evaluate('"a\\n\\"b\\\\"'), 'a\n"b\\')
  assert.equal(evaluate('f.big'), 9007199254740993n)
  assert.equal(evaluate('f.big > 9007199254740991'), true)
  assert.equal(evaluate('f.big - 2'), 9007199254740991)
  assert.equal(evaluate('f.big + 2'), 9007199254740995n)
  assert.equal(evaluate('4294967296 * 4294967296'), 0)
  assert.throws(() => evaluate('f.score / 1e-320'), /finite/)
  const manyNodes = n => n === 1 ? '1' : '(' + manyNodes(n / 2) + '+' + manyNodes(n / 2) + ')'
  assert.equal(evaluate(manyNodes(32)), 32)
  assert.throws(() => compileExpression(manyNodes(64)))
})

test('only raw fields are readable, never inherited properties, accessors or executable snippets', () => {
  let accessed = false
  const f = Object.create({ inherited: 1 })
  Object.defineProperty(f, 'getter', { get() { accessed = true; return 'unexpected' } })
  for (const text of ['f.inherited', 'f.getter', 'f.__proto__', 'f.constructor.prototype', 'f.toString']) {
    assert.equal(evaluateExpression(roundTrip(text), { f }), undefined)
  }
  assert.equal(accessed, false)
  for (const invalid of ['f.score = 4', 'f.a()', 'io.open("file")', 'f[tf.a]', 'b', 'f.x;print(1)', 'f.1', 'f[1.5]',
    'f[-1]', '1..2', '1e900', '9007199254740993', '1 +', '1 foo', 'true()', 'f score', 'f.', 'f[0', '(f',
    "'unterminated", '"\\q"', '"\uD800"', '', null, {}, '!'.repeat(40) + 'true', '1+'.repeat(40) + '1',
    '('.repeat(60) + 'true' + ')'.repeat(60), 'f' + '.a'.repeat(20), 'f' + ' '.repeat(512)]) {
    assert.throws(() => compileExpression(invalid), Error, String(invalid))
  }
  for (const invalid of ['1 / 0', 'f.missing + 2', '1 < "2"', 'true > false', 'f + 1', '-"1"']) {
    assert.throws(() => evaluate(invalid))
  }
})

test('hit counts accept only bounded positive integers and explicit comparison or modulo', () => {
  assert.equal(compileHit('  '), undefined)
  assert.equal(compileHit(undefined), undefined)
  assert.equal(compileHit(null), undefined)
  assert.deepEqual(compileHit('10'), { op: '==', count: 10 })
  for (const op of ['==', '>', '<', '>=', '<=', '%']) {
    assert.deepEqual(compileHit(' ' + op + ' 20 '), { op, count: 20 })
  }
  for (const text of ['-1', '1e3', '1.2', '% 0', '0', '==0', '2147483648', '!= 3', 'abc', '1 + 1', []]) {
    assert.throws(() => compileHit(text), Error, String(text))
  }
})

test('logpoints preserve braces and interpolate only bounded read-only expressions', () => {
  const log = compileLog('{{score}} = {f.score + 1}{ "}" } / {mp.作者}')
  assert.deepEqual(log.map(part => typeof part === 'string' ? part : evaluateExpression(part, scopes)),
    ['{score} = ', 8, '', '}', ' / ', '小蓝', ''])
  assert.deepEqual(compileLog('{{{f.score}}}'), ['{', roundTrip('f.score'), '}'])
  assert.deepEqual(compileLog('第一章'), ['第一章'])
  assert.equal(compileLog('{f.x}'.repeat(16)).length, 33)
  assert.equal(evaluateExpression(compileLog('{"a\\"}b"}')[1], scopes), 'a"}b')
  for (const bad of ['{f.score', '}', '{}', '{f.x=3}', '{print(1)}', '{f.x}'.repeat(17), 'x'.repeat(2049)]) {
    assert.throws(() => compileLog(bad))
  }
})
