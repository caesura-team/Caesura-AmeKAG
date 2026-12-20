// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { StudioBridge } from '../bridge'
import type { StoryIndex } from '../navigation/useStoryIndex'
import type { Propose } from '../navigation/proposal'
import { castSample,entry,media,route } from './sample'
import { CastPanel } from './CastPanel'
import type { RouteVisits } from '../routes/visits'

afterEach(() => { cleanup(); vi.restoreAllMocks() })
const click = (name:string) => fireEvent.click(screen.getByRole('button',{ name }))
const field = (label:string,value:string) => fireEvent.change(screen.getByLabelText(label),{target:{value}})

async function panel(current=true, routes?:RouteVisits, stale?:string, withUnknown=false) {
  const view = await castSample()
  if (withUnknown) {
    const remote = view.files.get(route)!
    const item = remote.data.assets[0]
    remote.data.assets.push({...item,cmd:'unlock',start:0,mode:'dynamic',path:'$f.gallery'})
  }
  const check = vi.fn(async (_view,path) => view.files.get(path)!)
  const index:StoryIndex = {supported:true,view,current:() => current,check,refresh:vi.fn(),progress:undefined,error:undefined}
  const readDocument=vi.fn(async (_id:string,path:string) => {
    const file=view.files.get(path)!
    return {ok:true,value:{path,text:file.raw,revision:stale===path?'changed':file.revision}}
  })
  const bridge = {listAssets:vi.fn(async () => ({ok:true,value:{assets:media}})),readDocument} as unknown as StudioBridge
  const propose = vi.fn<Propose>()
  const navigate = vi.fn()
  const project = {name:'Train',projectId:'demo',sessionId:'session',root:'demo',entry,documents:[entry,route]}
  render(<CastPanel project={project} bridge={bridge} index={index} activePath={entry} routes={routes}
    onPropose={propose} onNavigate={navigate} onClose={vi.fn()} />)
  await screen.findByLabelText('角色名称')
  return {propose,navigate,view,check,readDocument}
}

it('counts only reached scenes after checking every saved chapter, including a closed chapter', async () => {
  const routes:RouteVisits={session:'session',project:'demo',entry,partial:true,
    revisions:{[entry]:'first',[route]:'first'},visited:[{file:entry,name:null},{file:entry,name:null}]}
  const {readDocument}=await panel(true,routes)
  expect(await screen.findByText(/实际经过 · 1 个场景/)).toBeTruthy()
  expect(screen.getByText(/部分探索/)).toBeTruthy()
  expect(readDocument.mock.calls.map(row=>row[1]).sort()).toEqual([entry,route].sort())
  cleanup()
  await panel(true,routes,route)
  expect(await screen.findByText(/实际经过 · 剧本已变化/)).toBeTruthy()
  expect(screen.queryByText(/实际经过 · 1/)).toBeNull()
  cleanup()
  const other=await panel(true,{...routes,session:'previous'})
  expect(screen.getByText('实际经过 · 未采集')).toBeTruthy()
  expect(other.readDocument).not.toHaveBeenCalled()
})

it('previews a multi-chapter change of outfit and keeps runtime statistics honest', async () => {
  const {propose,check} = await panel()
  expect(screen.getByText('实际经过 · 未采集')).toBeTruthy()
  click('全选可修改项')
  field('立绘素材',media[1].path)
  click('预览换装')
  await waitFor(() => expect(propose).toHaveBeenCalledTimes(1))
  expect(check.mock.calls.map(row => row[1]).sort()).toEqual([entry,route].sort())
  const files = propose.mock.calls[0][1]
  expect(files.flatMap(row => row.edits)).toHaveLength(4)
  expect(files.every(row => row.edits.every(edit => edit.text.includes(media[1].path)))).toBe(true)
})

it('submits only an explicit preset save, and prevents a stale cast from being applied', async () => {
  const {propose} = await panel()
  field('服装','雨衣')
  field('表情','微笑')
  field('立绘素材',media[1].path)
  expect(propose).not.toHaveBeenCalled()
  click('预览保存预设')
  await waitFor(() => expect(propose).toHaveBeenCalledTimes(1))
  expect(propose.mock.calls[0][1][0].edits[0].text).toContain('; @caesura-cast-v1 ')
  cleanup()
  const stale = await panel(false)
  field('角色名称','新名字')
  click('预览改名')
  expect((await screen.findByRole('alert')).textContent).toMatch(/已变化/)
  expect(stale.propose).not.toHaveBeenCalled()
})

it('edits only matching lines and previews non-destructive reference replacement', async () => {
  const {propose} = await panel()
  click('全选可修改项')
  field('查找台词','下雨')
  field('替换文字','起风')
  click('预览台词批改')
  await waitFor(() => expect(propose).toHaveBeenCalledTimes(1))
  expect(propose.mock.calls[0][1][0].edits[0]).toMatchObject({text:'起风了',expected:'下雨了'})
  click('素材引用')
  field('原素材',media[0].path)
  field('新素材',media[1].path)
  click('预览替换引用')
  await waitFor(() => expect(propose).toHaveBeenCalledTimes(2))
  expect(propose.mock.calls[1][1]).toHaveLength(2)
})

it('carries unresolved media locations into the confirmation dialog without proposing any changes there',async()=>{
  const {propose,check}=await panel(true,undefined,undefined,true)
  click('素材引用')
  field('原素材',media[2].path)
  field('新素材',media[3].path)
  click('预览替换引用')
  await waitFor(()=>expect(propose).toHaveBeenCalledOnce())
  expect(check.mock.calls.map(row=>row[1]).sort()).toEqual([entry,route].sort())
  expect(propose.mock.calls[0][1].map(row=>row.path)).toEqual([entry])
  expect(propose.mock.calls[0][2]).toEqual([expect.stringContaining(route+' · 第 1 行 · [unlock]')])
})

it('blocks a stale project-wide replacement even when only a previously unrelated chapter changed', async()=>{
  const {propose,view,check}=await panel()
  check.mockImplementation(async(_,path)=>{
    if (path===route) throw new Error('外部文稿已变化')
    return view.files.get(path)!
  })
  click('素材引用')
  field('原素材',media[2].path)
  field('新素材',media[3].path)
  click('预览替换引用')
  expect(await screen.findByRole('alert')).toHaveProperty('textContent','外部文稿已变化')
  expect(check).toHaveBeenCalledWith(view,route)
  expect(propose).not.toHaveBeenCalled()
})
