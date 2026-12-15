import type { IndexedFile } from '../../../professional/semantic-index.mjs'
import type { SourceProposal } from '../navigation/proposal'

export const anchors = {
  'top-left':[0,0],top:[.5,0],'top-right':[1,0],center:[.5,.5],
  'bottom-left':[0,1],bottom:[.5,1],'bottom-right':[1,1],
} as const
export const componentNames = {
  dialog:'对话框',speaker:'姓名',body:'对白',options:'选项容器',button:'选择按钮',
  menu:'系统页',image:'标题图片',heading:'页面标题',command:'操作按钮',
}
export type Id = keyof typeof componentNames
export type Anchor = keyof typeof anchors
export type Node = {
  id:Id; kind:'container'|'text'|'button'|'image'; parent?:Id; anchor:Anchor
  action?:'choose'|'activate'; asset?:string
  x:number; y:number; w:number; h:number
}
export type Theme = {
  schema:1; title:string; panel:string; foreground:string; accent:string; muted:string
  contrast:boolean; systemMenu:boolean; fontSize:number; lineGap:number; scale:number; opacity:number; components:Node[]
}
export const limits = {fontSize:[12,64],lineGap:[0,32],scale:[75,175],opacity:[0,255]} as const
export const colors = {panel:'底色',foreground:'文字',accent:'焦点',muted:'次要文字'}
export const schemes = {
  night:{panel:'#152033',foreground:'#f6f8fc',accent:'#ffd791',muted:'#acb7c7'},
  paper:{panel:'#fbf5eb',foreground:'#312c24',accent:'#8c4218',muted:'#715f50'},
  lake:{panel:'#103638',foreground:'#f9fff5',accent:'#93eddb',muted:'#b3d6ca'},
}
export const contrast = {panel:'#000000',foreground:'#ffffff',accent:'#ffed60',muted:'#ebebeb',opacity:255}

// Mirror the serializable defaults of kag/ui_theme.lua. No executable
// bindings are exposed in the tree. The player owns the allowed actions.
export function baseline():Theme {
  return {schema:1,title:'',...schemes.night,fontSize:24,lineGap:6,scale:100,opacity:224,contrast:false,systemMenu:false,components:[
    {id:'dialog',kind:'container',anchor:'bottom',x:0,y:-3,w:94,h:26},
    {id:'speaker',kind:'text',parent:'dialog',anchor:'top-left',x:4,y:7,w:92,h:22},
    {id:'body',kind:'text',parent:'dialog',anchor:'top-left',x:4,y:32,w:92,h:62},
    {id:'options',kind:'container',anchor:'center',x:0,y:-10,w:84,h:50},
    {id:'button',kind:'button',parent:'options',anchor:'center',x:0,y:0,w:100,h:100,action:'choose'},
    {id:'menu',kind:'container',anchor:'center',x:0,y:0,w:90,h:90},
    {id:'image',kind:'image',parent:'menu',anchor:'top-right',x:0,y:0,w:40,h:100,asset:''},
    {id:'heading',kind:'text',parent:'menu',anchor:'top-left',x:5,y:4,w:90,h:12},
    {id:'command',kind:'button',parent:'menu',anchor:'top-left',x:5,y:20,w:90,h:72,action:'activate'},
  ]}
}

const bytes = (value:string) => new TextEncoder().encode(value).length
const invalid = (where:string):never => { throw new Error('无法识别界面主题中的 ' + where + '。请核对入口剧本。') }
function integer(value:unknown,min:number,max:number) {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}
function object(v:unknown):v is Record<string,unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}
export function decodeTheme(raw:unknown):Theme {
  if (!object(raw)) return invalid('数据')
  const data = {...raw}
  if (data.schema === 0) {
    if (data.background !== undefined) data.panel = data.background
    if (data.color !== undefined) data.foreground = data.color
    delete data.background
    delete data.color
    data.schema = 1
  }
  const result = baseline()
  if (data.schema !== 1) return invalid('版本')
  for (const [key,value] of Object.entries(data)) {
    if (!Object.hasOwn(result,key)) return invalid(key)
    if (key in limits) {
      const [min,max] = limits[key as keyof typeof limits]
      if (!integer(value,min,max)) return invalid(key)
    } else if (key in colors && (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value))) return invalid(key)
    else if ((key === 'contrast' || key === 'systemMenu') && typeof value !== 'boolean') return invalid(key)
    else if (key === 'title' && (typeof value !== 'string' || bytes(value)>240 || /[\0-\x1f\ud800-\udfff]/u.test(value))) {
      return invalid(key)
    }
    if (key !== 'components') Object.assign(result,{[key]:value})
  }
  const pool = new Map(result.components.map(n => [n.id,n]))
  const marked = new Set<string>()
  const list = data.components === undefined ? [] : data.components
  if (!Array.isArray(list) || list.length>pool.size) return invalid('组件列表')
  for (const [i,node] of list.entries()) {
    const at = '组件 ' + (i+1)
    if (!object(node) || typeof node.id !== 'string' || marked.has(node.id)) return invalid(at)
    const target = pool.get(node.id as Id)
    if (!target) return invalid(at + ' · ' + node.id)
    marked.add(target.id)
    for (const [key,value] of Object.entries(node)) {
      if (key === 'kind' || key === 'id' || key === 'action') {
        if (target[key] !== value) return invalid(at + ' · ' + key)
      } else if (key === 'parent') {
        if (pool.get(value as Id)?.kind !== 'container') return invalid(at + ' · 父级')
      } else if (key === 'anchor') {
        if (typeof value !== 'string' || !Object.hasOwn(anchors,value)) return invalid(at + ' · 锚点')
      } else if (key === 'asset') {
        if (target.kind !== 'image' || typeof value !== 'string' || bytes(value)>1024 ||
            (value && (!/^assets\/(fg|bg)\/.+\.(png|jpe?g)$/i.test(value) || /[:\\\0-\x1f]/.test(value) ||
              value.includes('..') || value.includes('//')))) return invalid(at + ' · 图片')
      } else if (!['x','y','w','h'].includes(key) || !integer(value,key === 'x' || key === 'y' ? -100 : 1,100)) {
        return invalid(at + ' · ' + key)
      }
      Object.assign(target,{[key]:value})
    }
  }
  for (const node of result.components) {
    let ancestor = node
    const chain = new Set<Id>()
    while (ancestor.parent) {
      if (chain.has(ancestor.id)) return invalid(componentNames[ancestor.id] + ' · 父级循环')
      chain.add(ancestor.id)
      ancestor = pool.get(ancestor.parent)!
    }
  }
  return result
}

