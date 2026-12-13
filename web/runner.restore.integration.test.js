// @vitest-environment jsdom
import { beforeAll, expect, it } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPlayer } from './bridge.js'
import { installCanvasHost } from './test-support/canvas-host.js'
import { DomRenderer } from './dom-renderer.js'

const here = dirname(fileURLToPath(import.meta.url))
const store = new Map()
const storageBackend = {
  get: key => store.get(key) ?? null,
  set: (key, value) => { store.set(key, value); return true },
  del: key => store.delete(key),
}
const options = {
  scriptsBase: 'http://local/scripts/',
  langBase: 'http://local/assets/lang/',
  wasmFile: join(here, 'node_modules/wasmoon/dist/glue.wasm'),
  storageBackend,
  fetchImpl: async url => {
    const pathname = new URL(url).pathname
    const path = pathname === '/scripts/index.json'
      ? join(here, 'scripts-index.json') : join(here, '..', pathname.slice(1))
    return {
      ok: existsSync(path), status: existsSync(path) ? 200 : 404,
      text: async () => existsSync(path) ? readFileSync(path, 'utf8') : '',
      json: async () => JSON.parse(readFileSync(path, 'utf8')),
    }
  },
}
let player
beforeAll(async () => { player = await createPlayer(options) })

it('publishes ordinary mutable read marks and detached undo points after automatic playback', async () => {
  const isolated = await createPlayer(options)
  try {
    const source = Array.from({length:40}, (_,i) => '[ch text="Page ' + i + '"]\n[p]').join('\n')
    const result = await isolated.runScene(source, 'marks.ks', {autoClick:true})
    expect(result).toMatch(/^DONE:/)
    expect(await isolated.lua.doString(`
      local ctx = __CTXREF
      local seen = rawget(ctx, 'seen_scenes')
      assert(getmetatable(ctx) == nil and seen and getmetatable(seen) == nil)
      local flags = rawget(seen, 'marks.ks')
      assert(flags and getmetatable(flags) == nil and #ctx._undoStack == 64)
      local snapshot = require('kag.snapshot')
      local saved = ctx._undoStack[1]
      -- Each [ch] and its following [p] share one read position.
      local count = 0
      for i in next, flags do count = count + 1 end
      assert(count == 40)
      for i = 1, 79, 2 do assert(rawget(flags, i) == true) end
      rawset(flags, 1, false)
      local changed = snapshot.capture(ctx)
      assert(changed.seen_scenes['marks.ks'][1] == false)
      assert(saved._seen_blocks['marks.ks'] ~= ctx._undoStack[64]._seen_blocks['marks.ks'])
      return true
    `)).toBe(true)
  } finally { await isolated.dispose() }
})

