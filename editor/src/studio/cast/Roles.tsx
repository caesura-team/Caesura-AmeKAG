import { useMemo, useState } from 'react'
import type { PanelTools } from './CastPanel'
import { Preview } from './Assets'
import { coordinates } from '../navigation/catalog'
import { canDress, changeRows, renameRole } from './operations'
import { directoryEdit, removeLook, saveLook, usable, type Directory } from './profile'
import type { Row } from './model'

const cmdNames: Record<string,string> = {
  ch:'台词',text:'文本',csp:'显示立绘',csl:'移动立绘',csd:'隐藏立绘',sprite_swap:'换装',
}
const title = (name:string) => name || '未署名与旁白'

export function Roles(props:PanelTools & {activePath?:string}) {
  const {model,directory,activePath} = props
  const names = useMemo(() => [...new Set([...model.roles.keys(),...directory.roles.map(role => role.name)])],[model,directory])
  const [name,select] = useState<string|null>(() => names.find(n => n && model.roles.get(n)?.some(row => row.file.file === activePath)) ??
    names.find(Boolean) ?? names[0] ?? null)
  const [filter,search] = useState('')
  return <div className="cast-roles">
    <aside>
      <h3>角色 · {names.filter(Boolean).length}</h3>
      <input type="search" value={filter} aria-label="搜索角色" placeholder="搜索角色" onChange={e => search(e.target.value)} />
      <button type="button" className="cast-add" onClick={() => select(null)}>新建角色</button>
      {names.filter(value => title(value).toLowerCase().includes(filter.toLowerCase())).map(value =>
        <button type="button" key={value} className="cast-actor" aria-pressed={value === name} onClick={() => select(value)}>
          <span>{title(value)}</span><small>{model.roles.get(value)?.length ?? 0}</small>
        </button>)}
    </aside>
    <RoleEditor tools={props} key={name === null ? 'new' : 'role:' + name} name={name} />
  </div>
}

