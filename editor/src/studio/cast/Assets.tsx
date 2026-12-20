import { useEffect, useMemo, useRef, useState } from 'react'
import { coordinates } from '../navigation/catalog'
import { checkDuplicates, type DuplicateReport } from './media'
import { usable } from './profile'
import { replaceMedia } from './operations'
import type { PanelTools } from './CastPanel'

export function Preview({tools,path}:{tools:PanelTools;path:string}) {
  const asset = tools.assets.find(row => row.path === path)
  const {url,thumbnails} = tools
  const [record,setRecord] = useState<{path:string;src?:string}>()
  const image = asset?.kind === 'bg' || asset?.kind === 'fg'
  useEffect(() => {
    if (!url || !asset) return
    let disposed = false
    void url(asset).then(async address => {
      if (disposed) return
      const src = image ? await thumbnails.get(address) : address
      if (!disposed) setRecord({path,src})
    }).catch(() => { if (!disposed) setRecord({path}) })
    return () => { disposed = true }
  },[asset,path,url,thumbnails,image])
  if (!path || !url) return null
  if (!asset) return <span className="studio-warning">未找到素材 · {path}</span>
  if (!record || record.path !== path) return <small>正在载入预览…</small>
  if (!record.src) return <span className="studio-warning">预览失败，请核对素材。</span>
  return image ? <img className="cast-thumb" src={record.src} alt={asset.name} onError={() => setRecord({path})} />
    : <audio controls preload="metadata" src={record.src} aria-label={'试听 ' + asset.name} onError={() => setRecord({path})} />
}

export function Assets(tools:PanelTools) {
  const {model,directory,assets,url,entry,view,review,locate} = tools
  const options = useMemo(() => [...new Set([...assets.map(row => row.path),...model.references.keys(),
    ...directory.assets.map(row => row.path)])],[assets,model,directory])
  const [old,setOld] = useState(options[0] ?? '')
  const [path,setPath] = useState('')
  const [report,setReport] = useState<DuplicateReport>()
  const [progress,setProgress] = useState('')
  const [limit,setLimit] = useState(40)
  const scan = useRef<AbortController>()
  const selected = old.split('/')[1]
  const candidates = assets.filter(a => a.path !== old && a.kind === (selected === 'char' ? 'fg' : selected) && usable(a))
  const next = candidates.find(asset => asset.path === path)
  const refs = model.references.get(old) ?? []
  const mappings = directory.assets.filter(asset => asset.path === old)
  function select(source:string) {
    setOld(source)
    setPath('')
    setLimit(40)
  }
  useEffect(() => () => scan.current?.abort(),[])
  async function compare() {
    if (!url || scan.current) return
    const task = new AbortController()
    scan.current = task
    setReport(undefined)
    setProgress('开始检查…')
    try {
      const result = await checkDuplicates(assets,url,task.signal,(done,count) => {
        if (!task.signal.aborted) setProgress('正在核对 · ' + done + ' / ' + count)
      })
      if (!task.signal.aborted) setReport(result)
    } catch {
      if (!task.signal.aborted) setReport({groups:[],failed:assets.map(a => a.path)})
    } finally {
      scan.current = undefined
      if (!task.signal.aborted) setProgress('')
    }
  }
  return <div className="cast-assets">
    <section>
      <h3>替换素材引用</h3>
      <label>原素材<select value={old} onChange={e => select(e.target.value)}>
        {options.map(item => <option key={item} value={item}>{item}</option>)}
      </select></label>
      <Preview tools={tools} path={old} />
      <label>新素材<select value={path} onChange={e => setPath(e.target.value)}>
        <option value="">选择同类素材</option>
        {candidates.map(asset => <option key={asset.path} value={asset.path}>{asset.path}</option>)}
      </select></label>
      <Preview tools={tools} path={path} />
      <p>更新剧本、标题图片、鉴赏解锁和角色预设中的静态引用，原文件保留。动态路径需手动核对。</p>
      <button type="button" className="studio-primary" disabled={!next || !(refs.length + mappings.length)}
        onClick={() => next && review('替换素材引用',() =>
          replaceMedia(view,entry,model,directory,old,next),[next.path],true)}>预览替换引用</button>
    </section>
    <section>
      <h3>引用位置 · {refs.length}</h3>
      <p>角色素材映射 · {mappings.length}　全工程待核对 · {model.unverified}</p>
      {!refs.length && <p>未发现静态引用。宏或脚本仍可能使用它。</p>}
      {refs.slice(0,limit).map(ref =>
        <button type="button" className="cast-location" key={ref.file.file + ':' + ref.start}
          onClick={() => locate(ref.file.file,ref.start)}>
          {ref.file.file} · 第 {coordinates(ref.file).position(ref.start).line} 行
          {ref.binding?.cmd === 'ui_theme' ? ' · 标题图片' : ref.binding?.cmd === 'unlock' ? ' · 鉴赏解锁' : ''}
        </button>)}
      {refs.length > limit && <button type="button" onClick={() => setLimit(n => n+40)}>显示更多</button>}
    </section>
    <section>
      <h3>相同内容</h3>
      <p>按文件内容比对，保留不同用途和独立标识。</p>
      {progress ? <>
        <span role="status">{progress}</span>
        <button type="button" onClick={() => { scan.current?.abort(); setProgress('') }}>取消检查</button>
      </> : <button type="button" onClick={() => void compare()} disabled={!url || !assets.length}>检查相同文件</button>}
      {report && <>
        <p>发现 {report.groups.length} 组相同文件，{report.failed.length} 份无法读取。</p>
        {report.groups.map((group,i) => <details key={i}>
          <summary>第 {i+1} 组 · {group.length} 个用途</summary>
          {group.map(item => <button type="button" key={item.path} className="cast-location"
            onClick={() => select(item.path)}>{item.path}</button>)}
        </details>)}
        {report.failed.length > 0 && <details>
          <summary>未能核对</summary>{report.failed.map(row => <p key={row}>{row}</p>)}
        </details>}
      </>}
    </section>
  </div>
}
