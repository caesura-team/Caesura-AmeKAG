const assert = require('node:assert/strict')
const path = require('node:path')
const test = require('node:test')
const { StudioLanguage } = require('./language.cjs')

const filename = '章节/入学 🎬.ks'
const workspace = { documents: [filename, 'entry.lua'] }
const root = path.resolve('engine')
const input = (method, text, column) => ({ path: filename, method, text, column })

// Only the process boundary is substituted. Drive completions and cancellation
// separately so a killed process can still deliver a late callback.
function fixture() {
  const calls = []
  const service = new StudioLanguage(root, (executable, args, options, done) => {
    const call = { executable, args, options, done, killed: false,
      kill() { this.killed = true },
      reply(value) { done(null, JSON.stringify(value)) },
    }
    call.stdin = { on() {}, end(text) { call.text = text } }
    calls.push(call)
    return call
  })
  return { service, calls, query: request => service.query(workspace, request) }
}

test('semantic service accepts normalized UTF-8 offsets only if they match the supplied source', async () => {
  const { query, calls } = fixture()
  const text = '🙂\n*start'
  const entry = { token: 2, cmd: 'label', start: 6, end: 11, expected: 'start', name: 'start' }
  const data = { schema: 1, bytes: Buffer.byteLength(text), complete: true, tokens: [],
    definitions: [entry], edges: [], assets: [], exits: [], issues: [] }
  const pending = query(input('semantics', '\ufeff🙂\r\n*start'))
  assert.equal(calls[0]?.text, text)
  calls[0].reply(data)
  assert.deepEqual(await pending, { method: 'semantics', data })
  for (const change of [{ bytes: 9 }, { schema: 2 }, { definitions: [{ ...entry, start: 2 }] },
    { definitions: [{ ...entry, expected: 'old' }] }, { issues: [{}] }]) {
    const rejected = query(input('semantics', text))
    calls.at(-1).reply({ ...data, ...change })
    await assert.rejects(rejected, { code: 'LANGUAGE_UNAVAILABLE' })
  }
})

test('only KAG documents in the current project may call fixed language operations', async () => {
  const { query, calls } = fixture()
  const request = input('diagnostics', 'text')
  for (const unsafe of [null, {}, { ...request, path: 'outside.ks' }, { ...request, path: 'entry.lua' },
    { ...request, method: 'debug' }, { ...request, method: 'eval' }, { ...request, method: '__proto__' },
    input('hover', '[ch]', 0), input('hover', '[ch]', '2'), input('hover', '[ch]', 6), input('diagnostics', '\ud800'),
    input('index', '书'.repeat(700000)), input('completion', '[ch \n')]) {
    await assert.rejects(query(unsafe))
  }
  assert.equal(calls.length, 0)
})

test('label and file offsets stay precise through BOM, CRLF and UTF-8 text', async () => {
  const { query, calls } = fixture()
  const text = '\uFEFF*start\r\n[ch text="你好🎬"] [jump target="*start"][call storage="章 2.ks"]'
  const normalized = text.slice(1).replace(/\r\n/g, '\n')
  const request = query(input('index', text))
  const call = calls[0]
  assert.equal(call.text, normalized)
  assert.equal(call.options.cwd, root)
  assert.equal(call.options.shell, false)
  assert.deepEqual(call.args, ['-E', path.join(__dirname, 'kag-service.lua'), 'index', ''])
  assert.equal(call.executable, path.join(root, 'external/lua', process.platform === 'win32' ? 'lua.exe' : 'lua'))
  call.reply([{ kind: 'definition', name: 'start', offset: 1 },
    { kind: 'reference', name: 'start', offset: Buffer.byteLength(normalized.slice(0, normalized.lastIndexOf('start'))) },
    { kind: 'file', name: '章 2.ks', offset: Buffer.byteLength(normalized.split('章 2.ks')[0]) }])
  const line = normalized.split('\n')[1]
  const result = await request
  assert.deepEqual(result.locations, [
    { kind: 'definition', name: 'start', line: 1, column: 2, endColumn: 7 },
    { kind: 'reference', name: 'start', line: 2, column: line.indexOf('start') + 1, endColumn: line.indexOf('start') + 6 },
    { kind: 'file', name: '章 2.ks', line: 2, column: line.indexOf('章') + 1, endColumn: line.indexOf('章') + 7 },
  ])
  const invalid = query(input('index', text))
  calls[1].reply([{ kind: 'reference', name: 'start', offset: 2 }])
  await assert.rejects(invalid)
})

