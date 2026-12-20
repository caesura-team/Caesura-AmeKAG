import { useState } from 'react'
import type { StudioAsset } from '../bridge'
import type { PositionedEdit } from '../positionedEdits'
import { AudioWaveform, type ProjectMedia } from './Assets'
import { CurveEditor } from './CurveEditor'
import { defaultCurve } from './curve'
import { attributes, curveOf, easeOf, number, startTime, type Layer } from './model'
import { addAnimation, addAsset, addCamera, planClip, stopAudio, type ClipChange, type Locks } from './operations'
import type { Attribute, Curve, Easing, PerformanceSequence } from './types'

interface Props {
  source:string
  sequence:PerformanceSequence
  index:number
  layers:Map<string,Layer>
  time:number
  seek:number
  media:ProjectMedia
  assets:readonly StudioAsset[]
  locks:Locks
  disabled:boolean
  propose:(prepare:()=>PositionedEdit[])=>void
}

function Numeric({label,amount,change,disabled=false}:{label:string;amount:number;change:(n:number)=>void;disabled?:boolean}) {
  return <label>{label}<input type="number" value={Number.isFinite(amount) ? amount : ''}
    disabled={disabled} onChange={event=>change(event.target.valueAsNumber)}/></label>
}

const cameras = [
  {label:'轻移 · 0.6 秒',x:18,y:8,duration:600},
  {label:'横移 · 1.2 秒',x:72,y:0,duration:1200},
  {label:'下移 · 2 秒',x:0,y:96,duration:2000},
] as const

export type InspectorMode = '动作'|'关键帧'|'镜头'|'素材'
export function Inspector({mode,source,sequence,index,layers,time,seek,media,assets,locks,disabled,propose}:Props & {mode:InspectorMode}) {
  const clip = sequence.clips[index]
  const targetName = layers.has(clip.target) ? clip.target : [...layers.keys()][0] ?? ''
  const [target,setTarget] = useState(targetName)
  const [asset,setAsset] = useState('')
  const [attr,setAttr] = useState<Attribute>('x')
  const [from,setFrom] = useState(layers.get(targetName)?.x ?? 0)
  const [to,setTo] = useState(from)
  const [duration,setDuration] = useState(1000)
  const [ease,setEase] = useState<Easing>('linear')
  const [curve,setCurve] = useState<Curve>(defaultCurve)
  const [change,update] = useState<ClipChange>({})
  const [preset,setPreset] = useState(0)
  const [layer,setLayer] = useState('hero')
  const selectedAsset = assets.find(item=>item.path===asset)
  const locked = locks.has(clip.start)
  const isAudio = clip.asset && ['voice','music','sound'].includes(clip.track)
  const current = layers.get(target)
  const adjust = (patch:ClipChange) => update(old=>({...old,...patch}))
  function reset(name:string,property:Attribute) {
    setTarget(name)
    setAttr(property)
    const base = layers.get(name)?.[property==='scale'?'scale_x':property] ?? 0
    setFrom(base)
    setTo(base)
  }

  if (mode==='素材') return <>
    <label>工程素材<select value={asset} onChange={event=>setAsset(event.target.value)}>
      <option value="">选择背景、立绘或声音</option>
      {assets.map(item=><option value={item.path} key={item.path}>{item.path}</option>)}
    </select></label>
    {selectedAsset?.kind==='fg' && <label>图层名称<input value={layer} onChange={event=>setLayer(event.target.value)}/></label>}
    <p>在播放头所在的等待区间插入。配音和演出同时播放。</p>
    <button type="button" disabled={disabled || !selectedAsset} className="studio-primary"
      onClick={()=>propose(()=>addAsset(source,sequence,time,selectedAsset!,layer,locks))}>预览插入素材</button>
  </>
  if (mode==='镜头') return <>
    <label>镜头预设<select value={preset} onChange={event=>setPreset(Number(event.target.value))}>
      {cameras.map((item,i)=><option key={item.label} value={i}>{item.label}</option>)}
    </select></label>
    <p>用等待时间安排镜头，缓入缓出后回到原位置。请选择有足够空余时间的起点。</p>
    <button type="button" disabled={disabled} className="studio-primary"
      onClick={()=>propose(()=>addCamera(source,sequence,{...cameras[preset],time},locks))}>预览插入镜头</button>
  </>
  if (mode==='关键帧') return <>
    <div className="performance-fields">
      <label>目标图层<select value={target} onChange={event=>reset(event.target.value,attr)}>
        {[...layers.values()].map(item=><option key={item.target} value={item.target}>{item.name} · {item.target}</option>)}
      </select></label>
      <label>属性<select value={attr} onChange={event=>reset(target,event.target.value as Attribute)}>
        {Object.entries(attributes).map(([key,name])=><option key={key} value={key}>{name}</option>)}
      </select></label>
      <Numeric label="起始值" amount={from} change={setFrom}/>
      <Numeric label="终止值" amount={to} change={setTo}/>
      <Numeric label="时长（毫秒）" amount={duration} change={setDuration}/>
    </div>
    <CurveEditor ease={ease} curve={curve} disabled={disabled} change={(name,points)=>{setEase(name);setCurve(points)}}/>
    <p>{current ? '从播放头开始。时长为 0 时立即切换。' : '请先在本片段引入立绘或背景。'}</p>
    {attr.startsWith('clip_') && <p>遮罩使用图内像素。宽和高均大于 0 时裁剪。</p>}
    <button type="button" disabled={disabled || !current} className="studio-primary"
      onClick={()=>propose(()=>addAnimation(source,sequence,{target,time,attr,from,to,duration,ease,curve},locks))}>预览添加关键帧</button>
  </>
  return <>
    <div className="performance-fields performance-action-values">
      <Numeric label="开始（毫秒）" amount={change.time ?? startTime(clip)} change={time=>adjust({time})}
        disabled={disabled || locked || clip.track==='clock' || (clip.track==='voice' && clip.blocking)}/>
      {clip.timeKey && <Numeric label="时长（毫秒）" amount={change.duration ?? clip.duration}
        change={duration=>adjust({duration})} disabled={disabled || locked}/>}
      {clip.cmd==='tween' && <>
        <Numeric label="起始值" amount={change.from ?? number(clip,'from',NaN)} disabled={disabled || locked}
          change={from=>adjust({from})}/>
        <Numeric label="终止值" amount={change.to ?? number(clip,'to')} disabled={disabled || locked}
          change={to=>adjust({to})}/>
      </>}
    </div>
    {clip.cmd==='tween' && <CurveEditor ease={change.ease ?? easeOf(clip)} curve={change.curve ?? curveOf(clip)}
      disabled={disabled || locked} change={(ease,curve)=>adjust({ease,curve})}/>}
    {isAudio && <AudioWaveform media={media} path={clip.asset!} offset={time-clip.at} seek={seek}/>}
    {isAudio && !clip.blocking && <button type="button" disabled={disabled || locked || time <= clip.at}
      onClick={()=>propose(()=>stopAudio(source,sequence,index,time,locks))}>在播放头处停止此音轨</button>}
    {clip.track==='voice' && clip.blocking && <p>等待配音结束，播放头不能跨过该指令。</p>}
    <button type="button" disabled={disabled || locked || !Object.keys(change).length} className="studio-primary"
      onClick={()=>propose(()=>planClip(source,sequence,index,change,locks))}>预览修改</button>
  </>
}
