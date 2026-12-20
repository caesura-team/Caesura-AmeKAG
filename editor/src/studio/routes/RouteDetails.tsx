import { useMemo, useState } from 'react'
import type { RouteLocation, RouteReport, RouteResult } from './types'

const status = {ending:'结局',failure:'失败',loop:'循环',barrier:'副作用屏障',unknown:'未确定',budget:'达到上限',joined:'已探索'}
const reason:Record<string,string> = {
  end:'到达剧情终点',assert:'断言没有通过',runtime:'运行时未能继续',destination:'找不到唯一的跳转目标',
  repeated:'同一段剧情重复进入相同状态',condition:'条件包含未知变量或无法安全计算的表达式',variable:'变量作用域无法确认',
  dynamic:'动态参数无法安全求值',lua:'到达工程脚本或宏，已在执行前停止',external:'需要访问外部服务或输入',
  media:'等待未模拟的音视频状态',storage:'涉及存档读写，本次未访问存档',choice:'可选路线与记录不一致',
  unsupported:'无法确认此指令的影响',source:'无法确认源码与运行指令对应关系',input:'无法确认选项输入',
  syntax:'剧本解析失败',empty:'空白剧本',depth:'达到选择深度上限',tokens:'达到单路线指令上限',
  frames:'达到等待帧数上限',memory:'状态或源码超过内存上限',time:'探索时间已用完',report:'报告已达容量上限',
  states:'达到分支状态上限','already-explored':'相同的选项状态已探索，可查看其他出口',
}
const explain = (code:string)=>Object.hasOwn(reason,code) ? reason[code] : '请核对运行环境和剧本。'
const basename = (path:string)=>path.split('/').at(-1)
const display = (at?:RouteLocation)=>at ? (at.label ?? basename(at.path)) : '起点'
const modes = ['实际经过','边','未经过'] as const

export function Overview({report}:{report:RouteReport}) {
  const endings=useMemo(()=>new Set(report.results.filter(row=>row.status==='ending')
    .map(row=>JSON.stringify([row.where?.path,row.where?.token]))).size,[report])
  return <div className="routes-overview" aria-label="探索统计">
    <strong data-state={report.status}>{report.status==='complete'?'本轮已遍历':'部分完成'}</strong>
    <span><b>{endings}</b> 个结局</span>
    <span><b>{report.nodes.length}</b> 条已到达指令</span>
    <span><b>{report.edges.length}</b> 条边</span>
    <span><b>{report.unvisitedCount}</b> 条未经过</span>
    <span>{report.runs} 次运行 · {report.elapsedMs} ms</span>
    {!!report.omitted && <span className="routes-warning">另有 {report.omitted} 个状态待探索{report.limit?' · '+explain(report.limit):''}</span>}
  </div>
}

type DetailProps={
  report:RouteReport
  row:RouteResult
  disabled:boolean
  navigate:(item:RouteLocation)=>void
  replay:()=>void
  checked?:'verified'|'diverged'
}
function Steps({report,row,navigate,disabled}:DetailProps) {
  const [tab,select]=useState<typeof modes[number]>('实际经过')
  const [page,turn]=useState(0)
  const rows=useMemo(()=>{
    if (tab==='未经过') return report.unvisited.map(item=>({item,tip:''}))
    if (tab==='边') return report.edges.map(edge=>{
      const start=report.nodes[edge.from-1]
      return {item:report.nodes[edge.to-1],tip:basename(start.path)+' 第 '+start.line+' 行'+
        (edge.choice?' · 选项 '+edge.choice:'')+' → '}
    })
    return row.steps.map((id,i)=>({item:report.nodes[id-1],tip:String(i+1).padStart(3,'0')}))
  },[tab,row,report])
  const size=48
  return <section className="routes-steps">
    <nav aria-label="路线明细">
      {modes.map(mode=><button type="button" key={mode} aria-pressed={tab===mode} onClick={()=>{select(mode);turn(0)}}>{mode}</button>)}
    </nav>
    {tab==='边' && <p>本轮所有路线中，实际相邻的指令和选择。点击定位到终点。</p>}
    {tab==='未经过' && <>
      {!!report.unparsed.length && <p className="routes-warning">未统计 {report.unparsed.length} 章。{report.unparsed.slice(0,6)
        .map(item=>item.path+'（'+explain(item.reason)+'）').join('、')}</p>}
      <p>本轮未经过的指令不一定不可达。{report.unvisitedCount>rows.length && '此处仅展示前 '+rows.length+' 条。'}</p>
    </>}
    {rows.length===0 && <p>当前没有记录。</p>}
    {rows.slice(page*size,(page+1)*size).map(({item,tip},i)=><button type="button" key={i}
      aria-label={'定位 '+item.path+' 第 '+item.line+' 行 '+item.cmd} disabled={disabled}
      className="routes-line" title={item.path} onClick={()=>navigate(item)}>
      {tip && <code>{tip}</code>}
      <span>{basename(item.path)} · 第 {item.line} 行</span>
      {item.presentation && <em>{item.cmd==='unlock'||item.cmd==='ending' ? '仅记录位置，未写入解锁' : '未核对音画'}</em>}
      <code>[{item.cmd}]</code>
    </button>)}
    {rows.length>size && <div className="routes-pages">
      <button type="button" disabled={page===0} onClick={()=>turn(page-1)}>上一页</button>
      {page+1} / {Math.ceil(rows.length/size)}
      <button type="button" disabled={(page+1)*size>=rows.length} onClick={()=>turn(page+1)}>下一页</button>
    </div>}
  </section>
}

