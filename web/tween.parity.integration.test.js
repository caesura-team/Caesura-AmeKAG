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
import { installCanvasHost } from './test-support/canvas-host.js'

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
  it('keeps a 144 Hz credit roll within its original tick budget and hands back the next page', async () => {
    const stage = document.createElement('div')
    const real = await createPlayer({scriptsBase:'http://local/scripts/',fetchImpl:fileFetch,sceneStage:stage,
      wasmFile:join(here,'node_modules','wasmoon','dist','glue.wasm')})
    let clock = 0
    const now = vi.spyOn(performance,'now').mockImplementation(() => clock)
    vi.stubGlobal('requestAnimationFrame', callback => {
      queueMicrotask(() => {clock += 1000/144; callback(clock)})
      return 1
    })
    try {
      const story = '[scroll text="Next" size=40 speed=1000]\n'.repeat(3) + '[p]\n[end]'
      const options = {realtime:true,autoClick:false,maxFrames:260,maxScriptFrames:12}
      expect(await real.runScene(story,'high.ks',options)).toMatch(/^WAIT:/)
      expect(clock).toBeGreaterThan(2400)
      expect(await real.lua.doString("return require('kag_runner').get_ctx()._scrollFrame==nil")).toBe(true)
      const wait='[wait time=500]\n[p]\n[end]'
      expect(await real.runScene(wait,'budget.ks',options)).toMatch(/^ERR:frame-limit@/)
    } finally {
      now.mockRestore()
      vi.unstubAllGlobals()
      await real.dispose()
    }
  })

  it('skips credits immediately in a live skip session and keeps the fixed-step drive bounded', async () => {
    const story='[scroll text="Long roll" speed=1]\n[end]'
    const opts={skip:true,autoClick:true,maxFrames:12}
    expect(await player.runScene(story,'live-skip.ks',{...opts,realtime:true})).toMatch(/^DONE:/)
    expect(await player.runScene(story,'budget-skip.ks',opts)).toMatch(/^ERR:frame-limit@/)
    expect(await player.runScene('[end]','after.ks',opts)).toMatch(/^DONE:/)
  })

  it('does not spend the credit skip gesture on the next page', async () => {
    const stage = document.createElement('div')
    const real = await createPlayer({scriptsBase:'http://local/scripts/',fetchImpl:fileFetch,sceneStage:stage,
      wasmFile:join(here,'node_modules','wasmoon','dist','glue.wasm')})
    let count=0, maxNodes=0, clock=0
    const now=vi.spyOn(performance,'now').mockImplementation(()=>clock)
    vi.stubGlobal('requestAnimationFrame', callback=>{
      queueMicrotask(()=>{
        clock+=100; callback(clock)
        maxNodes=Math.max(maxNodes,stage.querySelectorAll('.caesura-message span').length)
        if (++count===4) real.core.skip_mode=true
      })
      return count
    })
    try {
      const story='[scroll text="first" size=30 speed=100]\n[p]\n[set var=f.past value=1]\n[end]'
      const out=await real.runScene(story,'interrupt.ks',{realtime:true,autoClick:false,maxFrames:20})
      expect(out).toMatch(/^WAIT:/)
      expect(count).toBeLessThanOrEqual(5)
      expect(maxNodes).toBeGreaterThan(0)
      expect(await real.lua.doString("local c=require('kag_runner').get_ctx();return c._scrollFrame==nil and not c.f.past")).toBe(true)
    } finally {
      now.mockRestore()
      vi.unstubAllGlobals()
      await real.dispose()
    }
  })

  it('bounds a long roll by the viewport and releases it on an explicit frame limit', async () => {
    const stage=document.createElement('div')
    const real=await createPlayer({scriptsBase:'http://local/scripts/',fetchImpl:fileFetch,sceneStage:stage,
      wasmFile:join(here,'node_modules','wasmoon','dist','glue.wasm')})
    let clock=0
    const lines=[]
    const now=vi.spyOn(performance,'now').mockImplementation(()=>clock)
    vi.stubGlobal('requestAnimationFrame', callback=>{
      queueMicrotask(()=>{
        clock+=250
        callback(clock)
        lines.push([...stage.querySelectorAll('.caesura-message span')].map(s=>s.textContent))
      })
      return 1
    })
    try {
      const credits=Array.from({length:300},(_,i)=>'row-'+i).join('\n')
      const first='[scroll text="'+credits+'" size=30 speed=1000]\n[end]'
      expect(await real.runScene(first,'long.ks',{realtime:true,maxFrames:16})).toMatch(/^ERR:frame-limit@/)
      expect(lines.length).toBeGreaterThan(10)
      expect(lines[0]).toContain('row-0')
      expect(lines.at(-1)).not.toContain('row-0')
      expect(lines.at(-1).length).toBeGreaterThan(10)
      expect(lines.every(x=>x.length<=30)).toBe(true)
      expect(await real.lua.doString("local c=require('kag_runner').get_ctx();return not c or c._scrollFrame==nil")).toBe(true)
      await real.renderer.render()
      expect(stage.textContent).not.toContain('row-')
      expect(await real.runScene('[p]\n[end]','new.ks',{autoClick:false})).toMatch(/^WAIT:/)
    } finally {
      now.mockRestore()
      vi.unstubAllGlobals()
      await real.dispose()
    }
  })

  it('does not time out an inactive credit window, but rejects a stalled active presenter', async () => {
    const stage=document.createElement('div')
    const real=await createPlayer({scriptsBase:'http://local/scripts/',fetchImpl:fileFetch,sceneStage:stage,
      wasmFile:join(here,'node_modules','wasmoon','dist','glue.wasm')})
    let hidden=false
    vi.useFakeTimers()
    const state=vi.spyOn(document,'hidden','get').mockImplementation(()=>hidden)
    vi.stubGlobal('requestAnimationFrame',vi.fn(()=>7))
    vi.stubGlobal('cancelAnimationFrame',vi.fn())
    try {
      const timing={after:100}
      const next=real.core.presentScene(null,timing).catch(e=>e)
      hidden=true;document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(3000)
      expect(timing.after).toBeNull()
      expect(real.renderer._frameWaits.size).toBe(1)
      hidden=false;document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(2001)
      expect((await next).message).toMatch(/deadline/)
      expect(real.renderer._frameWaits.size).toBe(0)
      hidden=true
      const paused=real.core.presentScene(null,{after:20}).catch(e=>e)
      real.renderer.destroy()
      expect((await paused).message).toMatch(/closed/)
      hidden=false;document.dispatchEvent(new Event('visibilitychange'))
      expect(real.renderer._frameWaits.size).toBe(0)
    } finally {
      state.mockRestore()
      vi.unstubAllGlobals()
      vi.useRealTimers()
      await real.dispose()
    }
  })

  it.each([false, true])('presents both credits and retires the last frame (after page click: %s)', async afterPage => {
    const stage = document.createElement('div')
    const real = await createPlayer({
      scriptsBase:'http://local/scripts/', fetchImpl:fileFetch, sceneStage:stage,
      wasmFile:join(here,'node_modules','wasmoon','dist','glue.wasm'),
    })
    let clock = 0
    const samples = []
    const now = vi.spyOn(performance,'now').mockImplementation(() => clock)
    vi.stubGlobal('requestAnimationFrame', callback => {
      queueMicrotask(() => {
        clock += 100
        callback(clock)
        const line = stage.querySelector('.caesura-message span')
        if (line) samples.push({text:line.textContent, y:parseFloat(line.style.top),
          x:parseFloat(line.style.left), size:line.style.fontSize, color:line.style.color})
      })
      return samples.length
    })
    try {
      const story = (afterPage ? '[p]\n' : '') + '[scroll text="散场之后" speed=1000 size=38 color="red"]\n' +
        '[scroll text="明天见" speed=1000 size=23 color="yellow"]\n[p]\n[end]'
      const opts={realtime:true,autoClick:false,maxFrames:150}
      expect(await real.runScene(story,'roll.ks',opts)).toMatch(/^WAIT:/)
      if (afterPage) {
        expect(samples).toHaveLength(0)
        expect(await real.runScene(story,'roll.ks',{...opts,advance:true,advanceScene:'roll.ks'})).toMatch(/^WAIT:/)
      }
      for (const [name,size,color] of [['散场之后','38px','rgb(255, 0, 0)'],['明天见','23px','rgb(255, 255, 0)']]) {
        const frames = samples.filter(s => s.text === name)
        expect(frames.length).toBeGreaterThan(6)
        expect(frames.every(s => s.x === 32 && s.size === size && s.color === color)).toBe(true)
        expect(frames[0].y - frames.at(-1).y).toBeGreaterThan(600)
        expect(frames.slice(1).every((s,i) => s.y <= frames[i].y)).toBe(true)
      }
      expect(await real.lua.doString("return require('kag_runner').get_ctx()._scrollFrame == nil")).toBe(true)
      expect(real.core.draws).toHaveLength(0)
      expect(real.core.textBuffer).toBe('')
      await real.renderer.render()
      expect(stage.textContent).not.toContain('明天见')
    } finally {
      now.mockRestore()
      vi.unstubAllGlobals()
      await real.dispose()
    }
  })

  it('paints successive flash colors only while their operation is active', async () => {
    const stage = document.createElement('div')
    const restoreCanvas = installCanvasHost()
    const real = await createPlayer({
      scriptsBase:'http://local/scripts/', fetchImpl:fileFetch, sceneStage:stage,
      wasmFile:join(here,'node_modules','wasmoon','dist','glue.wasm'),
    })
    let clock = 0
    const peaks = []
    const now = vi.spyOn(performance,'now').mockImplementation(() => clock)
    vi.stubGlobal('requestAnimationFrame', callback => {
      queueMicrotask(() => {
        clock += 50
        callback(clock)
        const flash = stage.querySelector('canvas[data-layer^="__flash"]')
        if (flash && Number(flash.style.opacity)>0.49) peaks.push({
          color:[...flash.getContext('2d').getImageData(0,0,1,1).data],
          transition:flash.style.transition,
        })
      })
      return clock
    })
    try {
      const story = '[p]\n[flash time=400 r=45 g=110 b=0]\n' +
        '[flash time=400 r=20 g=40 b=180]\n[p]\n[end]'
      const opts = {realtime:true,autoClick:false,maxFrames:100}
      expect(await real.runScene(story,'light.ks',opts)).toMatch(/^WAIT:/)
      const status = await real.runScene(story,'light.ks',{...opts,advance:true,advanceScene:'light.ks'})
      expect(status).toMatch(/^WAIT:/)
      expect(peaks).toEqual([
        {color:[45,110,0,255],transition:'none'},
        {color:[20,40,180,255],transition:'none'},
      ])
      await real.renderer.render()
      expect(stage.querySelector('canvas[data-layer^="__flash"]')).toBeNull()
      expect(real.core.layers.size).toBe(0)
      expect(real.core.textures.size).toBe(0)
      const cached = await real.lua.doString("return require('backend').create_solid_texture(45,110,0,255)")
      const repeated = Array.from({length:260}, (_,i) =>
        '[flash time=32 r='+(i%256)+' g=110 b='+Math.floor(i/256)+']').join('\n')
      expect(await real.runScene(repeated+'\n[end]','colors.ks',{autoClick:true})).toMatch(/^DONE:/)
      expect([...real.core.textures.keys()]).toEqual([cached])
      expect(await real.runScene('[flash time=400 r=45 g=110 b=0]\n[end]','closed.ks',
        {...opts,maxFrames:3})).toMatch(/^ERR:frame-limit@/)
      expect([...real.core.textures.keys()]).toEqual([cached])
      expect(real.core.layers.size).toBe(0)
    } finally {
      now.mockRestore()
      vi.unstubAllGlobals()
      await real.dispose()
      restoreCanvas()
    }
  })

  it.each(['quake','shake','vib','vibrate'])('shows intermediate %s offsets after a click and clears them', async effect => {
    const stage = document.createElement('div')
    const real = await createPlayer({
      scriptsBase:'http://local/scripts/', fetchImpl:fileFetch, sceneStage:stage,
      wasmFile:join(here,'node_modules','wasmoon','dist','glue.wasm'),
    })
    let clock = 0
    const samples = []
    const now = vi.spyOn(performance,'now').mockImplementation(() => clock)
    vi.stubGlobal('requestAnimationFrame', callback => {
      queueMicrotask(() => {
        clock += 50
        callback(clock)
        const image = stage.querySelector('[data-layer="front"]')
        const message = stage.querySelector('.caesura-message')
        samples.push([image?.style.transform, message?.style.transform])
      })
      return samples.length
    })
    try {
      const story = '[csp name=Rain layer=front storage="assets/fg/girl_uniform.png" x=20 y=35]\n' +
        '[ch text="前方到站"]\n[' + effect + ' time=500]\n[p]\n[end]'
      const opts = {realtime:true,autoClick:false,maxFrames:100}
      expect(await real.runScene(story,'beat.ks',opts)).toMatch(/^WAIT:/)
      const status = await real.runScene(story,'beat.ks',{...opts,advance:true,advanceScene:'beat.ks'})
      expect(status).toMatch(/^WAIT:/)
      expect(samples.length).toBeGreaterThanOrEqual(10)
      const target = effect.startsWith('vib') ? 1 : 0
      expect(samples.some(values => values[target]?.includes('translate('))).toBe(true)
      if (target===1) expect(samples.every(values => !values[0])).toBe(true)
      await real.renderer.render()
      expect(stage.querySelector('[data-layer="front"]').style.transform).toBe('')
      expect(stage.querySelector('.caesura-message').style.transform).toBe('')
      const layer=real.core.layers.get('front')
      expect([layer.x,layer.y]).toEqual([20,35])
      expect(layer.quake.active || layer.shake.active).toBeFalsy()
      expect(await real.lua.doString("local c=require('kag_runner').get_ctx();return #(c.active_operations or {})")).toBe(0)
    } finally {
      now.mockRestore()
      vi.unstubAllGlobals()
      await real.dispose()
    }
  })

  it.each(['start','page-wait','page-tween'])('presents intermediate frames before crossing a timed beat (%s)', async mode => {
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
      const beat = mode==='page-tween' ? 'wait=true]\n' : 'wait=false]\n[wait ms=1000]\n'
      const ks = '[csp name=Rain layer=front storage="assets/fg/girl_uniform.png" x=0 y=170]\n' +
        (mode==='start' ? '' : '[p]\n') + '[tween target=front attr=x from=0 to=100 dur=1000 ' + beat + '[p]\n[end]'
      const opts={realtime:true,autoClick:false,maxFrames:200}
      if (mode!=='start') {
        expect(await real.runScene(ks,'timed.ks',opts)).toMatch(/^WAIT:/)
        expect(real.core.layers.get('front').x).toBe(0)
        Object.assign(opts,{advance:true,advanceScene:'timed.ks'})
      }
      const result = await real.runScene(ks,'timed.ks',opts)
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