// Exercise the same tokenizer and UTF-16 mapping that feed both rename
// providers. The engine distribution is optional in source-only jobs.
if (process.env.CAESURA_TEST_ENGINE) {
  test('a missing endif shares the semantic start and points past the emoji in both editor hosts', async t => {
    const service = new StudioLanguage(path.resolve(process.env.CAESURA_TEST_ENGINE))
    t.after(() => service.dispose())
    const source = '\ufeff; 破损\r\n*surviving\r\n[ch text="雨 🚆"] [if exp="true"]\r\n'
    const { data } = await service.query(workspace, input('semantics', source))
    const { issues } = await service.query(workspace, input('diagnostics', source))
    assert.equal(data.issues[0].start, 41)
    assert.deepEqual(issues.map(item => [item.line,item.column,item.endColumn,item.severity]), [[3,18,21,'error']])
    assert.match(issues[0].message, /endif/)
    const resolved = await service.query(workspace, input('diagnostics', source + '[endif]'))
    assert.deepEqual(resolved.issues, [])
  })

  test('a macro contributes its static targets once in source order, without editing dialogue or its calls', async t => {
    const service = new StudioLanguage(path.resolve(process.env.CAESURA_TEST_ENGINE))
    t.after(() => service.dispose())
    const lines = [
      '[macro name=go]',
      '; [jump target=*finish]',
      '[ch text="🎬 *finish"][jump target="*finish"]',
      '[call storage=[=[另一章.ks]=]]',
      '[jump target="%dest"]',
      '[endmacro]',
      '[go][go]',
      '*finish',
      '[end]',
    ]
    const { locations } = await service.query(workspace, input('index', '\uFEFF' + lines.join('\r\n')))
    assert.deepEqual(locations.map(item => [item.kind, item.name, item.line, item.column]), [
      ['reference', 'finish', 3, lines[2].lastIndexOf('finish') + 1],
      ['file', '另一章.ks', 4, lines[3].indexOf('另一章.ks') + 1],
      ['definition', 'finish', 8, 2],
    ])
    for (const item of locations) {
      assert.equal(lines[item.line - 1].slice(item.column - 1, item.endColumn - 1), item.name)
    }
  })

  test('a shadowing definition in a nested macro is visible to the unique-definition rename guard', async t => {
    const service = new StudioLanguage(path.resolve(process.env.CAESURA_TEST_ENGINE))
    t.after(() => service.dispose())
    const source = '[macro outer]\r[macro inner]\r*end_here\r[endmacro]\r[endmacro]\r[jump *end_here]\r*end_here'
    const { locations } = await service.query(workspace, input('index', source))
    assert.deepEqual(locations.map(item => [item.kind, item.name, item.line]), [
      ['definition', 'end_here', 3], ['reference', 'end_here', 6], ['definition', 'end_here', 7],
    ])
  })

  test('only labels reached through macro substitution are unsafe for a direct rename', async t => {
    const service = new StudioLanguage(path.resolve(process.env.CAESURA_TEST_ENGINE))
    t.after(() => service.dispose())
    const source = [
      '[macro name=route args="dest,caption"]',
      '[ch text="%caption%"]',
      '[jump target="%dest%"]',
      '[endmacro]',
      '[macro wrapper args="1"]',
      '[route dest="*chapter_%1%"]',
      '[endmacro]',
      '[route dest="*finish" caption="*safe"]',
      '[wrapper second]',
      '[jump *safe]',
      '*finish',
      '*chapter_second',
      '*safe',
      '[end]',
    ].join('\n')
    const { locations } = await service.query(workspace, input('index', source))
    assert.deepEqual(locations.map(item => [item.kind, item.name, !!item.renameBlocked]), [
      ['reference', 'safe', false], ['definition', 'finish', true],
      ['definition', 'chapter_second', true], ['definition', 'safe', false],
    ])
  })

  test('macro target analysis terminates on recursive forwarding and never guesses a label for a missing argument', async t => {
    const service = new StudioLanguage(path.resolve(process.env.CAESURA_TEST_ENGINE))
    t.after(() => service.dispose())
    const source = [
      '[macro repeatRoute args="label"]', '[call target="*%label%"]',
      '[repeatRoute label="%label%"]', '[endmacro]',
      '[repeatRoute title="*other"]', '[repeatRoute label="ending"]', '*ending', '*other',
    ].join('\n')
    const { locations } = await service.query(workspace, input('index', source))
    assert.deepEqual(locations.map(item => [item.name, !!item.renameBlocked]), [['ending', true], ['other', false]])
  })

  test('unbounded target substitution preserves the outline but suppresses incomplete automatic edits', async t => {
    const service = new StudioLanguage(path.resolve(process.env.CAESURA_TEST_ENGINE))
    t.after(() => service.dispose())
    const source = [
      '[macro relay args="dest"]', '[jump target="%dest%"]',
      '[relay dest="%dest%%dest%"]', '[endmacro]', '[relay dest="*ending"]', '*ending', '*other',
    ].join('\n')
    const { locations } = await service.query(workspace, input('index', source))
    assert.deepEqual(locations.map(item => [item.name, item.renameBlocked]), [['ending', true], ['other', true]])
  })
}

