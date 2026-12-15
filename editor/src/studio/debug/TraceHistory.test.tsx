// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {afterEach,expect,it,vi} from 'vitest'
import {TraceHistory} from './TraceHistory'
import type {Debugger} from './useKagDebugger'
afterEach(cleanup)
const point={id:7,path:'story.ks',line:23,column:4,depth:0,command:'set'}
const report={schema:1,seed:123,choiceId:5,bytes:100,maxBytes:65536,earliest:3,steps:[point],inputs:[],dropped:0,
  engineSha256:'1'.repeat(64),scriptSha256:'2'.repeat(64),resourceSha256:'3'.repeat(64),
  current:{id:8,state:{'f.path':'1','audio.bgm':'false'}},writes:{'f.path':point}}
function fixture() {
  const debug = {view:{phase:'paused',pauseId:4,change:0,pending:false},recording:true,runId:'a',started:true,
    perform:async (fn:()=>Promise<void>)=>fn(),send:vi.fn(async () => report),fail:vi.fn(),navigate:vi.fn(),saveTrace:vi.fn()}
  return {debug,ui:()=><TraceHistory debug={debug as unknown as Debugger}/>}
}
it('compares retained state, links the originating instruction and uses only the current choice id',async () => {
  const {debug,ui}=fixture()
  const {rerender}=render(ui())
  fireEvent.click(await screen.findByRole('button',{name:'固定为对照'}))
  debug.view={...debug.view,pauseId:8}
  debug.send.mockResolvedValueOnce({...report,choiceId:7,current:{id:14,state:{'f.path':'2','audio.bgm':'false'}}})
  rerender(ui())
  fireEvent.click(await screen.findByRole('button',{name:/f.path.*1.*2/}))
  expect(debug.navigate).toHaveBeenCalledWith(point)
  fireEvent.click(screen.getByRole('button',{name:'回到选择前'}))
  expect(debug.send).toHaveBeenLastCalledWith({command:'rewindChoice',choiceId:7,pauseId:8})
  fireEvent.click(screen.getByRole('button',{name:'导出最小路线'}))
  expect(debug.saveTrace).toHaveBeenCalledWith(8)
})
it('never enables an expired pause after resuming and does not substitute zero for missing metrics',async () => {
  const {debug,ui}=fixture()
  let done!:(value:typeof report)=>void
  debug.send.mockImplementationOnce(()=>new Promise(resolve=>{done=resolve}))
  const {rerender}=render(ui())
  await waitFor(()=>expect(debug.send).toHaveBeenCalled())
  debug.view={...debug.view,phase:'running'}
  rerender(ui())
  done(report)
  await waitFor(()=>expect(screen.queryByText('回到选择前')).toBeNull())
  expect(screen.queryByText('0 ms')).toBeNull()
})