function RoleEditor({tools,name}:{tools:PanelTools;name:string|null}) {
  const {view,assets,entry,directory,model,review,locate} = tools
  const file = view.files.get(entry)!
  const rows = name === null ? [] : model.roles.get(name) ?? []
  const role = directory.roles.find(item => item.name === name)
  const [nickname,setNickname] = useState(name ?? '')
  const [preset,setPreset] = useState('')
  const [outfit,setOutfit] = useState('')
  const [expression,setExpression] = useState('')
  const [portrait,setPortrait] = useState('')
  const [voice,setVoice] = useState('')
  const [needle,search] = useState('')
  const [limit,setLimit] = useState(40)
  const [selected,setSelected] = useState(new Set<Row>())
  const [find,setFind] = useState('')
  const [replacement,setReplacement] = useState('')
  const [editing,setEditing] = useState<Row>()
  const [line,setLine] = useState('')
  const matches = rows.filter(row =>
    [row.line.text?.expected,row.line.from,row.file.file].some(value => value?.toLowerCase().includes(needle.toLowerCase())))
  const editable = matches.filter(row => !row.line.opaque)
  const chosen = editable.filter(row => selected.has(row))
  const dress = chosen.filter(row => canDress(row.line))
  const voices = chosen.filter(row => row.line.cmd === 'ch')
  const text = chosen.filter(row => row.line.text?.expected.includes(find))
  const compatible = assets.filter(usable)

  function choose(id:string) {
    setPreset(id)
    const look = role?.looks.find(row => row.id === id)
    const path = (value?:string) => directory.assets.find(row => row.id === value)?.path ?? ''
    setOutfit(look?.outfit ?? '')
    setExpression(look?.expression ?? '')
    setPortrait(path(look?.portrait))
    setVoice(path(look?.voice))
  }
  function bind(title:string, build:() => Directory,paths:string[] = []) {
    review(title,() => [{path:entry,source:file.source,edits:[directoryEdit(file,build())]}],paths)
  }
  function toggle(row:Row) {
    const next = new Set(selected)
    if (next.has(row)) next.delete(row)
    else next.add(row)
    setSelected(next)
  }
  return <>
    <section className="cast-profile">
      <h3>{name === null ? '新建角色' : title(name)}</h3>
      <label>角色名称<input value={nickname} maxLength={128} onChange={e => setNickname(e.target.value)} /></label>
      {name && <button type="button" disabled={nickname.trim() === name} onClick={() =>
        review('角色改名',() => renameRole(view,entry,model,name,nickname.trim()))}>预览改名</button>}
      {name === '' && <button type="button" disabled={!voices.length || !nickname.trim()} onClick={() =>
        review('为选中台词署名',() => changeRows(view,voices.map(row => ({row,speaker:nickname.trim()})),assets))}>
        为选中台词署名</button>}
      <label>造型预设<select value={preset} onChange={e => choose(e.target.value)}>
        <option value="">新预设</option>
        {role?.looks.map(row => <option value={row.id} key={row.id}>{row.outfit} · {row.expression}</option>)}
      </select></label>
      <div className="cast-pair">
        <label>服装<input value={outfit} placeholder="日常" maxLength={128} onChange={e => setOutfit(e.target.value)} /></label>
        <label>表情<input value={expression} placeholder="微笑" maxLength={128}
          onChange={e => setExpression(e.target.value)} /></label>
      </div>
      <label>立绘素材<select value={portrait} onChange={e => setPortrait(e.target.value)}>
        <option value="">选择立绘</option>
        {compatible.filter(asset => asset.kind === 'fg').map(asset =>
          <option key={asset.path} value={asset.path}>{asset.path}</option>)}
      </select></label>
      <Preview tools={tools} path={portrait} />
      <label>语音素材<select value={voice} onChange={e => setVoice(e.target.value)}>
        <option value="">不绑定语音</option>
        {compatible.filter(asset => asset.kind === 'voice').map(asset =>
          <option key={asset.path} value={asset.path}>{asset.path}</option>)}
      </select></label>
      <Preview tools={tools} path={voice} />
      <p>预设会写在入口剧本首行的角色注释中。应用到台词后，播放器仍按原有 KAG 指令读取素材。</p>
      <div className="cast-actions">
        <button type="button" disabled={!nickname.trim() || !portrait || !outfit.trim() || !expression.trim() ||
          (!!name && name !== nickname.trim())}
          onClick={() => bind('保存角色预设',() => saveLook(directory,{name:nickname,outfit,expression,portrait,voice},
            assets,preset || undefined),[portrait,voice])}>预览保存预设</button>
        {preset && <button type="button" onClick={() => bind('移除造型预设',() =>
          removeLook(directory,preset))}>移除预设</button>}
      </div>
    </section>
    <section className="cast-lines">
      <h3>台词与演出 · {matches.length} 项</h3>
      <input type="search" aria-label="搜索台词或场景" placeholder="搜索台词、标签或章节" value={needle}
        onChange={e => { search(e.target.value); setSelected(new Set()); setLimit(40) }} />
      <div className="cast-actions">
        <button type="button" disabled={!editable.length} onClick={() =>
          setSelected(chosen.length === editable.length ? new Set() : new Set(editable))}>
          {editable.length && chosen.length === editable.length ? '取消全选' : '全选可修改项'}</button>
        <span>已选择 {chosen.length} 项</span>
      </div>
      <div className="cast-actions">
        <button className="studio-primary" type="button" disabled={!portrait || !dress.length}
          onClick={() => review('批量换装 · ' + dress.length + ' 项',() =>
            changeRows(view,dress.map(row => ({row,portrait})),assets),[portrait])}>预览换装</button>
        <button type="button" disabled={!voice || !voices.length}
          onClick={() => review('替换所选 ' + voices.length + ' 句语音',() =>
            changeRows(view,voices.map(row => ({row,voice})),assets),[voice])}>预览替换语音</button>
      </div>
      <div className="cast-pair">
        <label>查找台词<input value={find} onChange={e => setFind(e.target.value)} /></label>
        <label>替换文字<input value={replacement} onChange={e => setReplacement(e.target.value)} /></label>
      </div>
      <button type="button" disabled={!find || !text.length || find === replacement}
        onClick={() => review('批改台词 · ' + text.length + ' 句',() =>
          changeRows(view,text.map(row => ({row,text:row.line.text!.expected.split(find).join(replacement)})),assets))}>
        预览台词批改</button>
      {matches.length === 0 && <p>没有匹配的台词。可在角色表单中保存新预设，或在剧本中写入带名字的台词。</p>}
      {matches.slice(0,limit).map(row => {
        const item = row.line
        const location = row.file.file + ' · ' + (item.from ?? '入口') + ' · 第 ' +
          coordinates(row.file).position(item.start).line + ' 行'
        return <article key={row.file.file + ':' + item.token}>
          <label className="cast-line">
            <input type="checkbox" checked={selected.has(row)} disabled={item.opaque} onChange={() => toggle(row)} />
            <span>{item.text?.expected || cmdNames[item.cmd] || item.cmd}</span>
          </label>
          {item.portrait?.expected && <small>立绘 · {item.portrait.expected}</small>}
          {item.voice?.expected && <small>语音 · {item.voice.expected}</small>}
          {item.opaque && <small>动态内容、宏或纯文本，请在源码中修改。</small>}
          <div className="cast-actions">
            <button className="cast-location" type="button" onClick={() => locate(row.file.file,item.start)}>{location}</button>
            {!item.opaque && item.text && editing !== row && <button type="button"
              onClick={() => { setEditing(row); setLine(item.text!.expected) }}>改写此句</button>}
          </div>
          {editing === row && <>
            <textarea aria-label="新台词" value={line} onChange={e => setLine(e.target.value)} rows={3} />
            <div className="cast-actions">
              <button type="button" onClick={() => setEditing(undefined)}>取消</button>
              <button type="button" onClick={() => review('改写台词',() =>
                changeRows(view,[{row,text:line}],assets))}>预览此句</button>
            </div>
          </>}
        </article>
      })}
      {matches.length > limit && <button type="button" onClick={() => setLimit(n => n+40)}>显示更多</button>}
    </section>
  </>
}
