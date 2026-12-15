import { expect, it } from 'vitest'
import { sampleView,station } from '../graph/sample'
import { planSourceEdits } from '../positionedEdits'
import { baseline, boxes, decodeTheme, declaration, plannedSkin, textLines } from './theme'

it('keeps every earlier UTF-8 position and restores a versioned theme with all authored literal bytes', async () => {
  const file = (await sampleView()).files.get(station)!
  const source = '; 角色 🎭\n' + file.source
  const current = {...file,raw:source,source,bytes:new TextEncoder().encode(source).length}
  const layout = {...baseline(),title:'列车 ]=] ]==] "夜"'}
  const change = plannedSkin(current,layout)
  const [patch] = planSourceEdits(source,change.edits)
  expect(patch.rangeOffset).toBe(source.length)
  const generated = source + patch.text
  expect(generated).toContain('; @caesura-ui-v1\n[ui_theme data=[===[')
  expect(declaration(generated)?.theme).toEqual(layout)
  const bytes = new TextEncoder().encode(generated).length
  const start = current.bytes + new TextEncoder().encode('; @caesura-ui-v1\n').length
  const storyToken = {token:file.data.tokens.length+1,cmd:'ui_theme',start,end:bytes-1}
  const after = {...current,raw:generated,source:generated,bytes,
    data:{...file.data,tokens:[...file.data.tokens,storyToken]}}
  expect(() => plannedSkin({...after,data:{...after.data,tokens:file.data.tokens}},null)).toThrow()
  expect(() => plannedSkin({...after,data:{...after.data,tokens:[{...storyToken,start:start+1}]}},layout)).toThrow()
  const [remove] = planSourceEdits(generated,plannedSkin(after,null).edits)
  expect(generated.slice(0,remove.rangeOffset)+generated.slice(remove.rangeOffset+remove.rangeLength)).toBe(source)
  expect(() => declaration(generated + patch.text)).toThrow()
  expect(() => declaration(generated.replace('@caesura-ui-v1','@caesura-ui-v3'))).toThrow()
})

it('rejects unsupported components, actions and cycles before producing any patch', () => {
  for (const components of [
    [{id:'unknown',kind:'text'}],[{id:'button',action:'run'}],[{id:'dialog',parent:'dialog'}],
    [{id:'image',asset:'https://other.invalid/private.png'}],[{id:'options',w:0}],[{id:'body'},{id:'body'}],
  ]) expect(() => decodeTheme({schema:1,components})).toThrow()
  expect(decodeTheme({schema:0,background:'#111122',color:'#eeeeff'})).toMatchObject({
    schema:1,panel:'#111122',foreground:'#eeeeff',
  })
})

it('maps centered and bottom anchors at three aspect ratios and flags long translated text', () => {
  const model = {...baseline(),scale:125}
  const layout = boxes(model,360,640)
  expect(layout.nodes.dialog).toEqual({x:11,y:455,w:338,h:166})
  expect(layout.nodes.body).toEqual({x:25,y:508,w:311,h:103})
  expect(layout.font).toBe(30)
  for (const [w,h] of [[360,640],[720,1280],[1920,1080]]) {
    const bounds = boxes(model,w,h)
    for (const rect of Object.values(bounds.nodes)) {
      expect(rect.x).toBeGreaterThanOrEqual(0)
      expect(rect.y).toBeGreaterThanOrEqual(0)
      expect(rect.x+rect.w).toBeLessThanOrEqual(w)
      expect(rect.y+rect.h).toBeLessThanOrEqual(h)
    }
    expect(textLines('長い文章。'.repeat(90),bounds.nodes.body,bounds).overflow).toBe(true)
  }
})
