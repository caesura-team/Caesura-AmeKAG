// @vitest-environment jsdom
import { afterEach, it, expect, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { StudioResult, StudioWorkspace } from '../bridge'
import type { ScmReply, ScmRequest, ScmStatus } from './types'
import { SourceControlView } from './SourceControlView'

afterEach(cleanup)
const project: StudioWorkspace = { sessionId: 'one', projectId: 'id', name: '故事', root: '/story',
  entry: 'story.ks', documents: ['story.ks', '场景/章节.ks'] }
const status: ScmStatus = { kind: 'status', revision: 'a', branch: '编剧', head: 'aabbcc123456',
  staged: [{ path: 'story.ks', status: 'M' }], working: [{ path: '场景/章节.ks', status: '?' }],
  hiddenStaged: 0, hiddenWorking: 0 }
const patch = '--- a/story.ks\n+++ b/story.ks\n@@ -2,2 +2,2 @@\n 第一行\n-旧句\n+<b>新句</b>\n'
const ok = (value: ScmReply): StudioResult<ScmReply> => ({ ok: true, value })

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
