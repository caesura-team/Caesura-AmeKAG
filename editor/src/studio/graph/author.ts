import { isKagFile } from '../../lib/kagFiles'
import type { Edge, IndexedFile, IndexView, Span } from '../../../professional/semantic-index.mjs'
import { coordinates, targetEdit } from '../navigation/catalog'
import type { SourceProposal } from '../navigation/proposal'
import { planSourceEdits, type PositionedEdit } from '../positionedEdits'
import { composeAction, quoted, sceneInsertion } from '../sceneActions'

export type GraphChange = SourceProposal
export interface Scene { path:string; label:string|null }
export type ChoiceFields = { caption:string; condition?:string }
export type Connection = { kind:'jump'|'call'|'choice'; caption?:string; condition?:string }
export type Plan = { title:string; changes:GraphChange[]; check:string[] }
type Literal = Pick<PositionedEdit,'start'|'end'|'expected'>
const stale = () => new Error('场景或目标已变化，请更新剧情图后重试。')

function read(view:IndexView, {path,label}:Scene) {
  const file = view.files.get(path)
  if (!file || view.errors.size || file.data.issues.some(row => ['syntax','limit','duplicate'].includes(row.kind))) {
    throw new Error('无法确认完整的场景范围，请先检查剧本和重名标签。')
  }
  if (label !== null && (!/^\*[A-Za-z_]\w*$/.test(label) || file.labels.get(label.slice(1))?.length !== 1)) throw stale()
  return file
}

function nodeRange(view:IndexView, from:Scene) {
  const file = read(view,from)
  const data = file.data
  if (data.issues.some(row => row.from === from.label && ['macro','lua','unknown','dynamic'].includes(row.kind))) {
    throw new Error('这个场景有宏、脚本或动态内容，请从源码修改。')
  }
  const first = from.label ? file.labels.get(from.label.slice(1))![0].token : 0
  const next = data.definitions.find(row => row.token > first)
  const end = next ? next.token - 1 : data.tokens.length
  const body = data.tokens.slice(first,end)
  // Never insert into a condition, loop or menu which crosses a label.
  let depth = 0
  for (let i=0; i<end; i++) {
    if (i === first && depth) throw new Error('场景跨越了指令块，请先检查源码。')
    const {cmd} = data.tokens[i]
    if (['if','for','while','switch','macro','select'].includes(cmd)) depth++
    else if (['endif','endfor','endwhile','endswitch','endmacro','endselect'].includes(cmd)) depth--
  }
  if (depth) throw new Error('场景跨越了指令块，请先检查源码。')
  return {file,body,limit:data.tokens[end]?.start ?? file.bytes}
}

function plan(title:string, parts:GraphChange[], ...paths:string[]):Plan {
  const changes = new Map<string,GraphChange>()
  for (const part of parts) {
    const previous = changes.get(part.path)
    if (previous && previous.source !== part.source) throw stale()
    const edits = [...(previous?.edits ?? [])]
    for (const edit of part.edits) {
      const last = edits.at(-1)
      if (last && last.start === last.end && last.end === edit.start && edit.start === edit.end) {
        edits[edits.length - 1] = {...last,text:last.text + edit.text}
      } else edits.push(edit)
    }
    planSourceEdits(part.source,edits)
    changes.set(part.path,{...part,edits})
  }
  return {title,changes:[...changes.values()],check:[...new Set([...changes.keys(),...paths])]}
}

function change(file:IndexedFile, ...edits:PositionedEdit[]):GraphChange {
  return {path:file.file,source:file.source,edits}
}

function insert(file:IndexedFile, offset:number, statement:string) {
  return change(file,{start:offset,end:offset,expected:'',text:sceneInsertion(file.source,offset,statement).text})
}

/** A local label has priority. Choice paths are already rooted. The other
 * runtime commands prepend assets/script/; never guess from the basename. */
