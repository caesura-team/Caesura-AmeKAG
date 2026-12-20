import { useEffect, useRef, useState, type ReactNode } from 'react'
import { request, type GameIdentity, type IdentityPlan, type StudioBridge, type StudioCheckReport,type StudioExportJob,
  type StudioCheckTarget, type StudioWorkspace } from './bridge'
import { type ToolState } from './launcher/ToolCheck'
import { Glyph } from './launcher/Symbol'
import { Installer } from './Installer'
import { PlayerUpdates } from './PlayerUpdates'
import './build-center.css'

interface Props {
  project:StudioWorkspace
  bridge:StudioBridge
  tools:ToolState
  dirty:number
  blocked?:string
  busy:boolean
  onClose:() => void
  onInspect:() => void
  onSave:() => void
  onRefresh:() => void
  onNavigate:(path:string,line:number,column:number) => void
  onBuild:(target:StudioCheckTarget) => void
  progress?:ReactNode
  job?:StudioExportJob
  deliveries?:ReactNode
}

export function BuildCenter({project,bridge,tools,dirty,blocked,busy,onClose,onInspect,onSave,onRefresh,
  onNavigate,onBuild,progress,deliveries,job}:Props) {
  const [target,select] = useState<StudioCheckTarget>('native')
  const [id,identify] = useState<GameIdentity|null>()
  const [name,setName] = useState(project.name)
  const [version,setVersion] = useState(project.compatibility?.version || '1.0')
  const [independent,split] = useState(false)
  const [proposal,review] = useState<IdentityPlan>()
  const [working,work] = useState<'reading'|'planning'|'applying'|'checking'|undefined>('reading')
  const [error,fail] = useState('')
  const [note,inform] = useState('')
  const [diagnosis,report] = useState<StudioCheckReport>()
  const [reload,refresh] = useState(0)
  const [assembling,setAssembling] = useState(false)
  const session = project.sessionId
  const live = useRef(0)
  const last = useRef({project,dirty,blocked,busy,target})
  last.current = {project,dirty,blocked,busy,target}
  const platform = ({win32:'Windows',darwin:'macOS',linux:'Linux'} as Record<string,string>)[bridge.authorPlatform ?? '']
  const desktop = platform ?? '本机'
  const modified = id ? id.name !== name || id.version !== version || independent :
    name !== project.name || version !== (project.compatibility?.version || '1.0') || independent
  const editing = !!working || busy || assembling
  const toolIssue = tools.checking ? '正在核对本机工具…' : tools.failed ? '无法检查工具，请重试工具体检。'
    : target === 'native' && (!platform || tools.report?.platform === 'unsupported') ? '当前宿主不能生成原生游戏包。'
    : !tools.available(target) ? (target === 'web' ? '请检查 Node.js 和随包 Web 播放器。' : '请检查本机引擎、Lua 和 Python。') : ''
  const blocker = blocked || (project.recovery?.blocked && project.recovery.message) ||
    (!project.entry && '缺少入口剧本，请先新建或指定入口。') || ''
  const canStart = !editing && !dirty && !toolIssue && !blocker && !modified && !proposal && id !== undefined
  useEffect(() => {
    const generation = ++live.current
    work('reading')
    fail('')
    identify(undefined)
    void request(() => bridge.readIdentity!(session)).then(reply => {
      if (generation !== live.current) return
      work(undefined)
      if (!reply.ok) { fail(reply.error.message);return }
      identify(reply.value)
      setName(reply.value?.name ?? project.name)
      setVersion(reply.value?.version ?? (project.compatibility?.version || '1.0'))
      split(false)
      review(undefined)
    })
    return () => { ++live.current }
  },[bridge,session,reload])
  useEffect(() => { report(undefined) },[target,dirty,project])
  async function plan() {
    if (editing || !bridge.planIdentity) return
    const ticket = live.current
    work('planning')
    fail('');inform('')
    const reply = await request(() => bridge.planIdentity!(session,{name,version,independent}))
    if (ticket !== live.current) return
    work(undefined)
    if (reply.ok) review(reply.value)
    else fail(reply.error.message)
  }
  async function commit() {
    if (editing || !proposal || !bridge.applyIdentity) return
    work('applying')
    const ticket = live.current
    const reply = await request(() => bridge.applyIdentity!(session,proposal.token))
    if (ticket !== live.current) return
    work(undefined)
    review(undefined)
    if (!reply.ok) { fail(reply.error.message);return }
    const {identity,backup} = reply.value
    identify(identity);setName(identity.name);setVersion(identity.version);split(false)
    inform(backup ? '已备份原清单 · ' + backup : '作品身份已确认。')
    onRefresh()
  }
  async function check() {
    if (!canStart || !bridge.checkProject) return
    const ticket = live.current
    fail('');inform('');report(undefined)
    work('checking')
    const reply = await request(() => bridge.checkProject!(session,target))
    if (ticket !== live.current) return
    work(undefined)
    const now = last.current
    if (now.target !== target || now.busy || now.blocked || now.dirty || now.project !== project) {
      fail('检查期间工程状态已变化，请重新检查。')
      return
    }
    if (!reply.ok || reply.value.target !== target) {fail(reply.ok ? '检查目标已变化。' : reply.error.message);return}
    report(reply.value)
    if (reply.value.passed && !reply.value.diagnostics.some(d => d.severity === 'error')) onBuild(target)
  }
  const canEdit = !editing && !!bridge.planIdentity && !!bridge.applyIdentity && id !== undefined && !blocker && !dirty
  return <div className="studio-dialog-backdrop">
    <section className="studio-dialog studio-build-center" role="dialog" aria-modal="true" aria-label="构建中心"
      onKeyDown={event => {if (event.key === 'Escape' && !event.nativeEvent.isComposing && working !== 'applying' && !assembling) onClose()}}>
      <header><h2>构建中心</h2>
        <button type="button" autoFocus disabled={working === 'applying' || assembling} onClick={onClose}>关闭</button>
      </header>
      <div className="build-columns">
        <section>
          <h3>作品信息</h3>
          <div className="build-name">
            <span className="build-icon" title="默认播放器图标"><Glyph name="brand" size={30}/></span>
            <label>作品名称<input value={name} disabled={!canEdit || !!proposal} onChange={e => setName(e.target.value)}/></label>
            <label>版本<input value={version} disabled={!canEdit || !!proposal} onChange={e => setVersion(e.target.value)}/></label>
          </div>
          <p>入口 · {project.entry || '未指定'}</p>
          <p>游戏 ID</p>
          {id === undefined ? <p>{working ? '正在读取…' : '未能核实身份'}</p> :
            id ? <code>{id.gameId}</code> : <p>旧版工程仍使用原有存档位置。可先预览升级，无需修改剧情。</p>}
          {id && <label className="build-split"><input type="checkbox" checked={independent}
            disabled={!canEdit || !!proposal} onChange={e => split(e.target.checked)}/>将此工程设为独立作品</label>}
          <p>复制工程会保留游戏 ID。独立作品使用新 ID，原作品的存档保留在原处。</p>
          {proposal ? <div className="build-confirm">
            <strong>{proposal.action === 'update' ? '沿用原存档' : '使用新的存档目录'}</strong>
            <p>{proposal.after.name} · {proposal.after.version}</p><code>{proposal.after.gameId}</code>
            <div className="studio-dialog-actions">
              <button type="button" disabled={editing} onClick={() => review(undefined)}>取消变更</button>
              <button type="button" disabled={!canEdit} onClick={() => void commit()}>确认并备份清单</button>
            </div>
          </div> : <div className="studio-dialog-actions">
            <button type="button" disabled={editing} onClick={() => {inform('');refresh(n => n+1)}}>重新读取</button>
            <button type="button" disabled={!canEdit || (!!id && !modified)} onClick={() => void plan()}>预览身份变更</button>
          </div>}
          {note && <p role="status">{note}</p>}
        </section>
        <section>
          <h3>导出目标</h3>
          <div className="build-targets">{(['native','web'] as const).map(key =>
            <button type="button" key={key} aria-pressed={target === key} disabled={editing}
              onClick={() => {select(key); if (id !== undefined) fail('')}}>{key === 'native' ? desktop : 'Web'} ZIP</button>)}</div>
          <p>{target === 'web' ? '解压后发布到静态站点，保留子目录结构。首次在线加载完成后再测试离线重开。'
            : '解压完整文件夹后启动 CaesuraAmeKAG' + (platform === 'Windows' ? '.exe' : '') + '，请将游戏包与作者工具分开交付。'}</p>
          <dl>
            <dt>运行环境</dt><dd>{tools.report?.engineVersion ?? '本机引擎'} · {desktop}</dd>
            <dt>文稿</dt><dd>{dirty ? dirty + ' 份待保存' : '已保存'}</dd>
            <dt>依赖</dt><dd>{target === 'native' ? '引擎、Lua、Python' : 'Web 播放器、Lua、Python、Node'}</dd>
          </dl>
          {dirty > 0 && <button type="button" disabled={editing || !!project.recovery?.blocked} onClick={onSave}>保存全部文稿</button>}
          {blocker && <p className="studio-warning">{blocker}</p>}
          {toolIssue && <p className="studio-warning">{toolIssue} <button type="button" onClick={onInspect}>工具体检</button></p>}
          {(modified || proposal) && <p>请先确认身份变更，或重新读取原清单。</p>}
          <button type="button" className="studio-primary" onClick={() => void check()} disabled={!canStart || !bridge.checkProject}>
            {working === 'checking' ? '正在检查工程…' : '检查并导出 ZIP'}
          </button>
          {diagnosis && <section aria-label="目标诊断" className="build-issues">
            <p>{diagnosis.passed ? '检查通过' : '请先解决以下问题'}</p>
            {diagnosis.diagnostics.map((item,i) => item.path && project.documents.includes(item.path)
              ? <button type="button" key={i} onClick={() => onNavigate(item.path!,item.line ?? 1,item.column ?? 1)}>
                {item.path} · {item.line ?? 1} 行　{item.message}</button>
              : <p key={i}>{item.message}</p>)}
          </section>}
        </section>
      </div>
      {error && <p role="alert" className="studio-error">{error}</p>}
      {progress}
      {bridge.distributionOptions && target === 'native' && <Installer bridge={bridge} session={session} job={job}
        busy={editing || !!blocker || !!dirty || !!proposal || modified || !id} onBusy={setAssembling}/>}
      {target==='native' && id && bridge.chooseUpdateInput && bridge.runPlayerUpdate &&
        <PlayerUpdates key={session+id.gameId} session={session} gameId={id.gameId} bridge={bridge}
          busy={editing || !!blocker || !!dirty || !!proposal || modified} onBusy={setAssembling}/>}
      {deliveries}
    </section>
  </div>
}
