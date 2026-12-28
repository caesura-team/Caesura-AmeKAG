import { expect, it } from 'vitest'
import { planSourceEdits } from '../positionedEdits'
import { sampleView, station, east, west } from './sample'
import { connect, createScene, disconnect, revise, type GraphChange } from './author'

const start = {path:station,label:'*start'}
const home = {path:west,label:'*home'}
const bay = {path:east,label:'*bay'}
function apply({source,edits}:GraphChange) {
  return planSourceEdits(source,edits).reverse().reduce((text,part) =>
    text.slice(0,part.rangeOffset)+part.text+text.slice(part.rangeOffset+part.rangeLength),source)
}
it('creates a new ending and links it from another chapter in one review', async () => {
  const view = await sampleView()
  const plan = createScene(view,east,'harbour','灯塔到了。',home)
  expect(plan.changes.map(change => change.path).sort()).toEqual([east,west].sort())
  const chapter = plan.changes.find(change => change.path === east)!
  expect(apply(chapter)).toContain('*harbour\n[ch text="灯塔到了。"]\n[p]\n[end]')
  expect(apply(plan.changes.find(change => change.path === west)!)).toContain('[jump target="东方 线.Ksn::*harbour"]')
  expect(() => createScene(view,east,'*bay','')).toThrow(/已存在/)
  expect(() => createScene(view,east,'a]\n[end]','')).toThrow()
})
it('adds an option into the existing group and quotes author text without creating extra tags', async () => {
  const view = await sampleView()
  const text = apply(connect(view,start,bay,{kind:'choice',caption:'他说 "好" [end]',condition:'f.a >= 2'}).changes[0])
  expect(text.match(/\[select\]/g)).toHaveLength(1)
  expect(text).toContain('[sel target="assets/script/东方 线.Ksn::*bay" text=\'他说 "好" [end]\' cond="f.a >= 2"]\n[endselect]')
  expect(() => connect(view,start,home,{kind:'jump'})).toThrow()
  expect(() => connect(view,start,home,{kind:'choice', caption:' '})).toThrow()
  expect(apply(connect(view,home,bay,{kind:'call'}).changes[0])).toContain('[call target="东方 线.Ksn::*bay"]\n[end]')
})
it('changes just the selected route, preserving comments, adjacent labels and quotes', async () => {
  const view = await sampleView()
  const origin = view.files.get(station)!
  const [first,second] = origin.data.edges.filter(e => e.kind === 'choice')
  const plan = revise(view,start,first,home,{caption:'再出发🚉',condition:'f.a ~= 3'})
  expect(apply(plan.changes[0])).toBe(origin.source.replace('东方 线.Ksn::*beach','west.Ksn::*home')
    .replace('看海','再出发🚉').replace('f.open','f.a ~= 3'))
  const changed = apply(revise(view,start,second,bay,{caption:'海湾',condition:'f.open'}).changes[0])
  expect(changed).toContain('[sel target="assets/script/东方 线.Ksn::*bay" caption="海湾" cond="f.open"]')
  expect(apply(disconnect(view,start,first).changes[0])).not.toContain('看海')
  expect(() => revise(view,start,{...first,start:first.start+1},home)).toThrow()
  expect(() => disconnect(view,start,origin.data.edges[0])).toThrow()
  expect(() => connect(view,start,{path:'unknown.ks',label:'*home'},{kind:'jump'})).toThrow()
})
