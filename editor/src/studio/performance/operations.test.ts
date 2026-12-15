import { describe, expect, it } from 'vitest'
import type { PositionedEdit } from '../positionedEdits'
import { planSourceEdits } from '../positionedEdits'
import { addAnimation, addAsset, addCamera, copySequence, pasteSequence, planClip, snapTime, stopAudio } from './operations'
import { peaks } from './Assets'
import type { PerformanceClip, PerformanceSequence } from './types'

const tags = ['[csp name=雨 layer=hero x=12 y=10]', '[playse storage="assets/se/click.wav"]',
  '[tween target=hero attr=x from=12 to=240 dur="2000" delay=200 wait=false]', '[wait ms=30000]']
const source = '; 🌧️\n*start\n' + tags.join('\n') + '\n[p]\n; 保留后段\n[wait ms=800]'
const byte = (offset:number) => new TextEncoder().encode(source.slice(0,offset)).length
function clip(i:number, cmd:string, track:PerformanceClip['track'], target:string, duration=0, delay=0) {
  const tag = tags[i], offset = source.indexOf(tag)
  const fields:PerformanceClip['fields'] = {}
  for (const match of tag.matchAll(/ (\w+)=("[^"]*"|[^\s\]]+)/g)) {
    const [all,key,raw] = match
    const end = offset + match.index! + all.length
    fields[key] = {start:byte(end - raw.length),end:byte(end),value:raw.replaceAll('"','')}
  }
  return {cmd, track, target, duration, delay, fields, start:byte(offset), end:byte(offset+tag.length),
    blocking:cmd==='wait', at:0, timeKey:cmd==='wait'?'ms':cmd==='tween'?'dur':undefined}
}
const seq:PerformanceSequence = {label:'*start',start:byte(source.indexOf('[csp')),end:byte(source.indexOf('\n[p]')),
  barrier:{kind:'input',cmd:'p',start:byte(source.indexOf('[p]'))},duration:30000,
  clips:[clip(0,'csp','character','hero'), clip(1,'playse','sound','sound'), clip(2,'tween','character','hero',2000,200),
    clip(3,'wait','clock','clock',30000)]}
const apply = (edits:readonly PositionedEdit[]) => {
  let draft = source
  for(const {rangeOffset:x,rangeLength:n,text} of planSourceEdits(source,edits).reverse()) draft = draft.slice(0,x) + text + draft.slice(x+n)
  return draft
}
const animation = {time:5000,target:'hero',attr:'x' as const,from:240,to:440,duration:400,ease:'ease_in' as const}

describe('performance edit proposals', () => {
  it('moves and trims one quoted tween and preserves all unrelated source bytes', () => {
    const edits = planClip(source,seq,2,{time:1000,duration:1300,to:500})
    expect(apply(edits)).toBe(source.replace('delay=200','delay=1000').replace('"2000"','"1300"').replace('to=240','to=500'))
    expect(snapTime(1041,100)).toBe(1000)
    expect(snapTime(1041,1)).toBe(1041)
    expect(planClip(source,seq,2,{time:200,duration:2000})).toEqual([])
  })
  it('rejects out-of-bounds, locked, stale and malformed writes before producing an edit', () => {
    for (const change of [{time:-10},{time:29000},{duration:-1},{duration:13},{duration:2.2},{duration:30001},{to:Infinity}]) {
      expect(() => planClip(source,seq,2,change)).toThrow()
    }
    expect(() => planClip(source,seq,2,{time:900},new Set([seq.clips[2].start]))).toThrow(/锁定/)
    expect(() => planClip(source.replace('delay=200','delay=700'),seq,2,{time:900})).toThrow()
    expect(() => addAnimation(source,seq,{...animation,time:1000})).toThrow(/冲突/)
    expect(() => addAnimation(source,seq,{...animation,target:'a"][end]'})).toThrow()
    expect(() => addAnimation(source,seq,{...animation,time:30000})).toThrow(/边界/)
  })
  it('splits only the destination wait when moving an audio cue or inserting a camera', () => {
    const moved = apply(planClip(source,seq,1,{time:5200}))
    expect(moved).toContain('[wait ms=5200]\n' + tags[1] + '\n[wait ms=24800]')
    expect(moved.split(tags[1])).toHaveLength(2)
    expect(moved).toMatch(/\[p\]\n; 保留后段\n\[wait ms=800\]$/)
    const camera = apply(addCamera(source,seq,{time:5500,duration:1000,x:40,y:20}))
    expect(camera).toContain('[wait ms=5500]\n[camera x=40 y=20 time=1000 restore=true]\n[wait ms=23500]')
    expect(() => planClip(source,seq,1,{time:5200},new Set([seq.clips[3].start]))).toThrow(/锁定/)
  })
  it('inserts independently editable keyframes and copies only a straight-line block', () => {
    const result = apply(addAnimation(source,seq,animation))
    expect(result).toContain('[tween target="hero" attr=x from=240 to=440 dur=400 delay=5000 ease=ease_in wait=false]')
    const saved = copySequence(source,seq)
    expect(saved.text).toBe(tags.join('\n'))
    const twice = apply(pasteSequence(source,seq,saved))
    expect(twice.split(tags[2])).toHaveLength(3)
    expect(twice.split('[p]')).toHaveLength(2)
    expect(saved.text).not.toContain('440')
    expect(source).not.toContain('440')
  })
  it('will not split a replaced wait or silently change an unrelated literal', () => {
    const spec={time:2000,duration:1000,x:15,y:5}
    expect(()=>addCamera(source.replace('30000','40000'),seq,spec)).toThrow()
    expect(()=>addCamera(source.replace('[wait','[eval'),seq,spec)).toThrow()
  })
  it('trims an audio bus, inserts a non-blocking voice and rejects unsafe media', () => {
    const voice={name:'雨',kind:'voice' as const,path:'assets/voice/雨.wav'}
    expect(apply(stopAudio(source,seq,1,4000))).toContain('[wait ms=4000]\n[stopse]\n[wait ms=26000]')
    expect(apply(addAsset(source,seq,2000,voice,''))).toContain('[playvoice wait=false storage="assets/voice/雨.wav"]')
    expect(()=>stopAudio(source,seq,1,2000,new Set([seq.clips[1].start]))).toThrow(/锁定/)
    expect(()=>addAsset(source,seq,2000,{...voice,path:'assets/voice/../外部.wav'},'')).toThrow(/素材路径/)
    expect(()=>addAsset(source,seq,2000,{...voice,recoveryPending:true},'')).toThrow(/素材路径/)
    const channels = [new Float32Array([0,-0.25,0.5,0]),new Float32Array([1,0,-0.1,0.9])]
    expect(Array.from(peaks({length:4,numberOfChannels:2,getChannelData:i=>channels[i]},2))).toEqual([1,Math.fround(0.9)])
  })
})
