import { useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import type { IndexView } from '../../../professional/semantic-index.mjs'
import { nodeId, type StoryGraph, type StoryNode } from '../storyGraph'
import { arrange, cardHeight, cardWidth, inViewport, moved, readLayout, saveLayout, type Point, type Viewport } from './layout'

interface Props {
  project:string
  graph:StoryGraph
  chosen:StoryNode
  view?:IndexView
  select:(node:StoryNode) => void
  locate:(node:StoryNode) => void
  link?:(from:StoryNode,to:StoryNode) => void
  create?:() => void
}

const title = (node:StoryNode) => node.label ?? '入口'
type Drag = {mode:'move'|'link'; id:string; offset:Point}
const visible = (view:Viewport, {x,y}:Point) =>
  view.x <= x && x + cardWidth <= view.x + view.width && view.y <= y && y + cardHeight <= view.y + view.height

export function Board({project, graph, chosen, view, select, locate, link, create}:Props) {
  const [pins,setPins] = useState(() => readLayout(project))
  const [folded,setFolded] = useState(new Set<string>())
  const [query,setQuery] = useState('')
  const [origin,setOrigin] = useState<string>()
  const [cursor,setCursor] = useState<Point>()
  const [volatile,setVolatile] = useState(false)
  const [rect,setRect] = useState<Viewport>({x:0,y:0,width:900,height:420})
  const scroller = useRef<HTMLDivElement>(null)
  const arrow = useId()
  const board = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag>()
  const layout = useMemo(() => arrange(graph,folded,pins),[graph,folded,pins])
  const viewport = useMemo(() => inViewport(layout,rect),[layout,rect])
  const chapters = useMemo(() => graph.nodes.filter(node => !node.label),[graph])
  const found = useMemo(() => {
    const term = query.trim().toLowerCase()
    if (!term) return []
    const matches:StoryNode[] = []
    for (const node of graph.nodes) {
      if (title(node).toLowerCase() === term) matches.unshift(node)
      else if (matches.length < 20 && (title(node) + ' ' + node.path).toLowerCase().includes(term)) matches.push(node)
    }
    return matches.slice(0,20)
  },[query,graph])

  function measure() {
    const el = scroller.current
    if (el) setRect({x:el.scrollLeft,y:el.scrollTop,width:el.clientWidth || 900,height:el.clientHeight || 420})
  }
  useLayoutEffect(() => {
    const observer = new ResizeObserver(measure)
    observer.observe(scroller.current!)
    measure()
    return () => observer.disconnect()
  },[])

  function reveal(id:string, center=false) {
    const card = layout.positions.get(id), el = scroller.current
    if (!card || !el || (!center && visible(rect,card))) return
    el.scrollLeft = Math.max(0,card.x - (rect.width-cardWidth)/2)
    el.scrollTop = Math.max(0,card.y - (rect.height-cardHeight)/2)
    measure()
  }
  useLayoutEffect(() => {
    if (chosen.label && folded.has(chosen.path)) {
      const next = new Set(folded)
      next.delete(chosen.path)
      setFolded(next)
    } else reveal(chosen.id)
  },[chosen.id,layout])

  function place(id:string, point?:Point) {
    const next = new Map(pins)
    next.delete(id)
    if (point) next.set(id,point)
    setPins(next)
    setVolatile(!saveLayout(project,next))
  }
  function cancel() {
    drag.current = undefined
    setCursor(undefined)
    setOrigin(undefined)
  }
  function choose(node:StoryNode) {
    setQuery('')
    const start = origin && graph.byId.get(origin)
    if (start && link) {
      cancel()
      link(start,node)
    } else {
      select(node)
      reveal(node.id)
    }
  }
  function toggleFold() {
    const next = new Set(folded)
    if (next.has(chosen.path)) next.delete(chosen.path)
    else {
      next.add(chosen.path)
      select(graph.byId.get(nodeId(chosen.path,null))!)
    }
    setFolded(next)
  }
  function dragStart(event:DragEvent, id:string, mode:Drag['mode']) {
    const box = event.currentTarget.getBoundingClientRect()
    drag.current = {id,mode,offset:{x:event.clientX-box.left,y:event.clientY-box.top}}
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = mode === 'move' ? 'move' : 'link'
      event.dataTransfer.setData('application/x-caesura-graph',mode)
    }
    setOrigin(mode === 'link' ? id : undefined)
  }
  function pointer(event:DragEvent) {
    const box = board.current!.getBoundingClientRect()
    return {x:event.clientX-box.left,y:event.clientY-box.top}
  }
  function drop(event:DragEvent) {
    const active = drag.current
    if (!active) return
    event.preventDefault()
    const from = graph.byId.get(active.id)
    cancel()
    if (!from) return
    if (active.mode === 'move') {
      const p = pointer(event)
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return
      select(from)
      place(active.id,moved(p.x - active.offset.x,p.y - active.offset.y))
    } else {
      const id = (event.target as HTMLElement).closest<HTMLElement>('[data-scene]')?.dataset.scene
      const to = id && graph.byId.get(id)
      if (to) link?.(from,to)
    }
  }

  const linking = origin ? layout.positions.get(origin) : undefined
  return <div className="scene-map" onKeyDown={event => {
    if (event.key === 'Escape' && (origin || query)) { event.stopPropagation(); cancel(); setQuery('') }
  }}>
    <div className="scene-map-tools">
      <div className="scene-map-search">
        <input type="search" placeholder="搜索场景或章节" aria-label="搜索场景或章节" value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && found[0]) { e.preventDefault(); choose(found[0]) } }} />
        {query.trim() && <div className="scene-map-found">
          {found.length === 0 && <span>没有匹配的场景</span>}
          {found.map(node => <button type="button" key={node.id} onClick={() => choose(node)}>
            {title(node)} · {node.path}
          </button>)}
        </div>}
      </div>
      <select aria-label="跳到章节" value={chosen.path} onChange={e => {
        const node = graph.byId.get(nodeId(e.target.value,null))
        if (node) choose(node)
      }}>
        {chapters.map(node => <option key={node.id} value={node.path}>{node.path}</option>)}
      </select>
      <button type="button" onClick={toggleFold}>{folded.has(chosen.path) ? '展开本章' : '折叠本章'}</button>
      <button type="button" onClick={() => reveal(chosen.id,true)}>居中</button>
      {pins.has(chosen.id) && <button type="button" onClick={() => place(chosen.id)}>取消固定</button>}
      {create && <button type="button" onClick={create}>新建场景</button>}
    </div>
    <div className="studio-graph-scroll" onScroll={measure} ref={scroller}>
      <div className="studio-graph-board" ref={board} style={{width:layout.width,height:layout.height}}
        onDragOver={e => {
          if (!drag.current) return
          e.preventDefault()
          if (drag.current.mode === 'link') setCursor(pointer(e))
        }} onDrop={drop} onDragEnd={cancel}>
        <svg aria-hidden="true" className="scene-map-lines" width={rect.width} height={rect.height}
          style={{left:rect.x,top:rect.y}} viewBox={[rect.x,rect.y,rect.width,rect.height].join(' ')}>
          <defs>
            <marker id={arrow} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
              <polygon points="0,0 10,5 0,10" stroke="none" fill="var(--fg-dim)" />
            </marker>
          </defs>
          {viewport.lines.map(({from:a,to:b}) => {
            const x1 = a.x + cardWidth, y1 = a.y + cardHeight/2, y2 = b.y + cardHeight/2
            const x2 = b.x >= x1 ? b.x : b.x + cardWidth
            const bend = x2 > x1 ? Math.min(160,(x2-x1)/2) : 40
            const d = a === b ? ['M',x1,y1,'c',42,-32,42,32,0,10] :
              ['M',x1,y1,'C',x1+bend,y1,x2+(x2>x1?-bend:bend),y2,x2,y2]
            return <path key={a.node.id+'→'+b.node.id} d={d.join(' ')} markerEnd={'url(#' + arrow + ')'}
              data-highlight={chosen === a.node || chosen === b.node} />
          })}
          {linking && cursor && <path data-highlight="true" strokeDasharray="5 4"
            d={['M',linking.x+cardWidth,linking.y+cardHeight/2,'L',cursor.x,cursor.y].join(' ')} />}
        </svg>
        {viewport.cards.map(({node,x,y}) => (
          <div key={node.id} data-scene={node.id} className="scene-map-card"
            style={{left:x,top:y,width:cardWidth,height:cardHeight}}>
            <button type="button" draggable aria-pressed={chosen.id === node.id} data-reachable={node.reachable}
              aria-label={title(node) + ' · ' + node.path + (node.ambiguous ? ' · 重名' : '')}
              className="scene-map-body" data-ending={node.ending} title={node.path}
              onClick={() => choose(node)} onDoubleClick={() => locate(node)}
              onDragStart={e => dragStart(e,node.id,'move')}
              onKeyDown={e => {
                if (e.altKey && e.key.startsWith('Arrow')) {
                  e.preventDefault()
                  select(node)
                  place(node.id,moved(x + (e.key === 'ArrowRight' ? 22 : e.key === 'ArrowLeft' ? -22 : 0),
                    y + (e.key === 'ArrowDown' ? 22 : e.key === 'ArrowUp' ? -22 : 0)))
                }
              }}>
              <strong>{title(node)}</strong>
              <span>{node.path}{view?.files.get(node.path)?.dirty && ' · 未保存'}</span>
              <small>{folded.has(node.path) ? '章节已折叠' : node.ambiguous ? '重名' : node.ending ? '结束' :
                node.cycle ? '循环' : node.uncertain ? '待确认' : node.label ? '场景' : '章节'}
                {pins.has(node.id) && ' · 已固定'}</small>
            </button>
            {link && !node.ambiguous && !folded.has(node.path) && <button type="button" draggable
              className="scene-map-port" aria-label={'从 ' + title(node) + ' 连线'} title="拖到目标，或单击后选择场景"
              aria-pressed={origin === node.id}
              onDragStart={e => dragStart(e,node.id,'link')}
              onClick={() => setOrigin(origin === node.id ? undefined : node.id)}>→</button>}
          </div>
        ))}
      </div>
    </div>
    <div className="scene-map-status" role="status">
      {linking ? <>从 {title(linking.node)} 连到另一个场景，可搜索目标 <button type="button" onClick={cancel}>取消连线</button></> :
        <>拖动场景或按 Alt + 方向键固定位置{link && ' · 从箭头拖线，或单击箭头再选目标'}</>}
      {volatile && ' · 位置仅在当前窗口保留'}
    </div>
  </div>
}
