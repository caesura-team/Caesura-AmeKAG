import { useEffect, useMemo, useRef, useState } from 'react'
import { request, type StudioAsset, type StudioBridge, type StudioWorkspace } from '../bridge'
import type { IndexView } from '../../../professional/semantic-index.mjs'
import type { Propose, SourceProposal } from '../navigation/proposal'
import type { StoryIndex } from '../navigation/useStoryIndex'
import { coordinates } from '../navigation/catalog'
import { type Directory, readDirectory } from './profile'
import { type Roster, roster, statistics } from './model'
import { type RouteVisits, useVerifiedVisits } from '../routes/visits'
import { ThumbnailCache, mediaProvider } from './media'
import { Assets } from './Assets'
import { Roles } from './Roles'
import './cast.css'

interface Props {
  bridge:StudioBridge
  project:StudioWorkspace
  index:StoryIndex
  activePath?:string
  routes?:RouteVisits
  onClose:() => void
  onNavigate:(path:string,source:string,start:number) => void
  onPropose:Propose
}
export interface PanelTools {
  view:IndexView
  entry:string
  model:Roster
  directory:Directory
  assets:StudioAsset[]
  url?:ReturnType<typeof mediaProvider>
  thumbnails:ThumbnailCache
  locate:(path:string,start:number) => void
  review:(title:string,prepare:() => readonly SourceProposal[],paths?:readonly string[],projectWide?:boolean) => void
}

export function CastPanel({bridge,project,index,activePath,routes,onPropose,onNavigate,onClose}:Props) {
  const {sessionId,entry} = project
  const {view} = index
  const {visited,partial,hint}=useVerifiedVisits(bridge,project,view,routes)
  const [assets,setAssets] = useState<StudioAsset[]>()
  const [tab,setTab] = useState<'roles'|'assets'>('roles')
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const [tick,reload] = useState(0)
  const active = useRef(true)
  const url = useMemo(() => bridge.assetPreviewUrl && mediaProvider(bridge,sessionId),[bridge,sessionId])
  const thumbnails = useMemo(() => new ThumbnailCache(),[sessionId,tick])
  const data = useMemo(() => {
    const file = view?.files.get(entry)
    if (!view || !file) return
    try {
      return {directory:readDirectory(file.source),model:roster(view)}
    } catch (failure) {
      return {error:failure instanceof Error ? failure.message : '角色表不可用。'}
    }
  },[view,entry])
  const stats = useMemo(() => view && statistics(view,entry,visited),[view,entry,visited])
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  },[])
  useEffect(() => {
    let cancelled = false
    if (!bridge.listAssets) { setAssets([]); return }
    void request(() => bridge.listAssets!(sessionId)).then(reply => {
      if (cancelled) return
      if (!reply.ok) setError(reply.error.message)
      setAssets(reply.ok ? reply.value.assets : [])
    })
    return () => { cancelled = true }
  },[bridge,sessionId,tick])

  async function locate(path:string,start:number) {
    if (!view) return
    try {
      const file = await index.check(view,path)
      if (active.current && index.current(view)) onNavigate(path,file.source,start)
    } catch (failure) {
      if (active.current) setError(failure instanceof Error ? failure.message : '位置已变化，请刷新。')
    }
  }

  async function review(title:string,prepare:() => readonly SourceProposal[],paths:readonly string[] = [],projectWide=false) {
    if (busy || !view || !data?.model) return
    setError('')
    setBusy(true)
    try {
      if (data.model.incomplete.length) throw new Error('角色索引不完整，请先检查 ' + data.model.incomplete[0] + '。')
      const changes = prepare()
      if (!changes.length || changes.length > 50) throw new Error('每次请选择 1 到 50 个有改动的剧本。')
      // A previously unrelated, closed chapter may now contain a reference.
      // Check the full indexed snapshot before proposing a project-wide edit.
      const changed = new Map(changes.map(part => [part.path,part]))
      for (const path of (projectWide ? view.files : changed).keys()) {
        const file = await index.check(view,path)
        if (!active.current) return
        const part = changed.get(path)
        if (!index.current(view) || (part && file.source !== part.source)) throw new Error('剧本已变化，请刷新。')
      }
      for (const path of new Set(paths.filter(Boolean))) {
        const asset = assets?.find(row => row.path === path)
        if (!asset) throw new Error('素材已变化，请刷新。')
        if (url) await url(asset)
      }
      if (!active.current) return
      if (!index.current(view)) throw new Error('剧本已变化，请刷新。')
      if (projectWide) {
        const notes = data.model.unresolved.map(({file,start,cmd}) =>
          file.file + ' · 第 ' + coordinates(file).position(start).line + ' 行 · [' + cmd + ']，保留原文')
        onPropose(title,changes,notes)
      } else onPropose(title,changes)
    } catch (failure) {
      if (active.current) setError(failure instanceof Error ? failure.message : '无法生成修改预览。')
    } finally {
      if (active.current) setBusy(false)
    }
  }

  const tools = view && assets && data?.model && data.directory ?
    {view,entry,assets,directory:data.directory,model:data.model,url,thumbnails,locate,review} : undefined
  const pending = !index.supported ? '当前版本不支持角色索引。' : index.error ?? data?.error ??
    (view && !data ? '请在工程入口使用 KAG 剧本。' : '正在读取角色和素材…')
  return <div className="studio-dialog-backdrop">
    <section className="studio-dialog cast-panel" role="dialog" aria-modal="true" aria-labelledby="cast-title"
      onKeyDown={event => { if (event.key === 'Escape' && !busy) onClose() }}>
      <header>
        <h2 id="cast-title">角色与素材</h2>
        <div className="cast-tabs">
          <button type="button" aria-pressed={tab === 'roles'} disabled={busy} onClick={() => setTab('roles')}>角色与台词</button>
          <button type="button" aria-pressed={tab === 'assets'} disabled={busy} onClick={() => setTab('assets')}>素材引用</button>
        </div>
        <div className="studio-dialog-actions">
          <button type="button" disabled={busy} onClick={() => {
            setError('')
            setAssets(undefined)
            reload(n => n + 1)
            index.refresh()
          }}>刷新索引</button>
          <button type="button" autoFocus disabled={busy} onClick={onClose}>返回编辑器</button>
        </div>
      </header>
      {stats && <div className="cast-summary" aria-label="路线统计">
        <span>静态可达 · {stats.reachable} / {stats.total}</span>
        <span>待确认 · {stats.uncertain}</span>
        <span>可达结束节点 · {stats.endings}</span>
        <span title="最近一次路线探索到达的不同场景，按剧本和标签去重">
          实际经过 · {stats.visited===null ? hint : stats.visited+' 个场景'+(partial?'（部分探索）':'')}
        </span>
      </div>}
      {error && <div className="studio-error" role="alert">{error}</div>}
      {busy && <div role="status">正在核对文稿和素材…</div>}
      {tools?.model.incomplete.length ? <div className="studio-warning">
        {tools.model.incomplete.length} 个剧本无法完整索引，已暂停批量修改。</div> : null}
      {!tools ? <p role="status">{pending}</p> :
        <fieldset className="cast-content" disabled={busy} key={tools.view.generation}>
          {tab === 'roles' ? <Roles {...tools} activePath={activePath} /> : <Assets {...tools} />}
        </fieldset>}
    </section>
  </div>
}