test('command and parameter hints ignore comments, literal brackets and later tags', async () => {
  const { calls, query } = fixture()
  for (const s of ['; [ch ', '[ch text="dangling [', '你好', '[bg][ch]']) {
    assert.deepEqual((await query(input('completion', s))).items, [])
  }
  assert.equal(calls.length, 0)
  assert.equal((await query(input('hover', '[ch text="' + 'x'.repeat(65536), 2))).hover, undefined)
  assert.equal(calls.length, 0)
  const line = '[bg][ch text="你好 [x]" na'
  const request = query(input('completion', line))
  assert.equal(calls[0].text, '[ch text="你好 [x]" na')
  calls[0].reply([{ label: 'name', kind: 5, insertText: 'name=' }])
  const completion = await request
  assert.equal(completion.startColumn, line.length - 1)
  assert.equal(completion.endColumn, line.length + 1)
  assert.equal(completion.items[0].insertText, 'name=')
  const hover = query(input('hover', '[ch text="你好"][bg]', 6))
  assert.equal(calls[1].text, 'ch')
  assert.equal(calls[1].args.at(-1), 'text')
  calls[1].reply([{ title: '[ch]', text: 'detail' }])
  assert.deepEqual((await hover).hover, { title: '[ch]', text: 'detail', startColumn: 5, endColumn: 9 })
  const expr = query(input('completion', '[if exp="f'))
  calls[2].reply([{ label: 'f.', kind: 5 }])
  assert.equal((await expr).items[0].label, 'f.')
})

test('a synchronous process launch failure does not leak a worker slot', async () => {
  const service = new StudioLanguage(root, () => { throw new Error('no tool') })
  for (let i = 0; i < 6; i++) {
    await assert.rejects(service.query(workspace, input('index', '*start')), { code: 'LANGUAGE_UNAVAILABLE' })
  }
  await service.dispose()
})

