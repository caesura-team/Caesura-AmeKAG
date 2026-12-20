// @vitest-environment jsdom
import { act,cleanup,renderHook,waitFor } from '@testing-library/react'
import { afterEach,expect,it,vi } from 'vitest'
import type { StudioBridge,StudioWorkspace } from '../bridge'
import { castSample,entry,route } from '../cast/sample'
import { matchesIndex,type RouteVisits,useVerifiedVisits } from './visits'

afterEach(cleanup)
const project:StudioWorkspace = {name:'雾港',projectId:'id',sessionId:'one',root:'root',entry,documents:[entry,route,'entry.lua']}
const report:RouteVisits = {session:'one',project:'id',entry,revisions:{[entry]:'first',[route]:'first'},
  partial:false,visited:[{file:entry,name:null}]}

it('requires the exact saved chapter set and ignores non-story documents',async()=>{
  const view = await castSample()
  expect(matchesIndex(view,project,report)).toBe(true)
  for (const documents of [[entry],[entry,entry],[route,entry,'new.ks']]) {
    expect(matchesIndex(view,{...project,documents},report)).toBe(false)
  }
  const bad = {...report,revisions:{[entry]:'first',[route]:'stale'}}
  expect(matchesIndex(view,project,bad)).toBe(false)
  expect(matchesIndex({...view,errors:new Map([[entry,'read error']])},project,report)).toBe(false)
  const changed = new Map(view.files)
  changed.set(entry,{...changed.get(entry)!,dirty:true})
  expect(matchesIndex({...view,files:changed},project,report)).toBe(false)
})

it('never reuses a retired verification while new disk reads or another session are pending',async()=>{
  const view = await castSample()
  let release!:()=>void
  let pending:Promise<void>|undefined
  const read = vi.fn(async (_id:string,path:string) => {
    const file = view.files.get(path)!
    if (pending) await pending
    return {ok:true,value:{path,revision:file.revision,text:file.raw}}
  })
  const bridge = {readDocument:read} as unknown as StudioBridge
  type Props = {current:StudioWorkspace;run?:RouteVisits}
  const {result,rerender}=renderHook(({current,run}:Props)=>useVerifiedVisits(bridge,current,view,run),
    {initialProps:{current:project,run:report} as Props})
  await waitFor(()=>expect(result.current.visited).toEqual(report.visited))
  rerender({current:project})
  expect(result.current.visited).toBeUndefined()
  pending = new Promise(resolve=>{release=resolve})
  rerender({current:project,run:report})
  expect(result.current.visited).toBeUndefined()
  expect(read).toHaveBeenCalledTimes(4)
  rerender({current:{...project,sessionId:'two'},run:report})
  await act(async()=>{release();await pending})
  expect(result.current.hint).toBe('未采集')
  expect(result.current.visited).toBeUndefined()
  expect(read).toHaveBeenCalledTimes(4)
})
