import type { CastLine, IndexedFile, IndexView } from '../../../professional/semantic-index.mjs'
import type { StudioAsset } from '../bridge'
import { replace as replaceLiteral } from '../graph/author'
import { coordinates } from '../navigation/catalog'
import type { SourceProposal } from '../navigation/proposal'
import { planSourceEdits, type PositionedEdit } from '../positionedEdits'
import { quoted } from '../sceneActions'
import type { Roster, Row } from './model'
import { directoryEdit, readDirectory, relinkDirectory, usable, validName, type Directory } from './profile'

export type Update = {row:Row; speaker?:string; text?:string; portrait?:string; voice?:string}
const stale = () => new Error('剧本或素材已变化，请刷新后重新选择。')
const supports = {
  ch:{speaker:'name',text:'text',portrait:'sprite',voice:'voice'},
  text:{text:'text'},csp:{speaker:'name',portrait:'storage'},
  csl:{speaker:'name'},csd:{speaker:'name'},sprite_swap:{speaker:'speaker',portrait:'sprite'},
}
export function canDress(line:CastLine) {
  return !line.opaque && ['ch','sprite_swap','csp'].includes(line.cmd) && !!line.speaker?.expected
}

function builder(view:IndexView) {
  const plans = new Map<IndexedFile,PositionedEdit[]>()
  const membership = new Map<IndexedFile,Set<CastLine>>()
  function add(file:IndexedFile, edit:PositionedEdit) {
    if (view.files.get(file.file) !== file || file.data.issues.some(row =>
      row.kind === 'syntax' || row.kind === 'limit')) throw stale()
    if (edit.expected === edit.text) return
    if (!plans.has(file)) plans.set(file,[])
    plans.get(file)!.push(edit)
  }
  function apply(update:Update) {
    const {row:{file,line}} = update
    if (!membership.has(file)) membership.set(file,new Set(file.data.cast))
    const token = file.data.tokens[line.token-1]
    if (!membership.get(file)!.has(line) || !token || token.cmd !== line.cmd ||
        token.start !== line.start || token.end !== line.end || !Object.hasOwn(supports,line.cmd)) throw stale()
    if (line.opaque) throw new Error('动态、宏和普通旁白需从源码修改。')
    const map = coordinates(file)
    if (file.source[map.units(token.start)] !== '[' || file.source[map.units(token.end)-1] !== ']') throw stale()
    const fields = supports[line.cmd as keyof typeof supports] as Record<string,string>
    let appended = ''
    for (const key of ['speaker','text','portrait','voice'] as const) {
      const value = update[key], param = line[key]
      if (value === undefined || value === (param?.expected ?? '')) continue
      if (!fields[key] || /[\0\r\ud800-\udfff]/u.test(value)) throw stale()
      if (key === 'speaker' && !validName(value)) throw new Error('请输入静态角色名。')
      if (key === 'portrait' && !canDress(line)) throw new Error('请选择有姓名的角色指令。')
      if (param) {
        if (param.start <= line.start || param.end >= line.end) throw stale()
        const edit = replaceLiteral(file,param,value)
        // Bare strings may contain characters such as [ or a tab only
        // when quoted. Never turn authored text into an extra command.
        if (edit.start <= line.start || edit.end >= line.end) throw stale()
        add(file,edit)
      } else appended += ' ' + fields[key] + '=' + quoted(value)
    }
    if (appended) add(file,{start:line.end-1,end:line.end-1,expected:'',text:appended})
  }
  function finish(): SourceProposal[] {
    if (!plans.size) throw new Error('没有发生可应用的改动。')
    return [...plans].map(([file,edits]) => {
      edits.sort((a,b) => a.start - b.start)
      planSourceEdits(file.source,edits)
      return {path:file.file,source:file.source,edits}
    })
  }
  return {apply,add,finish}
}

