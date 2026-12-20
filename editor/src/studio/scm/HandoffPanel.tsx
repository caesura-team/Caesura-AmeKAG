import { useEffect, useRef, useState } from 'react'
import type { IndexView } from '../../../professional/semantic-index.mjs'
import { request, type StudioBridge, type StudioWorkspace } from '../bridge'
import { mediaProvider } from '../cast/media'
import type { StoryIndex } from '../navigation/useStoryIndex'
import type { Propose } from '../navigation/proposal'
import type { ScmStatus } from './types'
import { credits,creditsEdit,inventory,manifest,type Credit,type HandoffReport,type RecordCredit } from './handoff'

interface Props {
  project:StudioWorkspace
  bridge:Partial<StudioBridge>
  repo?:ScmStatus
  index:StoryIndex
  view:IndexView
  blocked:boolean
  close:() => void
  propose?:Propose
}

const explanation:Record<string,string> = {
  INCOMPLETE_INDEX:'剧本索引不完整',UNKNOWN_METADATA:'元数据无法读取',DYNAMIC_REFERENCE:'动态或未知引用',
  INVALID_REFERENCE:'无效素材路径',MISSING_ASSET:'未收录或无法读取素材',UNREVIEWED_CREDIT:'署名和授权待核对',
  ASSET_CHANGED:'内容变化，需重新确认授权',CHANGES:'存在未提交的修改',GIT_REVIEW:'Git 状态需复核',
  LUA_DEPENDENCIES:'Lua 依赖需人工核对',RECOVERY_PENDING:'素材恢复尚未完成',
}
const stale = () => new Error('工程或版本已变化，请关闭交接清单，刷新后重试。')

async function build({project,bridge,repo,index,view}:Props,signal:AbortSignal,progress:(text:string)=>void) {
  const file=view.files.get(project.entry)
  if (!file || !bridge.listAssets || !bridge.assetPreviewUrl) throw new Error('需要 KAG 入口和可读取的素材列表。')
  const record=credits(file)
  const documents:HandoffReport['documents']=[]
  const notes:HandoffReport['issues']=[]
  if (!repo?.head || repo.readOnly) notes.push({code:'GIT_REVIEW'})
  if (repo && (repo.staged.length || repo.working.length || repo.hiddenStaged || repo.hiddenWorking)) notes.push({code:'CHANGES'})
  for (const name of project.documents) {
    signal.throwIfAborted()
    if (view.files.has(name)) {
      const source=await index.check(view,name)
      if (source.dirty) throw stale()
      documents.push({path:name,sha256:source.revision})
    } else {
      if (!bridge.readDocument) throw stale()
      const reply=await request(() => bridge.readDocument!(project.sessionId,name))
      if (!reply.ok || reply.value.path!==name) throw stale()
      documents.push({path:name,sha256:reply.value.revision})
      if (/\.lua$/i.test(name) && !name.startsWith('assets/lang/')) notes.push({code:'LUA_DEPENDENCIES',path:name})
    }
    if (documents.length%8===0) progress('正在复核剧本 · '+documents.length+' / '+project.documents.length)
  }
  const listed=await request(() => bridge.listAssets!(project.sessionId))
  if (!listed.ok) throw new Error(listed.error.message)
  const assets=listed.value.assets
  const scan=inventory(view,assets.map(a=>a.path),record)
  const hashes=new Map<string,string>()
  const preview=mediaProvider(bridge as StudioBridge,project.sessionId)
  let count=0
  // Each revision-bound response is checked again by the main process
  // after the native save dialog. Keep at most one file buffer at a time.
  for (const asset of assets) {
    signal.throwIfAborted()
    progress('正在核对素材 · ' + (++count) + ' / ' + assets.length)
    if (asset.recoveryPending) notes.push({code:'RECOVERY_PENDING',path:asset.path})
    try {
      const url=await preview(asset)
      const reply=await fetch(url,{signal,redirect:'error'})
      const size=Number(reply.headers.get('Content-Length'))
      if (!reply.ok || !Number.isSafeInteger(size) || size<=0 || size>64*1024*1024) continue
      const bytes=await reply.arrayBuffer()
      if (bytes.byteLength!==size) continue
      const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))
      hashes.set(asset.path,Array.from(digest,byte=>byte.toString(16).padStart(2,'0')).join(''))
    } catch { signal.throwIfAborted() }
  }
  if (!index.current(view)) throw stale()
  return {report:manifest(project.entry,repo?.head??null,documents,scan,hashes,record,notes),record}
}

