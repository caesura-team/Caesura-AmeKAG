import { curveNames, defaultCurve, easing, validateCurve } from './curve'
import type { Attribute, Easing, PerformanceClip, PerformanceSequence } from './types'

export const attributes: Record<Attribute,string> = {
  x:'横坐标',y:'纵坐标',alpha:'透明度',scale:'等比缩放',scale_x:'横向缩放',scale_y:'纵向缩放',
  rotation:'旋转角度',anchor_x:'锚点 X',anchor_y:'锚点 Y',
  clip_x:'遮罩 X',clip_y:'遮罩 Y',clip_w:'遮罩宽',clip_h:'遮罩高',
}
export const value = (clip:PerformanceClip, name:string) => clip.fields[name]?.value
export const number = (clip:PerformanceClip, name:string, fallback=0) => Number(value(clip,name) ?? fallback)
export const startTime = (clip:PerformanceClip) => clip.at + clip.delay
export const curveOf = (clip:PerformanceClip) => ({
  x1:number(clip,'x1',defaultCurve.x1), y1:number(clip,'y1',defaultCurve.y1),
  x2:number(clip,'x2',defaultCurve.x2), y2:number(clip,'y2',defaultCurve.y2),
})
export const easeOf = (clip:PerformanceClip) => (value(clip,'ease') ?? 'linear') as Easing
const attrOf = (clip:PerformanceClip) => value(clip,'attr') as Attribute
const axes = (attr:Attribute): Attribute[] => attr === 'scale' ? ['scale_x','scale_y'] : [attr]
const layerAction = (cmd:string) => ['csp','csl','csd','bg','fg'].includes(cmd)

export function sequenceIssue(sequence:PerformanceSequence) {
  if (sequence.issue) return sequence.issue
  const writes = new Map<string,number>()
  // Same-time cuts have a defined source order. Overlapping intervals, or
  // cuts in the middle of a running curve, have no safe drag interpretation.
  const events = [...sequence.clips].sort((a,b) => startTime(a) - startTime(b) || a.start - b.start)
  for (const event of events) {
    const {cmd, target, duration, delay} = event
    const start = startTime(event)
    if (![duration, delay, start].every(n => Number.isSafeInteger(n) && n >= 0)) return '演出时间必须是非负整数毫秒。'
    if (start + duration > sequence.duration) return target + ' 的动作超过片段边界，请补足等待时间。'
    if (cmd === 'tween') {
      if (!Object.hasOwn(attributes, attrOf(event)) || !Object.hasOwn(curveNames, easeOf(event))) {
        return target + ' 使用了当前播放器不支持的属性或曲线。'
      }
      if (!Number.isFinite(number(event,'to',NaN)) || !Number.isFinite(number(event,'from'))) return '补间起止值必须是有效数字。'
      try { validateCurve(curveOf(event)) } catch (error) { return (error as Error).message }
    }
    const fields = cmd === 'tween' ? axes(attrOf(event)) : cmd === 'csp' || cmd === 'csl' ? ['x','y'] : []
    for (const field of fields) {
      const key = target + '\0' + field
      if ((writes.get(key) ?? 0) > start) return target + ' 的 ' + field + ' 与另一动作时间冲突。'
      writes.set(key,start + duration)
    }
  }
}

export type Layer = Record<Exclude<Attribute,'scale'>,number> & {
  name:string; target:string; asset?:string; visible:boolean; z:number
}
type Audio = { asset:string; start:number }
type Motion = { event:PerformanceClip; from:number; to:number }
type Snapshot = {
  time:number; next:number; layers:Map<string,Layer>; camera:{x:number; y:number}
  audio:Map<string,Audio>; active:Motion[]
}

function clone(s:Snapshot): Snapshot {
  return {...s, layers:new Map([...s.layers].map(([k,v]) => [k,{...v}])), camera:{...s.camera},
    audio:new Map([...s.audio].map(([k,v]) => [k,{...v}])), active:[...s.active]}
}

