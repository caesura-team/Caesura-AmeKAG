import { planSourceEdits, type PositionedEdit } from '../positionedEdits'
import type { StudioAsset } from '../bridge'
import { curveNames, defaultCurve, validateCurve } from './curve'
import { attributes, easeOf, sequenceIssue, startTime, value } from './model'
import type { Attribute, Curve, Easing, PerformanceClip, PerformanceSequence } from './types'

export type Locks = ReadonlySet<number>
export type Animation = { time:number; target:string; attr:Attribute; from:number; to:number; duration:number; ease:Easing; curve?:Curve }
export type ClipChange = Partial<Omit<Animation, 'target'|'attr'>>
export type SavedSequence = Readonly<{text:string;duration:number}>
type Span = {start:number;end:number}
const utf8 = new TextEncoder()
const decode = new TextDecoder('utf-8', {fatal:true,ignoreBOM:true})
const read = (data:Uint8Array, span:Span) => decode.decode(data.subarray(span.start,span.end))
const clock = (ms:number) => '[wait ms=' + ms + ']'

export function snapTime(ms:number, interval:number) {
  if (!Number.isSafeInteger(interval) || interval <= 0 || !Number.isFinite(ms)) throw new Error('吸附间隔无效。')
  return Math.round(ms/interval)*interval
}
function milliseconds(ms:number, maximum:number) {
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > maximum) throw new Error('时间须为 0 至 ' + maximum + ' 的整数毫秒。')
}
function range(seq:PerformanceSequence, time:number, duration:number) {
  if (!Number.isSafeInteger(time) || time < 0 || time + duration > seq.duration) throw new Error('操作不能越过当前片段的边界。')
}
function available(clip:PerformanceClip, locks:Locks) {
  if (locks.has(clip.start)) throw new Error('对应轨道的动作已锁定，请先解锁。')
}
function editable(seq:PerformanceSequence) {
  const issue = sequenceIssue(seq)
  if (issue) throw new Error(issue)
}
function fixed(n:number, min=-1000000, max=1000000) {
  if (!Number.isFinite(n) || n < min || n > max) throw new Error('属性必须是 ' + min + ' 至 ' + max + ' 的数字。')
  return String(Number(n.toFixed(6)))
}
function literal(attr:Attribute,n:number) {
  if (attr === 'alpha') return fixed(n,0,255)
  if (['scale','scale_x','scale_y'].includes(attr)) return fixed(n,-16,16)
  if (attr === 'clip_w' || attr === 'clip_h') {
    if (!Number.isInteger(n)) throw new Error('遮罩尺寸必须是整数。')
    return fixed(n,0,16384)
  }
  return fixed(n)
}
function tweenFields(attr:Attribute, change:ClipChange, ease:Easing) {
  if (!Object.hasOwn(attributes,attr) || !Object.hasOwn(curveNames,ease)) throw new Error('目标端不支持该属性或曲线。')
  if (change.duration && change.duration < 100) throw new Error('补间时长请使用 0 或至少 100 毫秒。')
  const fields: Record<string,string> = {}
  if (change.from !== undefined) fields.from = literal(attr,change.from)
  if (change.to !== undefined) fields.to = literal(attr,change.to)
  if (change.ease !== undefined) fields.ease = change.ease
  if (ease === 'cubic_bezier' && change.curve) {
    validateCurve(change.curve)
    for (const key of ['x1','y1','x2','y2'] as const) fields[key] = fixed(change.curve[key],-4,4)
  }
  return fields
}

// Use the runtime parser's exact field offsets, retaining independent quote
// styles, argument order and unrecognized non-target parameters.
function rewritten(data:Uint8Array, clip:PerformanceClip, updates:Record<string,string>) {
  const exact = read(data,clip)
  if (!exact.startsWith('[' + clip.cmd) || !/[\s\]]/.test(exact[clip.cmd.length+1]) || !exact.endsWith(']')) {
    throw new Error('无法确认原指令，请重新分析剧本。')
  }
  const replacements:PositionedEdit[] = []
  let suffix = ''
  for (const [name,text] of Object.entries(updates)) {
    const field = clip.fields[name]
    if (!field) { suffix += ' ' + name + '=' + text; continue }
    const raw = read(data,field)
    const quote = raw[0] === '"' || raw[0] === "'" ? raw[0] : ''
    if (field.start < clip.start || field.end > clip.end || raw !== quote + field.value + quote) {
      throw new Error('参数范围已变化或不是可写的字面量。')
    }
    replacements.push({start:field.start-clip.start,end:field.end-clip.start,expected:raw,text:quote+text+quote})
  }
  let result = exact
  for (const edit of planSourceEdits(exact,replacements).reverse()) {
    result = result.slice(0,edit.rangeOffset) + edit.text + result.slice(edit.rangeOffset+edit.rangeLength)
  }
  return result.slice(0,-1) + suffix + ']'
}

