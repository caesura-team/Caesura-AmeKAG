import { expect, it } from 'vitest'
import { planSourceEdits } from '../positionedEdits'
import type { SourceProposal } from '../navigation/proposal'
import { castSample,entry,media,route } from './sample'
import { readDirectory,saveLook } from './profile'
import { roster, statistics } from './model'
import { changeRows,renameRole,replaceMedia } from './operations'
import { quoted } from '../sceneActions'
import { replace } from '../graph/author'
import { SemanticIndex, type Asset } from '../../../professional/semantic-index.mjs'

it('prevents an authored suffix from swallowing the first bracket of the closing delimiter', async () => {
  const file = (await castSample()).files.get(entry)!
  const source = '[ch text=[=[plain]=]]'
  const literal = {start:12,end:17,expected:'plain'}
  const value = "他答 '是' \"好\" ]="
  const next = replace({...file,source,raw:source},literal,value)
  expect(next.expected).toBe('[=[plain]=]')
  expect(next.text).toBe('[==[' + value + ']==]')
  const nested = value + '] ]=='
  expect(quoted(nested)).toBe('[===[' + nested + ']===]')
})

function changed(changes:readonly SourceProposal[],path:string) {
  const row = changes.find(row => row.path === path)!
  return planSourceEdits(row.source,row.edits).reverse().reduce((raw,change) =>
    raw.slice(0,change.rangeOffset) + change.text + raw.slice(change.rangeOffset + change.rangeLength),row.source)
}
it('maps assets and aliases once, distinguishes unmeasured play from static reachability', async () => {
  const view = await castSample()
  const model = roster(view)
  expect(model.roles.get('雨')).toHaveLength(4)
  expect(model.references.get(media[0].path)).toHaveLength(2)
  expect(model.references.get(media[2].path)).toHaveLength(1)
  expect(statistics(view,entry)).toMatchObject({visited:null,reachable:1,total:2})
  expect(statistics(view,entry,[{file:entry,name:null},{file:entry,name:null}]).visited).toBe(1)
})
it('updates selected portraits, aliases and lines without modifying neighbouring words or speakers', async () => {
  const view = await castSample()
  const rows = roster(view).roles.get('雨')!
  const changes = changeRows(view,rows.map(row => ({row,portrait:media[1].path,...(row.line.text && {
    text:'他说 "雨" [end]',voice:media[3].path})})),media)
  const a = changed(changes,entry), b = changed(changes,route)
  expect(a).toContain('message=\'他说 "雨" [end]\' storage="assets/fg/夜 色.png" voicefile="assets/voice/b.wav"')
  expect(a).toContain('[ch name=晴 text="下雨了"]')
  expect(b).toContain('[csp 雨 x=2 storage="assets/fg/夜 色.png"]')
  expect(b).toContain('[sprite_swap speaker=雨 sprite="assets/fg/夜 色.png"]')
  expect(b).toContain('[ch name=雨 text=\'他说 "雨" [end]\' sprite="assets/fg/夜 色.png" voice="assets/voice/b.wav"]')
  expect(b).toContain('[ch name=雪 text="$f.what"]')
})
it('preserves the implicit csp portrait when renaming and refuses ambiguous or dynamic edits', async () => {
  const view = await castSample()
  const model = roster(view)
  const changes = renameRole(view,entry,model,'雨','风 铃')
  expect(changed(changes,route)).toContain('[csp "风 铃" x=2 storage="assets/char/雨.png"]')
  expect(changed(changes,entry)).toContain('character="风 铃"')
  expect(() => renameRole(view,entry,model,'雨','晴')).toThrow()
  expect(() => changeRows(view,[{row:model.roles.get('雪')![0],text:'bad'}],media)).toThrow()
  expect(() => changeRows(view,[{row:model.roles.get('雨')![0],voice:media[1].path}],media)).toThrow()
  const stale = {...model.roles.get('雨')![0],line:{...model.roles.get('雨')![0].line}}
  expect(() => changeRows(view,[{row:stale,text:'bad'}],media)).toThrow()
})
it('relinks references and presets together, retaining asset IDs and leaving files untouched', async () => {
  const view = await castSample()
  const original = view.files.get(entry)!.source
  const preset = saveLook(readDirectory(original),
    {name:'雨',outfit:'日常',expression:'开心',portrait:media[0].path,voice:media[2].path},media)
  const changes = replaceMedia(view,entry,roster(view),preset,media[0].path,media[1])
  const after = changed(changes,entry)
  expect(readDirectory(after).assets[0]).toEqual({...preset.assets[0],path:media[1].path})
  expect(changed(changes,route)).toContain('sprite="assets/fg/夜 色.png"')
  expect(view.files.get(entry)!.source).toBe(original)
  expect(() => replaceMedia(view,entry,roster(view),preset,media[0].path,media[2])).toThrow()
})