it('draws named csp layers at intrinsic size across move, deletion, rollback and legacy reload', async () => {
  const restoreCanvas = installCanvasHost()
  let reads = 0
  const stage = document.createElement('div')
  const path = 'assets/fg/girl_uniform.png'
  const isolated = await createPlayer({ ...options, assetUrl: name => name,
    fetchImpl: async url => {
      if (url !== path) return options.fetchImpl(url)
      reads++
      return new Response(readFileSync(join(here, '..', path)))
    },
  })
  const renderer = new DomRenderer(isolated.core, stage, {textureUrl: name => name})
  const source = [
    '[csp name=Hero layer=3 x=210 y=170 storage="' + path + '"]', '[ch text="First"]',
    '[csl name=Hero layer=3 x=410 y=270]', '[ch text="Moved"]',
    '[csd name=Hero layer=3]', '[ch text="Gone"]', '[end]',
  ].join('\n')
  async function actor() {
    await renderer.render()
    return stage.querySelector('[data-layer="3"]')
  }
  const advance = () => isolated.runScene('', 'hero.ks', {advance:true, advanceScene:'hero.ks'})
  try {
    expect(await isolated.runScene(source, 'hero.ks')).toMatch(/^WAIT:/)
    const initial = await actor()
    expect(initial?.tagName).toBe('IMG')
    expect((await isolated.snapshotLayers()).find(layer => layer.id === '3').character_image).toBe(true)
    expect(initial.getAttribute('src')).toBe(path)
    expect(initial.style.width).toBe('auto')
    expect(initial.style.height).toBe('auto')
    expect(initial.style.left).toBe('210px')
    expect(reads).toBe(0)
    expect(await isolated.saveCurrent(89)).toBe(true)
    const saved = JSON.parse(store.get('caesura.save.89'))
    const record = saved.state.layer_snapshot.nodes.find(node=>node.id==='3')
    expect(record.character_image).toBe(true)
    delete record.character_image
    store.set('caesura.save.89', JSON.stringify(saved))
    expect(await advance()).toMatch(/^WAIT:/)
    expect((await actor()).style.left).toBe('410px')
    expect(await advance()).toMatch(/^WAIT:/)
    expect(await actor()).toBeNull()
    expect(await isolated.lua.doString("local r=require('kag_runner'); return (r.rollback())")).toBe(true)
    const restored = await actor()
    expect(restored.tagName).toBe('CANVAS')
    expect([restored.width, restored.height]).toEqual([840,980])
    expect(restored.style.width).toBe('840px')
    expect(restored.style.height).toBe('980px')
    expect(restored.style.left).toBe('410px')
    expect(await advance()).toMatch(/^WAIT:/)
    expect(await actor()).toBeNull()
    expect(await isolated.loadSlot(89,{sceneSources:{'hero.ks':source},autoClick:false})).toMatch(/^WAIT:/)
    const legacy = await actor()
    expect(legacy.style.left).toBe('210px')
    expect(legacy.style.width).toBe('840px')
    expect(reads).toBe(2)
    await isolated.lua.doString(`
      local l = require("layers")
      local node = l.get("3")
      node.w, node.h = 100, 200
      require("kag").csp(__CTXREF, {layer="3",name="Hero",storage="assets/fg/girl_uniform.png"})
    `)
    const explicit = await actor()
    expect(explicit.style.width).toBe('100px')
    expect(explicit.style.height).toBe('200px')
    await isolated.lua.doString('local l=require("layers");local n=l.get("3");l.set_layer_image(n,n.tex)')
    expect((await actor()).tagName).toBe('DIV')
  } finally {
    renderer.destroy()
    await isolated.dispose()
    restoreCanvas()
  }
})

it('failed external load preserves owner, coroutine, presentation and trusted provider', async () => {
  const source = '[ch text="KEEP"]\n[jump storage="next.ks"]'
  const scenes = { 'old.ks': source, 'next.ks': '[set f.continued = 7]\n[end]' }
  expect(await player.runScene(source, 'old.ks', { sceneSources: scenes })).toMatch(/^WAIT:/)
  await player.lua.doString('SAVED_OWNER=__CTXREF; SAVED_CO=__CO')
  const draws = structuredClone(player.core.draws)
  store.set('caesura.save.82', '{invalid')
  expect(await player.loadSlot(82, { sceneSources: { 'next.ks': '[set f.continued = 99]' } })).toMatch(/^ERR:/)
  expect(await player.lua.doString('return __CTXREF==SAVED_OWNER and __CO==SAVED_CO')).toBe(true)
  expect(player.core.draws).toEqual(draws)
  expect(await player.runScene('', 'old.ks', { advance: true, advanceScene: 'old.ks', autoClick: true })).toMatch(/^DONE:/)
  expect(await player.lua.doString('return __CTXREF.f.continued')).toBe(7)
})

it('inline load closes the old coroutine and publishes a distinct runner owner', async () => {
  const source = '[set f.answer = 4]\n[save slot=83]\n[ch text="SAVED"]\n[end]'
  await player.runScene(source, 'saved.ks', { autoClick: true })
  const loader = '[ch text="OLD"]\n[load slot=83]\n[set f.unreachable = 1]'
  await player.runScene(loader, 'loader.ks', { sceneSources: { 'saved.ks': source } })
  await player.lua.doString('OLD_OWNER=__CTXREF; OLD_CO=__CO')
  expect(await player.runScene(loader, 'loader.ks', { advance: true, advanceScene: 'loader.ks', autoClick: true })).toMatch(/^DONE:/)
  expect(await player.lua.doString(`return __CTXREF ~= OLD_OWNER and coroutine.status(OLD_CO)=='dead'
    and require('kag_runner').get_ctx()==__CTXREF and __CTXREF.f.answer==4 and __CTXREF.f.unreachable==nil`)).toBe(true)
})

