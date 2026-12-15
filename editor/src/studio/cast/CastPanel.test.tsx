// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { StudioBridge } from '../bridge'
import type { StoryIndex } from '../navigation/useStoryIndex'
import type { SourceProposal } from '../navigation/proposal'
import { castSample,entry,media,route } from './sample'
import { CastPanel } from './CastPanel'

afterEach(() => { cleanup(); vi.restoreAllMocks() })
const click = (name:string) => fireEvent.click(screen.getByRole('button',{ name }))
const field = (label:string,value:string) => fireEvent.change(screen.getByLabelText(label),{target:{value}})

async function panel(current=true) {
  const view = await castSample()
  const check = vi.fn(async (_view,path) => view.files.get(path)!)
  const index:StoryIndex = {supported:true,view,current:() => current,check,refresh:vi.fn(),progress:undefined,error:undefined}
  const bridge = {listAssets:vi.fn(async () => ({ok:true,value:{assets:media}}))} as unknown as StudioBridge
  const propose = vi.fn<(title:string,changes:readonly SourceProposal[]) => void>()
  const navigate = vi.fn()
  const project = {name:'Train',projectId:'demo',sessionId:'session',root:'demo',entry,documents:[entry,route]}
  render(<CastPanel project={project} bridge={bridge} index={index} activePath={entry}
    onPropose={propose} onNavigate={navigate} onClose={vi.fn()} />)
  await screen.findByLabelText('角色名称')
  return {propose,navigate,view,check}
}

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