// The Lua integration test checks the corresponding grammar and raw slices.
async function gallerySample() {
  const old = media[0].path
  const literal = old.replace('/','\\/')
  const data = '{"schema":1,"title":"' + old + '","components":[{"id":"image","asset":"' + literal + '"}]}'
  const unlock = '[unlock id="' + old + '"]'
  const theme = '[ui_theme data=[=[' + data + ']=]]'
  const source = '; 美术 🚉\n' + unlock + '\n[end]\n' + theme
  const bytes = (s:string) => new TextEncoder().encode(s).length
  const offset = (s:string) => bytes(source.slice(0,source.indexOf(s)))
  const tokens = [unlock,'[end]',theme].map((raw,i) =>
    ({cmd:['unlock','end','ui_theme'][i],start:offset(raw),end:offset(raw)+bytes(raw),token:i+1}))
  const binding = (token:number,field:string,expected:string):Asset => ({...tokens[token-1],field,
    start:offset(expected),end:offset(expected)+bytes(expected),expected,mode:'static',path:old})
  const assets = [binding(1,'id',old),{...binding(3,'data',literal),dataBytes:bytes(data)}]
  const view = await new SemanticIndex().sync({paths:[entry],buffers:new Map(),
    read:async () => ({revision:'new',text:source}),
    parse:async () => ({schema:1,bytes:bytes(source),complete:true,tokens,exits:[],cast:[],issues:[],assets,edges:[],definitions:[]})})
  return {view,source,old,literal}
}

it('relinks the precise JSON image and gallery path, guarding the KAG delimiter and unrelated title text', async () => {
  const {view,source,old,literal}=await gallerySample()
  const next={...media[1],path:"assets/fg/旅']=]程.png"}
  const edits=replaceMedia(view,entry,roster(view),readDirectory(source),old,next)
  const after=changed(edits,entry)
  expect(edits).toHaveLength(1)
  expect(edits[0].edits).toHaveLength(2)
  expect(after).toContain('[unlock id="'+next.path+'"]')
  expect(after).toContain('"title":"'+old+'"')
  expect(after).not.toContain(literal)
  const payload=after.split('[ui_theme data=[=[')[1].slice(0,-4)
  expect(payload).not.toContain(']=]')
  expect(payload).not.toContain("'")
  expect(JSON.parse(payload).components[0].asset).toBe(next.path)
})

it('prevents an incompatible replacement from updating only a subset of the usages', async () => {
  const {view,source,old}=await gallerySample()
  for (const path of ['assets/fg/a.webp','assets/fg/' + '雨'.repeat(350) + '.png']) {
    expect(() => replaceMedia(view,entry,roster(view),readDirectory(source),old,{...media[1],path})).toThrow(/标题|鉴赏/)
  }
  expect(view.files.get(entry)!.source).toBe(source)
})

it('shows only the changed preset paths and preserves every other byte of an authored directory', async () => {
  const a='4699d34d-fb34-4291-bd59-1610b25adde8', b='4c43c7d0-7bb3-477b-adff-766dd608ddef'
  const old=media[0].path, escaped=old.replace('day','\\u0064ay')
  const source='; @caesura-cast-v1 { "roles": [], "schema": 1, "assets": [ '+
    '{"id":"'+a+'", "path":"'+escaped+'", "kind":"fg"}, '+
    '{"id":"'+b+'", "path":"'+old+'", "kind":"fg"} ] }\n[end]'
  function span(id:string,expected:string){
    const start=source.indexOf(expected)
    return {id,expected,start,end:start+expected.length,path:old}
  }
  const castAssets=[span(a,escaped),span(b,old)]
  const view=await new SemanticIndex().sync({paths:[entry],buffers:new Map(),
    read:async()=>({revision:'source',text:source}),
    parse:async()=>({schema:1,bytes:source.length,complete:true,tokens:[],exits:[],cast:[],castAssets,issues:[],assets:[],edges:[],definitions:[]})})
  const plan=()=>replaceMedia(view,entry,roster(view),readDirectory(source),old,media[1])
  expect(plan()[0].edits.map(edit=>edit.expected)).toEqual([escaped,old])
  expect(changed(plan(),entry)).toEqual(source.replace(escaped,media[1].path).replace(old,media[1].path))
  castAssets[1].id=a
  expect(plan).toThrow()
})

it('keeps paths with spaces inside a quoted preload list and rejects splitting the list', async () => {
  const old=media[0].path
  const source='[preload type=texture path="'+old+', bg.png, '+old+'"]'
  const token={cmd:'preload',token:1,start:0,end:source.length}
  const assets=[source.indexOf(old),source.lastIndexOf(old)].map(start=>({
    ...token,start,end:start+old.length,mode:'static' as const,field:'path',expected:old,path:old,preload:'quoted' as const,
  }))
  const view=await new SemanticIndex().sync({paths:[entry],buffers:new Map(),
    read:async()=>({revision:'source',text:source}),
    parse:async()=>({schema:1,bytes:source.length,complete:true,tokens:[token],exits:[],cast:[],issues:[],assets,edges:[],definitions:[]})})
  const plan=(path:string)=>replaceMedia(view,entry,roster(view),readDirectory(source),old,{...media[1],path})
  expect(changed(plan(media[1].path),entry)).toBe(source.replaceAll(old,media[1].path))
  expect(()=>plan('assets/fg/bad,name.png')).toThrow(/预加载/)
})
