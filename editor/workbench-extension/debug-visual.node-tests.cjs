const assert = require('node:assert/strict')
const test = require('node:test')
const { indexOutline, visualModel, adjustment } = require('./debug-visual.cjs')
const { tokenPositions } = require('./debug-model.cjs')

test('selection and frame refresh cannot retarget edits or navigate outside the build', async () => {
  const { VisualSession } = require('./debug-visual.cjs')
  const { sourceFiles } = require('./debug-model.cjs')
  const root = require('node:path').resolve('visual-project')
  const files = sourceFiles(root, { game: 'demo', scenes: ['story.ks', 'assets/script/other.ks'] })
  const file = files.get('projects/demo/story.ks')
  const other = files.get('assets/script/other.ks')
  file.positions = [{ line: 1, column: 1 }, { line: 1, column: 23 }]
  other.positions = [{ line: 21, column: 1 }]
  file.outline = indexOutline({
    graph: { scenes: [], links: [{ from: null, target: 'other.ks', kind: 'call', offset: 22 }] },
    timeline: [{ cmd: 'bg', start: 0 }, { cmd: 'call', start: 22 }],
  }, [0, 22], file.positions)
  const opened = [], sent = [], updates = []
  const api = {
    Uri: { file: fsPath => ({ fsPath }) }, Position: class { constructor(l, c) { this.line = l; this.character = c } },
    Range: class { constructor(start, end) { this.start = start; this.end = end } }, ViewColumn: { One: 1 },
    debug: { breakpoints: [] }, window: { visibleTextEditors: [],
      showTextDocument(uri, options) { opened.push([uri.fsPath, options.selection.start.line]) } },
  }
  const stage = { scene: file.name, command: 'call', index: 2, width: 1920, height: 1080, actors: [
    { name: '夏音', layer: 'front', scene: 'assets/script/other.ks', index: 1, editable: true },
  ] }
  const adapter = { files, tools: { ensureFolder() {} }, cancel: new AbortController(),
    evaluateLua: async () => JSON.stringify(stage), paused() {},
    preview: { update: view => updates.push(view.selected), running() {} },
    sendData: async (action, payload) => sent.push([action, payload]), render() {},
  }
  const view = new VisualSession(api, adapter)
  const { revision } = await view.capture(false)
  const target = { action: 'breakpoint', revision, key: 'c2' }
  await assert.rejects(view.action({ ...target, action: 'unknown' }))
  view.select({ document: { uri: api.Uri.file(file.path) } }, { line: 0, character: 5 })
  assert.deepEqual(updates, ['c1'])
  view.select({ document: { uri: api.Uri.file(file.path) } }, { line: 0, character: 22 })
  assert.deepEqual(updates, ['c1', 'c2'])
  assert.equal(view.state.current.column, 23)
  await view.action({ action: 'reveal', revision, key: 'e0' })
  await view.action({ action: 'reveal', revision, key: 'a0' })
  assert.deepEqual(opened, [[other.path, 0], [other.path, 20]])
  await assert.rejects(view.action({ action: 'reveal', revision, key: '../elsewhere.ks' }))
  await view.action({ action: 'adjust', revision, key: 'a0', changes: { x: 400 } })
  assert.deepEqual(sent, [['adjust', { layer: 'front', x: 400 }]])
  const waiting = await view.capture(42)
  assert.equal(waiting.actors[0].editable, false)
  await assert.rejects(view.action({ action: 'adjust', revision, key: 'a0', changes: { x: 1 } }))
  await assert.rejects(view.action({ action: 'adjust', revision: waiting.revision, key: 'a0', changes: { x: 1 } }))
  view.clear()
  assert.equal(view.state, undefined)
  adapter.evaluateLua = async () => JSON.stringify({ ...stage, scene: 'outside.ks', actors: [] })
  const unmapped = await view.capture(false)
  assert.equal(unmapped.file, undefined)
  assert.deepEqual(unmapped.cues, [])
  await assert.rejects(view.action({ action: 'reveal', revision: unmapped.revision, key: 'current' }))
  adapter.evaluateLua = async () => 'stale'
  assert.equal(await view.capture(42), undefined)
  assert.equal(sent.length, 1)
})

