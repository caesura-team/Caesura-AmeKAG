import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { attributes, startTime, value } from './model'
import { snapTime, type ClipChange, type Locks } from './operations'
import type { Attribute, PerformanceClip, PerformanceSequence, Track } from './types'

export const tracks:Record<Track,string> = {
  background:'背景',character:'角色',camera:'镜头',music:'音乐',sound:'音效',voice:'配音',clock:'等待',
}
export const formatTime = (ms:number) => Math.floor(ms / 60000).toString().padStart(2,'0') + ':' +
  (Math.floor(ms/1000)%60).toString().padStart(2,'0') + '.' + (ms%1000).toString().padStart(3,'0')
export function clipName(clip:PerformanceClip) {
  if (clip.cmd === 'tween') return clip.target + ' · ' + (attributes[value(clip,'attr') as Attribute] ?? '未知属性')
  if (clip.asset) return clip.asset.split('/').at(-1) || clip.asset
  if (clip.cmd.startsWith('stop')) return '停止' + tracks[clip.track]
  if (clip.track === 'clock') return formatTime(clip.duration)
  return clip.track === 'character' ? value(clip,'name') || clip.target : tracks[clip.track]
}

type Gesture = {index:number;id:number;clientX:number;msPerPixel:number;trim:boolean; sequence:PerformanceSequence}
type Props = {
  sequence:PerformanceSequence
  selected:number
  time:number
  interval:number
  locks:Locks
  disabled:boolean
  choose:(index:number) => void
  submit:(index:number, change:ClipChange) => void
}

export function Tracks({sequence,selected,time,interval,locks,disabled,choose,submit}:Props) {
  const drag=useRef<Gesture>()
  const viewport = useRef<HTMLDivElement>(null)
  const [ghost,show] = useState<{index:number;duration:number;time:number}>()
  const {clips,duration} = sequence
  const position = (ms:number) => (100*ms/Math.max(1,duration)) + '%'
  const lanes = new Map<string,number[]>()
  for (const track of Object.keys(tracks) as Track[]) {
    clips.forEach((event,index) => {
      if (event.track !== track) return
      const key = event.cmd === 'tween' ? clipName(event) :
        track === 'character' ? tracks[track] + ' · ' + event.target : tracks[track]
      const row = lanes.get(key) ?? []
      row.push(index)
      lanes.set(key,row)
    })
  }
  function cancel() { drag.current=undefined;show(undefined) }
  useLayoutEffect(() => {
    const frame = viewport.current
    const row = frame?.querySelector<HTMLButtonElement>('[data-performance-clip][aria-pressed=true]')
    if (!frame || !row || drag.current) return
    const box = row.getBoundingClientRect(), boundary = frame.getBoundingClientRect()
    if (box.top < boundary.top+26 || box.bottom > boundary.bottom) {
      frame.scrollTop += box.top-boundary.top-29
    }
  },[selected,sequence])
  useEffect(() => {
    const escape = (e:KeyboardEvent) => {
      if (e.key !== 'Escape' || !drag.current) return
      e.stopPropagation()
      e.preventDefault()
      cancel()
    }
    window.addEventListener('keydown',escape,true)
    window.addEventListener('blur',cancel)
    return () => {
      window.removeEventListener('keydown',escape,true)
      window.removeEventListener('blur',cancel)
    }
  },[])
  function begin(e:PointerEvent<HTMLButtonElement>,index:number) {
    const clip = clips[index]
    if (disabled || e.button !== 0 || drag.current || locks.has(clip.start)) return
    const width = e.currentTarget.parentElement?.getBoundingClientRect().width
    const trim = !!clip.timeKey && e.target instanceof Element && e.target.hasAttribute('data-trim')
    if (!width || !duration || (!trim && clip.track === 'clock')) return
    e.currentTarget.setPointerCapture?.(e.pointerId)
    drag.current = {id:e.pointerId,clientX:e.clientX,index,msPerPixel:duration/width,trim,sequence}
    choose(index)
  }
  function move(e:PointerEvent, finish=false) {
    const active = drag.current
    if (!active || active.id !== e.pointerId) return
    const {index,clientX,msPerPixel,trim} = active
    const clip = clips[index]
    if (active.sequence !== sequence || !clip || disabled || locks.has(clip.start)) return cancel()
    const delta = e.clientX-clientX
    if (Math.abs(delta) < 3) { if (finish) cancel(); else show(undefined); return }
    const shifted = snapTime((trim ? clip.duration : startTime(clip)) + delta*msPerPixel,e.shiftKey ? 1 : interval)
    if (!finish) {
      show({index,time:trim ? startTime(clip) : shifted,duration:trim ? shifted : clip.duration})
      return
    }
    cancel()
    submit(index,trim ? {duration:shifted} : {time:shifted})
  }
  return <div className="performance-tracks" ref={viewport} role="region" aria-label="演出轨道">
    <div className="performance-lanes">
      <div className="performance-lane performance-ruler"><span>局部时间</span>
        <div>{[0,1,2,3,4].map(tick=><code key={tick}>{formatTime(Math.round(duration*tick/4))}</code>)}</div>
      </div>
      {[...lanes].map(([name,row]) => <div className="performance-lane" key={name} data-track={clips[row[0]].track}>
        <span title={name}>{name}</span>
        <div>
          {row.map(index=>{
            const clip=clips[index], locked=locks.has(clip.start), preview=ghost?.index === index ? ghost : undefined
            const start = preview?.time ?? startTime(clip), length = preview?.duration ?? clip.duration
            const label=clipName(clip), description=label + ' · ' + start+' ms' + (locked?' · 已锁定':'')
            return <button type="button" key={clip.start} data-performance-clip={index} data-point={length===0}
              title={description} aria-label={description} aria-pressed={selected===index} data-locked={locked}
              style={{left:length===0 ? 'clamp(0px,calc('+position(start)+' - 10px),calc(100% - 20px))' : position(start),
                width:length>0?position(length):undefined}}
              onClick={()=>choose(index)} onPointerDown={event=>begin(event,index)}
              onPointerMove={event=>move(event)} onPointerUp={event=>move(event,true)}
              onPointerCancel={cancel} onLostPointerCapture={cancel}
              onKeyDown={event=>{
                if (disabled || locked || event.repeat || !['ArrowLeft','ArrowRight'].includes(event.key)) return
                const delta = (event.shiftKey?1:interval)*(event.key==='ArrowRight'?1:-1)
                event.preventDefault()
                submit(index,clip.track==='clock' ? {duration:clip.duration+delta} : {time:startTime(clip)+delta})
              }}>
              <span>{length===0 ? '◆' : label}</span>
              {!!clip.timeKey && !locked && length>0 && <i data-trim="" title="拖动裁剪右侧"/>}
            </button>
          })}
          <i className="performance-cursor" style={{left:position(time)}}/>
        </div>
      </div>)}
    </div>
    {ghost && <output>{ghost.time} ms · {ghost.duration} ms</output>}
  </div>
}
