// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest'
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import type { StudioBridge } from '../bridge'
import { DebugSidebar } from './DebugSidebar'
import { DebugDialogs } from './Controls'
import { useKagDebugger } from './useKagDebugger'

function setup(dirty=false) {
  const state={project:{sessionId:'session',projectId:'replay',entry:'story.ks',documents:['story.ks']},
    files:[{saved:{path:'story.ks',revision:'a'.repeat(64)}}]}
  const saveAll=vi.fn(async()=>{dirty=false;return true})
  const workspace={state,live:{current:state},dirty:()=>dirty,saveAll} as unknown as Parameters<typeof useKagDebugger>[1]
  const start=vi.fn<NonNullable<StudioBridge['debugStart']>>(async()=>({
    ok:false,error:{code:'CANCELLED',message:'选择已取消'},
  }))
  const bridge={debugStart:start,debugCommand:vi.fn(),onDebugEvent:()=>()=>{}} as unknown as StudioBridge
  function Host() {
    const debug=useKagDebugger(bridge,workspace,{} as Parameters<typeof useKagDebugger>[2],vi.fn(),vi.fn())
    return <><DebugSidebar debug={debug} canStart/><DebugDialogs debug={debug}/><output>{debug.error}</output></>
  }
  render(<Host/>)
  return {start,saveAll}
}
afterEach(()=>{cleanup();localStorage.removeItem('caesura.studio.debug.v1.replay')})

it('only sends a replay request after recording is enabled, and a cancelled picker leaves the debugger idle',async()=>{
  const {start}=setup()
  expect(screen.queryByRole('button',{name:'回放调试路线'})).toBeNull()
  fireEvent.click(screen.getByLabelText('记录调试路线'))
  fireEvent.click(screen.getByRole('button',{name:'回放调试路线'}))
  await waitFor(()=>expect(start).toHaveBeenCalledTimes(1))
  const [id,,input]=start.mock.calls[0]
  expect(id).toBe('session')
  expect(input).toMatchObject({replay:true,stopOnEntry:false,trace:{seed:1,profile:false}})
  expect(input).not.toHaveProperty('path')
  expect(await screen.findByText('就绪')).toBeTruthy()
  expect(screen.queryByText('选择已取消')).toBeNull()
})

it('a dirty chapter must save first and the confirmation retains replay mode',async()=>{
  const {start,saveAll}=setup(true)
  fireEvent.click(screen.getByLabelText('记录调试路线'))
  fireEvent.click(screen.getByRole('button',{name:'回放调试路线'}))
  expect(start).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button',{name:'保存并回放'}))
  await waitFor(()=>expect(start).toHaveBeenCalledTimes(1))
  expect(saveAll).toHaveBeenCalledTimes(1)
  expect(start.mock.calls[0][2]).toMatchObject({replay:true})
})
