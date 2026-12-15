import { useMemo, useState } from 'react'
import type { IndexView, Target } from '../../../professional/semantic-index.mjs'
import { rename, type Preview } from './proposal'
import { coordinates } from './catalog'
import './navigation.css'

export type EditRequest = {view:IndexView} & ({target:Target} | {preview:Preview})
type Props = {
  request:EditRequest
  current:boolean
  onApply:(preview:Preview) => Promise<void>
  onClose:() => void
}

export function EditReview({request,current,onApply,onClose}:Props) {
  const target = 'target' in request ? request.target : undefined
  const [name,setName] = useState(target?.name ?? '')
  const [checked,setChecked] = useState(false)
  const [error,setError] = useState<string>()
  const [busy,setBusy] = useState(false)
  const [limit,setLimit] = useState(100)
  const {preview,reason} = useMemo(() => {
    try {
      return {preview:'preview' in request ? request.preview : rename(request.view,request.target,name)}
    } catch (e) { return {reason:e instanceof Error ? e.message : '无法准备本次修改。'} }
  },[request,name])
  const allowed = current && !busy && preview && (!preview.review.length || checked)
  const count = preview?.changes.reduce((n,row) => n + row.edits.length,0) ?? 0
  async function apply() {
    if (!preview || !allowed) return
    setBusy(true)
    setError(undefined)
    try { await onApply(preview) }
    catch (e) { setError(e instanceof Error ? e.message : '修改未应用。请核对源文稿。') }
    finally { setBusy(false) }
  }
  return <div className="studio-dialog-backdrop">
    <section className="studio-dialog studio-edit-review" role="dialog" aria-modal="true" aria-label="预览修改"
      onKeyDown={event => { if (event.key === 'Escape' && !busy && !event.nativeEvent.isComposing) onClose() }}>
      <h2>{target ? '重命名 *' + target.name : preview?.title}</h2>
      {target && <label>新标签名
        <input type="text" maxLength={129} value={name} autoFocus onFocus={e => e.currentTarget.select()}
          disabled={busy} onChange={event => {setName(event.target.value);setChecked(false);setError(undefined)}} />
      </label>}
      {reason && <p>{reason}</p>}
      {preview && <>
        <p>{preview.changes.length} 份文稿 · {count} 处更改　应用后可整组撤销，保存时才会写入磁盘。</p>
        <div className="studio-edit-list">
          {preview.changes.map(change => {
            const file = request.view.files.get(change.path)
            return <details key={change.path} open={preview.changes.length <= 5}>
              <summary>{change.path}　{change.edits.length} 处{file?.dirty && ' · 已有未保存内容'}</summary>
              {change.edits.slice(0,limit).map((edit,i) => {
                let line:number|undefined
                try { line = file && coordinates(file).position(edit.start).line } catch { /* rejected on preflight */ }
                return <div className="studio-edit-line" key={i}>
                  <span>{line ? line + ' 行' : '位置待核对'}</span>
                  <del>{edit.expected || '（插入）'}</del>
                  <ins>{edit.text || '（删除）'}</ins>
                </div>
              })}
              {change.edits.length > limit && <button type="button" onClick={() => setLimit(v => v + 100)}>更多更改</button>}
            </details>
          })}
          {preview.review.length > 0 && <details open>
            <summary>需人工复核 · {preview.review.length} 处</summary>
            {preview.review.slice(0,limit).map((row,i) => <p key={i}>{row}</p>)}
            {preview.review.length > limit && <button type="button" onClick={() => setLimit(v => v + 100)}>更多位置</button>}
          </details>}
        </div>
        {preview.review.length > 0 && <label>
          <input type="checkbox" checked={checked} disabled={busy} onChange={event => setChecked(event.target.checked)}/>
          已核对跳过的位置，仅修改可确认的静态引用
        </label>}
      </>}
      {!busy && (!current || error) && <p role="alert" className="studio-error">{error ?? '文稿已更新，请重新生成预览。'}</p>}
      <footer className="studio-dialog-actions">
        <button type="button" autoFocus={!target} disabled={busy} onClick={onClose}>取消</button>
        <button type="button" className="studio-primary" disabled={!allowed} onClick={() => void apply()}>
          {busy ? '正在核对文稿…' : '应用到文稿'}
        </button>
      </footer>
    </section>
  </div>
}
