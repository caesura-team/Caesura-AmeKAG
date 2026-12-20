import { expect, it } from 'vitest'
import { sampleView, station } from '../graph/sample'
import { readDirectory, saveLook, directoryEdit, removeLook } from './profile'
import { planSourceEdits } from '../positionedEdits'
import type { StudioAsset } from '../bridge'

const assets:StudioAsset[] = [
  {kind:'fg',path:'assets/fg/晴.png',name:'晴.png'}, {kind:'fg',path:'assets/fg/雨.png',name:'雨.png'},
  {kind:'voice',path:'assets/voice/1.wav',name:'1.wav'},
]
const look = {name:'遥',outfit:'晨装',expression:'微笑',portrait:assets[0].path,voice:assets[2].path}
it('mints separate actor, preset and asset IDs only on an explicit edit and reconstructs them after reopening', async () => {
  const file = (await sampleView()).files.get(station)!
  const empty = readDirectory(file.source)
  expect(empty.roles).toEqual([])
  const directory = saveLook(empty,look,assets)
  expect(empty.roles).toEqual([])
  expect(directory.assets.length).toBe(2)
  const actor = directory.roles[0]
  expect(new Set([actor.id,actor.looks[0].id,...directory.assets.map(asset => asset.id)]).size).toBe(4)
  const edit = directoryEdit(file,directory)
  const [change] = planSourceEdits(file.source,[edit])
  expect(change).toEqual({rangeLength:0,rangeOffset:0,text:expect.stringMatching(/^; @caesura-cast-v1 /)})
  expect(readDirectory(change.text + file.source)).toEqual(directory)
  const more = saveLook(directory,{...look,outfit:'晚装',portrait:assets[1].path},assets)
  expect(more.assets.length).toBe(3)
  expect(more.roles[0].id).toBe(actor.id)
  expect(more.roles[0].looks[1].voice).toBe(actor.looks[0].voice)
  const revised = saveLook(more,{...look,outfit:'雨衣'},assets,actor.looks[0].id)
  expect(revised.roles[0].looks[0]).toMatchObject({id:actor.looks[0].id,outfit:'雨衣'})
  expect(removeLook(more,actor.looks[0].id).roles[0].looks).toHaveLength(1)
})
it('never overwrites a malformed or future catalog, creates duplicate outfits or binds an unknown media path', () => {
  const empty = readDirectory('*start\n[end]')
  for (const bad of ['; @caesura-cast-v2 {}', '; @caesura-cast-v1 not-json', '; @caesura-cast-v1 {"schema":1}',
    '; @caesura-cast-v1 {"schema":1,"roles":[],"assets":[],"extra":true}', '; begin\n; @caesura-cast-v1 {}']) {
    expect(() => readDirectory(bad)).toThrow()
  }
  expect(() => saveLook(empty,{...look,portrait:'../private'},assets)).toThrow()
  expect(() => saveLook(empty,{...look,portrait:assets[2].path},assets)).toThrow()
  expect(() => saveLook(empty,{...look,name:'$f.actor'},assets)).toThrow()
  const saved = saveLook(empty,look,assets)
  expect(() => saveLook(saved,look,assets)).toThrow()
  expect(() => saveLook(saved,look,assets,'missing-id')).toThrow()
})
