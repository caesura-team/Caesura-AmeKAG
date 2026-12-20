// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest'
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import type { StudioBridge, StudioWorkspace } from '../bridge'
import { RoutePanel } from './RoutePanel'
import type { RouteInput, RouteReport, RouteResult } from './types'

const project:StudioWorkspace = {name:'车站',projectId:'1',root:'project',documents:['story.ks'],sessionId:'test',entry:'story.ks'}
const place={id:1,path:'story.ks',offset:7,line:2,token:2,cmd:'assert',label:'*start'}
const row:RouteResult={status:'failure',reason:'assert',choices:[],decisions:[],steps:[1],where:place,
  proof:'1'.repeat(16),state:'2'.repeat(16),random:42}
const report:RouteReport = {
  schema:1,mode:'explore',entry:'story.ks',status:'partial',seed:42,runs:1,elapsedMs:10,firstFailure:1,ignoredLua:1,omitted:0,
  snapshot:'1'.repeat(64),sourceHash:'a'.repeat(16),revisions:{'story.ks':'b'.repeat(64)},
  limits:{maxTokens:2000,maxStates:500,maxDepth:32,timeMs:300000},
  results:[row],nodes:[place],edges:[],unvisitedCount:1,unvisited:[{...place,line:3,cmd:'end'}],unparsed:[],
}
function fixture(saved=true) {
  const exploreRoutes=vi.fn(async (_:string,input:RouteInput)=>({ok:true,value:input.mode==='explore'?report:{...report,status:'verified',mode:'replay'}}))
  const cancelRoutes=vi.fn(async()=>({ok:true,value:true}))
  const readDocument=vi.fn(async()=>({ok:true,value:{path:'story.ks',text:'\ufeff*start\r\n[assert exp="false"]\r\n[end]',revision:'b'.repeat(64)}}))
  const bridge={exploreRoutes,cancelRoutes,readDocument} as unknown as StudioBridge
  const onClose=vi.fn(),onNavigate=vi.fn(),onMeasured=vi.fn()
  const panel=(clean:boolean)=><RoutePanel bridge={bridge} project={project} saved={clean} onNavigate={onNavigate}
    onMeasured={onMeasured} onClose={onClose}/>
  const view=render(panel(saved))
  return {view,exploreRoutes,cancelRoutes,onNavigate,onClose,onMeasured,readDocument,clean:(value:boolean)=>view.rerender(panel(value))}
}
const action=(name:string)=>screen.getByRole('button',{name})
const start=()=>fireEvent.click(action('开始探索'))
afterEach(cleanup)

it('requires a clean saved project and keeps limits inside the CLI contract',()=>{
  const {exploreRoutes,clean}=fixture(false)
  expect((action('开始探索') as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByText(/请先保存/)).toBeTruthy()
  clean(true)
  fireEvent.change(screen.getByLabelText('随机种子'),{target:{value:'0'}})
  expect((action('开始探索') as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('随机种子'),{target:{value:'77'}})
  fireEvent.click(action('探索预算'))
  fireEvent.change(screen.getByLabelText('最多状态'),{target:{value:'501'}})
  expect((action('开始探索') as HTMLButtonElement).disabled).toBe(true)
  expect(exploreRoutes).not.toHaveBeenCalled()
})

it('replays a shortest failure with the original seed and navigates to normalized UTF-8 offsets',async()=>{
  const {exploreRoutes,onNavigate}=fixture()
  start()
  expect(await screen.findByText('最短失败路线')).toBeTruthy()
  expect(exploreRoutes.mock.calls[0][1]).toEqual({mode:'explore',seed:42,...report.limits})
  fireEvent.change(screen.getByLabelText('随机种子'),{target:{value:'77'}})
  fireEvent.click(action('回放这条路线'))
  expect(await screen.findByText(/回放一致/)).toBeTruthy()
  expect(exploreRoutes.mock.calls[1][1]).toEqual({mode:'replay',seed:42,...report.limits,
    decisions:row.decisions,snapshot:report.snapshot,proof:row.proof})
  fireEvent.click(action('定位停点'))
  await waitFor(()=>expect(onNavigate).toHaveBeenCalledWith('story.ks','*start\n[assert exp="false"]\n[end]',7))
})

it('lists unexplored positions and refuses an externally modified document',async()=>{
  const {onNavigate,onMeasured,readDocument}=fixture()
  start()
  await screen.findByText('最短失败路线')
  fireEvent.click(action('未经过'))
  expect(screen.getByRole('button',{name:/第 3 行.*end/})).toBeTruthy()
  readDocument.mockResolvedValueOnce({ok:true,value:{path:'story.ks',text:'different',revision:'c'.repeat(64)}})
  fireEvent.click(action('定位停点'))
  expect(await screen.findByRole('alert')).toHaveProperty('textContent',expect.stringContaining('剧本已变化'))
  expect(onNavigate).not.toHaveBeenCalled()
  expect(onMeasured).toHaveBeenLastCalledWith(undefined)
})

it('publishes a bounded scene summary for exploration but not for a single replay',async()=>{
  const {onMeasured}=fixture()
  start()
  await screen.findByText('最短失败路线')
  expect(onMeasured).toHaveBeenLastCalledWith({session:'test',project:'1',entry:'story.ks',partial:true,
    revisions:report.revisions,visited:[{file:'story.ks',name:'start'}]})
  const count=onMeasured.mock.calls.length
  fireEvent.click(action('回放这条路线'))
  await screen.findByText(/回放一致/)
  expect(onMeasured).toHaveBeenCalledTimes(count)
})

it('discards a late report after cancellation and cancels a live run on close',async()=>{
  const {cancelRoutes,exploreRoutes,view,onMeasured}=fixture()
  let complete!:(data:{ok:true;value:RouteReport})=>void
  exploreRoutes.mockImplementation(()=>new Promise(resolve=>{complete=resolve}))
  start()
  fireEvent.click(action('停止探索'))
  await waitFor(()=>expect(cancelRoutes).toHaveBeenCalledWith('test'))
  complete({ok:true,value:report})
  await waitFor(()=>expect(screen.queryByText('最短失败路线')).toBeNull())
  start()
  view.unmount()
  expect(cancelRoutes).toHaveBeenCalledTimes(2)
  complete({ok:true,value:report})
  await Promise.resolve()
  expect(onMeasured.mock.calls).toEqual([[undefined],[undefined]])
})

it('does not publish a late report after changes to the script while exploring',async()=>{
  const {exploreRoutes,clean,onMeasured,cancelRoutes}=fixture()
  let finish!:(result:{ok:true;value:RouteReport})=>void
  exploreRoutes.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
  start()
  clean(false)
  expect(cancelRoutes).toHaveBeenCalledWith('test')
  finish({ok:true,value:report})
  await Promise.resolve()
  expect(onMeasured.mock.calls).toEqual([[undefined]])
  clean(true)
  start()
  await screen.findByText('最短失败路线')
  expect(onMeasured.mock.calls.at(-1)?.[0]?.visited).toEqual([{file:'story.ks',name:'start'}])
})
