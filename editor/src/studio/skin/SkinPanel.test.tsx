// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { StudioBridge } from '../bridge'
import type { SourceProposal } from '../navigation/proposal'
import type { StoryIndex } from '../navigation/useStoryIndex'
import { sampleView,station,east,west } from '../graph/sample'
import { SkinPanel } from './SkinPanel'
import { declaration } from './theme'

afterEach(() => cleanup())
const input = (name:string,value:string) => fireEvent.change(screen.getByLabelText(name),{target:{value}})
const click = (name:string) => fireEvent.click(screen.getByRole('button',{name}))
async function renderSkin(current=true) {
  const view = await sampleView()
  const project = {projectId:'abc',name:'Demo',root:'demo',sessionId:'sample',entry:station,documents:[station,east,west]}
  const index:StoryIndex = {view,current:() => current,check:async (_,path) => view.files.get(path)!,
    supported:true,refresh:vi.fn(),error:undefined,progress:undefined}
  const propose = vi.fn<(title:string,changes:readonly SourceProposal[])=>void>()
  const bridge = {listAssets:async () => ({ok:true,value:{assets:[]}})} as unknown as StudioBridge
  render(<SkinPanel bridge={bridge} project={project} index={index} onNavigate={vi.fn()} onClose={vi.fn()} onPropose={propose} />)
  return {view,propose}
}
it('edits anchors and emits a single reviewed theme declaration without changing story tokens', async () => {
  const {view,propose} = await renderSkin()
  click('对话框')
  input('锚点','top')
  input('纵向偏移','5')
  input('作品标题','月台之夜')
  input('字号','30')
  expect(propose).not.toHaveBeenCalled()
  click('预览源码修改')
  await waitFor(() => expect(propose).toHaveBeenCalledTimes(1))
  const [change] = propose.mock.calls[0][1]
  const before = view.files.get(station)!
  expect(change.edits[0]).toMatchObject({start:before.bytes,end:before.bytes,expected:''})
  const theme = declaration(change.source + change.edits[0].text)!.theme
  expect(theme.title).toEqual('月台之夜')
  expect(theme.components[0]).toMatchObject({anchor:'top',y:5})
  expect(theme.fontSize).toBe(30)
})
it('exercises the second option without running a story and reveals overflow in portrait mode', async () => {
  const {propose} = await renderSkin()
  input('预览尺寸','360x640')
  input('页面模板','options')
  input('第二个选项','南站')
  click('试用控件')
  const control = screen.getByRole('button',{name:'2. 南站'})
  const first = screen.getByRole('button',{name:/^1\. /})
  fireEvent.keyDown(first,{key:'ArrowDown'})
  expect(document.activeElement).toBe(control)
  fireEvent.click(control)
  expect(screen.getByText('已选择 · 南站')).toBeTruthy()
  input('控件状态','disabled')
  expect((screen.getByRole('button',{name:'2. 南站'}) as HTMLButtonElement).disabled).toBe(true)
  input('第二个选项','很长的译文。'.repeat(45))
  click('定位溢出 · 选择按钮')
  expect(screen.getByRole('button',{name:'选择按钮'}).getAttribute('aria-pressed')).toBe('true')
  expect(propose).not.toHaveBeenCalled()
})
it('offers all system templates, locale preview and no stale write path', async () => {
  const {propose} = await renderSkin(false)
  for (const page of ['title','quick','settings','history','saves','cg','music','chapters']) input('页面模板',page)
  input('预览语言','en')
  expect(screen.getByText('Chapters')).toBeTruthy()
  click('预览源码修改')
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('已变化'))
  expect(propose).not.toHaveBeenCalled()
})

it('turns the system menu on explicitly, including the title and replay template', async () => {
  const {propose} = await renderSkin()
  const enable = screen.getByLabelText('启用标题和快捷菜单') as HTMLInputElement
  expect(enable.checked).toBe(false)
  fireEvent.click(enable)
  input('页面模板','endings')
  expect(screen.getByText('结局回忆',{selector:':not(option)'})).toBeTruthy()
  expect(propose).not.toHaveBeenCalled()
  click('预览源码修改')
  await waitFor(() => expect(propose).toHaveBeenCalledTimes(1))
  const [change] = propose.mock.calls[0][1]
  expect(declaration(change.source + change.edits[0].text)!.theme.systemMenu).toBe(true)
})
