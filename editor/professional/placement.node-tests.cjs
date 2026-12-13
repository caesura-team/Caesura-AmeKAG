const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const { createHash } = require('node:crypto')
const path = require('node:path')
const os = require('node:os')
const { sourceFiles } = require('./debug-model.cjs')
const { planPlacement, placementEdits } = require('./placement.cjs')

const scene = 'projects/game/章节.ks'
const actor = {
  name: '夏音', layer: '3', editable: true, scene, index: 2,
  placementScene: scene, placementIndex: 2, placementCommand: 'csp',
  x: -40, y: 230, z: 8, changed: ['x', 'y'],
}

test('only hand-edited coordinates change, missing fields share an insertion', () => {
  const tag = { cmd: 'csp', name: '夏音', layer: '3', insert: 48, fields: {
    x: {start: 26, end: 29, expected: '100'}, z: {start: 35, end: 36, expected: '5'},
  } }
  assert.deepEqual(placementEdits(tag, actor), [
    {start: 26, end: 29, expected: '100', text: '-40'},
    {start: 48, end: 48, expected: '', text: ' y=230'},
  ])
  assert.deepEqual(placementEdits({...tag, fields:{}}, {...actor, changed:['x','y','z']}), [
    {start:48, end:48, expected:'', text:' x=-40 y=230 z=8'},
  ])
  for (const invalid of [{layer:'4'}, {name:'other'}, {cmd:'csl'}]) {
    assert.throws(() => placementEdits({...tag, ...invalid}, actor))
  }
})

test('refuse non-position changes, stale sources, csl depth and invalid values before reading scripts', async () => {
  for (const invalid of [
    { editable:false }, { placementIndex:0 }, { placementScene:'../unexpected.ks' },
    { placementBlocked:true }, { changed:[] }, {changed:['opacity']}, { changed:['x','x'] },
    { x:1.5 }, { y:16385 }, {changed:['z'], z:-1000}, { placementCommand:'csl', changed:['z'] },
  ]) {
    await assert.rejects(planPlacement({}, new Map(), {...actor, ...invalid}), /立绘|坐标|剧本|图层|调整/)
  }
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(planPlacement({}, new Map(), actor, controller.signal), {name:'AbortError'})
})

// Run the parser integration against the same engine distribution as Studio.
// Source-only Node test jobs have no native toolchain.
if (process.env.CAESURA_TEST_ENGINE) test('runtime tokenizer preserves mixed EOL, quotes, Unicode and comments and rejects ambiguous tags', async t => {
  const game = await fs.mkdtemp(path.join(os.tmpdir(), 'caesura-placement-'))
  t.after(() => fs.rm(game, {recursive:true, force:true}))
  const session = {game, root:path.join(game,'source'), engine:path.resolve(process.env.CAESURA_TEST_ENGINE)}
  const files = sourceFiles(session.root,{game:'game', scenes:['章节.ks','assets/script/move.ks']})
  const write = async (name, text) => {
    const filename = path.join(game, name)
    await fs.mkdir(path.dirname(filename), {recursive:true})
    await fs.writeFile(filename, text)
  }
  const text = '\ufeff; [csp x=88]\r\n*start\n[csp name=夏音 layer=3 x="-12" y=\'18\' z=5] ; 🎬\r\n[end]'
  await write(scene, text)
  const plan = await planPlacement(session, files, actor)
  assert.equal(plan.path,'章节.ks')
  assert.equal(plan.line,3)
  assert.equal(plan.revision,createHash('sha256').update(text).digest('hex'))
  const normalized = Buffer.from(text.slice(1).replace(/\r\n/g,'\n'))
  let patched = normalized
  for (const edit of plan.edits.slice().reverse()) {
    assert.equal(normalized.toString('utf8',edit.start,edit.end),edit.expected)
    patched = Buffer.concat([patched.subarray(0,edit.start), Buffer.from(edit.text),patched.subarray(edit.end)])
  }
  assert.equal(patched.toString(), normalized.toString().replace('-12','-40').replace('18','230'))
  assert.equal(await fs.readFile(path.join(game,scene),'utf8'),text)
  const external = 'assets/script/move.ks'
  const move = '[csl name=夏音 layer=3 x=1][return]'
  await write(external,move)
  await write(files.get(external).name,move)
  const moved = {...actor,placementScene:external,placementIndex:1,placementCommand:'csl'}
  assert.equal((await planPlacement(session,files,moved)).path,external)
  const xyOnly = await planPlacement(session,files,{...moved,changed:['x','z']})
  assert.deepEqual(xyOnly.edits.map(edit => edit.text), ['-40'])
  await assert.rejects(planPlacement(session,files,{...moved,changed:['z']}), /只能写回/)
  await write(external, move.replace('x=1','x=2'))
  await assert.rejects(planPlacement(session,files,moved))
  for (const tag of ['x=$f.x', 'x=1 x=2', 'x=1 y=&f.y', 'x=1 layer=3', 'x=1 y="1+2"', 'x=%arg%']) {
    await write(scene,'*start\n[csp name=夏音 layer=3 '+tag+']')
    await assert.rejects(planPlacement(session,files,actor))
  }
  await write(scene,'[macro name=test]\n[csp name=夏音 layer=3 x=1]\n[endmacro]\n[test]')
  await assert.rejects(planPlacement(session,files,actor))
  await write(scene,'*start\r[csp name=夏音 layer=3 x=100 y=20][ch text="末尾"]')
  const checked = {...actor, placementX:100, placementY:20, placementZ:1}
  assert.equal((await planPlacement(session,files,checked)).line, 2)
  await assert.rejects(planPlacement(session,files,{...checked,placementX:110}), /来源/)
  await assert.rejects(planPlacement(session,files,{...checked,placementIndex:1}), /来源/)
})
