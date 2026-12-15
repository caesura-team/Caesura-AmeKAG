import { useMemo, useRef, useState } from 'react'
import type { IndexView, Target } from '../../../professional/semantic-index.mjs'
import { catalog, coordinates, stateText, type Row } from './catalog'
import type { StoryIndex } from './useStoryIndex'
import './navigation.css'

const names = { chapter:'章节',label:'标签',edge:'跳转',asset:'素材',issue:'待核对' }
const filters = { symbols:'章节和标签',edge:'跳转',asset:'素材',issue:'待核对' }
type Filter = keyof typeof filters
type Props = {
  index: StoryIndex
  initial?: Target
  onClose: () => void
  onNavigate: (path:string, source:string, start:number) => void
  onRename?: (target:Target) => void
  onGraph?: (target:Target) => void
}

function displayLine(view:IndexView|undefined, file:string, offset:number) {
  const item = view?.files.get(file)
  return item ? ' · ' + coordinates(item).position(offset).line + ' 行' : ''
}

export function ProjectSymbols({index,initial,onClose,onNavigate,onRename,onGraph}:Props) {
  const {view,progress} = index
  const [query,setQuery] = useState('')
  const [filter,setFilter] = useState<Filter>('symbols')
  const [at,setAt] = useState<number>()
  const [limit,setLimit] = useState(100)
  const [error,setError] = useState<string>()
  const list = useRef<HTMLDivElement>(null)
  const rows = useMemo(() => view ? catalog(view) : [],[view])
  const matches = useMemo(() => {
    const keys = query.toLocaleLowerCase().trim().split(/\s+/)
    return rows.filter(row => {
      if (filter === 'symbols' ? row.kind !== 'chapter' && row.kind !== 'label'
        : filter === 'issue' ? row.state === 'resolved' : row.kind !== filter) return false
      const text = [row.title,row.file,row.detail ?? '',stateText[row.state],row.dirty ? '未保存' : ''].join(' ').toLocaleLowerCase()
      return keys.every(word => text.includes(word))
    })
  },[rows,query,filter])
  const focus = initial && matches.findIndex(row => row.file === initial.file && row.target?.name === initial.name)
  const selected = Math.max(0,Math.min(at ?? focus ?? 0,matches.length - 1))
  const row:Row|undefined = matches[selected]
  const target = row?.target
  const incoming = !view || !row ? [] :
    row.kind === 'asset' ? [...view.media.get(row.title)?.values() ?? []].map(({file,asset}) => ({file,...asset})) :
    target?.file && target.state === 'resolved' ? view.incoming(target.file,target.name ?? null).map(({file,edge}) => ({file,...edge})) : []
  const [references,setReferences] = useState(50)
  function select(i:number,scroll=false) {
    setAt(i)
    setReferences(50)
    setError(undefined)
    if (scroll) window.requestAnimationFrame(() => list.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView?.({block:'nearest'}))
  }

  async function locate(file:string,offset:number) {
    if (!view) return
    try {
      const doc = await index.check(view,file)
      if (index.current(view)) onNavigate(file,doc.source,offset)
    } catch (reason) { setError(reason instanceof Error ? reason.message : '目标位置已更新。') }
  }
  const first = selected < limit ? 0 : Math.max(0,selected - 50)
  const end = Math.min(matches.length,first + limit)
  return <div className="studio-dialog-backdrop">
    <section className="studio-dialog studio-symbols" role="dialog" aria-modal="true" aria-label="工程导航"
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Escape') onClose()
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          select(Math.max(0,Math.min(matches.length - 1,selected + (event.key === 'ArrowDown' ? 1 : -1))),true)
        }
      }}>
      <header><h2>工程导航</h2><div className="studio-dialog-actions">
        <button type="button" onClick={() => { setError(undefined);index.refresh() }}>刷新索引</button>
        <button type="button" onClick={onClose}>关闭</button>
      </div></header>
      <div className="studio-symbol-search">
        <input autoFocus type="search" value={query} aria-label="查找工程符号" placeholder="查找标签、路径或状态"
          onChange={event => { setQuery(event.target.value);select(0);setLimit(100) }}
          onKeyDown={event => {
            if (!event.nativeEvent.isComposing && event.key === 'Enter' && row) void locate(row.file,row.start)
          }} />
        {Object.entries(filters).map(([key,title]) => <button type="button" key={key} aria-pressed={key === filter}
          onClick={() => { setFilter(key as Filter);select(0);setLimit(100) }}>{title}</button>)}
      </div>
      {!view ? <p role="status">{index.error ?? ('正在索引工程' + (progress ? '　' + progress.completed + ' / ' + progress.total : '…'))}</p> :
      <div className="studio-symbol-body">
        <div ref={list} className="studio-symbol-list">
          <p role="status">{matches.length} 项　{view.files.size} 章{view.errors.size > 0 && '　' + view.errors.size + ' 章读取失败'}</p>
          {first > 0 && <button type="button" onClick={() => select(first - 1,true)}>上一页</button>}
          {matches.slice(first,end).map((item,i) =>
            <button type="button" aria-pressed={first + i === selected} key={first + i} onClick={() => select(first + i)}
              onDoubleClick={() => void locate(item.file,item.start)}>
              <span>{item.title} <small>{names[item.kind]}</small></span>
              <small>{item.file}{displayLine(view,item.file,item.start)}{item.dirty && ' · 未保存'}
                {item.state !== 'resolved' && ' · ' + stateText[item.state]}</small>
            </button>)}
          {end < matches.length && <button type="button" onClick={() => setLimit(n => n + 100)}>更多结果</button>}
        </div>
        {row && <section className="studio-symbol-detail" aria-label="定义和引用">
          <h3>{row.title}</h3>
          <p>{row.detail} {stateText[row.state]}{row.dirty && ' · 未保存'}</p>
          <div className="studio-dialog-actions">
            {view.files.has(row.file) && <button type="button" className="studio-primary" onClick={() => void locate(row.file,row.start)}>打开源码</button>}
            {target?.state === 'resolved' && target.file && <>
              {row.kind === 'edge' && <button type="button" onClick={() => void locate(target.file!,target.start!)}>转到定义</button>}
              {onGraph && <button type="button" onClick={() => onGraph(target)}>在图中查看</button>}
              {target.name && onRename && <button type="button" onClick={() => onRename(target)}>重命名…</button>}
            </>}
          </div>
          {row.state === 'resolved' && row.kind !== 'issue' && <>
            <h4>引用　{incoming.length}</h4>
            {incoming.slice(0,references).map(ref => <button className="studio-symbol-ref" type="button" key={ref.file + ':' + ref.start}
              onClick={() => void locate(ref.file,ref.start)}>
              引用 · {ref.file}{displayLine(view,ref.file,ref.start)} · [{ref.cmd}]{view.files.get(ref.file)?.dirty && ' · 未保存'}
            </button>)}
            {incoming.length > references && <button type="button" onClick={() => setReferences(n => n + 50)}>更多引用</button>}
          </>}
        </section>}
      </div>}
      {error && <p className="studio-error" role="alert">{error}</p>}
    </section>
  </div>
}
