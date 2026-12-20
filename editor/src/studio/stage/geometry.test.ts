import { describe, expect, it } from 'vitest'
import { fitStage, groupIssue, stagePoint, translated, type StageItem } from './geometry'

const size = {width:1920,height:1080}
const rect = {left:20,top:30,width:1000,height:1000}
describe('logical stage geometry', () => {
  it('subtracts both the viewport origin and the letterbox without applying a device scale twice', () => {
    expect(fitStage(size, rect)).toMatchObject({width:1000,height:562.5,left:0,top:218.75})
    expect(stagePoint(size,rect,520,530)).toEqual({x:960,y:540})
    expect(stagePoint(size,rect,520,130)).toBeUndefined()
    expect(stagePoint(size,rect,20,248.75)).toEqual({x:0,y:0})
    expect(stagePoint(size,rect,1020,248.75)).toBeUndefined()
    expect(stagePoint(size,rect,20,811.25)).toBeUndefined()
    const wide = {...rect, width:2400,height:1080}
    expect(stagePoint(size,wide,1220,570)).toEqual({x:960,y:540})
    expect(stagePoint(size,wide,259,40)).toBeUndefined()
    expect(stagePoint(size,wide,260,30)).toEqual({x:0,y:0})
    expect(stagePoint(size,{...rect,width:0},520,530)).toBeUndefined()
  })

  it('clamps a group as one unit and reports locked, hidden, mirrored, off-stage or foreign sources', () => {
    const one:StageItem = {key:'one',x:5,y:40,layer:'a',name:'甲',z:1,visible:true,opacity:255,source:'one.ks'}
    const two = {...one,key:'two',name:'乙',x:1915,y:130}
    expect(translated(size,[one,two],1000,-500)).toEqual([{key:'one',x:9,y:0},{key:'two',x:1919,y:90}])
    expect(translated(size,[two,one],-500,1000)).toEqual([{key:'two',x:1910,y:1079},{key:'one',x:0,y:989}])
    for (const change of [{blocked:'锁定'}, {opacity:0}, {visible:false}, {x:1920}, {y:-1},
      {source:'other.ks'}, {mirrored:true}]) {
      expect(groupIssue(size,[one,{...two,...change}])).toMatch(/^乙/)
    }
  })
})
