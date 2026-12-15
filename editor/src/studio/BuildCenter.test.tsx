// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest'
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import type { StudioBridge,GameIdentity } from './bridge'
import { BuildCenter } from './BuildCenter'

afterEach(cleanup)
const project = {projectId:'p',sessionId:'s',name:'银河',entry:'a.ks',root:'/story',documents:['a.ks']}
const original:GameIdentity = {name:'银河',version:'1.2',gameId:'ffa05535-00ca-4a6b-be25-0a7c93dfe246'}
const ok = <T,>(value:T) => ({ok:true,value} as const)
const button = (name:string) => screen.getByRole('button',{name}) as HTMLButtonElement
function setup(blocked=false) {
  const save = vi.fn(),start = vi.fn(),goto = vi.fn(),refresh = vi.fn()
  const bridge = {
    authorPlatform:'win32',
    readIdentity:vi.fn(async () => ok(original)),
    planIdentity:vi.fn(async (_s,input) => ok({token:'p1',action:input.independent?'independent':'update',
      before:original,after:{...original,name:input.name,version:input.version,
        gameId:input.independent ? '51cb6d94-f7fd-4f13-8f39-ce2c66d5a2d7' : original.gameId}})),
    applyIdentity:vi.fn(async () => ok({identity:{...original,name:'远航'},changed:true,backup:'archive.bak'})),
    checkProject:vi.fn(async () => ok({schema:1,target:'native',passed:false,diagnostics:[{path:'a.ks',line:4,column:8,
      severity:'error',code:'MEDIA_MISSING',message:'缺少图片'}]})),
  }
  render(<BuildCenter project={project} bridge={bridge as unknown as StudioBridge}
    tools={{checking:false,failed:false,report:undefined,inspect:vi.fn(),available:key => key !== 'web'}}
    dirty={blocked?2:0} blocked={undefined} busy={false}
    onSave={save} onBuild={start} onClose={vi.fn()} onInspect={vi.fn()} onNavigate={goto} onRefresh={refresh} />)
  return {save,start,goto,bridge,refresh}
}
it('separates a reviewed identity update from backup and independent copies',async () => {
  const {bridge,refresh} = setup()
  const input = await screen.findByDisplayValue('银河')
  await screen.findByText(original.gameId)
  fireEvent.change(input,{target:{value:'远航'}})
  fireEvent.click(button('预览身份变更'))
  await screen.findByText(/沿用原存档/)
  expect(bridge.applyIdentity).not.toHaveBeenCalled()
  fireEvent.click(button('取消变更'))
  fireEvent.click(screen.getByRole('checkbox'))
  fireEvent.click(button('预览身份变更'))
  await screen.findByText(/新的存档目录/)
  fireEvent.click(button('取消变更'))
  fireEvent.click(screen.getByRole('checkbox'))
  fireEvent.click(button('预览身份变更'))
  await screen.findByText(/沿用原存档/)
  fireEvent.click(button('确认并备份清单'))
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce())
  expect(bridge.applyIdentity).toHaveBeenCalledWith('s','p1')
  expect(screen.getByText(/archive.bak/)).toBeTruthy()
})
it('does not launch a broken package and routes actionable failures to their source', async () => {
  const {start,goto} = setup()
  await screen.findByText(original.gameId)
  fireEvent.click(button('检查并导出 ZIP'))
  fireEvent.click(await screen.findByRole('button',{name:/缺少图片/}))
  expect(goto).toHaveBeenCalledWith('a.ks',4,8)
  expect(start).not.toHaveBeenCalled()
})
it('shows the missing tool and unsaved work without enabling a pretend export',async () => {
  const {save,start} = setup(true)
  await screen.findByText(original.gameId)
  fireEvent.click(button('Web ZIP'))
  expect(screen.getByText(/Node.js/)).toBeTruthy()
  expect(button('检查并导出 ZIP').disabled).toBe(true)
  fireEvent.click(button('保存全部文稿'))
  expect(save).toHaveBeenCalledOnce()
  expect(start).not.toHaveBeenCalled()
})
