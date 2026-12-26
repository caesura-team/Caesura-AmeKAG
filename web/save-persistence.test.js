// @vitest-environment jsdom
// Plan W2 — Web Storage / Save Provider persistence & edge contract.
//
// Unlike slots.boundary.test.js (injected Map backend), this suite drives the
// bridge with its DEFAULT backend = the real jsdom localStorage, and creates a
// SECOND player instance on the same origin: the plan W2 requirement "browser
// reload 后数据仍存在" is verified at the bridge level (a reload == a fresh
// engine over the same storage), plus overwrite / invalid slot / empty save /
// corrupt payload / quota-failure observability.
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { createPlayer } from './bridge.js'
import { createPlayerSettings } from './player-settings.js'

const here = dirname(fileURLToPath(import.meta.url))
const scriptsDir = join(here, '..', 'scripts')
const wasmFile = join(here, 'node_modules', 'wasmoon', 'dist', 'glue.wasm')
const index = JSON.parse(readFileSync(join(here, 'scripts-index.json'), 'utf8'))
const fileFetch = async (url) => {
  const u = new URL(url)
  const rel = u.pathname.replace('/scripts/', '')
  const p = join(scriptsDir, ...rel.split('/'))
  const ok = existsSync(p)
  return { ok, status: ok ? 200 : 404, text: async () => (ok ? readFileSync(p, 'utf8') : ''), json: async () => index }
}

const SAVE_PREFIX = 'caesura.save.'
const NL = String.fromCharCode(10)
const clearSlots = () => {
  for (const k of Object.keys(localStorage)) if (k.startsWith(SAVE_PREFIX)) localStorage.removeItem(k)
}
const mk = gameId => createPlayer({ scriptsBase: 'http://local/scripts/', fetchImpl: fileFetch, wasmFile, gameId })

describe('game identity on a shared origin', () => {
  const a = '9e82fab3-f8e8-4cce-8ac7-74272f52290a'
  const b = '4a763df4-c5f7-4498-a9c1-0b50d38c668e'
  beforeEach(() => localStorage.clear())

  it('isolates real script saves, manual saves, cold restores, stats and deletion at the same slot', async () => {
    const scenes = {
      'a.ks': '[set f.owner = 11]\n[save slot=7]\n[ch text="A"]\n[p]\n[end]',
      'b.ks': '[set f.owner = 22]\n[ch text="B"]\n[p]\n[end]',
    }
    const legacy = 'retained unassigned slot'
    localStorage.setItem('caesura.save.7', legacy)
    for (const [gameId, name] of [[a, 'a.ks'], [b, 'b.ks']]) {
      const player = await mk(gameId)
      try {
        expect(player.listSlots()).toEqual([])
        expect(await player.runScene(scenes[name], name, {autoClick:false})).toMatch(/^WAIT:/)
        if (gameId === b) expect(await player.saveCurrent(7)).toBe(true)
        expect(player.listSlots()).toMatchObject([{slot:7, scene:name}])
      } finally { await player.dispose() }
    }
    for (const [gameId, name, owner] of [[a, 'a.ks', 11], [b, 'b.ks', 22]]) {
      const player = await mk(gameId)
      try {
        const raw = localStorage.getItem('caesura.game.' + gameId + '.save.7')
        expect(player.listSlots()).toMatchObject([{slot:7, scene:name}])
        expect(player.storageStats()).toEqual({slots:1, bytesUsed:raw.length})
        expect(await player.loadSlot(7, {sceneSources:scenes, autoClick:false})).toMatch(/^WAIT:/)
        expect(await player.lua.doString('return __CTXREF.f.owner')).toBe(owner)
        expect(player.deleteSlot(7)).toBe(true)
        expect(player.listSlots()).toEqual([])
      } finally { await player.dispose() }
    }
    expect(localStorage.getItem('caesura.save.7')).toBe(legacy)
  }, 120000)

  it('keeps identified settings through a rename and rejects explicit invalid IDs before loading any data', async () => {
    createPlayerSettings().set('textSpeed', 5)
    createPlayerSettings({gameId:a, name:'Twin'}).set('textSpeed', 19)
    createPlayerSettings({gameId:b, name:'Twin'}).set('textSpeed', 74)
    expect(createPlayerSettings({gameId:a, name:'Renamed'}).load().textSpeed).toBe(19)
    expect(createPlayerSettings({gameId:b}).load().textSpeed).toBe(74)
    expect(createPlayerSettings().load().textSpeed).toBe(5)
    for (const bad of [null, '', '../', a.toUpperCase(), a.replace('-4cce-', '-5cce-'), [a]]) {
      expect(() => createPlayerSettings({gameId:bad})).toThrow(/gameId/)
      await expect(mk(bad)).rejects.toThrow(/gameId/)
    }
    expect(() => createPlayerSettings({gameId:a, storageKey:'caesura.player-settings'})).toThrow()
  })
})

