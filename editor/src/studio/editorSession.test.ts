// @vitest-environment jsdom
import type * as monaco from 'monaco-editor'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { StudioBridge, StudioResult, StudioDocument } from './bridge'
import { useStudioWorkspace } from './workspace'
import { bindEditorSession } from './editorSession'

const ok = <T>(value: T) => ({ ok: true, value } as const)
afterEach(() => { cleanup(); window.localStorage.clear() })

async function setup(projectId = 'project', revision = 'original', sessionId = 'a') {
  const project = { projectId, sessionId, entry: 'story.ks', documents: ['story.ks'], root: '/fixture', name: '月台' }
  const bridge: StudioBridge = {
    initialProject: async () => ok(project), recentProjects: async () => ok([]),
    openProject: vi.fn(), closeProject: vi.fn(), reopenProject: vi.fn(),
    readDocument: async () => ok({ path: 'story.ks', text: '\uFEFF*start\r\n; 车站 🌧\r\n', revision }),
    loadDraft: async () => ok(null), clearDraft: vi.fn(async () => ok(null)),
    storeDraft: vi.fn(async () => ok(null)), saveDocument: vi.fn(),
  }
  const { result } = renderHook(() => useStudioWorkspace(bridge))
  await waitFor(() => expect(result.current.active).toBeDefined())
  const path = '/' + sessionId + '/story.ks'
  let text = '*start\n; 车站 🌧\n'
  const model = { uri: { path }, isDisposed: () => false, getValue: () => text,
    getLineCount: () => 3, getLineMaxColumn: () => 8 }
  let begin!: () => void
  let end!: () => void
  let move!: (event: { selection: monaco.ISelection }) => void
  const disposable = { dispose: vi.fn() }
  const editor = {
    onDidCompositionStart: (cb: typeof begin) => { begin = cb; return disposable },
    onDidCompositionEnd: (cb: typeof end) => { end = cb; return disposable },
    onDidChangeCursorSelection: (cb: typeof move) => { move = cb; return disposable },
    onDidChangeModel: () => disposable,
    getModel: () => model, setSelection: vi.fn(), revealPositionInCenterIfOutsideViewport: vi.fn(), focus: vi.fn(),
  }
  const dispose = bindEditorSession(editor as unknown as monaco.editor.IStandaloneCodeEditor,
    result.current, sessionId, () => true, true)
  return { result, bridge, editor, begin, end, dispose, move, type: (next: string) => {
    text = next
    result.current.edit('story.ks', text)
  } }
}

it('ignores transient input from both copies of a shared Monaco model and commits the final value once', async () => {
  const { result, bridge, begin, end, type, dispose } = await setup()
  await act(async () => {
    begin()
    type('*start\n; 车站 🌧yue\n')
    type('*start\n; 车站 🌧yue\n')
    expect(await result.current.save('story.ks')).toBe(false)
    result.current.askProjectAction('open')
    result.current.requestWindowClose()
  })
  expect(bridge.openProject).not.toHaveBeenCalled()
  expect(bridge.storeDraft).not.toHaveBeenCalled()
  expect(bridge.saveDocument).not.toHaveBeenCalled()
  await act(async () => { type('*start\n; 车站 🌧月台\n'); end() })
  expect(bridge.storeDraft).toHaveBeenCalledTimes(1)
  expect(bridge.storeDraft).toHaveBeenCalledWith('a', {
    path: 'story.ks', text: '\uFEFF*start\r\n; 车站 🌧月台\r\n', baseRevision: 'original',
  })
  dispose()
})

it('retains the last committed draft when the composing editor is disposed', async () => {
  const { result, bridge, begin, type, dispose } = await setup()
  await act(async () => type('*start\n; 车站 🌧修改\n'))
  await act(async () => { begin(); type('*start\n; 车站 🌧修改pin\n'); dispose() })
  expect(result.current.state.composing).toBeUndefined()
  expect(result.current.active?.text).toBe('\uFEFF*start\r\n; 车站 🌧修改\r\n')
  expect(bridge.storeDraft).toHaveBeenCalledTimes(1)
})

it('does not replace the active model when a slow file read finishes in mid-composition', async () => {
  const { result, bridge, begin, end, type, dispose } = await setup()
  let finish!: (value: StudioResult<StudioDocument>) => void
  bridge.readDocument = () => new Promise(resolve => { finish = resolve })
  let opening!: Promise<void>
  act(() => { opening = result.current.openDocument('other.ks') })
  await act(async () => {
    begin()
    type('yue')
    finish(ok({ path: 'other.ks', text: '新文件', revision: 'other' }))
  })
  expect(result.current.state.active).toBe('story.ks')
  await act(async () => { type('月台'); end(); await opening })
  expect(result.current.state.files.find(file => file.saved.path === 'story.ks')?.text).toBe('\uFEFF月台')
  expect(result.current.state.active).toBe('other.ks')
  dispose()
})

