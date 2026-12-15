// @vitest-environment jsdom
// R106-A parity: the [tween] command family must behave identically under the
// web runner (wasmoon) as on desktop.
//
// The [tween] contract (scripts/kag/commands/tween.lua) advances in two modes:
//   * wait=true  (default, blocking)  — the handler drives the tween inline
//     through coroutine.yield(); the web frame loop resumes it with a real
//     per-frame dt (16 ms), exactly like [wait]/[move]/[trans]. NATURALLY
//     shared: zero bridge support needed.
//   * wait=false (fire-and-forget)    — the handler pushes the tween into
//     ctx.tweens and returns; desktop advances it from kag_runner.update
//     (-> TweenCommands.update(ctx, dt_ms)). Both Web entry points now use
//     that same runner hook. These tests lock parity for BOTH modes, plus easing-
//     function numeric correctness at a mid-tween sample.
//
// The production script index and registration must expose this command
// before either execution mode runs.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { createPlayer } from './bridge.js'
import { DomRenderer } from './dom-renderer.js'

const here = dirname(fileURLToPath(import.meta.url))
const rootDir = join(here, '..')
const scriptsDir = join(rootDir, 'scripts')
const assetsDir = join(rootDir, 'assets')
const index = JSON.parse(readFileSync(join(here, 'scripts-index.json'), 'utf8'))
const fileFetch = async (url) => {
  const u = new URL(url)
  if (u.pathname.startsWith('/assets/lang/')) {
    const rel = u.pathname.replace('/assets/lang/', '')
    const p = join(assetsDir, 'lang', ...rel.split('/'))
    return { ok: existsSync(p), status: existsSync(p) ? 200 : 404, text: async () => (existsSync(p) ? readFileSync(p, 'utf8') : ''), json: async () => index }
  }
  const rel = u.pathname.replace('/scripts/', '')
  const p = join(scriptsDir, ...rel.split('/'))
  const ok = existsSync(p)
  return { ok, status: ok ? 200 : 404, text: async () => (ok ? readFileSync(p, 'utf8') : ''), json: async () => index }
}

let player = null

beforeAll(async () => {
  player = await createPlayer({
    scriptsBase: 'http://local/scripts/',
    fetchImpl: fileFetch,
    langBase: 'http://local/assets/lang/',
    wasmFile: join(here, 'node_modules', 'wasmoon', 'dist', 'glue.wasm'),
  })
  expect(index['kag.commands.tween']).toBe(true)
  expect(await player.lua.doString([
    "local registered = require('kag').tween",
    "local handler = require('kag.commands.tween').tween",
    "return type(registered)=='function' and registered == require('capability_runtime').wrap_command(handler,'tween')",
  ].join('\n'))).toBe(true)
})