function Detail(props:DetailProps) {
  const {row,report,checked,navigate,disabled,replay}=props
  const at=row.where
  return <section className="routes-detail" aria-label="选中路线">
    <div className="routes-title">
      <h3>{display(at)}</h3>
      {at && <button type="button" onClick={()=>navigate(at)} disabled={disabled}>定位停点</button>}
      {row.status!=='budget' && row.status!=='joined' && <button type="button" disabled={disabled}
        onClick={replay}>回放这条路线</button>}
    </div>
    <p data-route={row.status}>{explain(row.reason)}{at && ' · '+at.path+' 第 '+at.line+' 行'}</p>
    {checked && <p role="status" data-state={checked}>{checked==='verified'
      ? '回放一致，经过的指令、选择和最终状态与记录相符。' : '回放与原记录不一致，请重新探索。'}</p>}
    {row.choices.length!==0 && <ol className="routes-decisions">
      {row.choices.map((item,i)=><li key={i}>
        <span>选 {item.pick} / {item.visible}</span>
        <b>{item.text || '未命名选项'}</b>
        <code>{item.target || '继续'}</code>
      </li>)}
    </ol>}
    <details className="routes-receipt">
      <summary>种子 {report.seed} · {row.steps.length} 条指令 · 状态 {row.state}</summary>
      <p>随机状态 {row.random} · 路线摘要 {row.proof}</p>
      <p>剧本版本 {report.snapshot}</p>
      <p>本轮限制为每条路线 {report.limits.maxTokens} 条指令、{report.limits.maxDepth} 次选择，全程 {report.limits.maxStates} 个状态和 {report.limits.timeMs/1000} 秒。</p>
      {!!report.ignoredLua && <p>已排除 {report.ignoredLua} 份工程 Lua 文件。</p>}
    </details>
    <Steps {...props}/>
  </section>
}

type OutputProps=Omit<DetailProps,'row'|'checked'|'replay'> & {
  replay:(i:number)=>void
  checks:Record<number,'verified'|'diverged'>
}
export function RouteOutput({report,disabled,navigate,replay,checks}:OutputProps) {
  const [focus,choose]=useState((report.firstFailure ?? 1)-1)
  const row=report.results[focus]
  return <>
    <Overview report={report}/>
    <div className="routes-split">
      <nav className="routes-list" aria-label="探索到的路线">
        {report.results.map((route,i)=><button type="button" key={i} aria-pressed={i===focus}
          data-route={route.status} onClick={()=>choose(i)}>
          <b><span>{status[route.status]}</span> {display(route.where)}</b>
          <small>{route.decisions.length?'选择 '+route.decisions.join(' › '):'直接经过'} · {route.steps.length} 步</small>
          {checks[i] && <small data-state={checks[i]}>{checks[i]==='verified'?'已核对':'回放差异'}</small>}
          {report.firstFailure===i+1 && <small className="routes-warning">最短失败路线</small>}
        </button>)}
      </nav>
      {row ? <Detail key={focus} report={report} row={row} navigate={navigate} disabled={disabled}
        checked={checks[focus]} replay={()=>replay(focus)}/>
        : <p>{explain(report.limit ?? 'time')} 暂无已完成路线。</p>}
    </div>
  </>
}