it('cold load creates no synthetic scene and retains control bytes before digits', async () => {
  const source = '[ch text="SLOT"]\n[end]'
  await player.runScene(source, 'cold.ks')
  await player.lua.doString(' __CTXREF.f.value=string.char(1).."123"..string.char(0).."456" ')
  expect(await player.saveCurrent(84)).toBe(true)
  expect(JSON.parse(store.get('caesura.save.84')).state.f.value).toBe('\u0001123\u0000456')
  const cold = await createPlayer(options)
  expect(await cold.loadSlot(84, { sceneSources: { 'cold.ks': source }, autoClick: false })).toMatch(/^WAIT:/)
  expect(await cold.lua.doString('return __CTXREF.f.value==string.char(1).."123"..string.char(0).."456"')).toBe(true)
  expect(await cold.lua.doString('return require("kag_runner").get_ctx()==__CTXREF')).toBe(true)
  expect(cold.core.events.some(event => JSON.stringify(event).includes('Loading slot'))).toBe(false)
})

it('scene identifiers are passed as values including quote characters', async () => {
  expect(await player.runScene('[set f.valid = 1]\n[end]', "quoted'1.ks")).toMatch(/^DONE:/)
  expect(await player.lua.doString('return __CTXREF.f.valid')).toBe(1)
})

it('restores materialized color resources through the real shared layer transaction', async () => {
  const source = '[ch text="COLOR"]\n[end]'
  await player.runScene(source, 'color.ks')
  const previous = await player.lua.doString(`
    local L=require('layers')
    local node=L.ensure({},'paint',3)
    local id=backend.create_solid_texture(12,23,34,45)
    L.set_layer_image(node,id); node.w=40; node.h=20
    return id
  `)
  expect(await player.saveCurrent(85)).toBe(true)
  await player.lua.doString("require('layers').get('paint').x=999")
  expect(await player.loadSlot(85, { sceneSources: { 'color.ks': source }, autoClick: false })).toMatch(/^WAIT:/)
  const restored = player.core.getLayer('paint')
  expect(restored.x).toBe(0)
  expect(restored.texture).not.toBe(previous)
  expect(player.core.textures.get(restored.texture)).toMatchObject({
    loaded: true, width: 1, height: 1, source: { kind: 'color', r: 12, g: 23, b: 34, a: 45 },
  })
  let resolved = 0
  await player.linkTextures(() => { resolved++; return '/unused' })
  expect(player.core.textures.get(restored.texture).url).toBeUndefined()
  expect(resolved).toBeLessThan(player.core.textures.size)
})

it('rejects a competing drive while an asynchronous scheduler operation owns the VM', async () => {
  let release, entered
  const gate = new Promise(resolve => { release = resolve })
  const began = new Promise(resolve => { entered = resolve })
  player.lua.global.set('__WAIT_FOR_OWNER', () => { entered(); return gate })
  await player.lua.doString("require('kag.schema').define('u11_wait_owner', {}); require('kag').u11_wait_owner=function(ctx) __WAIT_FOR_OWNER():await(); ctx.f.done=1 end")
  const running = player.runScene('[u11_wait_owner]\n[end]', 'pending.ks')
  try {
    await began
    expect(await player.runScene('[set f.bad = 1]', 'competitor.ks')).toBe('ERR:player-busy')
    expect(await player.loadSlot(85)).toBe('ERR:player-busy')
    expect(await player.saveCurrent(86)).toBe(false)
  } finally { release() }
  expect(await running).toMatch(/^DONE:/)
  expect(await player.lua.doString('return __CTXREF.f.done==1 and __CTXREF.f.bad==nil')).toBe(true)
})

