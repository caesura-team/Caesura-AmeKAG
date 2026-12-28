import { SemanticIndex, type CastLine, type Param, type Semantics } from '../../../professional/semantic-index.mjs'
import type { StudioAsset } from '../bridge'

export const entry = 'assets/script/story.Ksn', route = 'assets/script/route.Ksn'
export const media:StudioAsset[] = [
  {path:'assets/fg/day.png',kind:'fg',name:'day.png'}, {path:'assets/fg/夜 色.png',kind:'fg',name:'夜 色.png'},
  {path:'assets/voice/a.wav',kind:'voice',name:'a.wav'}, {path:'assets/voice/b.wav',kind:'voice',name:'b.wav'},
]
const bytes = (text:string) => new TextEncoder().encode(text).length
type Row = [string,string,Partial<Record<'speaker'|'portrait'|'voice'|'text',[string,string]>>,boolean?]

export function castSample() {
  const docs = new Map<string,{source:string;data:Semantics}>()
  const source = (path:string,rows:Row[]) => {
    const data:Semantics = {schema:1,complete:true,bytes:0,tokens:[],cast:[],assets:[],edges:[],definitions:[],issues:[],exits:[]}
    let source = '; 纸伞 🚉\n'
    for (const [cmd,raw,params,opaque] of rows) {
      const start = bytes(source), end = start + bytes(raw), token = data.tokens.length + 1
      const span = {start,end,token,cmd}
      data.tokens.push(span)
      const line:CastLine = {...span,from:null,opaque}
      for (const key of Object.keys(params) as (keyof typeof params)[]) {
        const [field,expected] = params[key]!
        const part = start + bytes(raw.slice(0,raw.indexOf(expected)))
        const value:Param = {field,expected,start:part,end:part+bytes(expected)}
        line[key] = value
        if ((key === 'voice' || key === 'portrait') && field !== 'voicefile') {
          data.assets.push({...span,...value,path:expected,mode:'static'})
        }
      }
      data.cast!.push(line)
      source += raw + '\n'
    }
    data.bytes = bytes(source)
    docs.set(path,{source,data})
  }
  source(entry,[
    ['ch','[ch character=雨 message="下雨了" storage=assets/fg/day.png voicefile="assets/voice/a.wav"]',
      {speaker:['character','雨'],text:['message','下雨了'],portrait:['storage',media[0].path],voice:['voicefile',media[2].path]}],
    ['ch','[ch name=晴 text="下雨了"]',{speaker:['name','晴'],text:['text','下雨了']}],
  ])
  source(route,[
    ['csp','[csp 雨 x=2]',{speaker:['1','雨']}],
    ['sprite_swap','[sprite_swap speaker=雨 sprite="assets/fg/day.png"]',
      {speaker:['speaker','雨'],portrait:['sprite',media[0].path]}],
    ['ch','[ch name=雨 text="天晴了"]',{speaker:['name','雨'],text:['text','天晴了']}],
    ['ch','[ch name=雪 text="$f.what"]',{speaker:['name','雪'],text:['text','$f.what']},true],
  ])
  return new SemanticIndex().sync({
    paths:[...docs.keys()],buffers:new Map(),
    read:async file => ({text:docs.get(file)!.source,revision:'first'}),
    parse:async file => docs.get(file)!.data,
  })
}
