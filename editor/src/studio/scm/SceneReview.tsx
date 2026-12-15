import {useEffect,useState} from 'react'
import {request,type StudioBridge,type StudioWorkspace} from '../bridge'
import {displaySource} from '../sourceText'
import {compareScenes,scenes,type Part,type SceneChange} from './scenes'
import type {Inspection} from './types'

type Snapshot = Extract<Inspection,{kind:'scenes'}>
interface Props {
  snapshot:Snapshot
  project:StudioWorkspace
  query:NonNullable<StudioBridge['languageQuery']>
  close:() => void
  navigate?:(line:number)=>void
}

const labels = {added:'新增',removed:'删除',modified:'修改',moved:'移动',conflict:'双方修改'}
function Version({title,part}:{title:string;part?:Part}) {
  return <section>
    <h3>{title}{part && <small>第 {part.line} 行</small>}</h3>
    {part ? <pre>{part.text}</pre> : <p>没有此场景</p>}
  </section>
}

export function SceneReview({project,snapshot,query,close,navigate}:Props) {
  const [rows,setRows]=useState<SceneChange[]>()
  const [notice,setNotice]=useState('')
  const [selected,choose]=useState(0)
  const [count,setCount]=useState(100)
  const {path,staged,conflict}=snapshot
  useEffect(() => {
    let closed=false
    async function parse(text:string) {
      if (closed || !text) return new Map<string,Part>()
      if (!project.documents.includes(path)) throw new Error('文件已删除，改为显示整个文件。')
      const reply=await request(() => query(project.sessionId,{method:'semantics',path,text}))
      if (!reply.ok) throw new Error(reply.error.message)
      if (reply.value.method !== 'semantics') throw new Error('当前版本无法按场景比较。')
      return scenes(text,reply.value.data)
    }
    async function load() {
      try {
        // The language worker supersedes earlier requests for the same
        // chapter. Query each version serially so a side cannot cancel it.
        const before=await parse(snapshot.before),after=await parse(snapshot.after)
        const ours=conflict ? await parse(snapshot.ours ?? '') : undefined
        const theirs=conflict ? await parse(snapshot.theirs ?? '') : undefined
        if (!closed) setRows(compareScenes(before,after,ours,theirs))
      } catch (failure) {
        if (closed) return
        setNotice(failure instanceof Error ? failure.message : '无法区分场景，显示整个文件。')
        const full=(text?:string) => text ? {line:1,text:displaySource(text)} : undefined
        setRows([{name:'整个剧本',state:conflict?'conflict':'modified',before:full(snapshot.before),
          after:full(snapshot.after),ours:full(snapshot.ours),theirs:full(snapshot.theirs)}])
      }
    }
    void load()
    return () => {closed=true}
  },[project,snapshot,query,conflict,path])
  const row=rows?.[selected]
  return <div className="studio-dialog-backdrop">
    <section className="studio-dialog scm-inspection" role="dialog" aria-modal="true" aria-label="场景差异"
      onKeyDown={e => { if (e.key==='Escape') close() }}>
      <header><h2>场景差异</h2><span>{path}</span><button type="button" autoFocus onClick={close}>返回</button></header>
      {conflict && <p className="studio-warning">未解决的合并冲突 · {conflict}。此处只显示各版本，解决后请刷新。</p>}
      {notice && <p className="studio-warning">{notice}</p>}
      {!rows ? <p role="status">正在核对场景位置…</p> :
        !row ? <p>规范化显示文本相同，请在原始差异中核对换行与文件属性。</p> :
        <div className="scm-scenes">
          <nav aria-label="变更场景">
            {rows.slice(0,count).map((item,i) => <button type="button" key={item.name}
              aria-pressed={i===selected} onClick={() => choose(i)}>{item.name || '章节入口'} · {labels[item.state]}</button>)}
            {rows.length>count && <button type="button" onClick={() => setCount(n=>n+100)}>更多场景</button>}
          </nav>
          <div className="scm-versions">
            {conflict && <>
              <Version title="本地版本" part={row.ours} />
              <Version title="合入版本" part={row.theirs} />
            </>}
            <Version title={conflict ? '共同基线' : staged ? '最近提交' : '暂存区'} part={row.before} />
            <Version title={staged?'暂存区':'已保存的工作区'} part={row.after} />
          </div>
        </div>}
      {row?.after && navigate && <div className="studio-dialog-actions">
        <button type="button" onClick={() => navigate(row.after!.line)}>在剧本中定位</button>
      </div>}
    </section>
  </div>
}