it('rejects unsafe JSON numbers and malformed table/string values without replacing a slot', async () => {
  await player.runScene('[ch text="VALID"]\n[end]', 'values.ks')
  expect(await player.saveCurrent(87)).toBe(true)
  const original = store.get('caesura.save.87')
  for (const value of ['9007199254740993', 'math.mininteger', '{[1]="kept",named="lost"}', '{[1]=1,[3]=3}', '0/0', 'string.char(255)']) {
    expect(await player.lua.doString(`return KAG.save_game(87,{f={value=${value}}},'values.ks',1,'')`)).toBe(false)
    expect(store.get('caesura.save.87')).toBe(original)
  }
  await player.lua.doString(' __CTXREF.f.value=9007199254740993 ')
  expect(await player.saveCurrent(87)).toBe(false)
  expect(store.get('caesura.save.87')).toBe(original)
})

it('preserves saved seen-skip when the load caller does not override it', async () => {
  const source = '[ch text="SKIP"]\n[end]'
  await player.runScene(source, 'skip.ks')
  await player.lua.doString("__CTXREF.skip_mode='seen'")
  expect(await player.saveCurrent(88)).toBe(true)
  expect(await player.loadSlot(88, {sceneSources: {'skip.ks':source}, autoClick:false, maxFrames:100})).toMatch(/^WAIT:/)
  expect(await player.lua.doString('return __CTXREF.skip_mode')).toBe('seen')
})

it('exports distinct same-name layer identities to the DOM-facing snapshot', async () => {
  await player.runScene('[end]', 'identity.ks')
  await player.lua.doString(`
    local L=require('layers')
    for _,id in ipairs({'a','b'}) do
      local node=L.add_layer(L.get_root(),{id=id,name='same',w=1,h=1})
      L.set_layer_image(node,backend.create_solid_texture(1,2,3,255))
    end
  `)
  const nodes=(await player.snapshotLayers()).filter(n=>n.name==='same')
  expect(nodes.map(n=>n.id).sort()).toEqual(['a','b'])
})

it('reuses ordinary solid colors without aliasing restored ownership', async () => {
  const ids=[]
  for (let count=0;count<5;count++) {
    await player.runScene('[ch text="CACHE"]', 'cache.ks')
    ids.push(await player.lua.doString('return backend.create_solid_texture(2,4,6,8)'))
  }
  expect(new Set(ids).size).toBe(1)
  const restored=await player.lua.doString('return Restore.materialize_image(Restore.prepare_color(2,4,6,8))')
  expect(restored).not.toBe(ids[0])
  player.core.destroyTexture(ids[0])
  expect(await player.lua.doString('return backend.create_solid_texture(2,4,6,8)')).not.toBe(ids[0])
  expect(player.core.textures.has(restored)).toBe(true)
})

it('rejects an uncaptured post effect and clears future effects when restoring a supported slot',async()=>{
  const source='[ch text="BEFORE-EFFECT"]\n[end]'
  await player.runScene(source,'effect.ks')
  expect(await player.saveCurrent(93)).toBe(true)
  const original=store.get('caesura.save.93')
  player.core.setPalette(player.core.loadTexture('assets/lut/night.png'),1,16)
  expect(await player.saveCurrent(93)).toBe(false)
  expect(store.get('caesura.save.93')).toBe(original)
  expect(await player.loadSlot(93,{sceneSources:{'effect.ks':source},autoClick:false})).toMatch(/^WAIT:/)
  expect(player.core.palette.handle).toBeNull()
})

