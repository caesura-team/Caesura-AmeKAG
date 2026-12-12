// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { WorkspaceSearch } from './WorkspaceSearch'
import type { ReplacementFile } from './searchReplace'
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

async function review(text: string, replacement: string) {
  submit(text)
  await screen.findByRole('region', { name: '搜索结果' })
  fireEvent.click(screen.getByRole('button', { name: '替换' }))
  fireEvent.change(screen.getByRole('textbox', { name: '替换为' }), { target: { value: replacement } })
  fireEvent.click(screen.getByRole('button', { name: '预览替换' }))
  return within(await screen.findByRole('dialog', { name: '预览替换' }))
}

it('reviews individual literal changes and leaves unselected matches and files untouched', async () => {
  const read = vi.fn<StudioBridge['readDocument']>().mockImplementation(async (_id, path) => source(path, '🐾 [cat]'))
  const replace = vi.fn<(files: readonly ReplacementFile[]) => Promise<void>>(async () => {})
  render(<WorkspaceSearch bridge={desktop(read)} project={workspace} disabled={false}
    buffers={new Map([['story.ks', '🐱 [Cat] [CAT]']])} onNavigate={vi.fn()} onReplace={replace} />)
  const dialog = await review('[cat]', '猫$1')
  expect(dialog.getByText(/不会写入磁盘/)).toBeTruthy()
  expect(dialog.getByText(/可撤销/)).toBeTruthy()
  expect(dialog.getByText('[Cat]', { selector: 'del' })).toBeTruthy()
  expect(dialog.getAllByText('猫$1', { selector: 'ins' })).toHaveLength(3)
  expect(replace).not.toHaveBeenCalled()
  fireEvent.click(dialog.getByRole('checkbox', { name: '选择文件 sub/夜.lua' }))
  fireEvent.click(dialog.getByRole('checkbox', { name: '选择匹配 story.ks:1:4' }))
  expect((dialog.getByRole('checkbox', { name: '全选匹配' }) as HTMLInputElement).indeterminate).toBe(true)
  fireEvent.click(dialog.getByRole('button', { name: '应用到编辑器' }))
  await waitFor(() => expect(replace).toHaveBeenCalledWith([{
    path: 'story.ks', source: '🐱 [Cat] [CAT]', edits: [{ rangeOffset: 9, rangeLength: 5, text: '猫$1' }],
  }]))
  expect(read).toHaveBeenCalledTimes(1)
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

it('supports focused replacement, keyboard cancellation, deletion and explicit all selection', async () => {
  const props = { bridge: desktop(vi.fn()), project: workspace, disabled: false, onReplace: vi.fn(async () => {}),
    buffers: new Map([['story.ks', '🌼🌼'], ['sub/夜.lua', '🌼']]), onNavigate: vi.fn() }
  const { rerender } = render(<WorkspaceSearch {...props} replaceFocus={0} />)
  submit('🌼')
  await screen.findByRole('region', { name: '搜索结果' })
  rerender(<WorkspaceSearch {...props} replaceFocus={1} />)
  const field = await screen.findByRole('textbox', { name: '替换为' })
  await waitFor(() => expect(document.activeElement).toBe(field))
  const preview = screen.getByRole('button', { name: '预览替换' })
  fireEvent.click(preview)
  const dialog = await screen.findByRole('dialog')
  expect(dialog.textContent).toMatch(/删除/)
  fireEvent.keyDown(dialog, { key: 'Escape' })
  expect(props.onReplace).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(preview)
  const all = screen.getByRole('checkbox', { name: '全选匹配' })
  fireEvent.click(all)
  expect((screen.getByRole('button', { name: '应用到编辑器' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(all)
  fireEvent.click(screen.getByRole('button', { name: '应用到编辑器' }))
  await waitFor(() => expect(props.onReplace).toHaveBeenCalledTimes(1))
  expect(props.onReplace).toHaveBeenCalledWith([
    { path: 'story.ks', source: '🌼🌼', edits: [{ rangeOffset: 0, rangeLength: 2, text: '' }, { rangeOffset: 2, rangeLength: 2, text: '' }] },
    { path: 'sub/夜.lua', source: '🌼', edits: [{ rangeOffset: 0, rangeLength: 2, text: '' }] },
  ])
})

it('blocks global replacement for unreadable or truncated searches and allows explicit individual review', async () => {
  for (const truncated of [false, true]) {
    const read = vi.fn<StudioBridge['readDocument']>(async () => ({ ok: false, error: { code: 'ERR', message: 'failed' } }))
    const replace = vi.fn(async () => {})
    const project = truncated ? { ...workspace, documents: ['story.ks'] } : workspace
    const buffers = new Map([['story.ks', 'A'.repeat(truncated ? 201 : 2)]])
    const { unmount } = render(<WorkspaceSearch bridge={desktop(read)} project={project} buffers={buffers}
      disabled={false} onNavigate={vi.fn()} onReplace={replace} />)
    const dialog = await review('A', 'B')
    const all = dialog.getByLabelText('全选匹配') as HTMLInputElement
    expect(all.disabled).toBe(true)
    expect(all.checked).toBe(false)
    const apply = dialog.getByRole('button', { name: '应用到编辑器' }) as HTMLButtonElement
    expect(apply.disabled).toBe(true)
    fireEvent.click(dialog.getByLabelText('选择匹配 story.ks:1:1'))
    fireEvent.click(apply)
    await waitFor(() => expect(replace).toHaveBeenCalledWith([{
      path: 'story.ks', source: buffers.get('story.ks'), edits: [{ rangeOffset: 0, rangeLength: 1, text: 'B' }],
    }]))
    unmount()
  }
})

it('rechecks disk revisions and cancels the whole replacement when the project changes during verification', async () => {
  const read = vi.fn<StudioBridge['readDocument']>()
    .mockResolvedValueOnce(source('sub/夜.lua', 'cat'))
    .mockResolvedValueOnce(ok({ path: 'sub/夜.lua', text: 'cat now', revision: 'new' }))
  const inputs = { bridge: desktop(read), project: workspace, onNavigate: vi.fn(), onReplace: vi.fn(async () => {}),
    disabled: false, buffers: new Map([['story.ks', 'cat']]) }
  const { rerender } = render(<WorkspaceSearch {...inputs} />)
  const dialog = await review('cat', 'dog')
  fireEvent.click(dialog.getByRole('button', { name: '应用到编辑器' }))
  expect((await dialog.findByRole('alert')).textContent).toMatch(/重新搜索/)
  expect(inputs.onReplace).not.toHaveBeenCalled()
  let finish!: (value: StudioResult<StudioDocument>) => void
  read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  fireEvent.click(dialog.getByRole('button', { name: '应用到编辑器' }))
  await waitFor(() => expect(read).toHaveBeenCalledTimes(3))
  rerender(<WorkspaceSearch {...inputs} disabled project={{ ...workspace, sessionId: 'new' }} />)
  await act(async () => finish(source('sub/夜.lua', 'cat')))
  expect(inputs.onReplace).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('keeps search usable without allowing changes during a blocked editor operation', async () => {
  const replace = vi.fn(async () => {})
  const props = { project: workspace, bridge: desktop(vi.fn()), disabled: false, onReplace: replace,
    onNavigate: vi.fn(), buffers: new Map([['story.ks', '猫猫'], ['sub/夜.lua', '']]) }
  const { rerender } = render(<WorkspaceSearch {...props} replaceDisabled />)
  submit('猫')
  await screen.findByRole('region', { name: '搜索结果' })
  expect((screen.getByRole('button', { name: '替换' }) as HTMLButtonElement).disabled).toBe(true)
  rerender(<WorkspaceSearch {...props} />)
  const preview = await review('猫', '猫')
  expect(preview.getByText(/无需替换/)).toBeTruthy()
  expect((preview.getByRole('button', { name: '应用到编辑器' }) as HTMLButtonElement).disabled).toBe(true)
  rerender(<WorkspaceSearch {...props} replaceDisabled />)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(replace).not.toHaveBeenCalled()
})

it('displays parent transaction errors and prevents a duplicate apply until the request settles', async () => {
  let fail!: (error: Error) => void
  const replace = vi.fn((_files: readonly ReplacementFile[]) => new Promise<void>((_resolve, reject) => { fail = reject }))
  const read = vi.fn<StudioBridge['readDocument']>(async (_id, path) => source(path, '\uFEFF标题\r\ncat\r\n'))
  render(<WorkspaceSearch project={workspace} bridge={desktop(read)} buffers={new Map([['story.ks', '标题']])}
    disabled={false} onNavigate={vi.fn()} onReplace={replace} />)
  const preview = await review('cat', '一\n二')
  const apply = preview.getByRole('button', { name: '应用到编辑器' })
  fireEvent.click(apply)
  await waitFor(() => expect(replace).toHaveBeenCalledTimes(1))
  expect(replace).toHaveBeenCalledWith([{ path: 'sub/夜.lua', source: '标题\ncat\n', revision: 'disk',
    edits: [{ rangeOffset: 3, rangeLength: 3, text: '一\n二' }] }])
  fireEvent.click(apply)
  expect(replace).toHaveBeenCalledTimes(1)
  await act(async () => fail(new Error('请先解决草稿冲突')))
  expect((await preview.findByRole('alert')).textContent).toContain('草稿冲突')
  expect((apply as HTMLButtonElement).disabled).toBe(false)
})

it('withdraws the review when the replacement value or source buffer changes', async () => {
  const replace = vi.fn(async () => {})
  const props = { project: workspace, bridge: desktop(vi.fn()), disabled: false, onReplace: replace,
    onNavigate: vi.fn(), buffers: new Map([['story.ks', '猫猫'], ['sub/夜.lua', '']]) }
  const { rerender } = render(<WorkspaceSearch {...props} />)
  await review('猫', '狗')
  fireEvent.change(screen.getByRole('textbox', { name: '替换为' }), { target: { value: '鱼' } })
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '预览替换' }))
  await screen.findByRole('dialog')
  rerender(<WorkspaceSearch {...props} buffers={new Map([['story.ks', '鱼'], ['sub/夜.lua', '']])} />)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(replace).not.toHaveBeenCalled()
})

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
