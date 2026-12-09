// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { WorkspaceSearch } from './WorkspaceSearch'
import type { StudioBridge, StudioDocument, StudioResult, StudioWorkspace } from './bridge'

const ok = <T,>(value: T): StudioResult<T> => ({ ok: true, value })
const source = (path: string, text: string) => ok({ path, text, revision: 'disk' })
const workspace: StudioWorkspace = {
  sessionId: 'session-a', projectId: 'a', root: 'E:/项目 A', name: 'A',
  entry: 'story.ks', documents: ['story.ks', 'sub/夜.lua', 'notes.md'],
}

function desktop(readDocument: StudioBridge['readDocument']): StudioBridge {
  return { readDocument } as StudioBridge
}

function submit(text: string) {
  const input = screen.getByRole('searchbox', { name: '搜索文字' })
  fireEvent.change(input, { target: { value: text } })
  fireEvent.submit(screen.getByRole('search'))
  return input
}

afterEach(cleanup)

it('searches literal Unicode in dirty and disk source, and opens the actual UTF-16 location by keyboard', async () => {
  const readDocument = vi.fn<StudioBridge['readDocument']>().mockImplementation(async (_session, path) =>
    source(path, '\uFEFF标题\r\n🧪 target[ω]\r\n'))
  const navigate = vi.fn()
  render(<WorkspaceSearch bridge={desktop(readDocument)} project={workspace} disabled={false}
    buffers={new Map([['story.ks', '😀İ TaRgEt[Ω]\n'], ['notes.md', 'TARGET[ω]']])} onNavigate={navigate} />)

  const input = submit('TARGET[ω]')
  const results = within(await screen.findByRole('region', { name: '搜索结果' }))
  const first = await results.findByRole('button', { name: /story\.ks:1:5/ })
  const second = results.getByRole('button', { name: /sub\/夜\.lua:2:4/ })
  expect(first.querySelector('mark')?.textContent).toBe('TaRgEt[Ω]')
  expect(second.querySelector('mark')?.textContent).toBe('target[ω]')
  expect(readDocument).toHaveBeenCalledTimes(1)
  expect(readDocument).toHaveBeenCalledWith('session-a', 'sub/夜.lua')
  expect(screen.queryByText('notes.md')).toBeNull()

  fireEvent.keyDown(input, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(first)
  fireEvent.keyDown(first, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(second)
  fireEvent.click(second)
  expect(navigate).toHaveBeenCalledWith('sub/夜.lua', 2, 4)

  fireEvent.click(screen.getByRole('checkbox', { name: '区分大小写' }))
  await screen.findByText('未找到匹配。')
  expect(screen.queryByRole('button', { name: /story\.ks:1:5/ })).toBeNull()
})

it('discards old results after switching query and project even when its read finishes late', async () => {
  let completeOld!: (value: StudioResult<StudioDocument>) => void
  const read = vi.fn<StudioBridge['readDocument']>()
    .mockImplementationOnce(() => new Promise((resolve) => { completeOld = resolve }))
    .mockImplementation(async (_session, path) => source(path, 'new needle'))
  const bridge = desktop(read)
  const navigate = vi.fn()
  const buffers = new Map<string, string>()
  const old = { ...workspace, documents: ['old.ks'] }
  const current = { ...workspace, sessionId: 'session-b', projectId: 'b', documents: ['new.ks'] }
  const { rerender } = render(<WorkspaceSearch bridge={bridge} project={old} disabled={false}
    buffers={buffers} onNavigate={navigate} />)
  submit('old')
  await waitFor(() => expect(read).toHaveBeenCalledWith('session-a', 'old.ks'))

  rerender(<WorkspaceSearch bridge={bridge} project={current} disabled={false} buffers={buffers} onNavigate={navigate} />)
  submit('needle')
  await act(async () => completeOld(source('old.ks', 'old needle')))
  expect(await screen.findByRole('button', { name: /new\.ks:1:5/ })).toBeTruthy()
  expect(screen.queryByText('old.ks')).toBeNull()
  expect(read).toHaveBeenLastCalledWith('session-b', 'new.ks')
})

it('reports unreadable files alongside valid matches', async () => {
  const bridge = desktop(vi.fn<StudioBridge['readDocument']>(async () => ({
    ok: false, error: { code: 'READ_FAILED', message: '无法读取文件' },
  })))
  render(<WorkspaceSearch bridge={bridge} project={workspace} disabled={false}
    buffers={new Map([['story.ks', 'literal (a+b)']])} onNavigate={vi.fn()} />)
  submit('(a+b)')
  await screen.findByRole('button', { name: /story\.ks:1:9/ })
  expect(screen.getByText(/1 个文件未能读取/)).toBeTruthy()
  expect(screen.getByText(/无法读取文件/)).toBeTruthy()
})

it('bounds retained previews and reports when the limit removes matches', async () => {
  const readDocument = vi.fn<StudioBridge['readDocument']>()
  const project = { ...workspace, documents: ['story.ks'] }
  render(<WorkspaceSearch bridge={desktop(readDocument)} project={project} disabled={false}
    buffers={new Map([['story.ks', 'A'.repeat(240)]])} onNavigate={vi.fn()} />)
  submit('A')
  await screen.findByText(/已显示前 200 条匹配/)
  expect(within(screen.getByRole('region', { name: '搜索结果' })).getAllByRole('button')).toHaveLength(200)
  expect(readDocument).not.toHaveBeenCalled()
})

it('keeps the same bounded read budget while replacing an in-flight search', async () => {
  vi.useFakeTimers()
  try {
    const pending: (() => void)[] = []
    const read = vi.fn<StudioBridge['readDocument']>()
      .mockImplementation((session, path) => session === 'session-a'
        ? new Promise((resolve) => { pending.push(() => resolve(source(path, 'old result'))) })
        : Promise.resolve(source(path, 'new result')))
    const bridge = desktop(read)
    const buffers = new Map<string, string>()
    const navigate = vi.fn()
    const first = { ...workspace, documents: Array.from({ length: 12 }, (_, index) => 'old-' + index + '.ks') }
    const next = { ...workspace, sessionId: 'session-new', documents: ['new.ks'] }
    const { rerender } = render(<WorkspaceSearch bridge={bridge} project={first} disabled={false}
      buffers={buffers} onNavigate={navigate} />)
    submit('old')
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(pending).toHaveLength(4)

    rerender(<WorkspaceSearch bridge={bridge} project={next} disabled={false}
      buffers={buffers} onNavigate={navigate} />)
    submit('new')
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(read).toHaveBeenCalledTimes(4)
    expect(screen.getByText('正在搜索工程…')).toBeTruthy()
    await act(async () => pending.forEach((complete) => complete()))

    expect(read).toHaveBeenCalledTimes(5)
    expect(screen.getByRole('button', { name: /new\.ks:1:1/ })).toBeTruthy()
    expect(screen.queryByText('old-0.ks')).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})
