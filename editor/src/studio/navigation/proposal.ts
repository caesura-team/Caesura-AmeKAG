import type { IndexView, Target } from '../../../professional/semantic-index.mjs'
import type { PositionedEdit } from '../positionedEdits'
import type { ReplacementFile } from '../searchReplace'
import { coordinates, issueText } from './catalog'
import { documentSnapshot, patches, verifyPatch, type DocumentSnapshot, type TextPatch } from './snapshot'

export type SourceProposal = { path:string; source:string; edits:readonly PositionedEdit[] }
export type Propose = (title:string, changes:readonly SourceProposal[], review?:string[]) => void
export type Preview = { title:string;changes:readonly SourceProposal[];review:string[] }
export type FilePlan = ReplacementFile & {
  before:string; after:string; snapshot:DocumentSnapshot; patches:TextPatch[]
}
export type Group = { id:symbol;sessionId:string;title:string;files:FilePlan[];bytes:number }
export type Direction = 'apply'|'undo'|'redo'
export type History = { past:Group[];future:Group[];latest:Group }
type Member = { saved:{path:string}; text:string; draft?:unknown; conflict?:unknown; checkingDisk?:boolean }

function stale(path:string): never { throw new Error(path + ' 已变化，请更新索引后重新预览。') }

export function rename(view:IndexView, target:Target, replacement:string):Preview {
  const name = replacement.replace(/^\*/, '')
  if (!/^[A-Za-z_]\w{0,127}$/.test(name)) throw new Error('用字母或下划线开头，后面可以使用字母、数字和下划线，最多 128 个字符。')
  if (!target.name || !target.file || target.state !== 'resolved') throw new Error('请选择唯一定义的静态标签。')
  if (name === target.name) throw new Error('请输入一个不同的标签名。')
  const file = view.files.get(target.file)
  const defs = file?.labels.get(target.name)
  if (!file || defs?.length !== 1) return stale(target.file)
  if (file.labels.has(name)) throw new Error('本章已存在同名标签 *' + name + '。')
  const review:string[] = []
  const blocked = [...view.errors.keys()]
  const edits = new Map<string,PositionedEdit[]>()
  function add(path:string,span:{start:number;end:number;expected:string}) {
    if (span.expected !== target.name) stale(path)
    const list = edits.get(path) ?? []
    list.push({start:span.start,end:span.end,expected:span.expected,text:name})
    edits.set(path,list)
  }
  add(target.file,defs[0])
  for (const {file:path,edge} of view.incoming(target.file,target.name)) {
    const result = view.resolve(path,edge)
    if (result.file !== target.file || result.name !== target.name || result.state !== 'resolved') stale(path)
    add(path,edge)
  }
  for (const [path,item] of view.files) {
    for (const issue of item.data.issues) {
      if (['syntax','limit'].includes(issue.kind)) { blocked.push(path); break }
      review.push(path + ' · ' + coordinates(item).position(issue.start).line + ' 行 · ' +
        (issueText[issue.kind] ?? issue.kind) + ' [' + issue.cmd + ']，保留原文')
    }
    if (!item.data.complete && !item.data.issues.length) blocked.push(path)
  }
  if (blocked.length) throw new Error('工程索引不完整，请先核对 ' + blocked.join('、') + '。')
  return {
    title:'重命名 *' + target.name + ' → *' + name,review,
    changes:[...edits].map(([path,edits]) => ({path,source:view.files.get(path)!.source,edits})),
  }
}

const maxBytes = 32 * 1024 * 1024
export async function compileProposal(sessionId:string,view:IndexView,preview:Preview):Promise<Group> {
  const {title,changes} = preview
  if (!changes.length || changes.length > 50 || new Set(changes.map(c => c.path)).size !== changes.length) {
    throw new Error('每次可修改 1 至 50 份不同的文稿。')
  }
  let beforeBytes = 0,afterBytes = 0
  const files:FilePlan[] = []
  const encoder = new TextEncoder()
  for (const {path,source,edits} of changes) {
    const file = view.files.get(path)
    if (!file || file.source !== source) stale(path)
    const snapshot = await documentSnapshot(sessionId,{path,text:file.raw,revision:file.revision},file.raw,file.version)
    snapshot.dirty = file.dirty
    const bound = patches(snapshot,edits)
    const result = verifyPatch(snapshot,bound)
    if (file.raw === result.raw) continue
    beforeBytes += encoder.encode(file.raw).length
    afterBytes += encoder.encode(result.raw).length
    if (beforeBytes > maxBytes || afterBytes > maxBytes) throw new Error('本次操作超过 32 MiB，请分组处理。')
    files.push({ path,source,revision:file.revision,edits:result.changes,before:file.raw,after:result.raw,snapshot,patches:bound })
  }
  if (!files.length) throw new Error('没有需要修改的文稿。')
  return {id:Symbol(),sessionId,title,files,bytes:beforeBytes + afterBytes}
}

export function verifyFile(sessionId:string,plan:FilePlan,raw:string,revision:string,version:number) {
  const {snapshot,path} = plan
  if (sessionId !== snapshot.sessionId || path !== snapshot.path || version !== snapshot.modelVersion ||
      revision !== snapshot.diskRevision || raw !== snapshot.raw || raw !== plan.before || snapshot.map.display !== plan.source) stale(path)
  const result = verifyPatch(snapshot,plan.patches)
  if (result.raw !== plan.after || JSON.stringify(result.changes) !== JSON.stringify(plan.edits)) stale(path)
  return result
}

export function historyConflicts(group:Group,files:readonly Member[],direction:'undo'|'redo') {
  return group.files.filter(plan => {
    const file = files.find(doc => doc.saved.path === plan.path)
    return !file || file.draft || file.conflict || file.checkingDisk || file.text !== (direction === 'undo' ? plan.after : plan.before)
  }).map(f => f.path)
}

export function advanceHistory(history:History|undefined,group:Group,direction:Direction):History {
  const {past = [],future = []} = history ?? {}
  if (direction === 'undo') {
    if (past.at(-1) !== group) throw new Error('撤销顺序已变化。')
    return { past:past.slice(0,-1),future:[...future,group],latest:group }
  }
  if (direction === 'redo' && future.at(-1) !== group) throw new Error('重做顺序已变化。')
  const keep = [...past,group]
  let bytes = keep.reduce((sum,g) => sum + g.bytes,0)
  while (keep.length > 1 && (keep.length > 24 || bytes > 2 * maxBytes)) bytes -= keep.shift()!.bytes
  return { past:keep,future:direction === 'apply' ? [] : future.slice(0,-1),latest:group }
}
