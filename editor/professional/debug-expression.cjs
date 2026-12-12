// Debug expressions are data, never Lua or JavaScript source. Both the
// scheduler's breakpoint evaluator and the stopped-frame console use this AST.
const scopes = new Set(['f', 'sf', 'tf', 'mp', 'lf'])
const identifier = /^[\p{L}_][\p{L}\p{N}_]*$/u
const aliases = new Map([['||', 'or'], ['??', 'or'], ['&&', 'and'], ['!=', '~='], ['!', 'not']])
const precedence = new Map([
  ['or', 1], ['and', 2], ['==', 3], ['~=', 3], ['>', 3], ['<', 3], ['>=', 3], ['<=', 3],
  ['+', 4], ['-', 4], ['*', 5], ['/', 5],
])
const escapes = { n: '\n', r: '\r', t: '\t', '\\': '\\', '"': '"', "'": "'" }

function bounded(text, length) {
  if (typeof text !== 'string' || text.length > length || /[\uD800-\uDFFF]/u.test(text)) {
    throw new Error('Expected valid text up to ' + length + ' characters.')
  }
}

function compileExpression(text) {
  bounded(text, 512)
  const lexer = /\s+|[\p{L}_][\p{L}\p{N}_]*|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|==|!=|~=|>=|<=|&&|\|\||\?\?|[!+\-*/.()[\]<>"'?:]/uy
  let cursor = 0, nodes = 0
  function fail() { throw new Error('Invalid read-only KAG expression at column ' + (cursor + 1) + '.') }
  function scan() {
    while (cursor < text.length) {
      lexer.lastIndex = cursor
      const match = lexer.exec(text)
      if (!match) fail()
      cursor = lexer.lastIndex
      if (match[0].trim()) return match[0]
    }
    return ''
  }
  let token = scan()
  function next() {
    const current = token
    token = scan()
    return current
  }
  function expect(wanted) { if (next() !== wanted) fail() }
  function stringLiteral(quote) {
    let value = ''
    while (cursor < text.length) {
      const ch = text[cursor++]
      if (ch === quote) {
        token = scan()
        return value
      }
      if (ch === '\\') {
        const escaped = text[cursor++]
        if (!Object.hasOwn(escapes, escaped)) fail()
        value += escapes[escaped]
      } else value += ch
    }
    fail()
  }
  function path() {
    const parts = [next()]
    while (token === '.' || token === '[') {
      if (parts.length >= 16) fail()
      if (next() === '.') {
        if (!identifier.test(token)) fail()
        parts.push(next())
      } else {
        if (!/^\d+$/.test(token) || !Number.isSafeInteger(Number(token))) fail()
        parts.push(Number(next()))
        expect(']')
      }
    }
    return { op: 'path', parts }
  }
  function primary(depth) {
    if (token === '(') {
      next()
      const group = parse(1, depth + 1)
      expect(')')
      return group
    }
    if (token === 'not' || token === '!' || token === '-') {
      return { op: next() === '-' ? 'neg' : 'not', a: parse(6, depth + 1) }
    }
    if (scopes.has(token)) return path()
    if (token === '"' || token === "'") return { op: 'literal', value: stringLiteral(token) }
    if (token === 'nil') return { op: next() }
    if (token === 'false' || token === 'true') return { op: 'literal', value: next() === 'true' }
    if (!/^\d/.test(token)) fail()
    const value = Number(next())
    if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) fail()
    return { op: 'literal', value }
  }
  function parse(min, depth) {
    if (depth > 24) fail()
    let a = primary(depth)
    for (;;) {
      const op = aliases.get(token) ?? token
      const rank = precedence.get(op)
      if (!rank || rank < min) break
      next()
      a = { op, a, b: parse(rank + 1, depth + 1) }
    }
    // Match kag.expr's right-associative and/or lowering, including its
    // false/nil fallback. Both evaluators retain their short-circuit rules.
    if (min === 1 && token === '?') {
      next()
      const yes = parse(1, depth + 1)
      expect(':')
      return { op: 'or', a: { op: 'and', a, b: yes }, b: parse(1, depth + 1) }
    }
    return a
  }
  // A long left-associative chain can be deep even with no parentheses.
  function check(ast, depth) {
    if (++nodes > 96 || depth > 24) fail()
    if (ast.a) check(ast.a, depth + 1)
    if (ast.b) check(ast.b, depth + 1)
  }
  const ast = parse(1, 1)
  if (token) fail()
  check(ast, 1)
  return ast
}

