// @vitest-environment jsdom
import { afterEach, it, expect, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { StudioResult, StudioWorkspace } from '../bridge'
import type { ScmReply, ScmRequest, ScmStatus } from './types'
import { SourceControlView } from './SourceControlView'
import { sampleView, station } from '../graph/sample'
import type { StoryIndex } from '../navigation/useStoryIndex'

afterEach(cleanup)

it('presents both conflicting scene variants, leaves stage locked and performs only reads',async () => {
  const value = props({...status,readOnly:'请先在外部完成合并',working:[{path:'story.ks',status:'U',conflict:'UU'}]})
  const sourceControl = vi.fn(async (_id:string,input:ScmRequest):Promise<StudioResult<ScmReply>> =>
    input.action === 'scenes' ? ok({kind:'scenes',path:'story.ks',revision:'a',staged:false,conflict:'UU',
      before:'*a\nold',ours:'*a\nour version',theirs:'*a\ntheir version',after:'*a\n<<<<<<< HEAD\nour version\n=======\ntheir version\n>>>>>>> other'}) :
      value.bridge.sourceControl(_id,input))
  const languageQuery = vi.fn(async (_id:string,request:{text:string}) => ok({method:'semantics' as const,data:{
    schema:1 as const,bytes:request.text.length,complete:true,issues:[],edges:[],assets:[],exits:[],
    tokens:[{token:1,cmd:'label',start:0,end:2}],
    definitions:[{token:1,cmd:'label',start:1,end:2,name:'a',expected:'a'}],
  }}))
  render(<SourceControlView {...value} bridge={{sourceControl,languageQuery}} />)
  const open = await screen.findByRole('button',{name:'按场景查看工作区 story.ks'})
  expect((screen.getByRole('button',{name:'暂存 story.ks'}) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(open)
  await screen.findByRole('button',{name:'*a · 双方修改'})
  expect(screen.getByText('*a\nour version',{normalizer:v=>v})).toBeTruthy()
  expect(screen.getByText('*a\ntheir version',{normalizer:v=>v})).toBeTruthy()
  expect(sourceControl.mock.calls.map(row=>row[1].action)).toEqual(['status','scenes'])
})

it('reviews declared credits as a guarded proposal, not as a Git write or stale export',async () => {
  const snapshot=await sampleView()
  const project={sessionId:'s',projectId:'demo',name:'test',root:'private',entry:station,documents:[...snapshot.files.keys()]}
  for (const file of snapshot.files.values()) file.revision='b'.repeat(64)
  const index:StoryIndex={supported:true,view:snapshot,current:()=>true,check:async (_,path)=>snapshot.files.get(path)!,
    error:undefined,progress:undefined,refresh:vi.fn()}
  const propose=vi.fn(),save=vi.fn(async()=>ok(true))
  const sourceControl=vi.fn(async()=>ok({...status,head:'a'.repeat(40),staged:[],working:[]}))
  const path='assets/bg/sunset.png'
  const bridge={sourceControl,saveHandoff:save,
    listAssets:async()=>ok({assets:[{name:'sunset.png',path,kind:'bg' as const}]}),
    assetPreviewUrl:async()=>ok('caesura://studio/project-assets/s/'+'a'.repeat(64)+'/'+path)}
  vi.stubGlobal('fetch',async()=>new Response('paint',{headers:{'Content-Length':'5'}}))
  vi.stubGlobal('crypto',{subtle:{digest:async()=>new Uint8Array(32).fill(11).buffer}})
  try {
    render(<SourceControlView {...props()} project={project} index={index} onPropose={propose} bridge={bridge} />)
    await screen.findByText('编剧')
    fireEvent.click(screen.getByRole('button',{name:'交接清单'}))
    const origin=await screen.findByLabelText('素材来源')
    fireEvent.click(screen.getByRole('button',{name:'另存交接 JSON'}))
    await waitFor(()=>expect(save).toHaveBeenCalledWith('s',expect.objectContaining({status:'needs-review'})))
    fireEvent.change(origin,{target:{value:'external'}})
    fireEvent.change(screen.getByLabelText('作者或提供方'),{target:{value:'画师'}})
    fireEvent.change(screen.getByLabelText('许可或授权依据'),{target:{value:'仅供测试'}})
    expect((screen.getByRole('button',{name:'另存交接 JSON'}) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button',{name:'预览署名修改'}))
    await waitFor(()=>expect(propose).toHaveBeenCalledTimes(1))
    expect(propose.mock.calls[0][1][0].edits[0].text).toContain('; @caesura-credits-v1 ')
    expect(sourceControl.mock.calls.every(row => (row as unknown as [string,ScmRequest])[1].action==='status')).toBe(true)
  } finally { vi.unstubAllGlobals() }
})
const project: StudioWorkspace = { sessionId: 'one', projectId: 'id', name: '故事', root: '/story',
  entry: 'story.ks', documents: ['story.ks', '场景/章节.ks'] }
const status: ScmStatus = { kind: 'status', revision: 'a', branch: '编剧', head: 'aabbcc123456',
  staged: [{ path: 'story.ks', status: 'M' }], working: [{ path: '场景/章节.ks', status: '?' }],
  hiddenStaged: 0, hiddenWorking: 0 }
const patch = '--- a/story.ks\n+++ b/story.ks\n@@ -2,2 +2,2 @@\n 第一行\n-旧句\n+<b>新句</b>\n'
const ok = <T,>(value:T):StudioResult<T> => ({ok:true,value})

function props(value: ScmReply = status) {
  const sourceControl = vi.fn(async (_id: string, input: ScmRequest): Promise<StudioResult<ScmReply>> => {
    if (input.action === 'diff') return ok({ kind: 'diff', path: input.path, staged: input.staged, patch })
    if (input.action === 'review') return ok({ kind: 'review', revision: input.revision,
      ticket: 'ticket', patch, files: ['story.ks'], message: input.message })
    if (input.action === 'commit') return ok({ ...status, staged: [], head: 'cc00bb7a' })
    return ok(value)
  })
  return { project, bridge: { sourceControl }, dirtyPaths: new Set<string>(), busy: false, onNavigate: vi.fn() }
}

it('renders Git state, navigates changed lines and sends only selected paths plus the reviewed revision', async () => {
  const view = props()
  render(<SourceControlView {...view} />)
  await screen.findByText('编剧')
  fireEvent.click(screen.getByRole('button', { name: '暂存 场景/章节.ks' }))
  await waitFor(() => expect(view.bridge.sourceControl).toHaveBeenCalledWith('one',
    { action: 'stage', path: '场景/章节.ks', revision: 'a' }))
  fireEvent.click(screen.getByRole('button', { name: '查看已暂存差异 story.ks' }))
  const dialog = await screen.findByRole('dialog')
  expect(dialog.querySelector('b')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '定位到第 3 行' }))
  expect(view.onNavigate).toHaveBeenCalledWith('story.ks', 3)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('commits only after an explicit review and separate confirmation', async () => {
  const view = props()
  render(<SourceControlView {...view} />)
  fireEvent.change(await screen.findByRole('textbox', { name: '提交说明' }), { target: { value: '修改序章' } })
  const start = screen.getByRole('button', { name: '检查暂存内容' })
  fireEvent.click(start)
  await screen.findByRole('dialog', { name: '确认本地提交' })
  expect(view.bridge.sourceControl).toHaveBeenLastCalledWith('one', { action: 'review', revision: 'a', message: '修改序章' })
  fireEvent.click(screen.getByText('取消'))
  expect(view.bridge.sourceControl.mock.calls.some(([, item]) => item.action === 'commit')).toBe(false)
  fireEvent.click(start)
  fireEvent.click(await screen.findByRole('button', { name: '确认提交到本地' }))
  await screen.findByText(/cc00bb7/)
  expect(view.bridge.sourceControl).toHaveBeenLastCalledWith('one', { action: 'commit', ticket: 'ticket' })
})

it('prevents staging dirty documents and committing incomplete or stale reviews', async () => {
  const view = props()
  view.dirtyPaths.add('场景/章节.ks')
  const { rerender } = render(<SourceControlView {...view} />)
  const stage = await screen.findByRole('button', { name: '暂存 场景/章节.ks' }) as HTMLButtonElement
  expect(stage.disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('提交说明'), { target: { value: '检查' } })
  expect((screen.getByText('检查暂存内容') as HTMLButtonElement).disabled).toBe(true)
  rerender(<SourceControlView {...view} dirtyPaths={new Set()} />)
  await waitFor(() => expect((screen.getByText('检查暂存内容') as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByText('检查暂存内容'))
  await screen.findByRole('dialog')
  rerender(<SourceControlView {...view} dirtyPaths={new Set()} busy />)
  expect((screen.getByText('确认提交到本地') as HTMLButtonElement).disabled).toBe(true)
  expect(view.bridge.sourceControl.mock.calls.some(([, item]) => item.action === 'commit')).toBe(false)
})

it('shows the unavailable reason and offers a refresh', async () => {
  const view = props({ kind: 'unavailable', message: '请安装 Git' })
  render(<SourceControlView {...view} />)
  await screen.findByText('请安装 Git')
  fireEvent.click(screen.getByRole('button', { name: '刷新版本状态' }))
  await waitFor(() => expect(view.bridge.sourceControl).toHaveBeenCalledTimes(2))
})