function applyMotion(state:Snapshot, {event, from, to}:Motion) {
  const elapsed = state.time - startTime(event)
  if (elapsed < 0) return true
  const t = event.duration === 0 ? 1 : Math.min(1,elapsed/event.duration)
  if (event.cmd === 'camera') {
    const reset = t === 1 && event.duration > 0 && !/^(false|no|0)$/i.test(value(event,'restore') ?? '')
    const position = reset ? 0 : easing('ease_in_out',t)
    state.camera = {x:Math.round(number(event,'x')*position), y:Math.round(number(event,'y')*position)}
  } else {
    const layer = state.layers.get(event.target)
    if (!layer) return false
    const result = t === 1 ? to : from + (to-from)*easing(easeOf(event), t, curveOf(event))
    for (const key of axes(attrOf(event))) {
      if (key === 'scale') continue
      if (key === 'alpha') layer.alpha = Math.max(0,Math.min(255,result))
      else if (key === 'clip_w' || key === 'clip_h') layer[key] = Math.max(0,Math.min(16384,Math.round(result)))
      else if (key === 'scale_x' || key === 'scale_y') layer[key] = Math.max(-16,Math.min(16,result))
      else layer[key] = result
    }
  }
  return t < 1
}

function dispatch(state:Snapshot, event:PerformanceClip) {
  const {cmd, target, asset} = event
  const existing = state.layers.get(target)
  if (layerAction(cmd)) {
    if (cmd === 'csd') { state.layers.delete(target); return }
    if (cmd === 'csl' && !existing) return
    const layer = existing ?? {target, name:target, x:0,y:0,z:1,alpha:255,visible:true,scale_x:1,scale_y:1,
      rotation:0,anchor_x:0,anchor_y:0,clip_x:0,clip_y:0,clip_w:0,clip_h:0}
    if (cmd !== 'csl') {
      layer.asset = asset
      layer.name = value(event,'name') ?? value(event,'1') ?? target
      layer.z = cmd === 'bg' ? 0 : number(event,'z',layer.z)
    }
    if (cmd === 'csp' || cmd === 'csl') {
      layer.x = number(event,'x')
      layer.y = number(event,'y')
    }
    state.layers.set(target,layer)
  } else if (cmd === 'tween' || cmd === 'camera') {
    const attr = attrOf(event)
    const base = existing?.[attr === 'scale' ? 'scale_x' : attr] ?? 0
    const motion = {event, from:number(event,'from',base), to:number(event,'to')}
    if (applyMotion(state,motion)) state.active.push(motion)
  } else if (cmd.startsWith('play') && asset) {
    state.audio.set(target,{asset,start:event.at})
  } else if (cmd.startsWith('stop')) state.audio.delete(target)
}

export function createSampler(sequence: PerformanceSequence) {
  const issue = sequenceIssue(sequence)
  const initial:Snapshot = {time:0,next:0,layers:new Map(),camera:{x:0,y:0},audio:new Map(),active:[]}
  const events = [...sequence.clips].sort((a,b) => a.at - b.at || a.start - b.start)
  const checkpoints: Snapshot[] = []
  return (time:number) => {
    if (issue) throw new Error(issue)
    if (!Number.isSafeInteger(time) || time < 0 || time > sequence.duration) throw new Error('播放时间必须是片段边界内的整数毫秒。')
    // Playhead jumps always reconstruct from isolated state. Audio here is
    // a cursor only: neither seeking nor restoring starts a real audio source.
    let origin = initial
    for (const item of checkpoints) if (item.time <= time && item.time > origin.time) origin = item
    const state = clone(origin)
    let checkpoint = origin.time
    while (true) {
      while (state.next < events.length && events[state.next].at <= state.time) dispatch(state,events[state.next++])
      if (state.time - checkpoint >= 512) {
        checkpoints.push(clone(state))
        if (checkpoints.length > 64) checkpoints.shift()
        checkpoint = state.time
      }
      if (state.time >= time) break
      // Idle waits have no sampled values and can jump straight to the next
      // dispatch. Moving tracks advance in 16 ms steps plus an exact tail.
      state.time = Math.min(time, events[state.next]?.at ?? time, state.active.length ? state.time + 16 : time)
      state.active = state.active.filter(motion => applyMotion(state,motion))
    }
    return {layers:state.layers, camera:state.camera, audio:state.audio}
  }
}
