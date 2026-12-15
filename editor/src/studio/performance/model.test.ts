import { describe, expect, it } from 'vitest'
import { easing, validateCurve } from './curve'
import { createSampler, sequenceIssue } from './model'
import type { PerformanceClip, PerformanceSequence } from './types'

const clip = (cmd:string, fields:Record<string,string>, extra:Partial<PerformanceClip> = {}):PerformanceClip => ({
  start:0, end:1, at:0, delay:0, duration:0, blocking:false, cmd, target:'front', track:'character',
  fields:Object.fromEntries(Object.entries(fields).map(([k,value]) => [k,{value,start:0,end:0}])), ...extra,
})
const actor = clip('csp', {name:'夏音',x:'480',y:'195'}, {asset:'assets/fg/front.png'})
const motion = clip('tween', {attr:'x',from:'480',to:'780',ease:'cubic_bezier',x1:'0',y1:'0',x2:'1',y2:'0'}, {duration:30000})
const sequence: PerformanceSequence = {
  label:'*start', start:0, end:1100, duration:30000, barrier:{start:1100,cmd:'p',kind:'input'},
  clips:[actor, motion, clip('tween',{attr:'anchor_x',to:'120'}), clip('tween',{attr:'clip_w',to:'180'}),
    clip('playvoice',{}, {target:'voice',track:'voice',asset:'assets/voice/intro.wav'}),
    clip('camera',{x:'30',y:'12'}, {track:'camera',target:'camera',duration:5000,blocking:true}),
    clip('wait',{}, {track:'clock',target:'clock',at:5000,duration:25000,blocking:true}),
    clip('stopvoice',{}, {target:'voice',track:'voice',at:30000})],
}

describe('local performance clock', () => {
  it('evaluates the same cubic, linear, quadratic and overshooting curves at their exact times', () => {
    const normal = {x1:0,y1:0,x2:1,y2:0}
    expect(easing('linear', 0.8)).toBe(0.8)
    expect(easing('ease_in', 0.5)).toBe(0.25)
    expect(easing('ease_out', 0.5)).toBe(0.75)
    expect(easing('ease_in_out', 0.5)).toBe(0.5)
    expect(easing('back_out', 0.65)).toBeGreaterThan(1)
    expect(easing('cubic_bezier', 0.5, normal)).toBeCloseTo(0.125, 8)
    expect(easing('cubic_bezier', 0.5, {x1:1,y1:0,x2:0,y2:1})).toBeCloseTo(0.5, 8)
    expect(easing('cubic_bezier', 0, normal)).toBe(0)
    expect(easing('cubic_bezier', 1, normal)).toBe(1)
    for (const change of [{x1:-0.1}, {x2:1.01}, {y1:5}, {y2:NaN}]) {
      expect(() => validateCurve({...normal,...change})).toThrow()
    }
  })

  it('restores fresh historical values without audio or camera residue when the playhead reverses', () => {
    const sample = createSampler(sequence)
    const start = sample(0)
    expect(start.layers.get('front')).toMatchObject({x:480,y:195,clip_w:180,anchor_x:120})
    const halfCamera = sample(2500)
    expect(halfCamera.camera).toEqual({x:15,y:6})
    expect(halfCamera.audio.get('voice')).toMatchObject({asset:'assets/voice/intro.wav',start:0})
    expect(sample(15000).layers.get('front')?.x).toBeCloseTo(517.5, 5)
    const end = sample(30000)
    expect(end.layers.get('front')?.x).toBe(780)
    expect(end.camera).toEqual({x:0,y:0})
    expect(end.audio.size).toBe(0)
    end.layers.clear()
    expect(sample(2500)).toEqual(halfCamera)
    expect(sample(0)).toEqual(start)
    expect(sample(30000).layers.get('front')?.x).toBe(780)
    for (const bad of [-1,0.5,30001,Infinity]) expect(() => sample(bad)).toThrow(/边界|整数/)
  })

  it('rejects overlapping ownership of an attribute and clips extending through the next input', () => {
    expect(sequenceIssue(sequence)).toBeUndefined()
    const conflict = (...extra: PerformanceClip[]) => sequenceIssue({...sequence, clips:[...sequence.clips,...extra]})
    expect(conflict({...motion,at:1000,duration:600})).toMatch(/冲突/)
    expect(conflict(clip('csl',{x:'0',y:'0'},{at:1000}))).toMatch(/冲突/)
    expect(conflict(clip('tween',{attr:'future',to:'0'},{at:1000}))).toMatch(/不支持/)
    expect(conflict(clip('tween',{attr:'rotation',to:'180'},{at:29000,duration:1500}))).toMatch(/边界/)
    expect(conflict(clip('tween',{attr:'scale',to:'2'},{at:100,duration:500}),
      clip('tween',{attr:'scale_y',to:'2'},{at:320,duration:500}))).toMatch(/冲突/)
    const cut = clip('tween',{attr:'y',to:'420'},{delay:300})
    const delayed = createSampler({...sequence, clips:[actor, cut]})
    expect(delayed(299).layers.get('front')?.y).toBe(195)
    expect(delayed(300).layers.get('front')?.y).toBe(420)
  })
})