describe('W2 web storage persistence (real localStorage + fresh instance)', () => {
  beforeAll(async () => { await mk() })
  beforeEach(() => { clearSlots() })

  it('round trip + overwrite: a slot re-saved stays a single entry, updated', async () => {
    const p = await mk()
    const sceneA = ['[ch name="N" text="L1"]', '[p]', '[set f.c = 1]', '[save slot=5]', '[p]', '[end]'].join(NL)
    await p.runScene(sceneA, 'w2.ks', { maxFrames: 200000, autoClick: true })
    expect(await p.saveCurrent(5)).toBe(true)
    let slots = p.listSlots()
    expect(slots.length).toBe(1)
    const first = slots[0]
    expect(first.slot).toBe(5)
    expect(first.scene).toContain('w2.ks')
    // overwrite: same slot under a DIFFERENT scene -> still ONE entry, updated
    const sceneB = ['[ch name="N" text="L2"]', '[p]', '[set f.c = 2]', '[save slot=5]', '[p]', '[end]'].join(NL)
    await p.runScene(sceneB, 'other.ks', { maxFrames: 200000, autoClick: true })
    expect(await p.saveCurrent(5)).toBe(true)
    slots = p.listSlots()
    expect(slots.length).toBe(1)
    expect(slots[0].scene).toContain('other.ks')
  }, 120000)

  it('a fresh player instance sees the slot (browser reload persistence)', async () => {
    const p1 = await mk()
    const scene = ['[ch name="N" text="persist"]', '[save slot=8]', '[end]'].join(NL)
    await p1.runScene(scene, 'w2.ks', { maxFrames: 200000, autoClick: true })
    expect(p1.listSlots().some((s) => s.slot === 8)).toBe(true)
    // "reload": brand-new engine over the same localStorage
    const p2 = await mk()
    const seen = p2.listSlots()
    expect(seen.some((s) => s.slot === 8)).toBe(true)
    expect(seen.find((s) => s.slot === 8).scene).toContain('w2.ks')
    // and loadSlot against the fresh instance restores it
    const lout = await p2.loadSlot(8, { sceneSources: { 'w2.ks': scene } })
    expect(typeof lout).toBe('string')
    expect(lout.length).toBeGreaterThan(0)
  }, 120000)

  it('storageStats reports slots + payload bytes for the UI', async () => {
    const p = await mk()
    expect(p.storageStats()).toEqual({ slots: 0, bytesUsed: 0 })
    const scene = ['[ch name="N" text="stat"]', '[save slot=2]', '[end]'].join(NL)
    await p.runScene(scene, 'w2.ks', { maxFrames: 200000, autoClick: true })
    const st = p.storageStats()
    expect(st.slots).toBe(1)
    expect(st.bytesUsed).toBeGreaterThan(0)
  }, 120000)

  it('invalid slots are rejected honestly (saveCurrent/deleteSlot)', async () => {
    const p = await mk()
    for (const bad of [-1, 1.5, 100, 1000, 'x', null]) {
      expect(await p.saveCurrent(bad)).toBe(false)
      expect(p.deleteSlot(bad)).toBe(false)
    }
    // no storage written for any invalid slot
    expect(Object.keys(localStorage).filter((k) => k.startsWith(SAVE_PREFIX)).length).toBe(0)
  })

  it('rejects coercible invalid slot arguments without replacing, restoring or deleting live saves', async () => {
    const p = await mk()
    try {
      const source = '[ch text="first"]\n[p]\n[end]'
      await p.runScene(source, 'first.ks', {autoClick:false})
      expect(await p.saveCurrent(0)).toBe(true)
      expect(await p.saveCurrent('1')).toBe(true)
      const original = [0, 1].map(n => localStorage.getItem(SAVE_PREFIX + n))
      await p.runScene('[ch text="second"]\n[p]\n[end]', 'second.ks', {autoClick:false})
      const count = p.core.events.length
      for (const bad of [null, false, true, '', ' ', [], [1], '0x1', '1e0', Symbol('slot')]) {
        expect(await p.saveCurrent(bad)).toBe(false)
        expect(await p.loadSlot(bad)).toBe('ERR:invalid-slot')
        expect(p.deleteSlot(bad)).toBe(false)
      }
      expect(p.core.events.slice(count).filter(e => e.kind.startsWith('save.'))).toEqual([])
      expect([0, 1].map(n => localStorage.getItem(SAVE_PREFIX + n))).toEqual(original)
      expect(p.deleteSlot('01')).toBe(true)
      expect(p.listSlots().map(s => s.slot)).toEqual([0])
    } finally { await p.dispose() }
  })

  it('never reports a successful delete when the browser kept the slot', async () => {
    const p = await mk()
    const key = SAVE_PREFIX + '2'
    const raw = JSON.stringify({state:{progress:2}, scene:'two.ks', token:2})
    localStorage.setItem(key, raw)
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('Site data blocked', 'SecurityError')
    })
    try {
      expect(p.deleteSlot(2)).toBe(false)
      expect(localStorage.getItem(key)).toBe(raw)
      remove.mockImplementation(() => {})
      expect(p.deleteSlot(2)).toBe(false)
      expect(localStorage.getItem(key)).toBe(raw)
    } finally { remove.mockRestore(); await p.dispose() }
  })

  it('binds reviewed saves to one player and one slot and allows a deliberate overwrite after refresh', async () => {
    const p = await mk()
    const other = await mk()
    try {
      const source = '[ch text="here"]\n[p]\n[end]'
      await p.runScene(source, 'here.ks', {autoClick:false})
      await other.runScene(source, 'other.ks', {autoClick:false})
      expect(await p.saveCurrent(5, null)).toBe(true)
      const [first] = p.listSlots()
      const key = SAVE_PREFIX + '5'
      const bytes = localStorage.getItem(key)
      localStorage.setItem(SAVE_PREFIX + '6', bytes)
      expect(await p.saveCurrent(5, null)).toBe(false)
      expect(await p.saveCurrent(6, first)).toBe(false)
      expect(await other.saveCurrent(5, first)).toBe(false)
      expect(await other.loadSlot(5, {}, first)).toBe('ERR:slot-changed')
      expect(other.deleteSlot(5, first)).toBe(false)
      expect(localStorage.getItem(key)).toBe(bytes)
      expect(await other.saveCurrent(5, other.listSlots()[0])).toBe(true)
      expect(JSON.parse(localStorage.getItem(key)).scene).toBe('other.ks')
      expect(p.deleteSlot(5, first)).toBe(false)
      expect(p.deleteSlot(5, p.listSlots()[0])).toBe(true)
    } finally { await p.dispose(); await other.dispose() }
  })

  it('does not accept an ignored storage write or silently use RAM in a browser without storage', async () => {
    const p = await mk()
    try {
      await p.runScene('[ch text="pause"]\n[p]\n[end]', 'blocked.ks', {autoClick:false})
      const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {})
      try {
        expect(await p.saveCurrent(5)).toBe(false)
        expect(createPlayerSettings().save()).toBe(false)
      } finally { write.mockRestore() }
      vi.stubGlobal('localStorage', undefined)
      const blocked = await mk()
      try {
        await blocked.runScene('[ch text="pause"]\n[p]\n[end]', 'blocked.ks', {autoClick:false})
        expect(await blocked.saveCurrent(5)).toBe(false)
        expect(blocked.listSlots()).toEqual([])
        expect(createPlayerSettings().save()).toBe(false)
      } finally { await blocked.dispose() }
    } finally { vi.unstubAllGlobals(); await p.dispose() }
  })

  it('empty save (no scene has run) returns false without touching storage', async () => {
    const p = await mk()
    expect(await p.saveCurrent(9)).toBe(false)
    expect(p.listSlots().length).toBe(0)
  })

  it('corrupt payloads in REAL localStorage are skipped without crashing', async () => {
    const p = await mk()
    localStorage.setItem(SAVE_PREFIX + '40', '{ not json !!')
    localStorage.setItem(SAVE_PREFIX + '41', JSON.stringify({ scene: 7, token: 'x' }))
    const slots = p.listSlots()
    expect(slots.some((s) => s.slot === 40)).toBe(false)
    expect(slots.some((s) => s.slot === 41)).toBe(true) // parseable, lenient metadata
    const out = await p.loadSlot(40, { sceneSources: {}, autoClick: true, maxFrames: 60000 })
    expect(typeof out).toBe('string')
    expect(p.listSlots().some((s) => s.slot === 40)).toBe(false)
  }, 120000)

  it('quota / backend failure is observable: save.write ok:false + saveCurrent false', async () => {
    const failing = { get: () => null, set: () => false, del: () => {} }
    const p = await createPlayer({ scriptsBase: 'http://local/scripts/', fetchImpl: fileFetch, wasmFile, storageBackend: failing })
    // engine [save] path: Lua reports error, we log save.write ok:false
    const scene = ['[ch name="N" text="q"]', '[save slot=7]', '[end]'].join(NL)
    await p.runScene(scene, 'w2.ks', { maxFrames: 200000, autoClick: true })
    const write = p.core.events.find((e) => e.kind === 'save.write' && Number(e.detail?.slot) === 7)
    expect(write?.detail?.ok).toBe(false)
    // saveCurrent degrades to false (UI then surfaces the failure)
    expect(await p.saveCurrent(7)).toBe(false)
  }, 120000)
})
