import { useState } from 'react'
import { documentStem, kagExtension } from '../lib/kagFiles'
import type { StudioWorkspace } from './bridge'

const templates = {
  chapter: { label: '剧情章节', ext: kagExtension, text: '*start\n[ch text="新的章节。"]\n[return]\n' },
  scene: { label: '空白剧本', ext: kagExtension, text: '*start\n' },
  lua: { label: 'Lua 模块', ext: '.lua', text: 'local M = {}\n\nreturn M\n' },
}
type Template = keyof typeof templates

export function NewDocument({ project, busy, create, close }: {
  project: StudioWorkspace; busy: boolean; create: (path: string, text: string) => Promise<void>; close: () => void
}) {
  const [name, setName] = useState('')
  const [kind, setKind] = useState<Template>('chapter')
  const [folder, setFolder] = useState('assets/script')
  const [error, setError] = useState('')
  const folders = new Set(['', 'assets/script'])
  for (const file of project.documents) {
    let slash = file.indexOf('/')
    while (slash > 0) {
      folders.add(file.slice(0, slash))
      slash = file.indexOf('/', slash + 1)
    }
  }
  const suffix = templates[kind].ext
  const leaf = documentStem(name) + suffix
  const relative = folder ? folder + '/' + leaf : leaf
  async function submit() {
    if (busy) return
    if (leaf === suffix || leaf.startsWith('.') || /[\\/:?*"<>|\u0000-\u001f]/.test(leaf)) {
      setError('请输入有效的文件名，目录请在上方选择。')
      return
    }
    setError('')
    try { await create(relative, templates[kind].text); close() }
    catch (e) { setError((e as Error).message) }
  }
  return <div className="studio-dialog-backdrop">
    <form role="dialog" aria-modal="true" aria-label="新建剧本" className="studio-dialog debug-point-form"
      onKeyDown={e => { if (e.key === 'Escape' && !busy) close() }} onSubmit={e => { e.preventDefault(); void submit() }}>
      <h2>新建剧本</h2>
      <label>类型<select disabled={busy} value={kind} onChange={e => {
        const type = e.target.value as Template
        setKind(type)
        setFolder(type === 'chapter' ? 'assets/script' : '')
      }}>
        {Object.entries(templates).map(([value, item]) => <option key={value} value={value}>{item.label} · {item.ext}</option>)}
      </select></label>
      <label>存放目录<select aria-label="存放目录" disabled={busy} value={folder} onChange={e => setFolder(e.target.value)}>
        {[...folders].map(item => <option key={item} value={item}>{item || '工程根目录'}</option>)}
      </select></label>
      <label>文件名<input aria-label="新剧本文件名" autoFocus required disabled={busy} value={name} placeholder={kind === 'lua' ? 'system' : 'chapter02'}
        maxLength={180} onChange={event => { setName(event.target.value); setError('') }} /></label>
      <code>{relative}</code>
      {kind === 'chapter' && folder === 'assets/script' && name.trim() && <p>在其他剧本中用 <code>[call target="{leaf}"]</code> 进入，执行 <code>[return]</code> 后返回。</p>}
      {error && <div className="studio-error" role="alert">{error}</div>}
      <div className="studio-dialog-actions">
        <button type="button" disabled={busy} onClick={close}>取消</button>
        <button type="submit" className="studio-primary" disabled={busy || !name.trim()}>创建并打开</button>
      </div>
    </form>
  </div>
}