test('same-line cues distinguish line and column breakpoints, including deletion', async () => {
  const { VisualSession } = require('./debug-visual.cjs')
  const uri = { fsPath: '/project/story.ks' }
  const api = {
    SourceBreakpoint: class { constructor(location) { this.location = location; this.enabled = true } },
    Position: class { constructor(line, character) { Object.assign(this, { line, character }) } },
    Location: class { constructor(uri, start) { Object.assign(this, { uri, range: { start } }) } },
    Uri: { file: () => uri },
    debug: { breakpoints: [], addBreakpoints(items) { this.breakpoints.push(...items) },
      removeBreakpoints(items) { this.breakpoints = this.breakpoints.filter(item => !items.includes(item)) } },
  }
  const view = new VisualSession(api, { tools: { ensureFolder() {} } })
  const cues = [3, 14, 27].map((column, index) => ({ line: 1, column, index: index + 1, key: 'c' + index }))
  view.file = { path: uri.fsPath, positions: cues }
  view.state = { cues, revision: 1 }
  for (const item of cues) view.targets.set(item.key, { item, owner: view.file })
  const toggle = key => view.action({ revision: 1, action: 'breakpoint', key })
  api.debug.addBreakpoints([new api.SourceBreakpoint(new api.Location(uri, new api.Position(0, 0)))])
  await toggle('c1')
  view.refreshPoints()
  assert.deepEqual(cues.map(cue => cue.breakpoint), [true, true, false])
  await toggle('c2')
  await toggle('c1')
  view.refreshPoints()
  assert.deepEqual(cues.map(cue => cue.breakpoint), [true, false, true])
})

test('graph, current cue and role origins use the same indices with Unicode and inlined commands', () => {
  const source = '*start\n; 中文 🎬\n[csp][ch]\n*next\n[end]'
  const bytes = Buffer.from(source)
  const offsets = ['*start', '[csp]', '[csp]', '[ch]', '*next', '[end]'].map(part => bytes.indexOf(part))
  const file = { name: 'projects/game/story.ks', positions: tokenPositions(source, offsets) }
  const outline = {
    graph: { scenes: [{ label: null, offset: 0 }, { label: '*start', offset: 0 }, { label: '*next', offset: offsets[4] }],
      links: [{ from: '*start', target: '*next', kind: 'next', offset: offsets[4] }] },
    timeline: [{ cmd: 'csp', start: offsets[1], detail: '立绘' }, { cmd: 'ch', start: offsets[3] }],
  }
  file.outline = indexOutline(outline, offsets, file.positions)
  const model = visualModel(file, 4, 'ch', [3])
  assert.equal(model.current.label, '*start')
  assert.equal(model.current.column, 6)
  assert.equal(model.cues.find(c => c.current).cmd, 'ch')
  assert.equal(model.cues[0].line, 3)
  assert.equal(model.cues[0].breakpoint, true)
  assert.equal(model.edges[0].to, model.nodes.find(n => n.label === '*next').key)
  assert.equal(visualModel(file, 6, 'end', []).current.label, '*next')
})

test('actor changes are bounded, reject mixed invalid fields and never change their source layer', () => {
  const actor = { layer: 'a', editable: true }
  assert.deepEqual(adjustment(actor, { x: -40, y: 200, opacity: 0, z: 4, visible: false }),
    { layer: 'a', x: -40, y: 200, opacity: 0, z: 4, visible: false })
  for (const input of [{}, { x: 1, layer: 'b' }, { x: 0, y: Infinity }, { x: 16385 }, { z: -1000 },
    { visible: 1 }, { opacity: 256 }, { x: 1.5 }, { z: '1' }, null]) assert.throws(() => adjustment(actor, input))
  assert.throws(() => adjustment({ ...actor, editable: false }, { x: 1 }))
})