it('save/load then cl keeps an absent textbox style absent without a handler error', async () => {
  const source = '[ch text="BEFORE"]\n[cl]\n[ch text="AFTER"]'
  await player.runScene(source, 'textbox-absent.ks')
  expect(await player.saveCurrent(94)).toBe(true)
  expect(JSON.parse(store.get('caesura.save.94')).state.textbox_style).toBeUndefined()
  expect(await player.loadSlot(94, {sceneSources:{'textbox-absent.ks':source}, autoClick:false})).toMatch(/^WAIT:/)
  await player.lua.doString(`
    local ctx=__CTXREF
    ctx.handle_error=function(command, reason) ctx.f.handler_error=command..':'..reason end
  `)
  expect(await player.runScene('', 'textbox-absent.ks', {advance:true, advanceScene:'textbox-absent.ks'})).toMatch(/^WAIT:/)
  expect(await player.lua.doString('return __CTXREF.f.handler_error==nil')).toBe(true)
  expect(await player.lua.doString('return __CTXREF.textbox_style==nil')).toBe(true)
  expect(player.core.draws.some(draw => draw.t === 'AFTER')).toBe(true)
})

it('save/load then cl preserves complete textbox style including zero and false', async () => {
  const source = '[textbox x=-12 y=42 w=640 h=96 color="12,34,56" opacity=0 visible=false]\n[ch text="STYLE"]\n[cl]\n[ch text="AFTER"]'
  await player.runScene(source, 'textbox-complete.ks')
  expect(await player.saveCurrent(95)).toBe(true)
  const expected = {x:-12,y:42,w:640,h:96,color:'12,34,56',opacity:0,visible:false}
  expect(JSON.parse(store.get('caesura.save.95')).state.textbox_style).toEqual(expected)
  expect(await player.loadSlot(95, {sceneSources:{'textbox-complete.ks':source}, autoClick:false})).toMatch(/^WAIT:/)
  expect(await player.runScene('', 'textbox-complete.ks', {advance:true, advanceScene:'textbox-complete.ks'})).toMatch(/^WAIT:/)
  expect(JSON.parse(JSON.stringify(await player.lua.doString('return __CTXREF.textbox_style')))).toEqual(expected)
  expect(player.core.getLayer('_textbox')).toMatchObject({x:-12,y:42,w:640,h:96,visible:false})
})

it('malformed textbox styles reject before replacing the live session', async () => {
  const source = '[ch text="KEEP"]\n[cl]\n[end]'
  await player.runScene(source, 'textbox-reject.ks')
  expect(await player.saveCurrent(96)).toBe(true)
  const valid = store.get('caesura.save.96')
  await player.lua.doString('TEXTBOX_OWNER=__CTXREF; TEXTBOX_CO=__CO')
  const draws = structuredClone(player.core.draws)
  const style = {x:0,y:0,w:640,h:96,color:'0,0,0',opacity:200,visible:true}
  for (const bad of [{}, {...style,color:null}, {...style,w:63}, {...style,opacity:256}, {...style,visible:'false'}]) {
    const payload = JSON.parse(valid)
    payload.state.textbox_style = bad
    store.set('caesura.save.96', JSON.stringify(payload))
    expect(await player.loadSlot(96, {sceneSources:{'textbox-reject.ks':source},autoClick:false})).toMatch(/^ERR:.*textbox_style/)
    expect(await player.lua.doString("return __CTXREF==TEXTBOX_OWNER and __CO==TEXTBOX_CO and coroutine.status(__CO)=='suspended'")).toBe(true)
    expect(player.core.draws).toEqual(draws)
  }
})

// Regression: a missing language asset is supported at boot and must remain
// restorable. Emscripten errno numbers are not native libc errno numbers.
async function localeRegressionPlayer({ missing = false, malformed = false } = {}) {
  const slots = new Map()
  return createPlayer({
    ...options,
    storageBackend: {
      get: key => slots.get(key) ?? null,
      set: (key, value) => { slots.set(key, value); return true },
      del: key => slots.delete(key),
    },
    fetchImpl: async url => {
      if (new URL(url).pathname.startsWith('/assets/lang/')) {
        if (missing) return { ok: false, status: 404, text: async () => '' }
        if (malformed) return { ok: true, status: 200, text: async () => 'return {' }
      }
      return options.fetchImpl(url)
    },
  })
}

