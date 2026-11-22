// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { StudioBridge, StudioResult, StudioSceneOutline } from './bridge'
import { StoryGraphView } from './StoryGraphView'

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
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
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