export function reference(from:Scene, to:Scene, kind:Edge['kind']) {
  if (to.label && to.path === from.path && kind !== 'link') return to.label
  if (!isKagFile(to.path) || /[$%*\\:\u0000-\u001f"]/.test(to.path) ||
      to.path.includes('..') || to.path.split('/').some(part => !part || part === '.')) throw stale()
  if (kind === 'choice' ? !/^(assets\/scripts?|scripts|demo|tests\/scripts|tests\/projects|projects)\//.test(to.path)
    : !to.path.startsWith('assets/script/')) throw new Error('跨章目标请放到 assets/script/ 目录。')
  const file = kind === 'choice' ? to.path : to.path.slice('assets/script/'.length)
  return file + (to.label ? '::' + to.label : '')
}

function option(caption='', condition='') {
  if (!caption.trim()) throw new Error('请输入选项文字。')
  if (/[\0\r\n\ud800-\udfff]/u.test(caption + condition)) throw new Error('选项和条件只能使用单行文字。')
  return {caption,condition:condition.trim()}
}

function appendConnection(view:IndexView, from:Scene, to:Scene, config:Connection) {
  const {file,body,limit} = nodeRange(view,from)
  const target = quoted(reference(from,to,config.kind))
  const closing = body.filter(t => t.cmd === 'endbutton' || t.cmd === 'endselect')
  const stops = new Set(file.data.exits.filter(e => !e.conditional).map(e => e.token))
  const jump = file.data.edges.find(e => e.from === from.label && (e.kind === 'link' || e.kind === 'jump') && !e.conditional)
  if (closing.length > 1 || (config.kind !== 'choice' && closing.length) || (config.kind !== 'call' && jump)) {
    throw new Error('已有分支或跳转，请在下方修改目标，或先断开原连接。')
  }
  const exit = body.find(t => stops.has(t.token) || jump?.token === t.token)
  const at = exit?.start ?? limit
  if (config.kind !== 'choice') return insert(file,at,'[' + config.kind + ' target=' + target + ']')
  const {caption,condition} = option(config.caption,config.condition)
  const command = closing[0]?.cmd === 'endbutton' ? 'button' : 'sel'
  const line = '[' + command + ' target=' + target + ' text=' + quoted(caption) +
    (condition ? ' cond=' + quoted(condition) : '') + ']'
  if (!closing.length) return insert(file,at,'[select]\n' + line + '\n[endselect]')
  if (closing[0].start > at) throw new Error('已有分支位于出口之后，请先核对源码。')
  return insert(file,closing[0].start,line)
}

export function connect(view:IndexView, from:Scene, to:Scene, config:Connection) {
  read(view,to)
  return plan(({choice:'添加选项',call:'添加调用',jump:'添加跳转'})[config.kind],
    [appendConnection(view,from,to,config)],to.path)
}

export function createScene(view:IndexView, path:string, label:string, text:string, from?:Scene) {
  const file = read(view,{path,label:null})
  const tail = file.data.definitions.at(-1)
  const last = nodeRange(view,{path,label:tail ? '*' + tail.name : null}).body.at(-1)
  const id = composeAction('label',{label},[...file.labels.keys()].map(name => '*' + name)).split('\n')[0]
  if (id.length > 129) throw new Error('场景标识最多 128 个字符。')
  const parts = from ? [appendConnection(view,from,{path,label:id},{kind:'jump'})] : []
  // Preserve a previously implicit return at EOF instead of letting the
  // original final scene fall through into an unrelated new scene.
  const lines = (last || tail) && !['end','stop','return','jump','goto','link'].includes(last?.cmd ?? '') ? ['[return]'] : []
  lines.push(id)
  if (text.trim()) lines.push(composeAction('dialogue',{text,page:'yes'},[]))
  lines.push('[end]')
  parts.push(insert(file,file.bytes,lines.join('\n')))
  return plan('新建场景 ' + id,parts)
}

function slice(file:IndexedFile, span:Pick<Span,'start'|'end'>) {
  const map = coordinates(file)
  return file.source.slice(map.units(span.start),map.units(span.end))
}

// Keep existing delimiters when possible. A bare target needs quotes if a
// replacement file contains spaces. Requote only this literal if necessary.
export function replace(file:IndexedFile, span:Literal, value:string):PositionedEdit {
  if (slice(file,span) !== span.expected) throw stale()
  const at = coordinates(file)
  const before = file.source.slice(0,at.units(span.start)), after = file.source.slice(at.units(span.end))
  const delimiter = /(["']|\[=+\[)$/.exec(before)?.[0]
  if (delimiter && after.startsWith(delimiter.replaceAll('[',']'))) {
    if (delimiter.length === 1 ? !value.includes(delimiter) && !value.endsWith('\\') :
        !(value + ']').includes(delimiter.replaceAll('[',']'))) return {...span,text:value}
    const extent = {start:span.start-delimiter.length,end:span.end+delimiter.length}
    return {...extent,expected:slice(file,extent),text:quoted(value)}
  }
  return {...span,text:value && !/[\s[\]"']/.test(value) ? value : quoted(value)}
}

function editable(view:IndexView, from:Scene, edge:Edge) {
  const {file,body} = nodeRange(view,from)
  const token = body.find(t => t.token === edge.token)
  const span = targetEdit(file,edge)
  if (!token || !file.data.edges.includes(edge) || !span || edge.from !== from.label ||
      token.cmd !== edge.cmd || span.start <= token.start || span.end >= token.end ||
      !slice(file,token).endsWith(']')) throw stale()
  return {file,token,span}
}

export function revise(view:IndexView, from:Scene, edge:Edge, to:Scene, fields?:ChoiceFields) {
  read(view,to)
  const {file,token,span} = editable(view,from,edge)
  const edits:PositionedEdit[] = []
  const dest = reference(from,to,edge.kind)
  if (dest !== span.expected) edits.push(replace(file,span,dest))
  if (fields && edge.kind === 'choice') {
    const values = option(fields.caption,fields.condition)
    let added = ''
    for (const name of ['caption','condition'] as const) {
      const current = edge[name], value = values[name]
      if ((current?.expected ?? '') === value) continue
      if (current) {
        if (current.start <= token.start || current.end >= token.end) throw stale()
        edits.push(replace(file,current,value))
      } else added += ' ' + (name === 'caption' ? 'text' : 'cond') + '=' + quoted(value)
    }
    if (added) edits.push({start:token.end-1,end:token.end-1,expected:'',text:added})
  }
  if (!edits.length) throw new Error('目标和选项未发生变化。')
  return plan(edge.kind === 'choice' ? '修改选项' : '修改连接',[change(file,...edits)],to.path)
}

export function disconnect(view:IndexView, from:Scene, edge:Edge) {
  const {file,token} = editable(view,from,edge)
  const next = file.data.tokens[token.token]
  const needsStop = (edge.kind === 'jump' || edge.kind === 'link') && !['end','stop'].includes(next?.cmd)
  if (edge.kind === 'choice' && !['sel','button'].includes(next?.cmd) &&
      !['sel','button'].includes(file.data.tokens[token.token-2]?.cmd)) {
    throw new Error('请先为这个分支添加另一个选项。')
  }
  return plan('断开连接',[change(file,{start:token.start,end:token.end,expected:slice(file,token),text:needsStop ? '[end]' : ''})])
}
