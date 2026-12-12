// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { StudioBridge, StudioDocument, StudioDraft, StudioResult } from './bridge'
import type { ReplacementFile } from './searchReplace'
import { useStudioWorkspace } from './workspace'

afterEach(cleanup)
const ok = <T,>(value: T): StudioResult<T> => ({ ok: true, value })
const model = {
  name: '稿件', root: '/project', projectId: 'id', sessionId: 'first',
  documents: ['story.ks', 'side.ks'], entry: 'story.ks',
}
async function setup() {
  const disk = new Map<string, StudioDocument>([
    ['story.ks', { path: 'story.ks', text: '\uFEFF猫\r\n结尾\n', revision: 'a' }],
    ['side.ks', { path: 'side.ks', text: '🌙猫\n', revision: 'b' }],
  ])
  const drafts = new Map<string, StudioDraft>()
  const bridge: StudioBridge = {
    initialProject: async () => ok(model), openProject: async () => ok(null),
    recentProjects: async () => ok([]), reopenProject: async () => ok(null), closeProject: async () => ok(null),
    readDocument: vi.fn(async (_id, path) => ok(disk.get(path)!)),
    loadDraft: vi.fn(async (_id, path) => ok(drafts.get(path) ?? null)),
    storeDraft: vi.fn(async () => ok(null)), clearDraft: vi.fn(async () => ok(null)),
    saveDocument: vi.fn(), createDocument: vi.fn(async (_id, path, text) => ok({ path, text, revision: 'c' })),
  }
  const { result } = renderHook(() => useStudioWorkspace(bridge))
  await waitFor(() => expect(result.current.active?.saved.path).toBe('story.ks'))
  const changes: ReplacementFile[] = [
    { path: 'story.ks', source: '猫\n结尾\n', edits: [{ rangeOffset: 0, rangeLength: 1, text: '小猫' }] },
    { path: 'side.ks', source: '🌙猫\n', revision: 'b', edits: [{ rangeOffset: 2, rangeLength: 1, text: '小猫' }] },
  ]
  return { result, bridge, disk, drafts, changes }
}

it('validates all replacements before changing buffers, queues drafts and never saves implicitly', async () => {
  const { result, bridge, changes } = await setup()
  const commit = vi.fn()
  await act(async () => { await result.current.replaceDocuments(changes, commit) })
  expect(commit).toHaveBeenCalledTimes(1)
  expect(result.current.state.files.map(doc => doc.text)).toEqual(['\uFEFF小猫\r\n结尾\n', '🌙小猫\n'])
  expect(result.current.state.files.every(result.current.dirty)).toBe(true)
  expect(bridge.storeDraft).toHaveBeenCalledTimes(2)
  expect(bridge.saveDocument).not.toHaveBeenCalled()
})

it('rejects stale disk, unclaimed drafts, mismatched buffers and commit failure without publishing any edit', async () => {
  const { result, bridge, changes, disk, drafts } = await setup()
  const commit = vi.fn()
  const attempt = async () => act(async () => {
    await expect(result.current.replaceDocuments(changes, commit)).rejects.toThrow()
    expect(result.current.live.current.files.map(doc => doc.text)).toEqual(['\uFEFF猫\r\n结尾\n'])
  })
  const before = disk.get('side.ks')!
  disk.set('side.ks', { ...before, revision: 'replaced' })
  await attempt()
  disk.set('side.ks', before)
  drafts.set('side.ks', { path: 'side.ks', text: '保留我', baseRevision: 'b' })
  await attempt()
  drafts.clear()
  changes[0].source = '旧内容'
  await attempt()
  expect(commit).not.toHaveBeenCalled()
  changes[0].source = '猫\n结尾\n'
  commit.mockImplementation(() => { throw new Error('editor conflict') })
  await attempt()
  expect(bridge.storeDraft).not.toHaveBeenCalled()
  expect(result.current.state.busy).toBe(false)
})

it('creates an exclusive chapter and switches tabs while keeping a dirty buffer intact', async () => {
  const { result, bridge } = await setup()
  act(() => result.current.edit('story.ks', '原稿未保存'))
  await act(async () => { await result.current.createDocument('assets/script/支线.ks', '*start\n[return]\n') })
  expect(result.current.state.project?.documents).toContain('assets/script/支线.ks')
  expect(result.current.active?.saved.path).toBe('assets/script/支线.ks')
  expect(result.current.state.files[0].text).toBe('\uFEFF原稿未保存')
  await act(async () => {
    await expect(result.current.createDocument('story.ks', '覆盖')).rejects.toThrow()
  })
  expect(bridge.createDocument).toHaveBeenCalledTimes(1)
  expect(bridge.saveDocument).not.toHaveBeenCalled()
})
