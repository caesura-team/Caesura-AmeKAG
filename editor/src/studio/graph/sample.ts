// Source-position fixture for the renderer tests. Each row specifies the
// corresponding Lua token; no test parser infers navigation from the source.
import { SemanticIndex, type Edge, type Semantics } from '../../../professional/semantic-index.mjs'

export const station = 'assets/script/main.Ksn'
export const east = 'assets/script/东方 线.Ksn'
export const west = 'assets/script/west.Ksn'
type Row = [string,string,string?,string?,string?,string?]
export function sampleDocuments() {
  const chapters = new Map<string, { source:string; data:Semantics }>()
  const size = (s:string) => new TextEncoder().encode(s).length
  function chapter(path:string, rows:Row[]) {
    const data:Semantics = {schema:1, bytes:0, complete:true, tokens:[], definitions:[], edges:[], exits:[], issues:[], assets:[]}
    let source = '; 车站 🚆\n'
    let from:string|null = null
    for (const [cmd,statement,name,file,caption,condition] of rows) {
      const token = data.tokens.length + 1, start = size(source), end = start + size(statement)
      const range = (expected:string) => {
        const at = statement.lastIndexOf(expected)
        if (at < 0) throw new Error(expected)
        const left = start + size(statement.slice(0,at))
        return {start:left,end:left + size(expected),expected}
      }
      data.tokens.push({token,cmd,start,end})
      if (cmd === 'label' && name) {
        data.definitions.push({cmd,token,name,...range(name)})
        data.edges.push({cmd,token,from,kind:'next',target:'*'+name,mode:'label',name,...range(name)})
        from = '*' + name
      } else if (cmd === 'end') data.exits.push({token,cmd,start,end,from,expected:statement})
      else if (name && (cmd === 'jump' || cmd === 'sel')) {
        const target = (file ? (cmd === 'sel' ? file : file.slice('assets/script/'.length)) + '::' : '') + '*' + name
        const edge:Edge = {token,cmd,from,kind:cmd === 'sel' ? 'choice':'jump',mode:'label',name,path:file,target,...range(name)}
        if (caption) edge.caption = range(caption)
        if (condition) edge.condition = range(condition)
        data.edges.push(edge)
      }
      source += statement + '\n'
    }
    data.bytes = size(source)
    chapters.set(path,{source,data})
  }
  chapter(station, [['label','*start','start'],['select','[select]'],
    ['sel','[sel target="assets/script/东方 线.Ksn::*beach" text="看海" cond=\'f.open\']','beach',east,'看海','f.open'],
    ['sel','[sel target=assets/script/west.Ksn::*home caption="回家"]','home',west,'回家'],
    ['endselect','[endselect]'],['end','[end]']])
  chapter(east,[['label','*beach','beach'],['end','[end]'],['label','*bay','bay'],['end','[end]']])
  chapter(west,[['label','*home','home'],['end','[end]'],['label','*night','night'],['end','[end]'],
    ['label','*day','day'],['end','[end]']])
  return chapters
}

export function sampleView(chapters=sampleDocuments(), index=new SemanticIndex()) {
  return index.sync({paths:[...chapters.keys()],buffers:new Map(),reload:true,
    read:async path => ({text:chapters.get(path)!.source,revision:'rev'}),
    parse:async path => chapters.get(path)!.data})
}
