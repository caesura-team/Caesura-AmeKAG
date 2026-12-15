// @vitest-environment jsdom
import { act,cleanup,renderHook,waitFor } from '@testing-library/react'
import { createHash, webcrypto } from 'node:crypto'
import { afterEach,beforeEach,expect,it,vi } from 'vitest'
import { SemanticIndex } from '../../../professional/semantic-index.mjs'
import type { StudioBridge } from '../bridge'
import { useStudioWorkspace } from '../workspace'
import { displaySource } from '../sourceText'
import { compileProposal } from './proposal'

const ok = <T>(value:T) => ({ok:true,value} as const)
const hash = (value:string) => createHash('sha256').update(value).digest('hex')
beforeEach(() => vi.stubGlobal('crypto',webcrypto))
afterEach(() => { cleanup();vi.unstubAllGlobals() })
async function setup(count=2) {
  const disk = new Map<string,string>(Array.from({length:count}, (_,i) => [i + '.ks','\ufeff*foo\r\n; 山🌙' + i + '\n; line\r[end]'] as const))
  const project = {projectId:'p',root:'r',entry:'0.ks',documents:[...disk.keys()],sessionId:'session',name:'name'}
  const read = async (path:string) => ({path,text:disk.get(path)!,revision:hash(disk.get(path)!)})
  const bridge:StudioBridge = {
    initialProject:async () => ok(project),recentProjects:async () => ok([]),openProject:vi.fn(),
    closeProject:vi.fn(),reopenProject:vi.fn(),readDocument:async (_id,path) => ok(await read(path)),
    loadDraft:async () => ok(null),clearDraft:vi.fn(async () => ok(null)),storeDraft:vi.fn(async () => ok(null)),
    saveDocument:vi.fn(), saveBatch:vi.fn(async (_id:string,changes:Parameters<NonNullable<StudioBridge['saveBatch']>>[1]) => {
      for (const c of changes) expect(hash(disk.get(c.path)!)).toBe(c.expectedRevision)
      for (const c of changes) disk.set(c.path,c.text)
      return ok({status:'committed' as const,files:changes.map(c => ({path:c.path,revision:hash(c.text)}))})
    }),
  }
  const {result} = renderHook(() => useStudioWorkspace(bridge))
  await waitFor(() => expect(result.current.active).toBeDefined())
  const view = await new SemanticIndex().sync({
    paths:project.documents,buffers:new Map([['0.ks',{...await read('0.ks'),version:result.current.active!.version}]]),read,
    parse:async (_path,text) => ({schema:1,complete:true,bytes:new TextEncoder().encode(text).length,
      tokens:[],definitions:[],issues:[],assets:[],exits:[],edges:[]}),
  })
  const group = await compileProposal('session',view,{title:'试改',review:[],changes:[...disk].map(([path,raw]) => ({
    path,source:displaySource(raw),edits:[{start:1,end:4,expected:'foo',text:'start'}],
  }))})
  const commit = vi.fn()
  return {result,group,bridge,disk,commit}
}
it.each([2,10,50])('applies and reverses %i raw buffers together, saves only on explicit request',async count => {
  const {result,group,bridge,disk,commit} = await setup(count)
  const initial = new Map(disk)
  await act(async () => result.current.runGroup(group,'apply',commit))
  expect(result.current.state.files.every(file => file.text.includes('*start'))).toBe(true)
  expect(result.current.state.files).toHaveLength(count)
  expect(disk).toEqual(initial)
  await act(async () => result.current.runGroup(group,'undo',commit))
  expect(result.current.state.files.map(f => f.text)).toEqual([...initial.values()])
  await act(async () => result.current.runGroup(group,'redo',commit))
  expect(bridge.saveBatch).not.toHaveBeenCalled()
  await act(async () => { expect(await result.current.saveAll()).toBe(true) })
  expect(bridge.saveBatch).toHaveBeenCalledTimes(1)
  expect(bridge.saveDocument).not.toHaveBeenCalled()
  expect(commit).toHaveBeenCalledTimes(3)
  expect([...disk.values()]).toEqual([...initial.values()].map(text => text.replace('foo','start')))
  expect(result.current.state.files.some(result.current.dirty)).toBe(false)
  await act(async () => result.current.runGroup(group,'undo',commit))
  expect(result.current.state.files.map(f => f.text)).toEqual([...initial.values()])
  expect(disk).not.toEqual(initial)
})
it('does not touch any model after a stale preview or a diverging sibling',async () => {
  const {result,group,disk,commit} = await setup()
  disk.set('1.ks','foreign')
  await act(async () => { await expect(result.current.runGroup(group,'apply',commit)).rejects.toThrow(/1.ks/) })
  expect(commit).not.toHaveBeenCalled()
  disk.set('1.ks',group.files[1].before)
  await act(async () => result.current.runGroup(group,'apply',commit))
  act(() => result.current.edit('1.ks','独立修改'))
  await act(async () => { await expect(result.current.runGroup(group,'undo',commit)).rejects.toThrow(/1.ks/) })
  expect(result.current.state.files[1].text).toBe('\ufeff独立修改')
  expect(commit).toHaveBeenCalledTimes(1)
})
it('keeps both drafts and stops writes when a commit needs recovery',async () => {
  const {result,group,bridge,commit} = await setup()
  bridge.saveBatch = vi.fn(async () => ({ok:false as const,error:{code:'TEXT_RECOVERY_REQUIRED',message:'请重新打开'}}))
  await act(async () => result.current.runGroup(group,'apply',commit))
  await act(async () => { expect(await result.current.saveAll()).toBe(false) })
  expect(result.current.state.files.every(result.current.dirty)).toBe(true)
  expect(result.current.state.project?.recovery?.blocked).toBe(true)
  await act(async () => { expect(await result.current.save('0.ks')).toBe(false) })
  expect(bridge.saveDocument).not.toHaveBeenCalled()
})

