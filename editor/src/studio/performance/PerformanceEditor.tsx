import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type { StudioAsset } from '../bridge'
import type { Propose } from '../navigation/proposal'
import { planSourceEdits, type PositionedEdit } from '../positionedEdits'
import { Preview, type ProjectMedia } from './Assets'
import { Inspector, type InspectorMode } from './Inspector'
import { createSampler, sequenceIssue, startTime } from './model'
import { copySequence, pasteSequence, planClip, type SavedSequence } from './operations'
import { clipName, formatTime, Tracks } from './Tracks'
import type { PerformanceSequence } from './types'
import './performance.css'

type Props = ProjectMedia & {
  path:string
  source:string
  sequences:readonly PerformanceSequence[]
  insertAt:number
  assets:readonly StudioAsset[]
  disabled:boolean
  blocked?:string
  propose?:Propose
  apply:(edits:readonly PositionedEdit[])=>void
  navigate:(offset:number)=>void
}
const reasons = {
  input:'等待玩家输入',flow:'控制流或分支',script:'脚本或宏',dynamic:'动态参数',unknown:'未确认的动作',
  audio:'等待音频结束',comment:'注释分隔',end:'片段结束',invalid:'指令参数无效',scene:'下一个场景',
}
const modes:InspectorMode[] = ['动作','关键帧','镜头','素材']
const message = (error:unknown) => error instanceof Error ? error.message : '操作失败，请重新打开时间轴。'

export function PerformanceLauncher(props:Props) {
  const [open,setOpen] = useState(false)
  const [index,select] = useState(0)
  const [saved,store] = useState<SavedSequence>()
  const [pending,review] = useState<PositionedEdit[]>()
  const [error,notify] = useState('')
  const sequence = props.sequences[index] ?? props.sequences[0]
  const disabled = props.disabled || !!props.blocked
  const close = () => { review(undefined); notify(''); setOpen(false) }
  function propose(prepare:()=>PositionedEdit[]) {
    if (disabled) return
    try {
      const edits = prepare()
      if (!edits.length) throw new Error('位置和属性与原指令一致。')
      planSourceEdits(props.source,edits)
      if (!props.propose) { review(edits); return }
      props.propose('修改多轨演出',[{path:props.path,source:props.source,edits}])
      close()
    } catch (reason) { notify(message(reason)) }
  }
  return <>
    <button type="button" className="performance-launch" disabled={props.disabled} onClick={()=>setOpen(true)}>
      <svg aria-hidden="true" viewBox="0 0 18 16" width="18" height="16" fill="none" stroke="currentColor">
        <path d="M1 4h9M6 8h11M1 12h12" strokeWidth={2.5}/><path d="M8 1v14"/>
      </svg>多轨演出
    </button>
    {open && createPortal(<div className="studio-dialog-backdrop">
      <section className="studio-dialog performance-editor" role="dialog" aria-modal="true" aria-label="多轨演出"
        onKeyDown={event=>{if(event.key==='Escape' && !event.nativeEvent.isComposing) close()}}>
        <header>
          <h2>多轨演出</h2>
          {sequence && <select aria-label="演出片段" value={index} disabled={!!pending}
            onChange={event=>{select(Number(event.target.value));notify('')}}>
            {props.sequences.map((seq,i)=><option key={seq.start} value={i}>
              {(seq.label ?? '入口') + ' · 片段 ' + (i+1) + ' · ' + formatTime(seq.duration)}
            </option>)}
          </select>}
          <button type="button" autoFocus onClick={close}>返回编辑器</button>
        </header>
        {props.blocked ? <p role="status">{props.blocked}</p> : error && <p role="alert" className="studio-error">{error}</p>}
        {pending ? <div className="performance-confirm">
          <h3>预览修改</h3>
          {pending.map(edit=><div key={edit.start}><del>{edit.expected}</del><ins>{edit.text}</ins></div>)}
          <button type="button" onClick={()=>review(undefined)}>取消</button>
          <button type="button" className="studio-primary" disabled={disabled} onClick={()=>{
            try { props.apply(pending);close() } catch (failure) { notify(message(failure)) }
          }}>应用到文稿</button>
        </div> : sequence?.clips.length ? (
          <SequenceEditor {...props} disabled={disabled} key={sequence.start} sequence={sequence} saved={saved} store={store}
            notify={notify} proposeEdits={propose} close={close}/>
        ) : <div className="performance-empty">
          <p>{sequence?.issue ?? '当前场景还没有可独立编排的演出。可以先插入 30 秒等待，再用素材和关键帧填入内容。'}</p>
          {sequence?.issue
            ? <button type="button" onClick={()=>{close();props.navigate(sequence.start)}}>定位问题指令</button>
            : <button type="button" className="studio-primary" disabled={disabled}
              onClick={()=>propose(()=>[{start:props.insertAt,end:props.insertAt,expected:'',text:'\n[wait ms=30000]\n'}])}>
              插入 30 秒片段
            </button>}
        </div>}
      </section>
    </div>,document.querySelector('.studio-app') ?? document.body)}
  </>
}

