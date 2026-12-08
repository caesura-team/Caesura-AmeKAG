// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { StudioBridge, StudioResult, StudioSceneOutline } from './bridge'
import { SceneComposer } from './SceneComposer'

const text = '*start\n[ch text="你好"]\n[end]'
const offset = new TextEncoder().encode('*start\n[ch text="你好"]\n').length
const ok = <T,>(value: T): StudioResult<T> => ({ ok: true, value })
const scene: StudioSceneOutline = {
  scenes: [{ label: '*start', offset }], labels: ['*start'], appendOffset: offset + 5,
}

function bridge(): StudioBridge {
  return {
    sceneBoundaries: vi.fn(async () => ok(scene)),
    listAssets: vi.fn(async () => ok({ assets: [] })),
    importAsset: vi.fn(async () => ok({ kind: 'bg', path: 'assets/bg/房间.png', name: '房间.png' })),
    assetPreviewUrl: async (_session: string, path: string) => ok('caesura://studio/example/' + encodeURIComponent(path)),
  } as unknown as StudioBridge
}

afterEach(cleanup)

describe('Studio visual authoring', () => {
  it('inserts a generated cue at the parser-provided location and does not change the buffer before it is analyzed', async () => {
    const onInsert = vi.fn()
    const host = bridge()
    render(<SceneComposer bridge={host} sessionId="one" path="story.ks" source={text} disabled={false} onInsert={onInsert} />)
    fireEvent.change(screen.getByLabelText('台词'), { target: { value: '新的对白' } })
    const insert = screen.getByRole('button', { name: '插入动作' }) as HTMLButtonElement
    expect(insert.disabled).toBe(true)
    await waitFor(() => expect(insert.disabled).toBe(false))
    fireEvent.click(insert)
    expect(host.sceneBoundaries).toHaveBeenCalledWith('one', { path: 'story.ks', text })
    expect(onInsert).toHaveBeenCalledWith('story.ks', text, offset, '[ch text="新的对白"]\n[p]')
  })

  it('imports a user asset and immediately uses the actual project-relative path', async () => {
    const onInsert = vi.fn()
    const host = bridge()
    render(<SceneComposer bridge={host} sessionId="one" path="story.ks" source={text} disabled={false} onInsert={onInsert} />)
    fireEvent.change(screen.getByLabelText('动作'), { target: { value: 'bg' } })
    fireEvent.click(screen.getByRole('button', { name: '导入背景' }))
    await screen.findByRole('img', { name: '素材预览' })
    const insert = screen.getByRole('button', { name: '插入动作' }) as HTMLButtonElement
    await waitFor(() => expect(insert.disabled).toBe(false))
    fireEvent.click(insert)
    expect(host.importAsset).toHaveBeenCalledWith('one', 'bg')
    expect(onInsert).toHaveBeenCalledWith('story.ks', text, offset, '[bg storage="assets/bg/房间.png"]')
  })

  it('edits only the canonical csp value and retains its quote style', async () => {
    const host = bridge()
    const onChangeSource = vi.fn()
    host.sceneBoundaries = vi.fn(async () => ok({
      ...scene,
      properties: [{
        label: '*start', name: 'Mio', offset: 4,
        x: { start: 12, end: 16, expected: '"20"', value: 20 },
        y: { start: 19, end: 21, expected: '30', value: 30 },
      }],
    }))
    render(<SceneComposer bridge={host} sessionId="one" path="story.ks" source={text} disabled={false}
      onInsert={vi.fn()} onChangeSource={onChangeSource} />)
    fireEvent.click(await screen.findByText('立绘位置 · Mio'))
    fireEvent.change(screen.getByLabelText('横向坐标'), { target: { value: '22' } })
    fireEvent.click(screen.getByRole('button', { name: '应用坐标' }))
    expect(onChangeSource).toHaveBeenCalledWith('story.ks', text, [
      { start: 12, end: 16, expected: '"20"', value: 20, text: '"22"' },
    ])
  })
})
