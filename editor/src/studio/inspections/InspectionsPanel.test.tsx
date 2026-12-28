// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { StudioBridge } from '../bridge'
import type { InspectionCommand, InspectionReport } from './types'
import { InspectionsPanel } from './InspectionsPanel'

afterEach(cleanup)
const doc = { path:'章节.ks', text:'甲🚃TODO' }
const project = {root:'project', name:'列车', sessionId:'one', projectId:'p', entry:doc.path, documents:[doc.path]}
const rule = {id:'builtin.placeholder', name:'未完成的 TODO', builtIn:true, enabled:true, blocked:false, extensions:['.ks']}
const initial:InspectionReport = {
  sessionId:'one', protocol:'Caesura.Studio.Inspections/1', enabled:true,
  checked:0, diagnostics:[], truncated:false, rules:[rule],
}
const report:InspectionReport = {
  ...initial, checked:1, document:{path:doc.path, textSha256:'0'.repeat(64)},
  diagnostics:[{code:rule.id,path:doc.path,line:1,column:4,endLine:1,endColumn:8,severity:'info',message:'改掉占位符。'}],
}

function setup(check:(command:InspectionCommand) => Promise<InspectionReport>) {
  const inspect = vi.fn(async (_id:string, cmd:InspectionCommand) => ({ok:true,value:await check(cmd)}))
  const props = { project, bridge:{inspections:inspect} as unknown as StudioBridge, document:doc,
    onClose:vi.fn(), onReveal:vi.fn() }
  const view = render(<InspectionsPanel {...props}/>)
  return {inspect,props,view}
}

it('允许在 KAG Neo 剧本运行只匹配 .Ksn 的文稿规则', async () => {
  const {inspect,props,view} = setup(async () => ({...initial, rules:[{...rule, extensions:['.Ksn']}]}))
  const chapter = {...doc, path:'章节.Ksn'}
  view.rerender(<InspectionsPanel {...props} document={chapter} />)
  await screen.findByText(rule.name)
  const run = screen.getByRole('button',{name:'检查当前稿'}) as HTMLButtonElement
  expect(run.disabled).toBe(false)
  fireEvent.click(run)
  await waitFor(() => expect(inspect).toHaveBeenCalledWith('one', {action:'run',...chapter}))
})

it('检查当前未保存稿并按 UTF-16 列定位，内容改变后清除旧定位', async () => {
  const {inspect,props,view} = setup(async cmd => cmd.action === 'run' ? report : initial)
  await screen.findByText(rule.name)
  fireEvent.click(screen.getByRole('button',{name:'检查当前稿'}))
  fireEvent.click(await screen.findByRole('button',{name:/改掉占位符/}))
  expect(inspect).toHaveBeenCalledWith('one',{action:'run',...doc})
  expect(props.onReveal).toHaveBeenCalledWith(doc.path,1,4)
  view.rerender(<InspectionsPanel {...props} document={{...doc,text:'变动'}} />)
  expect(screen.queryByText(/改掉占位符/)).toBeNull()
  expect(screen.getByText(/文稿已变化/)).toBeTruthy()
  fireEvent.keyDown(screen.getByRole('dialog'),{key:'Escape'})
  expect(props.onClose).toHaveBeenCalledOnce()
})

it('检查未完成时仍能一键关闭，晚到的结果不能重新开启检查', async () => {
  let finish!:(v:InspectionReport)=>void
  const pending = new Promise<InspectionReport>(resolve=>{finish=resolve})
  const {inspect} = setup(async cmd => {
    if (cmd.action === 'run') return pending
    if (cmd.action === 'setAll') return {...initial,enabled:cmd.enabled}
    return initial
  })
  await screen.findByText(rule.name)
  fireEvent.click(screen.getByRole('button',{name:'检查当前稿'}))
  fireEvent.click(screen.getByRole('button',{name:'全部停用'}))
  await screen.findByRole('button',{name:'恢复检查'})
  finish(report)
  await waitFor(()=>expect(inspect).toHaveBeenCalledWith('one',{action:'setAll',enabled:false}))
  expect(screen.queryByText(/改掉占位符/)).toBeNull()
  expect((screen.getByRole('button',{name:'检查当前稿'}) as HTMLButtonElement).disabled).toBe(true)
})

it('外部规则需要受限能力，并允许移除已阻止的项目规则', async () => {
  const blocked = {...rule,id:'example.outer',name:'外部检查',builtIn:false,enabled:false,blocked:true,reason:'CAPABILITY' as const}
  const {inspect} = setup(async cmd => cmd.action === 'add' ? {...initial,rules:[rule,blocked]} : initial)
  await screen.findByText(rule.name)
  fireEvent.click(screen.getByRole('button',{name:'导入规则'}))
  fireEvent.change(screen.getByRole('textbox',{name:'规则 JSON'}),{target:{value:'{"id":"example.outer"}'}})
  fireEvent.click(screen.getByRole('button',{name:'添加到本工程'}))
  await screen.findByText(blocked.name)
  expect(screen.getByText(/不允许的能力/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'移除 外部检查'}))
  await waitFor(()=>expect(screen.queryByText(blocked.name)).toBeNull())
  expect(inspect).toHaveBeenCalledWith('one',{action:'remove',id:blocked.id})
})