describe('web [tween] parity (wasmoon + real tween.lua)', () => {
  it('presents intermediate frames against elapsed wall time before crossing a timed wait', async () => {
    const stage = document.createElement('div')
    const real = await createPlayer({
      scriptsBase:'http://local/scripts/', fetchImpl:fileFetch, sceneStage:stage,
      wasmFile:join(here,'node_modules','wasmoon','dist','glue.wasm'),
    })
    let clock = 0
    const samples = []
    const now = vi.spyOn(performance,'now').mockImplementation(() => clock)
    vi.stubGlobal('requestAnimationFrame', callback => {
      const seq = samples.length
      queueMicrotask(() => {
        clock += 100
        callback(clock)
        samples.push(Number.parseFloat(stage.querySelector('[data-layer="front"]')?.style.left))
      })
      return seq
    })
    try {
      const ks = '[csp name=Rain layer=front storage="assets/fg/girl_uniform.png" x=0 y=170]\n' +
        '[tween target=front attr=x from=0 to=100 dur=1000 wait=false]\n[wait ms=1000]\n[p]\n[end]'
      const result = await real.runScene(ks,'timed.ks',{realtime:true,autoClick:false,maxFrames:200})
      expect(result).toMatch(/^WAIT:/)
      expect(samples.length).toBeGreaterThanOrEqual(10)
      expect(samples.some(x => x >= 40 && x <= 60)).toBe(true)
      expect(real.core.layers.get('front').x).toBe(100)
      expect(clock).toBeGreaterThanOrEqual(1000)
    } finally {
      now.mockRestore()
      vi.unstubAllGlobals()
      await real.dispose()
    }
  })
  it('renders camera offset and anchored scale, rotation and local mask on a real character layer', async () => {
    const stage = document.createElement('div')
    const renderer = new DomRenderer(player.core, stage)
    try {
      const ks = ['[csp name=Rain layer=front storage="assets/fg/girl_uniform.png" x=45 y=82]',
        ...Object.entries({scale:1.5, rotation:90, anchor_x:120, anchor_y:150, clip_x:12,clip_y:4,clip_w:160,clip_h:220})
          .map(([attr,value]) => '[tween target=front attr=' + attr + ' dur=0 to=' + value + ']'),
        '[camera x=20 y=10 time=0]', '[p]', '[end]'].join('\n')
      expect(await player.runScene(ks,'quad.ks')).toMatch(/^WAIT:/)
      await renderer.render()
      const item = stage.querySelector('[data-layer="front"]')
      expect(item.style.transformOrigin).toBe('120px 150px')
      expect(item.style.transform).toContain('rotate(90deg)')
      expect(item.style.transform).toContain('scale(1.5')
      expect(item.style.clipPath).toContain('inset(4px')
      expect(item.style.transform).toContain('translate(20px, 10px)')
      expect(item.style.transition).toBe('none')
    } finally { renderer.destroy() }
  })

  it('evaluates the same cubic at the two endpoints and midpoint in Wasmoon, including instantaneous cuts', async () => {
    const result = await player.lua.doString([
      "local layers, tw = require('layers'), require('kag.commands.tween')",
      "local n=layers.ensure({},'motion',2)",
      "local ctx={tweens={}}",
      "local p=require('kag.schema').coerce('tween',{target='motion',attr='x',from='20',to='100',dur=1000,wait=false,ease='cubic_bezier',x1=0,x2=1,y1=0,y2=0},{})",
      "tw.tween(ctx,p); local first=n.x",
      "tw.update(ctx,500); local middle=n.x; tw.update(ctx,500); local last=n.x",
      "p.dur=0;p.to='300';tw.tween(ctx,p)",
      "return {first,middle,last,n.x,#ctx.tweens}",
    ].join('\n'))
    expect(result[0]).toBe(20)
    expect(result[1]).toBeCloseTo(30,5)
    expect(result.slice(2)).toEqual([100,300,0])
  })

  it('keeps a held camera on this scene only and removes the offset on session replacement', async () => {
    const camera = await player.runScene('[camera time=0 x=52 y=27]\n[p]\n[end]', 'held.ks')
    expect(camera).toMatch(/^WAIT:/)
    expect(player.core.screenOffset).toEqual({x:52,y:27})
    expect(await player.runScene('[p]\n[end]', 'fresh.ks')).toMatch(/^WAIT:/)
    expect(player.core.screenOffset).toEqual({x:0,y:0})
  })
  it('blocking [tween wait=true] runs to completion and snaps the endpoint (R106)', async () => {
    player.core.events.length = 0
    const ks = [
      '[image layer="mover" storage="assets/bg/classroom.png" x=0 y=0]',
      '[tween target="mover" attr=x from=0 to=100 dur=1000]',
      '[ch name="N" text="after-tween"]',
      '[p]',
      '[end]',
    ].join('\n')
    const out = await player.runScene(ks, 'tw_block.ks', { maxFrames: 200000, autoClick: true })
    // 1000ms / 16ms ≈ 63 frames of blocking yields -> DONE, not ERR/frame-limit
    expect(out.startsWith('DONE:'), 'blocking tween should complete: ' + out).toBe(true)
    // no command errors surfaced
    const errs = player.core.events.filter((e) => String(e.kind).includes('error'))
    expect(errs, 'no error events for blocking tween').toEqual([])
    // endpoint snapped exactly
    const n = player.core.layers.get('mover')
    expect(n.x).toBe(100)
  }, 60000)

  it('ease_in decelerates relative to linear at a mid-tween sample (R106 easing math)', async () => {
    // Fire-and-forget tweens are advanced by the web bridge driver once per
    // frame (16 ms) in lockstep with the [wait] blocking clock. The exact
    // parked frame count is not a stable contract (it depends on the wait/
    // park frame accounting), so we assert the EASING SHAPE, not an absolute
    // value: at the same half-duration sample, ease_in(t)=t^2 must sit clearly
    // BEHIND linear(t)=t, and linear must be near the range midpoint while
    // ease_in stays far below it. Using the SAME scene/params for both makes
    const scene = (ease) => [
      '[image layer="mid" storage="assets/bg/classroom.png" x=0 y=0]',
      '[tween target="mid" attr=x from=0 to=100 dur=1000 ease=' + ease + ' wait=false]',
      '[wait ms=500]',
      '[p]',
      '[end]',
    ].join('\n')
    const outIn = await player.runScene(scene('ease_in'), 'tw_mid_in.ks', { maxFrames: 200000, autoClick: false })
    expect(outIn.startsWith('WAIT:'), outIn).toBe(true)
    const xIn = player.core.layers.get('mid').x

    const outLin = await player.runScene(scene('linear'), 'tw_mid_lin.ks', { maxFrames: 200000, autoClick: false })
    expect(outLin.startsWith('WAIT:'), outLin).toBe(true)
    const xLin = player.core.layers.get('mid').x

    // linear at ~half-duration should be near the 0..100 midpoint (frame-
    // quantized, so allow a wide band around 50); ease_in must sit well below
    // both the linear sample and 50 — the squared sweep is just getting going.
    expect(xLin).toBeGreaterThan(35)
    expect(xLin).toBeLessThan(65)
    expect(xIn).toBeLessThan(xLin)
    expect(xIn).toBeGreaterThan(15)
    expect(xIn).toBeLessThan(45)
  }, 60000)
  it('fire-and-forget [tween wait=false] advances to the exact endpoint (R106 driver)', async () => {
    const NL = String.fromCharCode(10)
    const ks = [
      '[image layer="ff" storage="assets/bg/classroom.png" x=0 y=0]',
      '[tween target="ff" attr=x from=0 to=100 dur=400 wait=false]',
      '[wait ms=700]',
      '[ch name="N" text="after-framedrive"]',
      '[p]',
      '[end]',
    ].join(NL)
    const out = await player.runScene(ks, 'tw_ff.ks', { maxFrames: 200000, autoClick: true })
    expect(out.startsWith('DONE:'), out).toBe(true)
    // driver advanced the fire-and-forget tween past its 400ms dur during the
    // [wait ms=700] (700/16 ≈ 43 frames) -> endpoint snapped.
    expect(player.core.layers.get('ff').x).toBe(100)
  }, 60000)
})
