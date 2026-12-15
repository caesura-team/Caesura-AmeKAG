import {useEffect,useRef,useState} from 'react'
import type {Debugger} from './useKagDebugger'
import type {Location} from './types'
import './trace.css'

type Address = Partial<Location> & {id:number;command:string;stopped:boolean;depth:number;revision?:string}
type Metric = 'frameMs'|'scriptMs'|'gcMs'|'resourcesMs'|'audioMs'|'renderMs'|'slowestFrameMs'|'slowestScriptMs'|'luaKB'|'gpuMs'|'voices'|'textures'|'cacheBytes'
type Measurement = {samples:number} & Record<Metric,number|null>
export interface RouteRecord {
  schema:1;seed:number;steps:Address[];inputs:{step:number;x:number;y:number;choice:boolean}[]
  scriptSha256:string;engineSha256:string;resourceSha256:string
  current:{id:number;state:Record<string,string>}; writes:Record<string,Address>
  choiceId?:number;barrier?:string;replayLimit?:string;earliest?:number;dropped:number;inputCut:boolean
  maxBytes:number;bytes:number;performance?:Measurement
}
const metrics:Record<Metric,string> = {
  frameMs:'主循环',scriptMs:'脚本更新',gcMs:'GC 检查与回收',resourcesMs:'任务与资源',audioMs:'音频更新',renderMs:'绘制与提交',
  slowestFrameMs:'最长主循环',slowestScriptMs:'最长脚本更新',luaKB:'Lua 内存',gpuMs:'GPU 执行',voices:'活跃音源',textures:'纹理',cacheBytes:'资源缓存',
}
function measure(key:Metric,value:number|null|undefined) {
  if (value==null || !Number.isFinite(value)) return '未采集'
  if (key.endsWith('Ms')) return value.toFixed(3)+' ms'
  if (key==='luaKB') return (value/1024).toFixed(2)+' MiB'
  if (key==='cacheBytes') return (value/1048576).toFixed(2)+' MiB'
  return String(value)
}
const at = (p:Address) => p.path ? p.path + ' · ' + p.line + ':' + p.column : '来源不可定位'

export function TraceHistory({debug}:{debug:Debugger}) {
  const owner=debug.runId
  const {phase,pauseId,change,pending}=debug.view
  const [record,update]=useState<{id:number;owner?:string;value:RouteRecord}>()
  const [baseline,pin]=useState<RouteRecord>()
  const [prior,compare]=useState<Measurement>()
  const [warning,setWarning]=useState('')
  const api=useRef(debug)
  api.current=debug
  useEffect(()=>{pin(undefined);update(undefined);setWarning('')},[owner])
  useEffect(()=>{
    if (!debug.recording || !pauseId || phase!=='paused') return
    let current=true
    setWarning('')
    void api.current.send<RouteRecord>({command:'route',pauseId}).then(value=>{
      if(current) update({id:pauseId,owner,value})
    }).catch(reason=>{if(current)setWarning(reason.message)})
    return ()=>{current=false}
  },[owner,debug.recording,pauseId,phase,change])
  if (!debug.recording) return null
  const report=record && record.owner===owner && record.id===pauseId && phase==='paused' ? record.value : undefined
  if (!report || !pauseId) return <p className="kag-hint" role="status">{warning ||
    (phase==='paused' ? '正在读取路线记录…' : '路线录制中，暂停后可查看。')}</p>
  const here=report.current.state
  const prev=baseline?.current.state
  const keys=[...new Set([...Object.keys(here),...Object.keys(prev ?? {})])].filter(key => !prev || here[key]!==prev[key]).sort()
  const sample=report.performance
  const choose=report.choiceId
  return <section aria-label="路线记录" className="kag-trace">
    <h3>路线记录</h3>
    <p>种子 {report.seed} · {report.inputs.length} 次输入 · {Math.ceil(report.bytes/1024)} / {Math.round(report.maxBytes/1024)} KiB</p>
    <p>最早检查点 {report.earliest ?? '无'}{report.dropped>0 && ' · 已淘汰 ' + report.dropped + ' 步'}</p>
    {report.barrier && <p className="studio-warning">回退边界 · {report.barrier}</p>}
    {(report.inputCut || report.dropped>0 || !!report.barrier || report.replayLimit) &&
      <p className="studio-warning">{report.replayLimit==='project-lua'?'工程包含未验证的 Lua 文件。':
        '路线不完整或有回退边界。'}仍可导出记录，无法自动回放。</p>}
    <div className="kag-trace-actions">
      <button type="button" disabled={pending || !choose} onClick={() => {
        if (!choose) return
        void debug.perform(()=>debug.send({command:'rewindChoice',pauseId,choiceId:choose}))
      }}>回到选择前</button>
      <button type="button" disabled={pending} onClick={()=>pin(baseline?undefined:report)}>{baseline?'取消对照':'固定为对照'}</button>
      <button type="button" disabled={pending} onClick={()=>void debug.saveTrace(pauseId)}>导出最小路线</button>
    </div>
    <details open={!!baseline}>
      <summary>{baseline?'状态差异':'变量与最后写入'} · {keys.length}</summary>
      <div className="kag-trace-rows">{keys.map(key=>{
        const link = report.writes[key] ?? baseline?.writes[key]
        return <button type="button" key={key} disabled={!link?.path || pending} title={link && at(link)}
          onClick={()=>link && void debug.navigate(link)}>
          <code>{key}</code><span>{prev && (prev[key] ?? '∅') + ' → '}{here[key] ?? '∅'}</span>
          {!!link && <small>{at(link)}</small>}
        </button>
      })}</div>
    </details>
    <details>
      <summary>执行记录 · {report.steps.length}</summary>
      <div className="kag-trace-rows">{[...report.steps].reverse().map(step=>
        <button type="button" key={step.id} disabled={!step.path || pending} onClick={()=>void debug.navigate(step)}>
          <code>#{step.id} [{step.command}]</code><small>{at(step)} · 栈深 {step.depth}</small>
        </button>)}</div>
    </details>
    <details>
      <summary>性能采样{sample ? ' · '+sample.samples+' 帧' : ' · 未启用'}</summary>
      {sample && <>
        <p>已完成帧的主线程平均耗时。绘制含提交等待，峰值单列。</p>
        <button type="button" onClick={()=>compare(prior ? undefined : sample)}>{prior?'取消性能对照':'保留本次采样'}</button>
        <table><tbody>{(Object.keys(metrics) as Metric[]).map(key=><tr key={key}>
          <th>{metrics[key]}</th><td>{prior && <del>{measure(key,prior[key])}</del>} {measure(key,sample[key])}</td>
        </tr>)}</tbody></table>
      </>}
    </details>
  </section>
}
