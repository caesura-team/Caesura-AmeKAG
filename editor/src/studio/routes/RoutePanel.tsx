import { useCallback, useEffect, useRef, useState } from 'react'
import { request, type StudioBridge, type StudioWorkspace } from '../bridge'
import { displaySource } from '../sourceText'
import type { RouteInput, RouteLocation, RouteReport } from './types'
import { RouteOutput } from './RouteDetails'
import { summarizeVisits, type RouteVisits } from './visits'
import './routes.css'

interface Props {
  project:StudioWorkspace
  saved:boolean
  bridge:StudioBridge
  onNavigate:(path:string,source:string,offset:number)=>void
  onClose:()=>void
  onMeasured?:(visits:RouteVisits|undefined)=>void
}

const defaults={seed:42,maxTokens:2000,maxStates:500,maxDepth:32,seconds:300}
const fields=[
  ['maxStates','最多状态',1,500],['maxTokens','每条路线指令数',1,2000],
  ['maxDepth','选择深度',0,64],['seconds','时间上限（秒）',1,300],
] as const
const within=(n:number,min:number,max:number)=>Number.isInteger(n)&&n>=min&&n<=max
type Running='explore'|'replay'|'cancel'
type Checks=Record<number,'verified'|'diverged'>

export function RoutePanel({bridge,project,saved,onClose,onNavigate,onMeasured}:Props) {
  const session=project.sessionId
  const [values,set]=useState(defaults)
  const [editing,toggle]=useState(false)
  const [view,show]=useState<{report:RouteReport;key:number}>()
  const [checks,verify]=useState<Checks>({})
  const [running,update]=useState<Running>()
  const [error,notify]=useState('')
  const pending=useRef(false)
  const generation=useRef(0)
  const usable=saved && !!bridge.exploreRoutes && !!bridge.cancelRoutes
  const valid=within(values.seed,1,2147483646) && fields.every(([key,,min,max])=>within(values[key],min,max))
  const blocked=!usable || !!running
  const retire=useCallback(()=>{
    generation.current++
    if (!pending.current) return
    pending.current=false
    return request(()=>bridge.cancelRoutes!(session))
  },[bridge,session])
  useEffect(()=>()=>{void retire()},[retire])
  useEffect(()=>{
    if (!saved) {
      void retire()
      update(undefined)
      show(undefined)
      verify({})
    }
  },[saved,retire])
  function close() { void retire();onClose() }
  async function cancel() {
    const draining=retire()
    const id=generation.current
    update('cancel')
    const response=await draining
    if (id!==generation.current) return
    if (response && !response.ok) notify(response.error.message)
    update(undefined)
  }
  async function issue(input:RouteInput,index?:number) {
    if (blocked || pending.current) return
    const id=++generation.current
    pending.current=true
    update(input.mode)
    notify('')
    if (input.mode==='explore') {
      onMeasured?.(undefined)
      show(undefined)
      verify({})
      toggle(false)
    }
    const result=await request(()=>bridge.exploreRoutes!(session,input))
    if (id!==generation.current) return
    pending.current=false
    update(undefined)
    if (!result.ok) {
      if (result.error.code==='STALE_ROUTE_SOURCE') { verify({});onMeasured?.(undefined) }
      notify(result.error.message)
      return
    }
    if (index===undefined) {
      show({report:result.value,key:id})
      onMeasured?.(summarizeVisits(project,result.value))
    }
    else verify(old=>({...old,[index]:result.value.status==='verified'?'verified':'diverged'}))
  }
  function explore() {
    if (!valid) return
    const {seconds,...options}=values
    void issue({mode:'explore',...options,timeMs:seconds*1000})
  }
  function replay(index:number) {
    if (!view) return
    const {report}=view
    const {proof,decisions}=report.results[index]
    void issue({mode:'replay',seed:report.seed,...report.limits,proof,decisions,snapshot:report.snapshot},index)
  }
  async function navigate(item:RouteLocation) {
    if (blocked || !view) return
    const id=++generation.current
    const result=await request(()=>bridge.readDocument(session,item.path))
    if (id!==generation.current) return
    if (!result.ok) { notify(result.error.message);return }
    if (result.value.path!==item.path || result.value.revision!==view.report.revisions[item.path]) {
      verify({})
      onMeasured?.(undefined)
      notify('剧本已变化，请重新探索后定位。')
      return
    }
    onNavigate(item.path,displaySource(result.value.text),item.offset)
  }
  function numeric(key:keyof typeof values,label:string,min:number,max:number) {
    const n=values[key]
    return <label key={key}>{label}
      <input type="number" step={1} min={min} max={max} value={Number.isNaN(n)?'':n}
        disabled={!!running} aria-invalid={!within(n,min,max)}
        onChange={event=>set({...values,[key]:event.target.valueAsNumber})}/>
    </label>
  }
  return <div className="studio-dialog-backdrop">
    <section className="studio-dialog studio-routes" role="dialog" aria-modal="true" aria-label="路线探索"
      onKeyDown={event=>{if (event.key==='Escape' && !event.nativeEvent.isComposing) { event.stopPropagation();close() }}}>
      <header className="routes-heading">
        <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7">
          <circle cx="5" cy="18" r="2.5"/><circle cx="18" cy="5" r="2.5"/><circle cx="18" cy="18" r="2.5"/>
          <path d="M7.5 18h8M8 18c4 0 3-13 7.5-13"/>
        </svg>
        <h2>路线探索</h2>
        <code title={project.entry}>{project.entry}</code>
        <button type="button" onClick={close}>关闭</button>
      </header>
      <div className="routes-controls">
        {numeric('seed','随机种子',1,2147483646)}
        <button type="button" aria-expanded={editing} onClick={()=>toggle(!editing)}>探索预算</button>
        {!editing && <span>{values.maxStates || 0} 个状态 · {values.seconds || 0} 秒</span>}
        {running ? <button type="button" className="routes-start" onClick={()=>void cancel()} disabled={running==='cancel'}>
          {running==='cancel'?'正在停止…':'停止探索'}</button> :
          <button type="button" className="studio-primary routes-start" onClick={explore} disabled={blocked || !valid} autoFocus>
            {view?'重新探索':'开始探索'}
          </button>}
      </div>
      {editing && <div className="routes-limits">
        {fields.map(([key,label,min,max])=>numeric(key,label,min,max))}
        <button type="button" disabled={!!running} onClick={()=>set({...defaults,seed:values.seed})}>重置预算</button>
      </div>}
      {!valid && <p role="alert">请使用整数。种子范围为 1 至 2147483646，最多 500 个状态、每条路线 2000 条指令、64 次选择、300 秒。</p>}
      {!saved && <p role="status">请先保存所有剧本并解决冲突，再从工程入口探索。</p>}
      {error && <p role="alert">{error}</p>}
      {running && <p role="status">{running==='cancel'?'正在结束探索进程…':running==='replay'?'从原始种子重新运行…':'正在读取已保存的剧本并逐条尝试选项…'}</p>}
      {view ? <RouteOutput key={view.key} report={view.report} checks={checks} disabled={blocked}
        replay={replay} navigate={item=>void navigate(item)}/> : <div className="routes-intro">
          <h3>从入口走过每个可见选项</h3>
          <p>固定随机种子，按选择次数从少到多尝试。遇到断言失败或无出口循环，可查看最短失败路线，并从原始种子回放。</p>
          <p>未知条件、工程 Lua、存档读写和外部服务会停止当前路线。其他分支照常探索。</p>
        </div>}
      <footer>仅核对已保存剧本的控制流。标记为未核对音画的指令还需在玩家中验证。</footer>
    </section>
  </div>
}
