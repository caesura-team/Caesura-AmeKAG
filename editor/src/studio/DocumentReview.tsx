import { useState } from 'react'
import { documentStem, isKagFile, kagExtension } from '../lib/kagFiles'
import type { StudioDocument, StudioDraft } from './bridge'
import { displaySource } from './sourceText'

interface Props {
  disk: StudioDocument
  local: string
  draft?: StudioDraft
  unreadable?: boolean
  disabled: boolean
  onRead: () => void
  onChoose: (keepLocal: boolean) => void
  onCopy?: (path: string, text: string) => Promise<void>
}

export function DocumentReview({ disk, local, draft, unreadable, disabled, onRead, onChoose, onCopy }: Props) {
  const [collapsed, setCollapsed] = useState(false)
  const [copying, setCopying] = useState(false)
  const [saved, setSaved] = useState('')
  const title = unreadable ? '未能读取最新磁盘内容。请先另存本地稿，或修复文件后重试读取。'
    : draft ? '找到未保存的草稿。' : '磁盘版本已经更新，请选择要继续编辑的内容。'
  if (collapsed) return <div className="studio-message studio-warning">
    <span>已保留两个版本，解决冲突后可继续编辑。</span>
    <button type="button" onClick={() => setCollapsed(false)}>继续比较</button>
  </div>
  return <section aria-label="文稿版本比较" className="studio-review studio-warning">
    <p>{title}</p>
    {draft && draft.baseRevision !== disk.revision && <p>草稿创建后，磁盘版本发生了变化。请比较两版再决定。</p>}
    <div className="studio-versions">
      {!unreadable && <section><h3>磁盘内容</h3><pre>{displaySource(disk.text)}</pre></section>}
      <section><h3>{draft ? '我的草稿' : '我的内容'}</h3><pre>{displaySource(local)}</pre></section>
    </div>
    <div className="studio-review-actions">
      {!unreadable && <>
        <button type="button" disabled={disabled} onClick={() => onChoose(true)}>{draft ? '恢复草稿' : '保留我的内容'}</button>
        <button type="button" disabled={disabled} onClick={() => onChoose(false)}>{draft ? '丢弃草稿' : '载入磁盘版本'}</button>
      </>}
      {onCopy && <button type="button" disabled={disabled} onClick={() => setCopying(true)}>另存副本</button>}
      {!unreadable && <>
        <button type="button" disabled={disabled} onClick={onRead}>重读磁盘</button>
        <button type="button" disabled={disabled} onClick={() => setCollapsed(true)}>取消比较</button>
      </>}
    </div>
    {saved && <div className="studio-review-saved" role="status">副本已保存到 {saved}。原文件未改动。</div>}
    {copying && onCopy && <SaveCopy original={disk.path} disabled={disabled}
      close={() => setCopying(false)} save={async path => {
        await onCopy(path, local)
        setSaved(path)
        setCopying(false)
      }} />}
  </section>
}

function SaveCopy({ original, disabled, save, close }: {
  original: string
  disabled: boolean
  save: (name: string) => Promise<void>
  close: () => void
}) {
  const folder = original.slice(0, original.lastIndexOf('/') + 1)
  const suffix = isKagFile(original) ? kagExtension : original.slice(original.lastIndexOf('.'))
  const [name, setName] = useState(original.slice(folder.length, original.lastIndexOf('.')) + '_副本')
  const [error, setError] = useState('')
  const stem = documentStem(name)
  const path = folder + stem + suffix
  async function submit() {
    if (disabled) return
    if (!stem || stem.startsWith('.') || /[\\/:?*"<>|\u0000-\u001f]/.test(stem)) {
      setError('请输入文件名，副本将保存在原文件所在目录。')
      return
    }
    try { await save(path) }
    catch (reason) { setError((reason as Error).message) }
  }
  return <div className="studio-dialog-backdrop">
    <form role="dialog" aria-modal="true" aria-label="另存副本" className="studio-dialog debug-point-form"
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing && !disabled) close()
      }}
      onSubmit={event => { event.preventDefault(); void submit() }}>
      <h2>另存副本</h2>
      <p>将我的内容保存为同目录下的新文件。两个原版本都会保留。</p>
      <label>副本文件名<input autoFocus required maxLength={180} disabled={disabled} value={name}
        onChange={event => { setName(event.target.value); setError('') }} /></label>
      <code>{path}</code>
      {error && <div role="alert" className="studio-error">{error}</div>}
      <div className="studio-dialog-actions">
        <button type="button" disabled={disabled} onClick={close}>取消</button>
        <button type="submit" className="studio-primary" disabled={disabled || !name.trim()}>保存副本</button>
      </div>
    </form>
  </div>
}
