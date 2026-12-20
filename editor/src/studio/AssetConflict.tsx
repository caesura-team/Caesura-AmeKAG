import { useEffect, useRef, useState } from 'react'
import type { ImportResolution, StudioImportConflict } from './bridge'
import { Glyph } from './launcher/Symbol'
import './asset-conflict.css'

export function AssetConflict({ item, saved, busy, decide }: {
  item: StudioImportConflict; saved: boolean; busy: boolean
  decide: (action: ImportResolution, leaf?: string) => void
}) {
  const [name, setName] = useState(item.suggestion)
  const [confirm, setConfirm] = useState(false)
  const ref = useRef<HTMLDialogElement>(null)
  const initial = useRef<HTMLButtonElement>(null)
  const reason = item.blocked || (!saved ? '请先保存剧本并处理草稿，再替换原素材。' : '')
  const ext = item.asset.name.slice(item.asset.name.lastIndexOf('.')).toLowerCase()
  const invalid = !name.trim() || name !== name.trim() || /[\\/:*?"<>|\u0000-\u001f]/u.test(name) ||
    !name.toLowerCase().endsWith(ext) || name.length <= ext.length ||
    name.toLowerCase() === item.asset.name.toLowerCase()
  useEffect(() => {
    const dialog = ref.current!
    const prior = document.activeElement
    if (dialog.showModal) dialog.showModal()
    else dialog.setAttribute('open', '')
    initial.current?.focus()
    return () => {
      dialog.close?.()
      if (prior instanceof HTMLElement && prior.isConnected) prior.focus()
    }
  }, [])
  function back() {
    if (busy) return
    if (confirm) setConfirm(false)
    else decide('cancel')
  }
  return <dialog role="dialog" aria-modal="true" aria-labelledby="asset-conflict-title" className="asset-conflict" ref={ref}
    onCancel={event => { event.preventDefault(); back() }}
    onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); back() } }}>
    <header><Glyph name="copy" size={26} /><h2 id="asset-conflict-title">素材同名</h2>
      <button type="button" aria-label="取消导入" disabled={busy} onClick={() => decide('cancel')}><Glyph name="close" /></button></header>
    <code>{item.asset.path}</code>
    {!item.protectedName && <p>已有 {item.references.length} 处静态引用。{item.identical ? '' : '两个文件内容不同。'}</p>}
    {(item.references.length > 0 || item.unproven.length > 0) && <ul aria-label="素材引用位置">
      {item.references.map((row, i) => <li key={i}>{row.path} · 第 {row.line} 行　[{row.command}]</li>)}
      {item.unproven.map((row, i) => <li key={'unknown-' + i}>{row.path}{row.line && ' · 第 ' + row.line + ' 行'}　待核实</li>)}
    </ul>}
    {reason && <p className="asset-warning" role="status">{reason}</p>}
    {confirm ? <p>原件将备份到本机 Studio 用户目录。替换后，所有使用这一文件的场景都会显示或播放新内容。</p>
      : <form onSubmit={e => { e.preventDefault(); if (!invalid && !busy) decide('rename', name) }}>
        <label>新文件名<input value={name} disabled={busy} onChange={e => setName(e.target.value)} /></label>
        <button type="submit" disabled={invalid || busy}>改名导入</button>
        {invalid && <span>请填写不同的文件名，并保留 {ext} 扩展名。</span>}
      </form>}
    <footer>
      <button type="button" disabled={busy} onClick={back}>{confirm ? '返回' : '取消'}</button>
      {!confirm && <button type="button" disabled={busy || !!reason} onClick={() => setConfirm(true)}>替换原素材</button>}
      {!confirm ? <button ref={initial} className="studio-primary" type="button" disabled={busy} onClick={() => decide('keep')}>保留原素材</button>
        : <button type="button" className="asset-confirm" disabled={busy || !!reason} onClick={() => decide('replace')}>
          {busy ? '正在备份和替换…' : '确认替换'}</button>}
    </footer>
  </dialog>
}
