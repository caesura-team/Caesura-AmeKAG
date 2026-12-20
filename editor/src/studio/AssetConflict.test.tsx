// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { StudioAsset, StudioBridge, StudioImportConflict, StudioResult } from './bridge'
import { SceneComposer } from './SceneComposer'

const ok = <T,>(value:T): StudioResult<T> => ({ ok: true, value })
const asset: StudioAsset = { path: 'assets/bg/夜.png', name: '夜.png', kind: 'bg' }
const click = (name:string) => fireEvent.click(screen.getByRole('button', { name }))
afterEach(cleanup)

async function openChange(changes: Partial<StudioImportConflict> = {}, saved = true) {
  const conflict: StudioImportConflict = {
    conflict: true, token: 'review-1', asset, identical: false, suggestion: '夜 (2).png',
    references: [{ path: 'story.ks', line: 4, column: 8, command: 'bg', kind: 'rewrite' }],
    unproven: [], ...changes,
  }
  let version = 1
  const host = {
    listAssets: async () => ok({ assets: [asset] }),
    sceneBoundaries: async () => ok({ scenes: [{ label: '*start', offset: 6 }], labels: ['*start'] }),
    importAsset: async () => ok(conflict),
    resolveImport: vi.fn(async (_id: string, _token: string, action: string, leaf?: string) => {
      if (action === 'replace') version++
      if (action === 'cancel') return ok(null)
      return ok({ ...asset, ...(leaf && { name: leaf, path: 'assets/bg/' + leaf }) })
    }),
    assetPreviewUrl: async () => ok('caesura://studio/reference/' + version),
    showAssetBackup: vi.fn(async () => ok(null)),
  }
  const insert = vi.fn()
  render(<SceneComposer bridge={host as unknown as StudioBridge} path="story.ks" sessionId="one"
    source={'*start\n[end]'} disabled={false} savedForAssetChange={saved} onInsert={insert} />)
  fireEvent.change(screen.getByLabelText('动作'), { target: { value: 'bg' } })
  await screen.findByText(asset.name)
  fireEvent.change(screen.getByLabelText('选择素材'), { target: { value: asset.path } })
  await screen.findByRole('img')
  click('导入背景')
  const dialog = await screen.findByRole('dialog', { name: '素材同名' })
  return { dialog, host, insert }
}

it('shows the affected line and confirms a replacement before updating the thumbnail', async () => {
  const { dialog, host, insert } = await openChange()
  expect(within(dialog).getByText(/story.ks.*4/)).toBeTruthy()
  click('替换原素材')
  expect(host.resolveImport).not.toHaveBeenCalled()
  click('确认替换')
  await waitFor(() => expect(screen.getByRole('img').getAttribute('src')).toMatch(/\/2$/))
  expect(host.resolveImport).toHaveBeenCalledWith('one', 'review-1', 'replace', undefined)
  click('查看原件备份')
  expect(host.showAssetBackup).toHaveBeenCalledWith('one', 'assets/bg/夜.png')
  expect(insert).not.toHaveBeenCalled()
})

it('imports a new name, preserving the previous option and inserting only on request', async () => {
  const { host, insert } = await openChange()
  fireEvent.change(screen.getByLabelText('新文件名'), { target: { value: '新夜.png' } })
  click('改名导入')
  await screen.findByText('新夜.png')
  expect(screen.getByText('夜.png')).toBeTruthy()
  expect(host.resolveImport).toHaveBeenCalledWith('one', 'review-1', 'rename', '新夜.png')
  expect(insert).not.toHaveBeenCalled()
  await waitFor(() => expect(screen.getByRole('button', { name: '插入动作' }).hasAttribute('disabled')).toBe(false))
  click('插入动作')
  expect(insert).toHaveBeenCalledWith('story.ks', '*start\n[end]', 6, '[bg storage="assets/bg/新夜.png"]')
})

it('preserves the existing asset on Escape and blocks dynamic or unsaved replacement', async () => {
  for (const [blocked, saved] of [['含有动态引用', true], [undefined, false]] as const) {
    const { dialog, host } = await openChange({ blocked }, saved)
    expect(within(dialog).getByRole('button', { name: '替换原素材' }).hasAttribute('disabled')).toBe(true)
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(host.resolveImport).toHaveBeenCalledWith('one', 'review-1', 'cancel', undefined)
    expect(screen.getByRole('img').getAttribute('src')).toMatch(/\/1$/)
    cleanup()
  }
})

it('offers reuse when content is identical without silently replacing anything', async () => {
  const { host } = await openChange({ identical: true, blocked: '内容相同，可直接使用已有素材。' })
  expect(screen.getByText(/内容相同/)).toBeTruthy()
  expect(host.resolveImport).not.toHaveBeenCalled()
  click('保留原素材')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(host.resolveImport).toHaveBeenCalledWith('one', 'review-1', 'keep', undefined)
})
