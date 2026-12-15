import { useState } from 'react'
import type { Edge, IndexView } from '../../../professional/semantic-index.mjs'
import { connect, createScene, disconnect, revise, type Connection, type Plan, type Scene } from './author'

export type Draft = {mode:'create'} | {mode:'connect'; to?:Scene} |
  {mode:'revise'; edge:Edge; to?:Scene} | {mode:'disconnect'; edge:Edge}

interface Props {
  from:Scene
  draft:Draft
  view:IndexView
  allowGroup:boolean
  cancel:() => void
  preview:(plan:Plan) => Promise<void>
}

const headers = {create:'新建场景',connect:'添加连接',revise:'修改连接',disconnect:'断开连接'}

export function Composer({from,draft,view,allowGroup,cancel,preview}:Props) {
  const edge = 'edge' in draft ? draft.edge : undefined
  const resolved = edge && view.resolve(from.path,edge)
  const to = 'to' in draft && draft.to
  const [path,setPath] = useState(to ? to.path : resolved?.file ?? from.path)
  const [target,setTarget] = useState(to ? to.label : resolved?.name ? '*' + resolved.name : null)
  const menu = view.files.get(from.path)?.data.edges.some(e => e.from === from.label && e.kind === 'choice')
  const [kind,setKind] = useState<Connection['kind']>(menu ? 'choice' : 'jump')
  const [name,setName] = useState('')
  const [dialogue,setDialogue] = useState('')
  const [caption,setCaption] = useState(edge?.caption?.expected ?? '')
  const [condition,setCondition] = useState(edge?.condition?.expected ?? '')
  const [attach,setAttach] = useState(false)
  const [filter,setFilter] = useState('')
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const labels = [...(view.files.get(path)?.labels.keys() ?? [])].map(id => '*' + id)
  const options = labels.filter(id => id.toLowerCase().includes(filter.trim().toLowerCase())).slice(0,100)
  if (target && !options.includes(target)) options.unshift(target)
  const choice = draft.mode === 'connect' ? kind === 'choice' : draft.mode === 'revise' && edge?.kind === 'choice'

  async function submit() {
    if (busy) return
    setError('')
    setBusy(true)
    try {
      const dest = {path,label:target}
      const plan = draft.mode === 'create' ? createScene(view,path,name,dialogue,attach ? from : undefined) :
        draft.mode === 'connect' ? connect(view,from,dest,{kind,caption,condition}) :
        draft.mode === 'revise' ? revise(view,from,draft.edge,dest,choice ? {caption,condition} : undefined) :
        disconnect(view,from,draft.edge)
      await preview(plan)
      cancel()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '无法生成修改。')
    } finally {
      setBusy(false)
    }
  }
  return <form className="scene-map-form" aria-label={headers[draft.mode]}
    onSubmit={e => { e.preventDefault(); void submit() }}
    onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); if (!busy) cancel() } }}>
    <strong>{headers[draft.mode]}</strong>
    {draft.mode === 'disconnect' ? <p>断开到 {draft.edge.target} 的连接。移除跳转后会保留结束指令，避免误入下一场景。</p> :
      <>
        {draft.mode === 'connect' && <label>连接类型
          <select value={kind} onChange={e => setKind(e.target.value as Connection['kind'])}>
            <option value="jump">跳转</option><option value="call">调用并返回</option><option value="choice">分支选项</option>
          </select>
        </label>}
        <label>{draft.mode === 'create' ? '所在章节' : '目标章节'}
          <select value={path} onChange={e => { setPath(e.target.value); setFilter(''); setTarget(null) }}>
            {[...view.files.keys()].filter(file => allowGroup || draft.mode !== 'create' || file === from.path)
              .map(file => <option key={file} value={file}>{file}</option>)}
          </select>
        </label>
        {draft.mode === 'create' ? <>
          <label>场景标识<input autoFocus required maxLength={129} placeholder="harbour" value={name}
            onChange={e => setName(e.target.value)} /></label>
          <label>首句对白（可选）<textarea rows={2} value={dialogue} onChange={e => setDialogue(e.target.value)} /></label>
          <label className="scene-map-attach"><input type="checkbox" checked={attach}
            onChange={e => setAttach(e.target.checked)} />从当前场景跳转至此</label>
        </> : <>
          {labels.length > 100 && <label>筛选目标<input value={filter} onChange={e => setFilter(e.target.value)} /></label>}
          <label>目标场景<select value={target ?? ''} onChange={e => setTarget(e.target.value || null)}>
            <option value="">章节入口</option>
            {options.map(id => <option key={id} value={id}>{id}</option>)}
          </select></label>
          {choice && <>
            <label>选项文字<input required value={caption} onChange={e => setCaption(e.target.value)} /></label>
            <label>显示条件（可选）<input value={condition} placeholder="f.points >= 2"
              onChange={e => setCondition(e.target.value)} /></label>
          </>}
        </>}
      </>}
    {error && <p role="alert" className="studio-error">{error}</p>}
    <div className="studio-dialog-actions">
      <button type="button" disabled={busy} onClick={cancel}>取消</button>
      <button type="submit" disabled={busy} className="studio-primary">
        {busy ? '正在核对…' : allowGroup ? '预览修改' : '应用到文稿'}
      </button>
    </div>
  </form>
}