function SequenceEditor(props:Props & {
  sequence:PerformanceSequence
  saved?:SavedSequence
  store:(item:SavedSequence)=>void
  notify:(text:string)=>void
  proposeEdits:(prepare:()=>PositionedEdit[])=>void
  close:()=>void
}) {
  const {sequence,source,disabled,proposeEdits,notify} = props
  const {clips,duration,barrier} = sequence
  const [index,setIndex] = useState(Math.max(0,clips.findIndex(c => c.cmd==='tween' && c.duration>0)))
  const [mode,setMode] = useState<InspectorMode>('动作')
  const [time,move] = useState(0)
  const [start,play] = useState<{time:number;at:number}>()
  const [seek,manual] = useState(0)
  const [interval,snap] = useState(100)
  const [safe,showSafe] = useState(true)
  const [locks,lock] = useState(new Set<number>())
  const issue = useMemo(()=>sequenceIssue(sequence),[sequence])
  const sample = useMemo(()=>createSampler(sequence),[sequence])
  const state = useMemo(()=>issue ? undefined : sample(time),[sample,time,issue])
  const current = clips[index], locked = locks.has(current.start)
  const layer = state?.layers.get(current.target)
  function jump(ms:number) {
    play(undefined)
    move(Math.max(0,Math.min(duration,ms)))
    manual(value=>value+1)
  }
  function choose(next:number) {
    setIndex(next)
    setMode('动作')
    jump(startTime(clips[next]))
    notify('')
  }
  useEffect(()=>{
    if (!start) return
    let id:number
    function tick(now:number) {
      const next = Math.max(0,Math.min(duration,start!.time+Math.round(now-start!.at)))
      move(next)
      if (next===duration) play(undefined)
      else id=requestAnimationFrame(tick)
    }
    id=requestAnimationFrame(tick)
    return ()=>cancelAnimationFrame(id)
  },[start,duration])
  return <>
    <div className="performance-top">
      <div className="performance-monitor">
        {state && <Preview media={props} layers={state.layers} camera={state.camera} safe={safe}/>}
        {issue && <p role="alert" className="studio-error">{issue}</p>}
        <div className="performance-monitor-caption">
          <span>{layer ? layer.name+' · X '+Math.round(layer.x)+' · Y '+Math.round(layer.y) :
            '镜头 '+(state?.camera.x ?? 0)+' , '+(state?.camera.y ?? 0)}</span>
          <label><input type="checkbox" checked={safe} onChange={event=>showSafe(event.target.checked)}/>安全区</label>
        </div>
      </div>
      <section className="performance-inspector" aria-label="动作属性">
        <nav aria-label="演出工具">
          {modes.map(tab=><button type="button" key={tab} aria-pressed={mode===tab} onClick={()=>setMode(tab)}>{tab}</button>)}
        </nav>
        {mode==='动作' && <div className="performance-chooser">
          <select aria-label="当前动作" value={index} onChange={event=>choose(Number(event.target.value))}>
            {clips.map((clip,i)=><option key={clip.start} value={i}>{formatTime(startTime(clip))+' · '+clipName(clip)}</option>)}
          </select>
          <button type="button" aria-pressed={locked} onClick={()=>{
            const next = new Set(locks)
            if (locked) next.delete(current.start)
            else next.add(current.start)
            lock(next)
          }}>{locked?'解锁动作':'锁定动作'}</button>
        </div>}
        <Inspector key={index+'-'+mode} media={props} mode={mode} source={source} sequence={sequence}
          index={index} assets={props.assets} locks={locks} time={time} seek={seek} layers={state?.layers ?? new Map()}
          disabled={disabled || !!start} propose={proposeEdits}/>
      </section>
    </div>
    <div className="performance-transport">
      <button type="button" aria-label="回到起点" onClick={()=>jump(0)}>↤</button>
      <button type="button" disabled={!!issue || !duration} onClick={()=>{
        if (start) play(undefined)
        else { manual(value=>value+1); play({time:time===duration?0:time,at:performance.now()}) }
      }}>{start?'暂停':'播放'}</button>
      <code>{formatTime(time)}</code>
      <input type="range" aria-label="播放头" min={0} max={duration} value={time} step={1}
        onChange={event=>jump(event.target.valueAsNumber)}/>
      <code>{formatTime(duration)}</code>
      <label>吸附<select value={interval} onChange={event=>snap(Number(event.target.value))}>
        {[1,10,100,250,500,1000].map(ms=><option key={ms} value={ms}>{ms} ms</option>)}
      </select></label>
    </div>
    <Tracks sequence={sequence} selected={index} time={time} interval={interval} locks={locks} disabled={disabled || !!start}
      choose={choose} submit={(i,change)=>proposeEdits(()=>planClip(source,sequence,i,change,locks))}/>
    <footer>
      <div>
        <button type="button" title="定位当前指令" onClick={()=>{props.close();props.navigate(current.start)}}>查看源码</button>
        <span>{reasons[barrier.kind]} · [{barrier.cmd}]</span>
      </div>
      <div>
        <button type="button" onClick={()=>{
          try { props.store(copySequence(source,sequence));notify('') } catch (error) {notify(message(error))}
        }}>复制片段</button>
        <button type="button" disabled={disabled || !props.saved} onClick={()=>proposeEdits(()=>pasteSequence(source,sequence,props.saved!))}>
          粘贴副本
        </button>
      </div>
    </footer>
    <small>局部位置预览 · 不执行脚本，不自动播放声音。拖动动作调整时间，拖动右边缘裁剪。按住 Shift 精调至 1 毫秒。</small>
  </>
}
