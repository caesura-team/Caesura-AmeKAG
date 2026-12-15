import { expect, it } from 'vitest'
import { planSourceEdits } from '../positionedEdits'
import type { SourceProposal } from '../navigation/proposal'
import { castSample,entry,media,route } from './sample'
import { readDirectory,saveLook } from './profile'
import { roster, statistics } from './model'
import { changeRows,renameRole,replaceMedia } from './operations'
import { quoted } from '../sceneActions'
import { replace } from '../graph/author'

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