test('truncation and earlier diagnostics map to their own UTF-16 ranges regardless of report order', async () => {
  const { calls, query } = fixture()
  const source = '\uFEFF*start\r\n[if exp="bad &&"]\r台词🎬 [set]\n[bg'
  const pending = query(input('diagnostics', source))
  calls[0].reply([
    { line: 4, col: 1, severity: 1, message: 'stopped' },
    { line: 2, col: 1, severity: 1, message: 'bad expression' },
    { line: 3, col: Buffer.byteLength('台词🎬 ') + 1, severity: 2, message: 'flag' },
  ])
  const { issues } = await pending
  assert.deepEqual(issues.map(item => [item.line, item.column, item.endColumn, item.severity]), [
    [2, 1, 4, 'error'], [3, 6, 10, 'warning'], [4, 1, 4, 'error'],
  ])
})

test('abort, failure and project disposal release queued and running scripts without starting old work', async () => {
  const { service, calls } = fixture()
  const files = Array.from({ length: 7 }, (_, n) => 'chapter-' + n + '.ks')
  const aborts = files.map(() => new AbortController())
  const requests = files.map((path, n) => service.query({ documents: files },
    { method: 'index', path, text: '*chapter' + n }, aborts[n].signal))
  assert.equal(calls.length, 4)
  const all = Promise.allSettled(requests)
  aborts[4].abort()
  aborts[2].abort()
  assert.ok(calls[2].killed)
  calls[2].done(new Error('terminated'))
  assert.equal(calls[4].text, '*chapter5')
  calls[0].done(new Error('private local logs'))
  assert.equal(calls[5].text, '*chapter6')
  const closed = service.dispose()
  for (const n of [1, 3, 4, 5]) {
    assert.ok(calls[n].killed)
    calls[n].reply([])
  }
  const results = await all
  assert.equal(results[0].reason.code, 'LANGUAGE_UNAVAILABLE')
  assert.ok(!results[0].reason.message.includes('private'))
  for (const result of results.slice(1)) assert.equal(result.reason.code, 'LANGUAGE_CANCELLED')
  await closed
})

test('a new project with the same document name is independent of pending work', async () => {
  const previous = fixture(), next = fixture()
  const first = previous.query(input('index', '*old'))
  const second = next.query(input('index', '*new'))
  const stale = assert.rejects(first, { code: 'LANGUAGE_CANCELLED' })
  const closed = previous.service.dispose()
  previous.calls[0].reply([{ kind: 'definition', name: 'old', offset: 1 }])
  next.calls[0].reply([{ kind: 'definition', name: 'new', offset: 1 }])
  await Promise.all([closed, stale])
  assert.equal((await second).locations[0].name, 'new')
  await next.service.dispose()
})

test('latest buffer wins, a different method stays active and disposal drains owned processes', async () => {
  const { calls, query, service } = fixture()
  const before = query(input('diagnostics', '[set]'))
  const pending = query(input('index', '*start'))
  const line = '[ch text="🎬"] [set]'
  const after = query(input('diagnostics', line))
  assert.equal(calls[0].killed, true)
  assert.equal(calls[1].killed, false)
  const stale = assert.rejects(before, { code: 'LANGUAGE_CANCELLED' })
  calls[2].reply([{ line: 1, col: Buffer.byteLength(line.split('[set]')[0]) + 1, message: 'missing', severity: 1 }])
  calls[0].reply([])
  const { issues } = await after
  assert.equal(issues[0].path, filename)
  assert.equal(issues[0].severity, 'error')
  assert.equal(issues[0].column, line.indexOf('[set]') + 1)
  await stale
  const ended = assert.rejects(pending, { code: 'LANGUAGE_CANCELLED' })
  const closing = service.dispose()
  assert.equal(calls[1].killed, true)
  calls[1].done(new Error('terminated'))
  await Promise.all([ended, closing])
  await assert.rejects(query(input('completion', '[')), { code: 'LANGUAGE_CANCELLED' })
})
