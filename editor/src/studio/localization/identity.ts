import type { CastLine, IndexedFile, IndexView, Param, Span } from '../../../professional/semantic-index.mjs'
import { coordinates } from '../navigation/catalog'
import type { SourceProposal } from '../navigation/proposal'
import { planSourceEdits, type PositionedEdit } from '../positionedEdits'
import { quoted } from '../sceneActions'
import { replace } from '../graph/author'

export interface Line {
  file:IndexedFile
  span:Span
  id?:Param
  cast?:CastLine
  text:string
  location:string
  locked:boolean
}
export const validId = (value:string) => /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value)
const expired = () => new Error('台词范围或文件版本已变化，请更新索引。')

export function chapterBatches<T>(rows:readonly T[],path:(row:T) => string):T[][] {
  const groups:T[][] = []
  const index = new Map<string,number>()
  for (const row of rows) {
    const key = path(row)
    if (!index.has(key)) index.set(key,Math.floor(index.size/50))
    const at = index.get(key)!
    ;(groups[at] ??= []).push(row)
  }
  return groups
}

export function collectLines(view:IndexView) {
  const rows:Line[] = []
  const groups = new Map<string,Line[]>()
  const incomplete = [...view.errors.keys()]
  for (const file of view.files.values()) {
    const data = file.data
    if (!data.cast || data.issues.some(issue => issue.kind === 'limit' || issue.kind === 'syntax')) incomplete.push(file.file)
    const macros = new Set<number>()
    let depth = 0
    for (const token of data.tokens) {
      if (token.cmd === 'macro') depth++
      if (depth > 0) macros.add(token.token)
      if (token.cmd === 'endmacro') depth--
    }
    const add = (row:Span, text?:string, id?:Param, cast?:CastLine) => {
      const span = data.tokens[row.token-1]
      if (!span || (!text && !id)) return
      const locked = !text || macros.has(span.token) || /\$\{|%\w+%/.test(text) ||
        (!!cast?.opaque && cast.text?.field !== 'raw')
      const item = {file,span,cast,id,text:text ?? '',locked,
        location:file.file + ' · 第 ' + coordinates(file).position(span.start).line + ' 行'}
      rows.push(item)
      if (id) {
        if (!groups.has(id.expected)) groups.set(id.expected,[])
        groups.get(id.expected)!.push(item)
      }
    }
    for (const line of data.cast ?? []) {
      if (line.cmd === 'ch' || line.cmd === 'text') add(line,line.text?.expected,line.lineId,line)
    }
    for (const edge of data.edges) if (edge.kind === 'choice') add(edge,edge.caption?.expected,edge.lineId)
  }
  const duplicates = new Map([...groups].filter(([,items]) => items.length > 1))
  const invalid = rows.filter(row => row.id && !validId(row.id.expected))
  const pending = rows.filter(row => !row.id && !row.locked)
  return {rows,duplicates,invalid,incomplete,pending,groups}
}

export function plans(view:IndexView,items:{row:Line; edit:PositionedEdit}[]):SourceProposal[] {
  const groups = new Map<IndexedFile,PositionedEdit[]>()
  for (const {row,edit} of items) {
    if (view.files.get(row.file.file) !== row.file || row.file.data.tokens[row.span.token-1] !== row.span ||
      row.locked || edit.start < row.span.start || edit.end > row.span.end) throw expired()
    if (!groups.has(row.file)) groups.set(row.file,[])
    groups.get(row.file)!.push(edit)
  }
  if (!groups.size) throw new Error('没有可应用的修改。')
  if (groups.size>50) throw new Error('请按章节分批，每次最多处理 50 个文件。')
  return [...groups].map(([file,edits]) => {
    planSourceEdits(file.source,edits)
    return {path:file.file,source:file.source,edits}
  })
}

export function addValue(row:Line,key:string,value:string):PositionedEdit {
  const {file,span} = row
  const at = coordinates(file)
  if (file.source[at.units(span.start)] !== '[' || file.source[at.units(span.end)-1] !== ']') throw expired()
  return {start:span.end-1,end:span.end-1,expected:'',text:' ' + key + '=' + quoted(value)}
}

function newId(existing:Set<string>) {
  const id = 'ln_' + crypto.randomUUID().replaceAll('-','')
  if (existing.has(id)) throw new Error('标识重复，请重试。')
  existing.add(id)
  return id
}

export function identify(view:IndexView,rows:readonly Line[]) {
  const current = collectLines(view)
  if (current.incomplete.length || current.duplicates.size || current.invalid.length) {
    throw new Error('索引不完整或台词标识冲突，请先核对。')
  }
  const available = new Set(current.pending.map(item => item.span))
  const used = new Set(current.groups.keys())
  return plans(view,rows.map(row => {
    if (!available.has(row.span)) throw expired()
    const id = newId(used)
    if (row.cast?.text?.field === 'raw') {
      // A plain paragraph has no argument slot. Replace exactly its token
      // with the single equivalent [ch] produced by the runtime compiler.
      const at = coordinates(row.file)
      const {start,end} = row.span
      const expected = row.file.source.slice(at.units(start),at.units(end))
      return {row,edit:{start,end,expected,text:'[ch line_id=' + quoted(id) + ' text=' + quoted(row.text) + ']'}}
    }
    return {row,edit:addValue(row,'line_id',id)}
  }))
}

/** Never guess the original of a pasted ID. Only the explicitly selected
 * owner keeps the old translations; each sibling receives an independent ID. */
export function splitCopies(view:IndexView,keep:Line) {
  const current = collectLines(view)
  const list = keep.id && current.duplicates.get(keep.id.expected)
  if (current.incomplete.length || !list?.some(row => row.span === keep.span && row.file === keep.file)) throw expired()
  const used = new Set(current.groups.keys())
  return plans(view,list.filter(row => row.span !== keep.span).map(row => ({
    row,edit:replace(row.file,row.id!,newId(used)),
  })))
}
