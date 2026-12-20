// @vitest-environment jsdom
import { renderHook, waitFor, act, cleanup } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { StudioBridge, StudioWorkspace } from '../bridge'
import { useStoryIndex } from './useStoryIndex'

afterEach(cleanup)
const ok = <T>(value:T) => ({ok:true,value} as const)
const project: StudioWorkspace = { sessionId:'a', root:'x', name:'name', projectId:'id', entry:'a.ks',documents:['b.ks','a.ks'] }
const saved = {path:'a.ks', text:'*one', revision:'rev'}
const buffers = (version:number) => [{saved, version, text:version === 1 ? '*one' : '*two',saving:false}]
function host() {
  const cancelIndex = vi.fn(async () => ok(true))
  const parse = vi.fn(async (_id:string, {text}:{text:string}) => ok({method:'semantics',data:{
    schema:1,bytes:text.length,complete:true,tokens:[],definitions:[{ start:1,end:4,name:text.slice(1),expected:text.slice(1) }],
    edges:[],assets:[],issues:[],exits:[],
  }}))
  const read = vi.fn(async () => ok({path:'b.ks',text:'*abc',revision:'0'}))
  return { bridge:{cancelIndex,languageQuery:parse,readDocument:read} as unknown as StudioBridge,parse,read,cancelIndex }
}
it('retires the view immediately on a keystroke, refreshing only affected chapters', async () => {
  const {bridge,parse,read} = host()
  const {result,rerender} = renderHook((v:number) => useStoryIndex(bridge, project, buffers(v), 'a.ks'), {initialProps:1})
  await waitFor(() => expect(result.current.view?.files.size).toBe(2))
  expect(parse.mock.calls[0][1].text).toBe('*one')
  const old = result.current.view!
  rerender(2)
  expect(result.current.view).toBeUndefined()
  expect(result.current.current(old)).toBe(false)
  await waitFor(() => expect(result.current.view?.files.get('a.ks')?.dirty).toBe(true))
  expect(parse).toHaveBeenCalledTimes(3)
  expect(read).toHaveBeenCalledTimes(1)
  const now = result.current.view!
  read.mockResolvedValueOnce(ok({path:'b.ks',text:'*new',revision:'1'}))
  await expect(result.current.check(now, 'b.ks')).rejects.toThrow(/变化/)
  act(() => result.current.refresh())
  await waitFor(() => expect(read).toHaveBeenCalledTimes(3))
})
it('aborts a late parse when the session changes, including pending Lua readers',async () => {
  const {bridge,parse,cancelIndex} = host()
  let release!: () => void
  const original = parse.getMockImplementation()!
  parse.mockImplementationOnce(async (...args) => {
    await new Promise<void>(resolve => { release = resolve })
    return original(...args)
  })
  const {result,rerender} = renderHook((p: StudioWorkspace|null) => useStoryIndex(bridge,p,buffers(1),'a.ks'),{initialProps:project as StudioWorkspace|null})
  await waitFor(() => expect(parse).toHaveBeenCalledTimes(1))
  rerender(null)
  await act(async () => { release() })
  expect(cancelIndex).toHaveBeenCalledWith('a')
  expect(result.current.view).toBeUndefined()
})
