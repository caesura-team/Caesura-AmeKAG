import { isKagFile } from '../lib/kagFiles'
import { useEffect, useMemo, useRef, useState } from 'react'
import { request, type StudioBridge, type StudioWorkspace } from './bridge'
import type { PositionedEdit } from './positionedEdits'
import { displaySource } from './sourceText'
import { buildStoryGraph, nodeId, type StoryEdge, type StoryFragment, type StoryNode } from './storyGraph'
import type { StoryIndex } from './navigation/useStoryIndex'
import { issueText, stateText } from './navigation/catalog'
import type { Propose } from './navigation/proposal'
import type { Edge, IndexView, Target } from '../../professional/semantic-index.mjs'
import { Board } from './graph/Board'
import { Composer, type Draft } from './graph/Composer'
import { revise, type Plan } from './graph/author'
import { collectChapters } from './graph'
import './graph/graph.css'

interface Props {
  bridge: StudioBridge
  project: StudioWorkspace
  buffers: ReadonlyMap<string, string>
  activePath?: string
  semantic?: StoryIndex
  initial?: Target
  onSymbols?: (target:Target) => void
  onPropose?: Propose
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
  bridge, project, buffers, activePath, onClose, onNavigate, onChangeSource,semantic,initial,onSymbols,onPropose,
}: Props) {
  const [legacy, setIndex] = useState<Index>()
  const view = semantic?.view
  const collect = useMemo(() => collectChapters(),[project.sessionId])
  const analyzed = useMemo(() => view && collect(view),[view,collect])
  const index = semantic?.supported ? analyzed : legacy
  const [generation, setGeneration] = useState(0)
  const [selected, setSelected] = useState<string>(() => initial?.file ? JSON.stringify([initial.file,
    initial.name ? '*' + initial.name : null]) : '')
  const [editError, setEditError] = useState<string>()
  const [editing,setEditing] = useState<{view:IndexView; id:string; draft:Draft}>()
  const currentDraft = useRef(editing)
  currentDraft.current = editing
  const inspector = useRef<HTMLElement>(null)

  useEffect(() => {
    const analyze = bridge.sceneBoundaries
    if (!analyze || semantic?.supported) return
    let superseded = false
    const loadGraph = async () => {
      const fragments: StoryFragment[] = []
      const sources = new Map<string, string>()
      const problems: string[] = []
      for (const path of project.documents.filter((file) => isKagFile(file))) {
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
  const chosen = graph.byId.get(selected) ?? graph.byId.get(nodeId(project.entry,null)) ?? graph.nodes[0]
  const chapter = chosen && analyzed?.chapters.get(chosen.path)
  const links = chosen ? graph.outgoing.get(chosen.id) ?? [] : []
  const incoming = chosen ? graph.incoming.get(chosen.id) ?? [] : []
  const assets = chosen ? chapter?.assets.get(chosen.label) ?? [] : []
  const draft = editing && editing.view === view && chosen?.id === editing.id ? editing.draft : undefined
  const available = (node:StoryNode) => !!view && !node.ambiguous && !view.errors.size &&
    (!!onPropose || activePath === node.path)
  const canEdit = chosen && available(chosen)
  const [limit,setLimit] = useState(40)
  useEffect(() => {
    setLimit(40)
    if (inspector.current) inspector.current.scrollTop = 0
  },[chosen?.id,editing])
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  },[])
  function choose(node:StoryNode) {
    setSelected(node.id)
    setEditing(undefined)
    setEditError(undefined)
  }
  function open(node:StoryNode,next:Draft) {
    if (!view || !available(node)) return
    choose(node)
    setEditing({view,id:node.id,draft:next})
  }
  function wire(from:StoryNode,to:StoryNode) {
    if (!view || !available(from) || to.ambiguous) {
      setEditError('请打开起始文稿并选择唯一的目标场景。')
      return
    }
    const direct = view.files.get(from.path)!.data.edges.filter(e =>
      e.from === from.label && (e.kind === 'jump' || e.kind === 'link') && !e.conditional)
    open(from,direct.length === 1 ? {mode:'revise',edge:direct[0],to} : {mode:'connect',to})
  }
  async function verify(plan:Plan) {
    if (!view || !semantic) throw new Error('请更新剧情图。')
    await Promise.all(plan.check.map(path => semantic.check(view,path)))
    if (!mounted.current || currentDraft.current !== editing || !semantic.current(view)) {
      throw new Error('剧本或选区已变化，请更新剧情图后重试。')
    }
  }
  async function preview(plan:Plan) {
    await verify(plan)
    if (onPropose) return onPropose(plan.title,plan.changes)
    const [change] = plan.changes
    if (plan.changes.length !== 1 || change.path !== activePath) throw new Error('请先打开需要编辑的剧本。')
    onChangeSource(change.path,change.source,change.edits)
  }
  async function locate(path: string, offset: number) {
    const source = index?.sources.get(path)
    if (source === undefined) return
    try {
      if (view && semantic) {
        await semantic.check(view,path)
        if (!mounted.current || !semantic.current(view)) return
      }
      onNavigate(path, source, offset)
    } catch (failure) {
      setEditError(failure instanceof Error ? failure.message : '位置已变化，请更新剧情图。')
    }
  }
  // Keep the original single-document shortcut as one Monaco undo step.
  async function retarget(link: StoryEdge, target: string, edge?:Edge) {
    const source = index?.sources.get(link.path)
    if (!link.edit || !target || source === undefined) return
    try {
      if (link.target === target || !localLabels.some(node => node.label === target)) {
        throw new Error('请选择当前章节已存在的另一个标签。')
      }
      if (view) {
        if (!edge || !chosen) throw new Error('连接已变化，请更新剧情图。')
        const plan = revise(view,chosen,edge,{path:link.path,label:target})
        await verify(plan)
        onChangeSource(link.path,source,plan.changes[0].edits)
      } else {
        const quote = link.edit.expected.match(/^["']/)?.[0] ?? ''
        onChangeSource(link.path, source, [{ ...link.edit, text:quote + target + quote }])
      }
      setEditError(undefined)
    } catch (failure) {
      setEditError(failure instanceof Error ? failure.message : '无法修改目标。')
    }
  }

  const localLabels = useMemo(() => graph.nodes.filter(node => node.path === activePath && node.label &&
    !node.ambiguous),[graph,activePath])
  const endings = useMemo(() => graph.nodes.filter(node => node.ending).length,[graph])

  return (
    <div className="studio-dialog-backdrop">
      <section className="studio-dialog studio-graph" role="dialog" aria-modal="true" aria-labelledby="studio-graph-title"
        onKeyDown={event => { if (event.key === 'Escape') { if (draft) setEditing(undefined); else onClose() } }}>
        <header>
          <h2 id="studio-graph-title">剧情图</h2>
          {index && <span>{index.fragments.length} 章 · {graph.nodes.length} 个节点 · {graph.edges.length} 条连接
            {view && ' · ' + endings + ' 个结束节点'}</span>}
          <div className="studio-dialog-actions">
            <button type="button" onClick={() => {
              setEditError(undefined)
              setEditing(undefined)
              if (semantic?.supported) semantic.refresh()
              else { setIndex(undefined); setGeneration(value => value + 1) }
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
                <ul>{index.problems.map(problem => <li key={problem}>{problem}</li>)}</ul>
              </details>
            )}
            {!chosen ? <p>没有可显示的场景。</p> :
              <div className="scene-map-workspace">
                <Board key={project.projectId} project={project.projectId} graph={graph} chosen={chosen}
                  view={view} select={choose} locate={node => void locate(node.path,node.offset)}
                  link={view && !view.errors.size ? wire : undefined}
                  create={canEdit ? () => open(chosen,{mode:'create'}) : undefined} />
                <section className="studio-graph-links" aria-label="场景连接" ref={inspector}>
                  <div className="scene-map-heading">
                    <strong>{chosen.label ?? '入口'}</strong>
                    <span>{chosen.path}</span>
                  </div>
                  {draft && view ? <Composer key={chosen.id + draft.mode} from={chosen} view={view} draft={draft}
                    allowGroup={!!onPropose} cancel={() => setEditing(undefined)} preview={preview} /> : <>
                    <div className="scene-map-actions">
                      <button type="button" onClick={() => locate(chosen.path, chosen.offset)}>定位 {chosen.label ?? '入口'}</button>
                      {view && onSymbols && <button type="button" onClick={() => onSymbols({
                        file:chosen.path,name:chosen.label?.slice(1) ?? null,state:chosen.ambiguous ? 'ambiguous' : 'resolved',start:chosen.offset,
                      })}>查看引用</button>}
                      {canEdit && <button type="button" onClick={() => open(chosen,{mode:'connect'})}>添加连接</button>}
                    </div>
                    {view && <p className="scene-map-summary">
                      {{exit:'存在已知结局路径',unknown:'部分路径需运行确认',closed:'未找到静态结局路径'}[chosen.exit]}
                      {chosen.exit === 'exit' && chosen.uncertain && '，另有分支待确认'}
                      {chosen.cycle && ' · 循环'}
                    </p>}
                    {!chosen.reachable && <p>从工程入口未发现静态路径。</p>}
                    {chosen.ambiguous && <p className="studio-warning">同章存在重名标签，请从源码处理。</p>}
                    {view?.files.get(chosen.path)?.data.issues.filter(issue => issue.from === chosen.label)
                      .slice(0,12).map(issue => <button type="button" key={issue.kind + issue.start}
                        onClick={() => locate(chosen.path,issue.start)}>查看{issueText[issue.kind] ?? '问题'} · {issue.cmd}</button>)}
                    {links.slice(0,limit).map((link, i) => {
                      const edge = chapter?.edges.get(link.offset)
                      const editable = link.edit && edge && canEdit && link.kind !== 'next'
                      return <div className="studio-graph-link" key={link.offset + ':' + i}>
                        <span>
                          {kinds[link.kind]} → {link.target || '空目标'}
                          {link.state === 'missing' && <strong className="studio-error"> · 找不到目标</strong>}
                          {link.state === 'dynamic' && <strong className="studio-warning"> · 运行时确定</strong>}
                          {['ambiguous','invalid','unreadable'].includes(link.state) &&
                            <strong className="studio-warning"> · {stateText[link.state]}</strong>}
                        </span>
                        {edge?.caption && <span>{edge.caption.expected}</span>}
                        {edge?.condition?.expected && <code>条件 {edge.condition.expected}</code>}
                        <button type="button" onClick={() => locate(link.path, link.offset)}>查看源位置</button>
                        {link.to && <button type="button" onClick={() => choose(graph.byId.get(link.to!)!)}>查看目标</button>}
                        {editable && <>
                          <button type="button" onClick={() => open(chosen,{mode:'revise',edge})}>
                            {link.kind === 'choice' ? '修改选项' : '修改连接'}
                          </button>
                          <button type="button" onClick={() => open(chosen,{mode:'disconnect',edge})}>断开</button>
                        </>}
                        {link.edit && link.path === activePath && link.kind !== 'link' && (!view || !view.errors.size) &&
                          !chosen.ambiguous && (
                          <form onSubmit={event => {
                            event.preventDefault()
                            const target = new FormData(event.currentTarget).get('target')
                            if (typeof target === 'string') void retarget(link,target,edge)
                          }}>
                            {localLabels.length > 120 ? <input name="target" aria-label="新目标"
                              required placeholder="输入本章的 *标签" /> : <select name="target" aria-label="新目标" defaultValue="" required>
                              <option value="">选择新目标</option>
                              {localLabels.filter(node => node.label !== link.target)
                                .map(node => <option key={node.id} value={node.label ?? ''}>{node.label}</option>)}
                            </select>}
                            <button type="submit">应用跳转</button>
                          </form>
                        )}
                      </div>
                    })}
                    {incoming.length > 0 && <details>
                      <summary>连入此处 · {incoming.length}</summary>
                      {incoming.slice(0,limit).map(edge => <button type="button" key={edge.from + ':' + edge.offset}
                        onClick={() => choose(graph.byId.get(edge.from)!)}>
                        {graph.byId.get(edge.from)?.label ?? '入口'} · {edge.path}
                      </button>)}
                    </details>}
                    {assets.length > 0 && <details>
                      <summary>使用素材 · {assets.length}</summary>
                      {assets.slice(0,limit).map(asset => <button type="button" key={asset.start + asset.field}
                        onClick={() => locate(chosen.path,asset.start)}>
                        {asset.path} · {asset.mode === 'static' ? (view?.media.get(asset.path)?.size ?? 0) + ' 处引用' : '待确认'}
                      </button>)}
                    </details>}
                    {Math.max(incoming.length,assets.length,links.length) > limit &&
                      <button type="button" onClick={() => setLimit(value => value + 40)}>显示更多</button>}
                  </>}
                  {editError && <p role="alert" className="studio-error">{editError}</p>}
                </section>
              </div>}
          </>
        )}
      </section>
    </div>
  )
}