function compileHit(text) {
  if (text === undefined || text === null) return
  bounded(text, 64)
  if (!text.trim()) return
  const match = /^(==|>=?|<=?|%)?\s*(\d+)$/.exec(text.trim())
  const count = Number(match?.[2])
  if (!count || count > 2147483647) throw new Error('Expected a positive hit count, e.g. 3, >=5 or %2.')
  return { op: match[1] ?? '==', count }
}

function compileLog(text) {
  bounded(text, 2048)
  const segments = ['']
  let cursor = 0
  while (cursor < text.length) {
    const ch = text[cursor++]
    if ((ch === '{' || ch === '}') && text[cursor] === ch) {
      cursor++
      segments[segments.length - 1] += ch
    } else if (ch === '{') {
      if (segments.length > 32) throw new Error('A logpoint can contain at most 16 expressions.')
      const start = cursor
      let quote
      while (cursor < text.length) {
        const mark = text[cursor]
        if (quote) {
          if (mark === '\\') cursor++
          else if (mark === quote) quote = undefined
        } else if (mark === '"' || mark === "'") quote = mark
        else if (mark === '}') break
        cursor++
      }
      if (cursor >= text.length) throw new Error('Missing } in logpoint.')
      segments.push(compileExpression(text.slice(start, cursor)), '')
      cursor++
    } else if (ch === '}') throw new Error('Escape a literal } as }} in logpoints.')
    else segments[segments.length - 1] += ch
  }
  return segments
}

function truthy(value) { return value !== undefined && value !== false }
function numeric(value) { return typeof value === 'bigint' || Number.isFinite(value) }

function calculate(op, a, b) {
  if (!numeric(a) || !numeric(b)) throw new Error('Expected numeric KAG operands.')
  if (op === '/') {
    if (b === 0 || b === 0n) throw new Error('Division by zero.')
    return Number(a) / Number(b)
  }
  // Lua integers are signed 64-bit. Keep exact results when the operands
  // are integers and only convert back to Number inside the safe range.
  if ((typeof a === 'bigint' || Number.isSafeInteger(a)) && (typeof b === 'bigint' || Number.isSafeInteger(b))) {
    const x = BigInt(a), y = BigInt(b)
    const value = BigInt.asIntN(64, op === '+' ? x + y : op === '-' ? x - y : x * y)
    return Number.isSafeInteger(Number(value)) ? Number(value) : value
  }
  const x = Number(a), y = Number(b)
  return op === '+' ? x + y : op === '-' ? x - y : x * y
}

function evaluateExpression(ast, variables) {
  const { op, parts } = ast
  if (op === 'nil') return undefined
  if (op === 'literal') return ast.value
  if (op === 'path') {
    let value = variables
    for (const key of parts) {
      if (!value || typeof value !== 'object') return undefined
      value = Object.getOwnPropertyDescriptor(value, key)?.value
    }
    return value ?? undefined
  }
  const a = evaluateExpression(ast.a, variables)
  if (op === 'not') return !truthy(a)
  if (op === 'and') return truthy(a) ? evaluateExpression(ast.b, variables) : a
  if (op === 'or') return truthy(a) ? a : evaluateExpression(ast.b, variables)
  const b = op === 'neg' ? a : evaluateExpression(ast.b, variables)
  if (op === '==' || op === '~=') {
    const equal = a === b || (numeric(a) && numeric(b) && a <= b && a >= b)
    return op === '==' ? equal : !equal
  }
  if (['<', '<=', '>', '>='].includes(op)) {
    let order
    if (typeof a === 'string' && typeof b === 'string') order = Buffer.compare(Buffer.from(a), Buffer.from(b))
    else if (numeric(a) && numeric(b)) order = a < b ? -1 : a > b ? 1 : 0
    else throw new Error('Compare two KAG numbers or two strings.')
    return op === '<' ? order < 0 : op === '>' ? order > 0 : op === '<=' ? order <= 0 : order >= 0
  }
  const result = op === 'neg' ? calculate('-', 0, a) : calculate(op, a, b)
  if (!numeric(result)) throw new Error('Non-finite KAG number.')
  return result
}

module.exports = { compileExpression, evaluateExpression, compileHit, compileLog }