export function Handoff(props:Props) {
  const {bridge,project,index,view,repo,blocked,close,propose}=props
  const [data,setData]=useState<Awaited<ReturnType<typeof build>>>()
  const [notice,setNotice]=useState('正在核对剧本…')
  const [failure,setFailure]=useState('')
  const [busy,setBusy]=useState(false)
  const [selected,setSelected]=useState('')
  const [search,setSearch]=useState('')
  const [edits,setEdits]=useState(new Map<string,Credit>())
  const alive=useRef(true)
  useEffect(() => {
    alive.current=true
    const signal=new AbortController()
    setData(undefined)
    setEdits(new Map())
    setFailure('')
    void build(props,signal.signal,label => { if (!signal.signal.aborted) setNotice(label) }).then(value => {
      if (signal.signal.aborted) return
      setData(value)
      setNotice('')
    }).catch(error => {
      if (!signal.signal.aborted) { setFailure(error instanceof Error ? error.message : '清单生成失败。');setNotice('') }
    })
    return () => { signal.abort();alive.current=false }
  },[project,view,repo,bridge])
  const report=data?.report
  const matches=report?.assets.filter(row=>row.path.toLowerCase().includes(search.toLowerCase())) ?? []
  const item=matches.find(row=>row.path===selected) ?? matches[0]
  const current=item && (edits.get(item.path) ?? item)
  function edit(change:Partial<Credit>) {
    if (!current || !item) return
    const {credit,origin,license}=current
    setEdits(new Map(edits).set(item.path,{credit,origin,license,...change}))
  }
  async function confirm(action:'credits'|'save') {
    if (!data || !report || blocked || busy) return
    setBusy(true)
    setFailure('')
    setNotice('')
    try {
      if (repo && bridge.sourceControl) {
        const latest=await request(() => bridge.sourceControl!(project.sessionId,{action:'status'}))
        if (!latest.ok || latest.value.kind!=='status' || latest.value.revision!==repo.revision ||
            latest.value.readOnly!==repo.readOnly) throw stale()
      }
      const file=await index.check(view,project.entry)
      if (!alive.current || !index.current(view) || file.dirty) throw stale()
      if (action==='credits' && propose && !repo?.readOnly) {
        const updated=data.record.filter(row=>!edits.has(row.path))
        for (const [path,item] of edits) {
          if (item.origin==='unreviewed') continue
          const asset=report.assets.find(row=>row.path===path)
          if (!asset?.sha256) throw stale()
          const row:RecordCredit={...item,path,sha256:asset.sha256}
          updated.push(row)
        }
        const change=creditsEdit(file,updated)
        propose('保存素材署名与许可',[{path:file.file,source:file.source,edits:[change]}])
        close()
      } else if (action==='save' && !edits.size && bridge.saveHandoff) {
        const response=await request(() => bridge.saveHandoff!(project.sessionId,report))
        if (!response.ok) throw new Error(response.error.message)
        if (alive.current) setNotice(response.value ? '交接清单已保存。' : '已取消另存。')
      }
    } catch (error) {
      if (alive.current) setFailure(error instanceof Error ? error.message : '无法提交清单。')
    } finally { if (alive.current) setBusy(false) }
  }
  const locked=blocked || busy
  const readOnly=locked || !propose || !!repo?.readOnly
  return <div className="studio-dialog-backdrop">
    <section className="studio-dialog scm-handoff" role="dialog" aria-modal="true" aria-label="交接清单"
      onKeyDown={event => { if (event.key==='Escape' && !busy) close() }}>
      <header><h2>交接清单</h2><button type="button" autoFocus disabled={busy} onClick={close}>返回</button></header>
      <p>核对已保存的剧本、Studio 可见的素材和静态引用。需要另行确认动态资源、外部文件及实际使用许可。</p>
      {notice && <p role="status">{notice}</p>}
      {failure && <p className="studio-error" role="alert">{failure}</p>}
      {report && <>
        <p>{report.documents.length} 份文稿 · {report.assets.length} 份素材 · {report.issues.length} 项待核对</p>
        {report.issues.length>0 && <details>
          <summary>查看待核对项</summary>
          {report.issues.slice(0,100).map((issue,i) => <p key={i}>{explanation[issue.code]} {issue.path}</p>)}
          {report.issues.length>100 && <p>另有 {report.issues.length-100} 项，完整列表保存在 JSON 中。</p>}
        </details>}
        {report.assets.length>0 && <div className="scm-credits">
          <div>
            <input type="search" placeholder="搜索素材" aria-label="搜索素材" value={search}
              onChange={e => setSearch(e.target.value)} />
            <select aria-label="素材列表" size={10} value={item?.path ?? ''} onChange={e => setSelected(e.target.value)}>
              {matches.slice(0,300).map(asset => <option key={asset.path} value={asset.path}>
                {edits.has(asset.path)?'改 · ':asset.origin==='unreviewed'?'待核对 · ':''}{asset.path}
              </option>)}
            </select>
            {matches.length>300 && <p>共 {matches.length} 项，输入路径缩小范围。</p>}
          </div>
          {item && current && <div>
            <strong>{item.path}</strong><small>{item.references} 处引用 · {item.sha256?.slice(0,16) ?? '内容未核实'}</small>
            <label>素材来源<select disabled={readOnly || !item.sha256} value={current.origin}
              onChange={e => edit({origin:e.target.value as Credit['origin']})}>
              <option value="unreviewed">待核对</option><option value="original">自制</option><option value="external">外部提供</option>
            </select></label>
            <label>作者或提供方<input disabled={readOnly || current.origin==='unreviewed'} maxLength={1024}
              value={current.credit} onChange={e => edit({credit:e.target.value})} /></label>
            <label>许可或授权依据<input disabled={readOnly || current.origin==='unreviewed'} maxLength={1024}
              value={current.license} onChange={e => edit({license:e.target.value})} /></label>
            <p>署名与当前文件摘要关联。保存后会在入口末尾生成不执行的注释。请勿填写本机路径或私密信息。</p>
          </div>}
        </div>}
        <div className="studio-dialog-actions">
          <button type="button" disabled={readOnly || !edits.size} onClick={() => void confirm('credits')}>预览署名修改</button>
          <button type="button" className="studio-primary" disabled={locked || !!edits.size}
            onClick={() => void confirm('save')}>另存交接 JSON</button>
        </div>
      </>}
    </section>
  </div>
}