it.each([true,false])('compares inventory identity on a focus refresh during undo (equivalent %s)',async equivalent => {
  const {result,group,bridge,commit}=await setup()
  await act(async () => result.current.runGroup(group,'apply',commit))
  const before = result.current.state.project!
  const refresh = {...before,documents:[...before.documents],entry:equivalent ? before.entry : '1.ks'}
  let done!:() => void
  bridge.refreshProject = () => new Promise(resolve => {done=() => resolve(ok(refresh))})
  const read = bridge.readDocument
  let inventory!:Promise<boolean>
  bridge.readDocument = async (...args) => {
    done()
    await inventory
    return read(...args)
  }
  await act(async () => {
    inventory=result.current.refreshInventory()
    const undo=result.current.runGroup(group,'undo',commit)
    if (equivalent) await undo
    else await expect(undo).rejects.toThrow(/核对期间/)
  })
  expect(commit).toHaveBeenCalledTimes(equivalent ? 2 : 1)
  expect(result.current.state.files.every(file => file.text.includes(equivalent ? '*foo' : '*start'))).toBe(true)
})

it('names the actual foreign edit even when later siblings are unchanged',async () => {
  const {result,group,bridge,commit,disk} = await setup()
  await act(async () => result.current.runGroup(group,'apply',commit))
  disk.set('0.ks','第三方内容')
  bridge.saveBatch = vi.fn(async () => ({ok:false as const,error:{code:'REVISION_CONFLICT',message:'磁盘版本已变化'}}))
  await act(async () => { expect(await result.current.saveGroup(group)).toBe(false) })
  expect(result.current.state.active).toBe('0.ks')
  expect(result.current.active?.conflict?.text).toBe('第三方内容')
  expect(result.current.state.error).toContain('0.ks')
  expect(result.current.state.error).not.toContain('已恢复')
  expect(result.current.state.files.every(result.current.dirty)).toBe(true)
})

it('releases single-file saves after a completed group and does not silently include unrelated changes',async () => {
  const {result,group,commit,bridge}=await setup()
  await act(async () => result.current.runGroup(group,'apply',commit))
  await act(async () => {expect(await result.current.save('0.ks')).toBe(false)})
  await act(async () => {expect(await result.current.saveGroup(group)).toBe(true)})
  bridge.saveDocument=vi.fn(async (_id:string,path:string,text:string) => ok({path,text,revision:hash(text)}))
  act(() => {result.current.edit('0.ks','later A');result.current.edit('1.ks','later B')})
  await act(async () => {expect(await result.current.save('0.ks')).toBe(true)})
  expect(bridge.saveDocument).toHaveBeenCalledOnce()
  await act(async () => {expect(await result.current.saveGroup(group)).toBe(false)})
  expect(bridge.saveBatch).toHaveBeenCalledTimes(1)
})
