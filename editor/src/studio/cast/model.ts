import type { Asset, CastLine, IndexedFile, IndexView } from '../../../professional/semantic-index.mjs'
import { collectChapters } from '../graph'
import { buildStoryGraph, nodeId } from '../storyGraph'

export type Row = { file:IndexedFile; line:CastLine }
export type Visit = {file:string;name:string|null}
type Reference = {file:IndexedFile; start:number; binding?:Asset; row?:Row; field?:'portrait'|'voice'}
export type Roster = ReturnType<typeof roster>

function add<T>(table:Map<string,T[]>, key:string, item:T) {
  if (!table.has(key)) table.set(key,[])
  table.get(key)!.push(item)
}

export function roster(view:IndexView) {
  const roles = new Map<string,Row[]>()
  const references = new Map<string,Reference[]>()
  const rows:Row[] = []
  const incomplete = [...view.errors.keys()]
  const unresolved:{file:IndexedFile;start:number;cmd:string}[] = []
  for (const [path,file] of view.files) {
    const data = file.data
    if (!data.cast || data.castIssue || data.issues.some(x => x.kind === 'limit' || x.kind === 'syntax')) incomplete.push(path)
    const consumed = new Set<number>()
    const opaque = new Set<number>()
    function skip(item:{start:number;cmd:string}) {
      if (opaque.has(item.start)) return
      opaque.add(item.start)
      unresolved.push({file,start:item.start,cmd:item.cmd})
    }
    for (const issue of data.issues) {
      if (['macro','unknown','lua'].includes(issue.kind)) skip(issue)
    }
    const byToken = new Map<number,Row>()
    for (const line of data.cast ?? []) {
      const row = {file,line}
      add(roles,line.speaker?.expected ?? '',row)
      rows.push(row)
      byToken.set(line.token,row)
      for (const field of ['portrait','voice'] as const) {
        const span = line[field]
        if (!span?.expected) continue
        consumed.add(span.start)
        if (line.opaque) { skip({start:span.start,cmd:line.cmd}); continue }
        const name = span.expected.replaceAll('\\','/')
        add(references,name,{file,start:span.start,row,field})
      }
    }
    for (const binding of data.assets) {
      if (consumed.has(binding.start)) continue
      const row = byToken.get(binding.token)
      if (binding.mode !== 'static' || row?.line.opaque) { skip(binding); continue }
      if (binding.cmd === 'csp' && binding.field === 'name' && row) {
        // The implicit assets/char/<name>.png is not a path literal.
        add(references,binding.path,{file,start:binding.start,row,field:'portrait'})
      } else add(references,binding.path,{file,start:binding.start,binding})
    }
  }
  return {roles,references,rows,incomplete,unresolved,unverified:unresolved.length}
}

export function statistics(view:IndexView, entry:string, visited?:readonly Visit[]) {
  const graph = buildStoryGraph(collectChapters()(view).fragments,entry)
  const played = new Set(visited?.map(item => nodeId(item.file,item.name ? '*' + item.name : null)))
  return {
    total:graph.nodes.length,
    reachable:graph.nodes.filter(node => node.reachable).length,
    uncertain:graph.nodes.filter(node => node.uncertain).length,
    visited:visited ? graph.nodes.filter(node => !node.ambiguous && played.has(node.id)).length : null,
    endings:graph.nodes.filter(node => node.reachable && node.ending).length,
  }
}
