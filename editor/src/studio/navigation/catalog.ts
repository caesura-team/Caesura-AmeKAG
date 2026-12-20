import type { Edge, IndexedFile, IndexView, ResolutionState, Target } from '../../../professional/semantic-index.mjs'
import type { StoryFragment } from '../storyGraph'
import { sourceCoordinates } from './snapshot'

export const stateText: Record<ResolutionState, string> = {
  resolved:'已定位', dynamic:'动态', ambiguous:'歧义', missing:'缺失', invalid:'无效', unreadable:'读取失败',
}
export const issueText: Record<string, string> = {
  macro:'宏', lua:'内嵌 Lua', syntax:'语法不完整', unknown:'未知指令', limit:'超过分析上限', duplicate:'重复定义',
  dynamic:'动态引用', invalid:'无效路径',
}
const offsets = new WeakMap<IndexedFile, ReturnType<typeof sourceCoordinates>>()
export function coordinates(file: IndexedFile) {
  if (!offsets.has(file)) offsets.set(file, sourceCoordinates(file.raw))
  return offsets.get(file)!
}

// The service reports UTF-8 spans around the bare name. A graph retarget
// replaces the complete target literal inside its original quotes.
export function targetEdit(item: IndexedFile, edge: Edge) {
  if (edge.kind === 'next' || (edge.mode !== 'label' && edge.mode !== 'file')) return
  const expected = edge.target
  const start = edge.end - new TextEncoder().encode(expected).length
  if (start < 0 || !expected || edge.end > item.bytes) return
  const at = coordinates(item)
  if (item.source.slice(at.units(start), at.units(edge.end)) === expected) return { start, end:edge.end, expected }
}

export function graphInput(view: IndexView) {
  const fragments: StoryFragment[] = []
  const sources = new Map<string, string>()
  for (const [path, item] of view.files) {
    sources.set(path, item.source)
    const data = item.data
    fragments.push({
      path,
      scenes: [{ label:null, offset:0 }, ...data.definitions.map(label => ({label:'*' + label.name,offset:label.start}))],
      exits: data.exits.filter(e => e.cmd !== 'return').map(e => e.from),
      unknown: [...data.issues.map(issue => issue.from), ...data.exits.filter(e => e.cmd === 'return').map(e => e.from)],
      links: data.edges.map(edge => ({
        from: edge.from, kind: edge.kind, target: edge.target, offset:edge.start,
        resolution: view.resolve(path,edge), edit:targetEdit(item,edge),
      })),
    })
  }
  return { fragments, sources, problems:[...view.errors].map(([path, message]) => path + ' · ' + message) }
}

export type Row = {
  file: string; dirty: boolean; start: number; title: string
  kind: 'chapter' | 'label' | 'edge' | 'asset' | 'issue'
  state: ResolutionState
  target?: Target
  detail?: string
}
export function catalog(view: IndexView) {
  const rows: Row[] = []
  for (const [file,item] of view.files) {
    const base = { file, dirty:item.dirty }
    rows.push({ ...base,kind:'chapter',start:0,title:file.split('/').at(-1)!,state:'resolved',
      target:{ file, name:null, start:0, end:0, state:'resolved' } })
    for (const def of item.data.definitions) {
      const state = item.labels.get(def.name)?.length === 1 ? 'resolved' : 'ambiguous'
      rows.push({ ...base, start:def.start,kind:'label', title:'*' + def.name,state,
        target:{ file,name:def.name,start:def.start,end:def.end,state } })
    }
    for (const edge of item.data.edges) {
      if (edge.kind === 'next') continue
      const target = view.resolve(file,edge)
      rows.push({ ...base, start:edge.start, kind:'edge', title:edge.target || edge.expected || edge.cmd,
        detail:edge.from ?? '入口',state:target.state,target })
    }
    for (const asset of item.data.assets) rows.push({ ...base, start:asset.start,kind:'asset',
      title:asset.path || asset.expected,detail:asset.cmd,state:asset.mode === 'static' ? 'resolved' : asset.mode })
    const at = new Set(item.data.edges.map(edge => edge.start))
    for (const issue of item.data.issues) {
      if (issue.kind === 'dynamic' || issue.kind === 'invalid') {
        if (at.has(issue.start)) continue
      }
      rows.push({ ...base, start:issue.start,kind:'issue',title:issueText[issue.kind] ?? issue.kind,detail:issue.cmd,
        state:issue.kind === 'duplicate' ? 'ambiguous' : ['invalid','syntax'].includes(issue.kind) ? 'invalid'
          : issue.kind === 'limit' ? 'unreadable' : 'dynamic' })
    }
  }
  for (const [file,detail] of view.errors) rows.push({ file,detail,dirty:false,start:0,title:file,kind:'issue',state:'unreadable' })
  return rows
}

export function symbolAt(view:IndexView, file:string, byte:number): Target|undefined {
  const item = view.files.get(file)
  if (!item) return
  const def = item.data.definitions.find(d => d.start - 1 <= byte && byte <= d.end)
  if (def) return { file,name:def.name,start:def.start,end:def.end,
    state:item.labels.get(def.name)?.length === 1 ? 'resolved' : 'ambiguous' }
  const edge = item.data.edges.find(e => e.kind !== 'next' &&
    e.start - Number(e.mode === 'label') <= byte && byte <= e.end)
  if (edge) return view.resolve(file,edge)
  const qualified = item.data.edges.find(e => e.path && e.mode === 'label' && byte < e.start && byte >= (targetEdit(item,e)?.start ?? e.start))
  if (qualified) return view.resolve(file,qualified)
}