it('commits IME input before applying the outcome of a conflicting prior save', async () => {
  const { result, bridge, begin, end, type, dispose } = await setup()
  let finish!: (value: StudioResult<StudioDocument>) => void
  bridge.saveDocument = () => new Promise(resolve => { finish = resolve })
  bridge.readDocument = async () => ok({ path: 'story.ks', text: '外部修改', revision: 'other' })
  await act(async () => type('第一句'))
  let saving!: Promise<boolean>
  act(() => { saving = result.current.save('story.ks') })
  await act(async () => {
    begin()
    type('第一句 yue')
    finish({ ok: false, error: { code: 'REVISION_CONFLICT', message: 'changed' } })
  })
  expect(result.current.active?.conflict).toBeUndefined()
  await act(async () => { type('第一句 月台'); end(); await saving })
  expect(result.current.active?.conflict?.text).toBe('外部修改')
  expect(result.current.active?.text).toBe('\uFEFF第一句 月台')
  expect(bridge.storeDraft).toHaveBeenLastCalledWith('a', { path: 'story.ks', text: '\uFEFF第一句 月台', baseRevision: 'original' })
  dispose()
})

it('remembers a selection made before saving under the confirmed revision', async () => {
  const { result, bridge, move, type, dispose } = await setup()
  bridge.saveDocument = async (_id, path, text) => ok({ path, text, revision: 'confirmed' })
  const selection = { selectionStartLineNumber: 2, selectionStartColumn: 2, positionLineNumber: 2, positionColumn: 4 }
  await act(async () => {
    type('*start\n; 新稿\n')
    move({ selection })
    await result.current.save('story.ks')
  })
  window.dispatchEvent(new Event('beforeunload'))
  dispose()
  const reopened = await setup('project', 'confirmed', 'b')
  expect(reopened.editor.setSelection).toHaveBeenCalledWith(selection)
  reopened.dispose()
})

it('restores a reversed selection only in the same saved document after a window close', async () => {
  const original = await setup()
  const selection = { selectionStartLineNumber: 2, selectionStartColumn: 5, positionLineNumber: 2, positionColumn: 3 }
  original.move({ selection })
  window.dispatchEvent(new Event('beforeunload'))
  original.dispose()
  expect(JSON.stringify(localStorage)).not.toContain('车站')
  const other = await setup('other')
  const changed = await setup('project', 'different')
  expect(other.editor.setSelection).not.toHaveBeenCalled()
  expect(changed.editor.setSelection).not.toHaveBeenCalled()
  other.dispose()
  changed.dispose()
  const reopened = await setup('project', 'original', 'b')
  expect(reopened.editor.setSelection).toHaveBeenCalledWith(selection)
  expect(reopened.editor.focus).toHaveBeenCalledTimes(1)
  reopened.dispose()
})

it('ignores damaged or out-of-bounds positional data and keeps the editor usable', async () => {
  for (const raw of ['{bad', '[{}]', JSON.stringify([{ project: 'project', revision: 'original', path: 'story.ks',
    selection: { selectionStartLineNumber: 8, selectionStartColumn: 1, positionLineNumber: 2, positionColumn: 3 },
  }])]) {
    localStorage.setItem('caesura.studio.selections.v1', raw)
    const opened = await setup()
    expect(opened.editor.setSelection).not.toHaveBeenCalled()
    expect(opened.editor.focus).not.toHaveBeenCalled()
    opened.dispose()
  }
})

it('keeps independent selections and scroll positions when both panes switch the same models', async () => {
  const { bindPaneViews } = await import('./editorSession')
  const first = { isDisposed: () => false }, other = { isDisposed: () => false }
  function pane(scroll: number) {
    let model = first
    let saved = { scroll, selection:scroll + 5 }
    let leaving!: () => void
    let entered!: () => void
    const editor = {
      getModel: () => model,
      onWillChangeModel(handler: () => void) { leaving = handler; return { dispose: vi.fn() } },
      onDidChangeModel(handler: () => void) { entered = handler; return { dispose: vi.fn() } },
      saveViewState: () => saved, restoreViewState: (state: typeof saved) => { saved = state },
    }
    const dispose = bindPaneViews(editor as unknown as monaco.editor.IStandaloneCodeEditor)
    return { dispose, read:() => saved, swap() {
      leaving()
      model = model === first ? other : first
      saved = {scroll: 0,selection: 0}
      entered()
    } }
  }
  const left = pane(120)
  const right = pane(390)
  left.swap()
  right.swap()
  left.swap()
  right.swap()
  expect(left.read()).toEqual({scroll:120,selection:125})
  expect(right.read()).toEqual({scroll:390,selection:395})
  left.dispose()
  right.dispose()
})
