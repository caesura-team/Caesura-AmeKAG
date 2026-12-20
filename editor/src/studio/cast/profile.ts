import type { IndexedFile } from '../../../professional/semantic-index.mjs'
import type { StudioAsset } from '../bridge'
import type { PositionedEdit } from '../positionedEdits'

export type Look = { id:string; expression:string; outfit:string; portrait:string; voice:string }
export type LookInput = Omit<Look,'id'> & {name:string}
export type Role = { id:string; name:string; looks:Look[] }
export type Directory = {
  schema:1; roles:Role[]
  assets:{id:string; path:string; kind:'fg'|'voice'}[]
}
const marker = '; @caesura-cast-v1 '
const maxBytes = 64 * 1024
export const emptyDirectory = ():Directory => ({schema:1,roles:[],assets:[]})
const malformed = () => new Error('角色表格式异常或版本不兼容，请先检查入口剧本中的角色注释。')
export function validName(name:string) {
  return typeof name === 'string' && name.length > 0 && name.length <= 128 && name.trim() === name &&
    !/[\0-\x1f\ud800-\udfff$%]|^&/u.test(name)
}
export function usable(asset:StudioAsset) {
  return !asset.recoveryPending && asset.path.startsWith('assets/' + asset.kind + '/') &&
    !/[\0-\x1f:\ud800-\udfff\\$%]/u.test(asset.path) && !asset.path.includes('..') &&
    asset.path.split('/').every(part => part && part !== '.')
}

// Explicit versioned metadata travels with the entry script in an inert
// KAG comment. Runtime paths remain ordinary KAG literals. A derived index
// is disposable; neither row numbers nor content hashes are persistent IDs.
function validate(value:Directory) {
  const keys = (v:object,names:string[]) => {
    if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length !== names.length ||
        names.some(k => !Object.hasOwn(v,k))) throw malformed()
  }
  keys(value,['schema','roles','assets'])
  if (value.schema !== 1 || !Array.isArray(value.roles) || !Array.isArray(value.assets)) throw malformed()
  const used = new Set<string>()
  function id(key:string) {
    if (typeof key !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(key)
        || used.has(key)) throw malformed()
    used.add(key)
  }
  const assets = new Map<string,string>()
  for (const item of value.assets) {
    keys(item,['id','kind','path'])
    id(item.id)
    if (!['fg','voice'].includes(item.kind) || typeof item.path !== 'string' ||
        !usable({...item,name:''})) throw malformed()
    assets.set(item.id,item.kind)
  }
  const names = new Set<string>()
  for (const role of value.roles) {
    keys(role,['id','name','looks'])
    id(role.id)
    if (!validName(role.name) || names.has(role.name) || !Array.isArray(role.looks)) throw malformed()
    names.add(role.name)
    const known = new Set<string>()
    for (const look of role.looks) {
      keys(look,['id','outfit','expression','portrait','voice'])
      id(look.id)
      const label = JSON.stringify([look.outfit,look.expression])
      if (!validName(look.expression) || !validName(look.outfit) || known.has(label) ||
          assets.get(look.portrait) !== 'fg' || (look.voice !== '' && assets.get(look.voice) !== 'voice')) throw malformed()
      known.add(label)
    }
  }
  return value
}

export function readDirectory(source:string):Directory {
  const marks = source.match(/^[ \t]*;[ \t]*@caesura-cast-/gm)
  if (!marks) return emptyDirectory()
  if (marks.length !== 1 || !source.startsWith(marker)) throw malformed()
  const raw = source.split('\n',1)[0]
  if (new TextEncoder().encode(raw).length > maxBytes) throw malformed()
  try { return validate(JSON.parse(raw.slice(marker.length))) }
  catch { throw malformed() }
}

export function directoryEdit(file:IndexedFile,directory:Directory):PositionedEdit {
  readDirectory(file.source)
  const expected = file.source.startsWith(marker) ? file.source.split('\n',1)[0] : ''
  const text = marker + JSON.stringify(validate(directory))
  const bytes = new TextEncoder()
  if (bytes.encode(text).length > maxBytes) throw new Error('角色表已达到 64 KiB 上限。')
  return {start:0,end:bytes.encode(expected).length,expected,text:expected ? text : text + '\n'}
}

export function relinkDirectory(file:IndexedFile, directory:Directory, old:string, path:string):PositionedEdit[] {
  if (!directory.assets.some(item => item.path === old)) return []
  const spans = file.data.castAssets
  // Older language services report no JSON ranges. Keep their original
  // validated, full-line edit as the compatibility path.
  if (!spans) {
    const next = structuredClone(directory)
    for (const item of next.assets) if (item.path === old) item.path = path
    return [directoryEdit(file,next)]
  }
  if (spans.length !== directory.assets.length) throw malformed()
  const encoder = new TextEncoder()
  const text = JSON.stringify(path).slice(1,-1)
  const size = encoder.encode(text).length
  const originalBytes = encoder.encode(file.source.split('\n',1)[0]).length
  let length = originalBytes
  const changes:PositionedEdit[] = []
  for (const [i,{id,start,end,expected}] of spans.entries()) {
    const item = directory.assets[i]
    if (id !== item.id || start <= marker.length || end >= originalBytes ||
        JSON.parse('"' + expected + '"') !== item.path) throw malformed()
    if (item.path !== old) continue
    length += size - (end - start)
    changes.push({start,end,expected,text})
  }
  if (length > maxBytes) throw new Error('替换后的角色表超过 64 KiB。')
  return changes
}

export function saveLook(original:Directory, input:LookInput, assets:readonly StudioAsset[], existing?:string) {
  const name = input.name.trim(), outfit = input.outfit.trim(), expression = input.expression.trim()
  if (![name,outfit,expression].every(validName)) throw new Error('请填写角色名、服装与表情，使用静态单行文字。')
  const next = structuredClone(original)
  let role = next.roles.find(row => row.name === name)
  if (existing && !role?.looks.some(look => look.id === existing)) throw new Error('预设已变化，请重新选择。')
  if (!role) {
    role = {id:crypto.randomUUID(),name,looks:[]}
    next.roles.push(role)
  }
  if (role.looks.some(row => row.id !== existing && row.outfit === outfit && row.expression === expression)) {
    throw new Error('该角色已有同名服装和表情，请选择原预设进行修改。')
  }
  function asset(path:string, kind:'fg'|'voice') {
    if (!assets.some(row => row.path === path && row.kind === kind && usable(row))) {
      throw new Error('请选择当前工程内可用的立绘和语音。')
    }
    const known = next.assets.find(row => row.path === path && row.kind === kind)
    if (known) return known.id
    const id = crypto.randomUUID()
    next.assets.push({id,path,kind})
    return id
  }
  const entry = {id:existing ?? crypto.randomUUID(),outfit,expression,
    portrait:asset(input.portrait,'fg'), voice:input.voice ? asset(input.voice,'voice') : ''}
  if (existing) role.looks[role.looks.findIndex(row => row.id === existing)] = entry
  else role.looks.push(entry)
  return validate(next)
}

export function removeLook(directory:Directory,id:string) {
  const next = structuredClone(directory)
  const role = next.roles.find(item => item.looks.some(look => look.id === id))
  if (!role) throw new Error('预设已变化，请重新选择。')
  role.looks = role.looks.filter(look => look.id !== id)
  return next
}
