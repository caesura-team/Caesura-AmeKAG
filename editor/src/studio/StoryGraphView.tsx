import { useEffect, useMemo, useRef, useState } from 'react'
import { useSystemAppearance } from './appearance'
import { request, type StudioBridge, type StudioWorkspace } from './bridge'
import type { PositionedEdit } from './positionedEdits'
import { displaySource } from './sourceText'
import { buildStoryGraph, type StoryEdge, type StoryFragment } from './storyGraph'
import type { StoryIndex } from './navigation/useStoryIndex'
import { graphInput, stateText } from './navigation/catalog'
import type { Target } from '../../professional/semantic-index.mjs'

interface Props {
  bridge: StudioBridge
  project: StudioWorkspace
  buffers: ReadonlyMap<string, string>
  activePath?: string
  semantic?: StoryIndex
  initial?: Target
  onSymbols?: (target:Target) => void
  onClose: () => void
  onNavigate: (path: string, source: string, offset: number) => void
  onChangeSource: (path: string, source: string, edits: readonly PositionedEdit[]) => void
}

interface Index {
  fragments: StoryFragment[]
  sources: Map<string, string>
  problems: string[]
}

const kinds = { next: '继续', jump: '跳转', call: '调用', choice: '选项', link:'链接' }

export function StoryGraphView({
  bridge, project, buffers, activePath, onClose, onNavigate, onChangeSource,semantic,initial,onSymbols,
}: Props) {
  const [legacy, setIndex] = useState<Index>()
  const view = semantic?.view
  const index = useMemo(() => semantic?.supported ? view && graphInput(view) : legacy,[semantic?.supported,view,legacy])
  const [generation, setGeneration] = useState(0)
  const [selected, setSelected] = useState<string>(() => initial?.file ? JSON.stringify([initial.file,
    initial.name ? '*' + initial.name : null]) : '')
  const [editError, setEditError] = useState<string>()

  useEffect(() => {
    const analyze = bridge.sceneBoundaries
    if (!analyze || semantic?.supported) return
    let superseded = false
    const loadGraph = async () => {
      const fragments: StoryFragment[] = []
      const sources = new Map<string, string>()
      const problems: string[] = []
      for (const path of project.documents.filter((file) => file.toLowerCase().endsWith('.ks'))) {
        if (superseded) return
        let source = buffers.get(path)
        if (source === undefined) {
          const read = await request(() => bridge.readDocument(project.sessionId, path))
          if (!read.ok) {
            problems.push(path + ' · ' + read.error.message)
            continue
          }
          source = displaySource(read.value.text)
        }
        if (superseded) return
        const text = source
        const result = await request(() => analyze(project.sessionId, { path, text }))
        if (result.ok && result.value.graph) {
          sources.set(path, source)
          fragments.push({ path, ...result.value.graph })
        } else {
          problems.push(path + ' · ' + (result.ok ? '缺少剧情图数据。' : result.error.message))
        }
      }
      if (!superseded) setIndex({ fragments, sources, problems })
    }
    void loadGraph()
    return () => { superseded = true }
  }, [bridge, project, buffers, generation, semantic?.supported])

  const graph = useMemo(() => buildStoryGraph(index?.fragments ?? [], project.entry), [index, project.entry])
  const chosen = graph.nodes.find((node) => node.id === selected) ?? graph.nodes.find((node) => node.path === project.entry)
  const links = graph.edges.filter((edge) => edge.from === chosen?.id)
  const board = useRef<HTMLDivElement>(null)
  const appearance = useSystemAppearance()
  const canvas = useRef<HTMLCanvasElement>(null)
  const cards = useRef(new Map<string, HTMLButtonElement>())

  useEffect(() => {
    const surface = canvas.current
    const layout = board.current
    if (!surface || !layout) return
    const redraw = () => {
      const rect = layout.getBoundingClientRect()
      const factor = window.devicePixelRatio || 1
      // The graph scrolls within the dialog. Avoid allocating an unbounded
      // canvas for a giant file, while keeping its cards and links usable.
      const width = Math.min(rect.width, 4096)
      const height = Math.min(rect.height, 4096)
      surface.width = Math.round(width * factor)
      surface.height = Math.round(height * factor)
      surface.style.width = width + 'px'
      surface.style.height = height + 'px'
      const context = surface.getContext('2d')
      if (!context) return
      context.scale(factor, factor)
      context.lineWidth = 1.5
      context.strokeStyle = getComputedStyle(surface).getPropertyValue('--fg-dim').trim() ||
        (appearance === 'light' ? '#616169' : '#b5b5bc')
      for (const edge of graph.edges) {
        if (!edge.to) continue
        const a = cards.current.get(edge.from)?.getBoundingClientRect()
        const b = cards.current.get(edge.to)?.getBoundingClientRect()
        if (!a || !b) continue
        const x1 = a.right - rect.left
        const y1 = a.top + a.height / 2 - rect.top
        const y2 = b.top + b.height / 2 - rect.top
        const x2 = (b.left >= a.right ? b.left : b.right) - rect.left
        const bend = Math.max(22, Math.abs(x2 - x1) / 2)
        context.beginPath()
        context.moveTo(x1, y1)
        if (edge.from === edge.to) {
          context.bezierCurveTo(x1 + bend, y1 - 14, x1 + bend, y1 + 14, x1, y1 + 8)
        } else {
          const endBend = b.left >= a.right ? x2 - bend : x2 + bend
          context.bezierCurveTo(x1 + bend, y1, endBend, y2, x2, y2)
        }
        context.stroke()
      }
    }
    redraw()
    const observer = new ResizeObserver(redraw)
    observer.observe(layout)
    return () => observer.disconnect()
  }, [graph, appearance])

  async function locate(path: string, offset: number) {
    const source = index?.sources.get(path)
    if (source === undefined) return
    try {
      if (view && semantic) {
        await semantic.check(view,path)
        if (!semantic.current(view)) return
      }
      onNavigate(path, source, offset)
    } catch (failure) {
      setEditError(failure instanceof Error ? failure.message : '位置已变化，请更新剧情图。')
    }
  }

  function retarget(link: StoryEdge, target: string) {
    const source = index?.sources.get(link.path)
    if (!link.edit || !target || source === undefined) return
    const quote = link.edit.expected.match(/^["']/)?.[0] ?? ''
    try {
      onChangeSource(link.path, source, [{ ...link.edit, text: quote + target + quote }])
      setEditError(undefined)
    } catch (failure) {
      setEditError(failure instanceof Error ? failure.message : '无法修改目标。')
    }
  }

  return (
    <div className="studio-dialog-backdrop">
      <section className="studio-dialog studio-graph" role="dialog" aria-modal="true" aria-labelledby="studio-graph-title"
        onKeyDown={(event) => { if (event.key === 'Escape') onClose() }}>
        <header>
          <h2 id="studio-graph-title">剧情图</h2>
          <div className="studio-dialog-actions">
            <button type="button" onClick={() => {
              setEditError(undefined)
              if (semantic?.supported) semantic.refresh()
              else { setIndex(undefined); setGeneration((value) => value + 1) }
            }}>更新</button>
            <button type="button" autoFocus onClick={onClose}>返回编辑器</button>
          </div>
        </header>
        {!index ? <p role="status">{semantic?.error ?? '正在分析工程剧本…'}
          {semantic?.progress && '　' + semantic.progress.completed + ' / ' + semantic.progress.total}</p> : (
          <>
            {index.problems.length > 0 && (
              <details className="studio-warning">
                <summary>{index.problems.length} 个剧本未能分析</summary>
                <ul>{index.problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>
              </details>
            )}
            <div className="studio-graph-scroll">
              <div className="studio-graph-board" ref={board}>
                <canvas ref={canvas} aria-hidden="true" />
                {graph.columns.map((column, depth) => (
                  <section key={depth}>
                    {column.map((node) => (
                      <button type="button" key={node.id} aria-pressed={chosen?.id === node.id}
                        title={node.path} data-reachable={node.reachable}
                        ref={(element) => {
                          if (element) cards.current.set(node.id, element)
                          else cards.current.delete(node.id)
                        }}
                        onClick={() => setSelected(node.id)}
                        onDoubleClick={() => locate(node.path, node.offset)}>
                        <strong>{node.label ?? '入口'}</strong>
                        <span>{node.path}{view?.files.get(node.path)?.dirty && ' · 未保存'}{node.cycle ? ' · 循环' : ''}</span>
                      </button>
                    ))}
                  </section>
                ))}
              </div>
            </div>
            {chosen && (
              <section className="studio-graph-links" aria-label="场景连接">
                <button type="button" onClick={() => locate(chosen.path, chosen.offset)}>定位 {chosen.label ?? '入口'}</button>
                {view && onSymbols && <button type="button" onClick={() => onSymbols({
                  file:chosen.path, name:chosen.label?.slice(1) ?? null, state:'resolved', start:chosen.offset,
                })}>查看引用</button>}
                {view && <span>　{{ exit:'存在已知结局路径',unknown:'部分路径需运行确认',closed:'未找到静态结局路径' }[chosen.exit]}</span>}
                {!chosen.reachable && <p>从工程入口未发现静态路径。</p>}
                {links.map((link, index) => (
                  <div className="studio-graph-link" key={link.offset + ':' + index}>
                    <span>
                      {kinds[link.kind]} → {link.target || '空目标'}
                      {link.state === 'missing' && <strong className="studio-error"> · 找不到目标</strong>}
                      {link.state === 'dynamic' && <strong className="studio-warning"> · 运行时确定</strong>}
                      {['ambiguous','invalid','unreadable'].includes(link.state) &&
                        <strong className="studio-warning"> · {stateText[link.state]}</strong>}
                    </span>
                    <button type="button" onClick={() => locate(link.path, link.offset)}>查看源位置</button>
                    {link.to && <button type="button" onClick={() => setSelected(link.to!)}>查看目标</button>}
                    {link.edit && link.path === activePath && link.kind !== 'link' && (!view || !view.errors.size) && (
                      <form onSubmit={(event) => {
                        event.preventDefault()
                        const target = new FormData(event.currentTarget).get('target')
                        if (typeof target === 'string') retarget(link, target)
                      }}>
                        <select name="target" aria-label="新目标" defaultValue="" required>
                          <option value="">选择新目标</option>
                          {graph.nodes.filter((node) => node.path === link.path && node.label && node.label !== link.target)
                            .map((node) => <option key={node.id} value={node.label ?? ''}>{node.label}</option>)}
                        </select>
                        <button type="submit">应用跳转</button>
                      </form>
                    )}
                  </div>
                ))}
                {editError && <p role="alert" className="studio-error">{editError}</p>}
              </section>
            )}
          </>
        )}
      </section>
    </div>
  )
}