const marker = '; @caesura-ui-v1\n'
export function declaration(source:string) {
  const markers = [...source.matchAll(/^; @caesura-ui-v/gm)]
  if (!markers.length) return
  const start = markers[0].index!
  if (markers.length !== 1 || !source.startsWith(marker,start)) return invalid('声明')
  const from = start + marker.length
  const found = /^\[ui_theme data=\[(=+)\[(.+)\]\1\]\](?:\n|$)/.exec(source.slice(from))
  if (!found || bytes(found[2]) > 32768) return invalid('声明')
  let raw:unknown
  try { raw = JSON.parse(found[2]) } catch { return invalid('主题数据') }
  const end = from + found[0].length
  return {theme:decodeTheme(raw),start:bytes(source.slice(0,start)),end:bytes(source.slice(0,end)),
    expected:source.slice(start,end)}
}

export function plannedSkin(file:IndexedFile,theme:Theme|null):SourceProposal {
  const {source,data} = file
  if (data.issues.some(issue => ['syntax','limit'].includes(issue.kind))) throw new Error('入口剧本不完整，请先修复语法。')
  const previous = declaration(source)
  // A pasted example in dialogue or an iscript block may contain the exact
  // marker. Only replace a real, top-level tag confirmed by the tokenizer.
  let found = false, depth = 0
  for (const token of data.tokens) {
    if (['macro','if','while','switch','for'].includes(token.cmd)) depth++
    if (['endmacro','endif','endwhile','endswitch','endfor'].includes(token.cmd)) depth--
    if (token.cmd !== 'ui_theme') continue
    if (depth !== 0 || found || !previous || token.start !== previous.start + bytes(marker) ||
        token.end !== previous.end - Number(previous.expected.endsWith('\n'))) return invalid('手写主题指令')
    found = true
  }
  if (previous && !found) return invalid('声明位置')
  if (!theme && !previous) throw new Error('当前工程已使用经典界面。')
  const block = previous ?? {start:file.bytes,end:file.bytes,expected:''}
  let text = ''
  if (theme) {
    const json = JSON.stringify(decodeTheme(theme))
    if (bytes(json)>32768) return invalid('数据大小')
    let equals = '='
    while ((json+']').includes(']'+equals+']')) equals += '='
    text = (!previous && source && !source.endsWith('\n') ? '\n' : '') +
      marker + '[ui_theme data=[' + equals + '[' + json + ']' + equals + ']]\n'
  }
  return {path:file.file,source,edits:[{start:block.start,end:block.end,expected:block.expected,text}]}
}

export type Rect = {x:number;y:number;w:number;h:number}
export function boxes(theme:Theme,width:number,height:number) {
  const nodes = {} as Record<Id,Rect>
  const screen = {x:0,y:0,w:width,h:height}
  const place = (node:Node):Rect => {
    if (nodes[node.id]) return nodes[node.id]
    const parent = node.parent ? place(theme.components.find(item => item.id === node.parent)!) : screen
    const [ax,ay] = anchors[node.anchor]
    const w = Math.max(1,Math.round(parent.w*node.w/100)), h = Math.max(1,Math.round(parent.h*node.h/100))
    const x = Math.max(0,Math.min(parent.w-w,Math.round((parent.w-w)*ax+parent.w*node.x/100)))
    const y = Math.max(0,Math.min(parent.h-h,Math.round((parent.h-h)*ay+parent.h*node.y/100)))
    return nodes[node.id] = {x:x+parent.x,y:y+parent.y,w,h}
  }
  theme.components.forEach(place)
  const font = Math.round(theme.fontSize*theme.scale/100)
  return {font,line:font + theme.lineGap,nodes,width,height}
}

// Predict overflow without loading the project. Final line breaks (including
// punctuation rules) are made by the same kag.text_layout in both players.
export function textLines(value:string,rect:Rect,layout:{font:number;line:number}) {
  let line = '',width = 0
  const lines:string[] = []
  for (const char of value) {
    const n = char.codePointAt(0)!
    const size = char === '\t' ? 2 : /\p{Mark}/u.test(char) ? 0 :
      (n>=0x1100 && n<=0x115f) || (n>=0x2e80 && n<=0xa4cf) || (n>=0xac00 && n<=0xd7a3) ||
      (n>=0xf900 && n<=0xfaff) || (n>=0xfe10 && n<=0xfe6f) || (n>=0xff01 && n<=0xff60) ||
      (n>=0xffe0 && n<=0xffe6) || (n>=0x1f300 && n<=0x1faff) ? 1 : .5
    const advance = size * layout.font
    if (char === '\n' || (line && width + advance > rect.w)) {
      lines.push(line)
      line = ''
      width = 0
    }
    if (char !== '\n') { line += char; width += advance }
  }
  lines.push(line)
  return {lines,overflow:lines.length * layout.line > rect.h}
}