it('actual Wasmoon ENOENT prepares builtin locale without changing active state', async () => {
  const isolated = await localeRegressionPlayer({ missing: true })
  try {
    const observed = await isolated.lua.doString(`
      local file, message, errno = io.open('assets/lang/zh.lua', 'r')
      assert(file == nil); __LOCALE_BEFORE = require('i18n').strings
      print('LOCALE_REAL_ENOENT:' .. tostring(errno) .. ':' .. tostring(message))
      return errno
    `)
    expect(observed).toBe(44)
    expect(await isolated.lua.doString(`
      local locale = require('i18n')
      local prepared = locale.prepare('zh', 'en')
      return prepared.current == 'zh' and type(prepared.strings) == 'table'
        and locale.strings == __LOCALE_BEFORE
    `)).toBe(true)
  } finally { expect(await isolated.dispose()).toBe(true) }
})

it('builtin locale survives an actual inline save and load through a caller frame', async () => {
  const isolated = await localeRegressionPlayer({ missing: true })
  const scenes = {
    'locale_caller.ks': '[set f.reward = 0]\n[call locale_callee.ks]\n[set f.returned = 1]\n[end]',
    'locale_callee.ks': '[save slot=86]\n[set f.reward = 1]\n[return]',
    'locale_loader.ks': '[load slot=86]\n[end]',
  }
  try {
    expect(await isolated.runScene(scenes['locale_caller.ks'], 'locale_caller.ks',
      { sceneSources: scenes, autoClick: true })).toMatch(/^DONE:/)
    expect(await isolated.lua.doString("return __CTXREF.tf.save_result")).toBe('ok')
    expect(await isolated.runScene(scenes['locale_loader.ks'], 'locale_loader.ks',
      { sceneSources: scenes, autoClick: true })).toMatch(/^DONE:/)
    expect(await isolated.lua.doString(`return __CTXREF.tf.load_result == 'ok'
      and __CTXREF.f.reward == 1 and __CTXREF.f.returned == 1 and #(__CTXREF.call_stack or {}) == 0`)).toBe(true)
  } finally { expect(await isolated.dispose()).toBe(true) }
})

it('actual Wasmoon EACCES 2 remains a rejecting locale preparation error', async () => {
  const isolated = await localeRegressionPlayer()
  // These are real permissions in this instance's Emscripten MEMFS; io.open
  // itself is unmodified. Never chmod host paths or alter another instance.
  let fs, mode, ignored
  const file = 'assets/lang/zh.lua'
  try {
    fs = isolated.lua.global.lua._emscripten.FS
    expect(fs.lookupPath(file).node.mount.type).toBe(fs.filesystems.MEMFS)
    mode = fs.stat(file).mode
    ignored = fs.ignorePermissions
    await isolated.lua.doString('__LOCALE_BEFORE = require("i18n").strings')
    fs.chmod(file, 0)
    fs.ignorePermissions = false
    const observed = await isolated.lua.doString(`
      local file, message, errno = io.open('assets/lang/zh.lua', 'r')
      assert(file == nil)
      print('LOCALE_REAL_EACCES:' .. tostring(errno) .. ':' .. tostring(message))
      return errno
    `)
    expect(observed).toBe(2)
    expect(await isolated.lua.doString(`
      local ok = pcall(require('i18n').prepare, 'zh', 'en')
      return ok
    `)).toBe(false)
    expect(await isolated.lua.doString("return require('i18n').strings == __LOCALE_BEFORE")).toBe(true)
  } finally {
    try {
      if (mode !== undefined) {
        fs.ignorePermissions = ignored
        fs.chmod(file, mode)
      }
    } finally { expect(await isolated.dispose()).toBe(true) }
  }
})

it('malformed present locale is rejected without committing builtin fallback', async () => {
  const isolated = await localeRegressionPlayer({ malformed: true })
  try {
    expect(await isolated.lua.doString(`
      local locale = require('i18n'); local before = locale.strings
      local ok = pcall(locale.prepare, 'zh', 'en')
      return not ok and locale.strings == before
    `)).toBe(true)
  } finally { expect(await isolated.dispose()).toBe(true) }
})