function replace(data:Uint8Array, span:Span, text:string):PositionedEdit {
  return {start:span.start,end:span.end,expected:read(data,span),text}
}
function inserted(offset:number, text:string):PositionedEdit {
  return {start:offset,end:offset,expected:'',text}
}
function withinWait(data:Uint8Array, seq:PerformanceSequence, time:number, duration:number,
  command:string, locks:Locks) {
  range(seq,time,duration)
  const gap = seq.clips.find(clip => clip.track === 'clock' && time >= clip.at &&
    time + duration <= clip.at + clip.duration)
  if (!gap) throw new Error('请选择有足够等待时间的位置。不能拆开正在播放的镜头或阻塞动作。')
  available(gap,locks)
  if (!gap.timeKey || (gap.cmd !== 'wait' && gap.cmd !== 'delay')) throw new Error('不能拆分这个等待区间。')
  const left = time-gap.at, right = gap.duration-left-duration
  // Retain the authored spelling and quoting on one side of the split.
  // Rewriting also verifies the original time field for a complete cut.
  const part = rewritten(data,gap,{[gap.timeKey]:String(left || right)})
  return replace(data,gap,[left && part,command,right && (left ? clock(right) : part)].filter(Boolean).join('\n'))
}

export function planClip(source:string, seq:PerformanceSequence, index:number, change:ClipChange,
  locks:Locks=new Set()): PositionedEdit[] {
  const clip = seq.clips[index]
  if (!clip || seq.issue) throw new Error('无法确认可修改的片段。')
  available(clip,locks)
  const time = change.time ?? startTime(clip), duration = change.duration ?? clip.duration
  const tween = clip.cmd === 'tween'
  milliseconds(duration,clip.track === 'clock' ? 60000 : 30000)
  if (clip.track === 'clock') {
    if (time !== clip.at) throw new Error('等待指令只能调整长度。')
  } else range(seq,time,duration)
  if (change.duration !== undefined && !clip.timeKey) throw new Error('这条指令没有固定时长。')
  const data = utf8.encode(source)
  const fields = tween ? tweenFields(value(clip,'attr') as Attribute,change,change.ease ?? easeOf(clip)) : {}
  if (clip.timeKey && duration !== clip.duration) fields[clip.timeKey] = String(duration)
  const delay = tween && time >= clip.at ? time - clip.at : 0
  milliseconds(delay,30000)
  if (tween && clip.delay !== delay) fields.delay = String(delay)
  const command = rewritten(data,clip,fields)
  const moved = time !== startTime(clip)
  if (moved && clip.cmd === 'playvoice' && clip.blocking) throw new Error('等待配音结束的指令是播放边界。')
  const candidate = {...clip, delay, at:time-delay, duration}
  const clips = [...seq.clips]
  clips[index] = candidate
  if (moved && (!tween || time < clip.at)) {
    // Keep all other cue times unchanged. Replace a moved blocking action
    // by an equal wait and split only the destination's idle interval.
    if (clip.track === 'character' || clip.track === 'background') {
      const crossed = clips.some((other,i) => i !== index && other.target === clip.target &&
        other.at >= Math.min(clip.at,time) && other.at <= Math.max(clip.at,time))
      if (crossed) throw new Error('不能跨过同一图层的其他动作。')
    }
    editable({...seq,clips})
    return [replace(data,clip,clip.blocking ? clock(clip.delay+clip.duration) : ''),
      withinWait(data,seq,time,clip.blocking ? duration : 0,command,locks)]
  }
  const drift = clip.blocking ? duration + delay - clip.duration - clip.delay : 0
  const edits = [replace(data,clip,command)]
  if (drift && clip.track === 'clock') {
    for (let i=index+1; i<clips.length; i++) {
      available(clips[i],locks)
      clips[i] = {...clips[i],at:clips[i].at+drift}
    }
    editable({...seq,clips,duration:seq.duration+drift})
  } else {
    if (drift) {
      const after = clips[index+1]
      if (after?.track === 'clock' && after.timeKey) {
        available(after,locks)
        const remaining = after.duration-drift
        milliseconds(remaining,60000)
        clips[index+1] = {...after,at:after.at+drift,duration:remaining}
        edits.push(replace(data,after,rewritten(data,after,{[after.timeKey]:String(remaining)})))
      } else if (drift < 0) edits[0].text += '\n' + clock(-drift)
      else throw new Error('后面没有足够的等待时间。')
    }
    editable({...seq,clips})
  }
  return edits.filter(edit => edit.expected !== edit.text)
}

