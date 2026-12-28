// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { StudioBridge, StudioResult, StudioSceneOutline } from './bridge'
import { StoryGraphView } from './StoryGraphView'
import { sampleView, station, east, west } from './graph/sample'
import type { StoryIndex } from './navigation/useStoryIndex'

const ok = <T,>(value: T): StudioResult<T> => ({ ok: true, value })
const analysis: StudioSceneOutline = {
  scenes: [], labels: [], appendOffset: 80,
  graph: {
    scenes: [{ label: null, offset: 0 }, { label: '*left', offset: 40 }, { label: '*right', offset: 60 }],
    links: [
      { from: null, target: '*left', kind: 'jump', offset: 9, edit: { start: 22, end: 29, expected: '"*left"' } },
      { from: null, target: '$f.route', kind: 'choice', offset: 34, dynamic: true },
    ],
  },
}

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function authoring(current = true) {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.stubGlobal('ResizeObserver', class { observe() {}; disconnect() {} })
  const view = await sampleView()
  const check = vi.fn(async (_view, path) => view.files.get(path)!)
  const semantic:StoryIndex = {view,supported:true, check, current:() => current, refresh:vi.fn(),
    error:undefined,progress:undefined}
  const propose = vi.fn(), change = vi.fn()
  const bridge = {} as StudioBridge
  const project = {sessionId:'1',projectId:'sample',root:'demo',name:'Station',entry:station,documents:[station,east,west]}
  const { container } = render(<StoryGraphView bridge={bridge} project={project} semantic={semantic} buffers={new Map()}
    activePath={station} onChangeSource={change} onPropose={propose} onNavigate={vi.fn()} onClose={vi.fn()} />)
  // Chapter collation changes the entry card's row. jsdom doesn't clamp
  // scrollTop to the board height when the entry is centered on mount.
  // Scroll to the two fixture cards before exercising the virtualized board.
  fireEvent.scroll(container.querySelector('.studio-graph-scroll')!, { target: { scrollTop: 0, scrollLeft: 0 } })
  return {check,propose,change}
}

it('links two scene cards by keyboard and proposes a guarded cross-chapter source edit', async () => {
  const {check,propose,change} = await authoring()
  fireEvent.click(screen.getByText('*home'))
  fireEvent.click(screen.getByRole('button',{name:'从 *home 连线'}))
  fireEvent.click(screen.getByText('*bay'))
  fireEvent.click(screen.getByRole('button',{name:'预览修改'}))
  await waitFor(() => expect(propose).toHaveBeenCalledTimes(1))
  expect(check.mock.calls.map(row => row[1]).sort()).toEqual([east,west].sort())
  expect(propose.mock.calls[0][1]).toEqual([expect.objectContaining({path:west,edits:[
    expect.objectContaining({expected:'',text:expect.stringContaining('东方 线.Ksn::*bay')}),
  ]})])
  expect(change).not.toHaveBeenCalled()
})

it('drags a connector and declines a stale proposal without changing any document', async () => {
  const {check,propose,change} = await authoring(false)
  const handle = screen.getByRole('button',{name:'从 *home 连线'})
  fireEvent.dragStart(handle)
  fireEvent.drop(screen.getByText('*bay'))
  fireEvent.click(screen.getByRole('button',{name:'预览修改'}))
  await waitFor(() => expect(check).toHaveBeenCalled())
  expect(propose).not.toHaveBeenCalled()
  expect(change).not.toHaveBeenCalled()
  expect((await screen.findByRole('alert')).textContent).toMatch(/已变化/)
})

it('folds a chapter, exposes hidden labels through search and creates a scene by proposal', async () => {
  const {propose} = await authoring()
  fireEvent.click(screen.getByText('*bay'))
  fireEvent.click(screen.getByRole('button',{name:'折叠本章'}))
  expect(screen.queryByText('*bay')).toBeNull()
  const search = screen.getByRole('searchbox',{name:'搜索场景或章节'})
  fireEvent.change(search,{target:{value:'*bay'}})
  fireEvent.keyDown(search,{key:'Enter'})
  expect((await screen.findByRole('button',{name:/^\*bay /})).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('button',{name:'新建场景'}))
  fireEvent.change(screen.getByLabelText('场景标识'),{target:{value:'wave'}})
  fireEvent.click(screen.getByRole('button',{name:'预览修改'}))
  await waitFor(() => expect(propose).toHaveBeenCalledTimes(1))
  expect(propose.mock.calls[0][1][0].path).toBe(east)
  expect(propose.mock.calls[0][1][0].edits[0].text).toContain('*wave')
})

it('indexes the unsaved source, exposes dynamic links and retargets a literal through its exact range', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  })
  const bridge = { sceneBoundaries: vi.fn(async () => ok(analysis)), readDocument: vi.fn() } as unknown as StudioBridge
  const project = {
    sessionId: 'one', projectId: 'proj', root: 'E:/project', name: 'Test', entry: 'story.ks', documents: ['story.ks'],
  }
  const source = '*start\n[jump target="*left"]\n*left\n[end]\n*right\n[end]'
  const change = vi.fn()
  const navigate = vi.fn()
  render(<StoryGraphView bridge={bridge} project={project} activePath="story.ks"
    buffers={new Map([['story.ks', source]])} onClose={vi.fn()} onNavigate={navigate} onChangeSource={change} />)
  await screen.findByText('运行时确定', { exact: false })
  expect(bridge.sceneBoundaries).toHaveBeenCalledWith('one', { path: 'story.ks', text: source })
  expect(bridge.readDocument).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '定位 入口' }))
  expect(navigate).toHaveBeenCalledWith('story.ks', source, 0)
  fireEvent.change(screen.getByLabelText('新目标'), { target: { value: '*right' } })
  fireEvent.click(screen.getByRole('button', { name: '应用跳转' }))
  expect(change).toHaveBeenCalledWith('story.ks', source, [
    { start: 22, end: 29, expected: '"*left"', text: '"*right"' },
  ])
})

it('retains the legacy shortcut in large chapters and accepts only a declared label', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {}; disconnect() {} })
  const many = {...analysis,graph:{...analysis.graph!,scenes:[...analysis.graph!.scenes,
    ...Array.from({length:180},(_,offset) => ({label:'*chapter'+offset,offset:100+offset}))]}}
  const bridge = {sceneBoundaries:vi.fn(async () => ok(many))} as unknown as StudioBridge
  const project = {sessionId:'one',projectId:'test',root:'demo',name:'Test',entry:'story.ks',documents:['story.ks']}
  const change = vi.fn()
  render(<StoryGraphView bridge={bridge} project={project} activePath="story.ks" buffers={new Map([['story.ks','source']])}
    onClose={vi.fn()} onNavigate={vi.fn()} onChangeSource={change} />)
  const input = await screen.findByLabelText('新目标')
  fireEvent.change(input,{target:{value:'*missing'}})
  fireEvent.click(screen.getByRole('button',{name:'应用跳转'}))
  expect(change).not.toHaveBeenCalled()
  fireEvent.change(input,{target:{value:'*chapter179'}})
  fireEvent.click(screen.getByRole('button',{name:'应用跳转'}))
  expect(change).toHaveBeenCalledWith('story.ks','source',[
    {start:22,end:29,expected:'"*left"',text:'"*chapter179"'},
  ])
})
