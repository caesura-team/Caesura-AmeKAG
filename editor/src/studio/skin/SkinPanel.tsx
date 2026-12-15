import { useEffect, useMemo, useRef, useState } from 'react'
import { request, type StudioAsset, type StudioBridge, type StudioWorkspace } from '../bridge'
import { mediaProvider } from '../cast/media'
import type { StoryIndex } from '../navigation/useStoryIndex'
import type { Propose } from '../navigation/proposal'
import type { IndexedFile, IndexView } from '../../../professional/semantic-index.mjs'
import { anchors, baseline, colors, componentNames, declaration, limits, plannedSkin, schemes,
  type Anchor, type Id, type Node, type Theme } from './theme'
import { anchorNames, languages, pages, previewContent, visibleParts, type Language, type Page } from './pages'
import { Canvas } from './Canvas'
import './skin.css'

interface Props {
  bridge:StudioBridge
  project:StudioWorkspace
  index:StoryIndex
  activePath?:string
  onClose:() => void
  onNavigate:(path:string,source:string,start:number) => void
  onPropose:Propose
}
const sizes = ['1920x1080','1280x720','720x1280','360x640']
const typography = {fontSize:'字号',lineGap:'行距',scale:'缩放百分比',opacity:'背景不透明度'}
const placement = {x:'横向偏移',y:'纵向偏移',w:'宽度',h:'高度'}

export function SkinPanel(props:Props) {
  const {project,index} = props
  const view = index.view
  const file = view?.files.get(project.entry)
  const initial = useMemo(() => {
    try { return {skin:file && declaration(file.source)} }
    catch (failure) { return {error:failure instanceof Error ? failure.message : '主题不可读。'} }
  },[file])
  const error = initial.error ?? index.error ?? (view && !file ? '请先选择有效的 KAG 入口。' : undefined)
  const [test,setTest] = useState(false)
  return <div className="studio-dialog-backdrop">
    <section role="dialog" aria-modal="true" aria-label="游戏界面" className="studio-dialog studio-skin"
      onKeyDown={e => { if (e.key === 'Escape') { if (test) setTest(false); else props.onClose() } }}>
      <header>
        <h2>游戏界面</h2>
        <span>{project.entry} · {initial.skin ? '工程主题' : '经典界面'}</span>
        {file && <button type="button" onClick={() => props.onNavigate(file.file,file.source,initial.skin?.start ?? 0)}>
          查看源码</button>}
        <button autoFocus type="button" onClick={props.onClose}>返回编辑器</button>
      </header>
      {error ? <p role="alert" className="studio-error">{error}</p> :
        file && view ? <Editor key={view.generation} {...props} file={file} view={view} initial={initial.skin?.theme}
          test={test} setTest={setTest} /> : <p role="status">正在读取主题…</p>}
    </section>
  </div>
}