export function addAnimation(_source:string, seq:PerformanceSequence, spec:Animation, locks:Locks=new Set()):PositionedEdit[] {
  milliseconds(spec.duration,30000)
  range(seq,spec.time,spec.duration)
  const {target,attr,time,duration,ease} = spec
  if (!target || /["\\\[\]$%{}&\x00-\x1f]/.test(target)) throw new Error('目标图层不是可用的静态名称。')
  const previous = seq.clips.filter(clip => clip.target === target && clip.at <= time)
  if (!previous.some(clip => ['bg','csp','fg'].includes(clip.cmd))) throw new Error('请先在本片段添加目标图层。')
  for (const clip of previous) available(clip,locks)
  const ahead = seq.clips.find(clip => clip.blocking && (clip.at+clip.delay+clip.duration > time ||
    (clip.cmd === 'playvoice' && clip.at === time)))
  const at = ahead?.at ?? seq.duration, start = ahead?.start ?? seq.end
  const delay = time-at
  milliseconds(delay,30000)
  const fields = tweenFields(attr,{...spec,curve:spec.curve ?? defaultCurve},ease)
  const command = '[tween target="' + target + '" attr=' + attr + ' from=' + fields.from + ' to=' + fields.to +
    ' dur=' + duration + ' delay=' + delay + ' ease=' + ease + (ease === 'cubic_bezier'
      ? ' x1=' + fields.x1 + ' y1=' + fields.y1 + ' x2=' + fields.x2 + ' y2=' + fields.y2 : '') + ' wait=false]'
  const newClip: PerformanceClip = {cmd:'tween',track:'character',start,end:start,at,delay,duration,blocking:false,target,
    fields:Object.fromEntries(Object.entries({...fields,attr}).map(([key,value]) => [key,{value,start,end:start}]))}
  editable({...seq,clips:[...seq.clips,newClip]})
  return [inserted(start,ahead ? command + '\n' : '\n' + command)]
}

export function addCamera(source:string,seq:PerformanceSequence,options:{x:number;y:number;time:number;duration:number},
  locks:Locks=new Set()) {
  const {x,y,time,duration} = options
  milliseconds(duration,30000)
  if (!duration) throw new Error('镜头预设需要正时长。')
  const command = '[camera x=' + fixed(x,0,2000) + ' y=' + fixed(y,0,2000) + ' time=' + duration + ' restore=true]'
  return [withinWait(utf8.encode(source),seq,time,duration,command,locks)]
}

export function addAsset(source:string,seq:PerformanceSequence,time:number,asset:StudioAsset,layer:string,locks:Locks=new Set()) {
  if (!asset.path.startsWith('assets/'+asset.kind+'/') || /["\\\[\]$%{}&\x00-\x1f]/.test(asset.path) ||
      asset.path.split('/').some(s => !s || s === '.' || s === '..') || asset.recoveryPending) {
    throw new Error('素材路径不适合静态演出，请核对素材名称和恢复状态。')
  }
  if (asset.kind === 'fg' && (!layer.trim() || /["\\\[\]$%{}&\x00-\x1f]/.test(layer))) {
    throw new Error('请为立绘指定静态图层名称。')
  }
  const command = {bg:'bg',fg:'csp name="'+layer+'" layer="'+layer+'" x=240 y=120 z=1',
    bgm:'playbgm',se:'playse',voice:'playvoice wait=false'}[asset.kind]
  return [withinWait(utf8.encode(source),seq,time,0,'['+command+' storage="'+asset.path+'"]',locks)]
}

export function stopAudio(source:string,seq:PerformanceSequence,index:number,time:number,locks:Locks=new Set()) {
  const clip = seq.clips[index]
  if (!clip || clip.blocking || !['playvoice','playse','playbgm'].includes(clip.cmd) || time <= clip.at ||
      seq.clips.some((other,i) => i > index && other.target === clip.target && other.at <= time)) {
    throw new Error('请选择播放之后、同一音轨下一次操作之前的裁剪位置。')
  }
  available(clip,locks)
  return [withinWait(utf8.encode(source),seq,time,0,'[stop' + clip.cmd.slice(4) + ']',locks)]
}

export function copySequence(source:string, seq:PerformanceSequence):SavedSequence {
  editable(seq)
  if (!seq.clips.length || seq.barrier.kind === 'audio') throw new Error('不能复制等待音频结束的片段。')
  return Object.freeze({text:read(utf8.encode(source),seq),duration:seq.duration})
}
export function pasteSequence(_source:string, seq:PerformanceSequence, saved:SavedSequence) {
  editable(seq)
  if (seq.barrier.kind === 'audio') throw new Error('请先选中一个独立的定时片段。')
  return [inserted(seq.end,'\n' + saved.text)]
}