export function changeRows(view:IndexView, updates:readonly Update[], assets:readonly StudioAsset[]) {
  const plan = builder(view)
  const available = new Map(assets.filter(usable).map(asset => [asset.path,asset.kind]))
  for (const update of updates) {
    if ((update.portrait !== undefined && available.get(update.portrait) !== 'fg') ||
        (update.voice && available.get(update.voice) !== 'voice')) throw stale()
    plan.apply(update)
  }
  return plan.finish()
}

export function renameRole(view:IndexView,entry:string,model:Roster,old:string,name:string) {
  const file = view.files.get(entry)
  if (!file || model.incomplete.length) throw stale()
  const directory = readDirectory(file.source)
  if (!validName(name) || !validName(old) || model.roles.has(name) ||
      directory.roles.some(row => row.name === name)) throw new Error('请输入未被占用的静态角色名。')
  const plan = builder(view)
  for (const row of model.roles.get(old) ?? []) {
    const portrait = row.line.cmd === 'csp' && !row.line.portrait?.expected ? 'assets/char/' + old + '.png' : undefined
    plan.apply({row,speaker:name,portrait})
  }
  const role = directory.roles.find(item => item.name === old)
  if (role) {
    role.name = name
    plan.add(file,directoryEdit(file,directory))
  }
  return plan.finish()
}

export function replaceMedia(view:IndexView,entry:string,model:Roster,original:Directory,path:string,next:StudioAsset) {
  const file = view.files.get(entry)
  if (!file || model.incomplete.length || !usable(next) || path === next.path ||
      (!path.startsWith('assets/' + next.kind + '/') && !(next.kind === 'fg' && path.startsWith('assets/char/')))) throw stale()
  const plan = builder(view)
  const utf8 = new TextEncoder()
  const image = /\.(png|jpe?g)$/i.test(next.path)
  for (const ref of model.references.get(path) ?? []) {
    if (ref.row && ref.field) plan.apply({row:ref.row,[ref.field]:next.path})
    else if (ref.binding) {
      const {binding} = ref
      if (binding.path !== path || binding.mode !== 'static') throw stale()
      if (binding.cmd === 'ui_theme' || binding.cmd === 'unlock') {
        const supported = next.kind === 'bgm' ? /\.(wav|ogg|mp3)$/i.test(next.path) : image
        if (!supported || utf8.encode(next.path).length > 1024) throw new Error('标题或鉴赏素材的格式或路径长度不受支持。')
      }
      if (binding.cmd === 'ui_theme') {
        // This is inside a JSON string, itself inside a KAG parameter.
        // Preserve the exact enclosing quotes and all non-image fields.
        const {start,end,expected,dataBytes} = binding
        if (binding.field !== 'data' || !dataBytes || JSON.parse('"' + expected + '"') !== path) throw stale()
        const text = JSON.stringify(next.path).slice(1,-1).replaceAll(']', '\\u005d').replaceAll("'", '\\u0027')
        if (dataBytes + utf8.encode(text).length - (end - start) > 32768) throw new Error('替换后的界面主题超过 32 KiB。')
        plan.add(ref.file,{start,end,expected,text})
        continue
      }
      if (binding.expected.replaceAll('\\','/') !== path) throw stale()
      if (binding.cmd === 'preload') {
        // Comma-separated items share one pair of quotes. Requoting a
        // single item could change the neighbouring paths.
        if (next.path.includes(',')) throw new Error('预加载素材路径不能包含逗号。')
        if (binding.preload === 'single') plan.add(ref.file,replaceLiteral(ref.file,binding,next.path))
        else {
          if (/[\]"']/.test(next.path) || (binding.preload !== 'quoted' && /\s/.test(next.path))) {
            throw new Error('预加载列表含特殊路径，请从源码逐项修改。')
          }
          plan.add(ref.file,{start:binding.start,end:binding.end,expected:binding.expected,text:next.path})
        }
      } else plan.add(ref.file,replaceLiteral(ref.file,binding,next.path))
    }
  }
  for (const edit of relinkDirectory(file,original,path,next.path)) plan.add(file,edit)
  return plan.finish()
}