function Editor({bridge,project,index,file,view,initial,test,setTest,onPropose}:Props & {
  file:IndexedFile; view:IndexView; initial?:Theme; test:boolean; setTest:(value:boolean)=>void
}) {
  const [theme,setTheme] = useState(initial ?? baseline)
  const [page,setPage] = useState<Page>('dialog')
  const [size,setSize] = useState(sizes[0])
  const [part,select] = useState<Id>('dialog')
  const [language,setLanguage] = useState<Language>('zh')
  const [state,setState] = useState<'default'|'focus'|'disabled'>('default')
  const [example,setExample] = useState<string[]>([])
  const [answer,setAnswer] = useState('')
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const alive = useRef(true)
  const [assets,setAssets] = useState<StudioAsset[]>([])
  const [image,setImage] = useState<{path:string;url?:string}>()
  const [width,height] = size.split('x').map(Number)
  const node = theme.components.find(item => item.id === part)!
  const logo = theme.components.find(item => item.id === 'image')!.asset ?? ''
  const asset = assets.find(item => item.path === logo)
  const sample = previewContent(page,language,theme.title,example)

  useEffect(() => {
    alive.current = true
    if (bridge.listAssets) void request(() => bridge.listAssets!(project.sessionId)).then(response => {
      if (alive.current && response.ok) setAssets(response.value.assets.filter(asset =>
        (asset.kind === 'fg' || asset.kind === 'bg') && !asset.recoveryPending))
    })
    return () => { alive.current=false }
  },[bridge,project])
  useEffect(() => {
    let stale = false
    if (asset && bridge.assetPreviewUrl) {
      void mediaProvider(bridge,project.sessionId)(asset).then(url => {
        if (!stale) setImage({path:asset.path,url})
      }).catch(() => { if (!stale) setImage({path:asset.path}) })
    }
    return () => { stale=true }
  },[asset,bridge,project.sessionId])

  function patch(id:Id, values:Partial<Node>) {
    setTheme(old => ({...old,components:old.components.map(item => item.id === id ? {...item,...values} : item)}))
  }
  function exampleText(i:number,value:string) {
    const next = example.slice()
    next[i] = value
    setExample(next)
  }
  function selectPart(id:Id) {
    setTest(false)
    select(id)
  }
  async function submit(value:Theme|null) {
    setBusy(true)
    setError('')
    try {
      const change = plannedSkin(file,value)
      if (value && logo && logo !== initial?.components.find(item => item.id === 'image')?.asset) {
        if (!asset || !bridge.assetPreviewUrl) throw new Error('请先选择可用的标题图片。')
        await mediaProvider(bridge,project.sessionId)(asset)
      }
      const current = await index.check(view,file.file)
      if (!alive.current) return
      if (current.source !== change.source || !index.current(view)) throw new Error('剧本已变化，请重新打开界面编辑器。')
      onPropose(value ? '应用游戏界面主题' : '恢复经典界面',[change])
    } catch (failure) {
      if (alive.current) setError(failure instanceof Error ? failure.message : '无法生成预览。')
    } finally { if (alive.current) setBusy(false) }
  }
  return <>
    <div className="skin-bar">
      <label>页面模板<select value={page} onChange={e => {
        const next = e.target.value as Page
        setPage(next)
        select(visibleParts(next)[0])
        setAnswer('')
      }}>{Object.entries(pages).map(([id,names]) => <option key={id} value={id}>{names[0]}</option>)}</select></label>
      <label>预览尺寸<select value={size} onChange={e => setSize(e.target.value)}>
        {sizes.map(id => <option key={id} value={id}>{id.replace('x',' × ')}</option>)}</select></label>
      <label>预览语言<select value={language} onChange={e => {
        setLanguage(e.target.value as Language); setExample([]); setAnswer('')
      }}>{Object.entries(languages).map(([id,name]) => <option value={id} key={id}>{name}</option>)}</select></label>
      <label>控件状态<select value={state} onChange={e => { setState(e.target.value as typeof state);setAnswer('') }}>
        <option value="default">常规</option><option value="focus">焦点</option><option value="disabled">禁用</option>
      </select></label>
      <button type="button" aria-pressed={test} onClick={() => { setTest(!test);setAnswer('') }}>
        {test ? '返回布局' : '试用控件'}</button>
    </div>
    <div className="skin-editor">
      <aside>
        <h3>组件树</h3>
        {visibleParts(page).map(id => {
          const item = theme.components.find(n => n.id === id)!
          return <button key={id} type="button" className="skin-part" aria-pressed={id === part}
            data-nested={!!item.parent} onClick={() => selectPart(id)}>{componentNames[id]}</button>
        })}
        <h3>配色</h3>
        {Object.entries({night:'暮色',paper:'纸笺',lake:'湖畔'}).map(([id,name]) =>
          <button key={id} type="button" className="skin-scheme" onClick={() =>
            setTheme({...theme,...schemes[id as keyof typeof schemes],contrast:false})}>
            {Object.values(schemes[id as keyof typeof schemes]).map(value =>
              <span aria-hidden="true" key={value} style={{background:value}} />)}{name}
          </button>)}
        <label className="skin-checkbox"><input type="checkbox" checked={theme.contrast}
          onChange={e => setTheme({...theme,contrast:e.target.checked})} />高对比度</label>
        <label className="skin-checkbox"><input type="checkbox" checked={theme.systemMenu}
          onChange={e => setTheme({...theme,systemMenu:e.target.checked})} />启用标题和快捷菜单</label>
        <p>{theme.systemMenu ? '导出的游戏先显示标题。阅读时按 Esc 打开菜单，调试与场景预览直接进入剧情。'
          : '游戏直接进入剧情。开启后可从标题查看已解锁的回忆、章节和鉴赏。'}</p>
      </aside>
      <section className="skin-center">
        <Canvas {...{page,theme,language,width,height,test,example,state}} image={image?.path === logo ? image.url : undefined}
          selected={part} choose={selectPart} move={patch} activate={setAnswer} />
        {answer && <span role="status">已选择 · {answer}</span>}
        {page === 'dialog' && <label>测试译文（仅预览）<textarea rows={2} value={sample.message}
          onChange={e => exampleText(0,e.target.value)} /></label>}
        {page === 'options' && <div className="skin-grid">{sample.buttons.map((label,i) =>
          <label key={i}>{i === 0 ? '第一个选项' : '第二个选项'}
            <input value={label} onChange={e => exampleText(i+1,e.target.value)} />
          </label>)}</div>}
        {page !== 'options' && page !== 'dialog' &&
          <p>此处使用示例数据预览系统页。试用不会触发真实存读档或更改解锁状态。</p>}
      </section>
      <aside>
        <h3>{componentNames[part]} · 布局</h3>
        <label>锚点<select value={node.anchor} onChange={e => patch(part,{anchor:e.target.value as Anchor})}>
          {(Object.keys(anchors) as Anchor[]).map(id => <option key={id} value={id}>{anchorNames[id]}</option>)}
        </select></label>
        <div className="skin-grid">{(Object.keys(placement) as (keyof typeof placement)[]).map(key =>
          <label key={key}>{placement[key]}<input type="number" min={key === 'x' || key === 'y' ? -100 : 1} max={100}
            value={node[key]} onChange={e => patch(part,{[key]:Math.min(100,Math.max(key === 'x' || key === 'y' ? -100 : 1,
              Math.round(Number(e.target.value))))})} /></label>)}</div>
        <p>宽高和偏移按父容器的百分比计算。可在画布中拖动组件。</p>
        {node.action && <small>固定动作 · {node.action === 'choose' ? '选择剧情分支' : '执行系统页操作'}</small>}
        {node.kind === 'image' && <label>标题图片<select value={logo} onChange={e => patch('image',{asset:e.target.value})}>
          <option value="">无</option>
          {assets.map(a => <option key={a.path} value={a.path}>{a.path}</option>)}
        </select></label>}
        {logo && (!asset || (image?.path === logo && !image.url)) && <p className="studio-warning">标题图片不可用 · {logo}</p>}
        <h3>共用样式</h3>
        <label>作品标题<input value={theme.title} maxLength={120}
          onChange={e => setTheme({...theme,title:e.target.value})} /></label>
        <div className="skin-grid">{(Object.keys(limits) as (keyof typeof limits)[]).map(key =>
          <label key={key}>{typography[key]}<input type="number" min={limits[key][0]} max={limits[key][1]}
            value={theme[key]} onChange={e => setTheme({...theme,[key]:Math.min(limits[key][1],
              Math.max(limits[key][0],Math.round(Number(e.target.value))))})} /></label>)}</div>
        <div className="skin-grid">{(Object.keys(colors) as (keyof typeof colors)[]).map(key =>
          <label key={key}>{colors[key]}<input type="color" disabled={theme.contrast} value={theme[key]}
            onChange={e => setTheme({...theme,[key]:e.target.value})} /></label>)}</div>
      </aside>
    </div>
    <footer>
      {error ? <span role="alert" className="studio-error">{error}</span> :
        <span>主题声明随入口剧本保存，原有剧情和分支保持不变。</span>}
      <div className="studio-dialog-actions">
        {initial && <button type="button" disabled={busy} onClick={() => void submit(null)}>恢复经典界面</button>}
        <button type="button" disabled={busy} onClick={() => setTheme(initial ?? baseline())}>重置调整</button>
        <button type="button" className="studio-primary" disabled={busy} onClick={() => void submit(theme)}>
          {busy ? '正在核对…' : '预览源码修改'}</button>
      </div>
    </footer>
  </>
}
