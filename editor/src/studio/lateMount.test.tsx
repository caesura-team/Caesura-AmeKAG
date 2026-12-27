// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { OnMount } from '@monaco-editor/react'
import { StudioApp } from './StudioApp'
import type { StudioBridge } from './bridge'
import { modelUri } from './modelEdits'

const mounts = vi.hoisted(() => new Map<string, OnMount>())
vi.mock('@monaco-editor/react', () => ({
  // The wrapper retains its first onMount callback while Monaco loads.
  default: ({ path, value, onMount, options }: { path: string; value?: string; onMount: OnMount; options: Record<string,string> }) =>
    <div data-testid="editor" data-path={path} data-value={value} data-readonly={options.readOnly} data-enter={options.acceptSuggestionOnEnter}
      data-words={options.wordBasedSuggestions} ref={node => {
      const id = node?.closest<HTMLElement>('[data-group]')?.dataset.group
      if (id && !mounts.has(id)) mounts.set(id, onMount)
    }} />,
}))
vi.mock('../ide/kagLanguage', () => ({ registerKagLanguage: vi.fn() }))

afterEach(() => {
  cleanup()
  mounts.clear()
  window.localStorage.clear()
})

async function openSplit(recovery = false) {
  const project = { sessionId: 's', projectId: 'p', root: '/fixture', name: 'Demo',
    entry: 'story.ks', documents: ['story.ks', 'branch.ks'] }
  const ok = <T,>(value: T) => ({ok: true, value} as const)
  const bridge = {
    openProject: async () => ok(project),
    recentProjects: async () => ok([]),
    loadDraft: async (_session: string, path: string) => ok(recovery && path === 'branch.ks'
      ? { path, text: 'draft', baseRevision: '1' } : null),
    readDocument: async (_session: string, path: string) => ok({path, text: path + '\r\n', revision:'1'}),
  } as unknown as StudioBridge
  render(<StudioApp bridge={bridge} />)
  fireEvent.click(screen.getByRole('button', { name: '打开工程' }))
  await screen.findByTestId('editor')
  fireEvent.keyDown(window, { key: '\\', ctrlKey: true })
  return mounts.get('2')!
}

async function switchFile() {
  fireEvent.click(screen.getByRole('button', {name:'branch.ks'}))
  const uri = modelUri('s','branch.ks')
  await waitFor(() => expect(screen.getAllByTestId('editor')[1].getAttribute('data-path')).toBe(uri))
  for (const pane of screen.getAllByTestId('editor')) {
    expect(pane.getAttribute('data-enter')).toBe('off')
    expect(pane.getAttribute('data-words')).toBe('off')
  }
  return screen.getAllByTestId('editor')[1]
}

function mountEditor(mount: OnMount, existing: boolean, content = 'branch.ks\n') {
  const uri = modelUri('s','branch.ks')
  const old = {isDisposed: () => false, uri:{path:'/s/story.ks'}, getValue: () => 'story.ks\n'}
  const target = {isDisposed: () => false, uri:{path:'/s/branch.ks'}, getValue: () => content}
  let attached = old
  const editor = {
    getModel: () => attached,
    setModel: (next: typeof target) => { attached = next },
    onDidChangeCursorPosition:vi.fn(), onWillChangeModel:vi.fn(), onDidChangeModel:vi.fn(), onDidDispose:vi.fn(),
    onDidChangeCursorSelection:vi.fn(), onDidCompositionStart:vi.fn(), onDidCompositionEnd:vi.fn(),
    getPosition: () => null, focus:vi.fn(),
  }
  const createModel = vi.fn(() => target)
  const api = { Uri:{parse:(value: string) => value},
    editor:{ getModels:() => [], getModel: (key:string) => key === uri && existing ? target : undefined, createModel } }
  act(() => mount(editor as unknown as Parameters<OnMount>[0], api as unknown as Parameters<OnMount>[1]))
  return { editor, target, createModel, uri }
}

it.each([true, false])('binds the latest split target after a late Monaco mount (existing model %s)', async existing => {
  const lateMount = await openSplit()
  await switchFile()
  const { editor, target, createModel, uri } = mountEditor(lateMount, existing)
  expect(editor.getModel()).toBe(target)
  expect(editor.onWillChangeModel).toHaveBeenCalledTimes(1)
  if (existing) expect(createModel).not.toHaveBeenCalled()
  else expect(createModel).toHaveBeenCalledWith('branch.ks\n','kag',uri)
})

it.each([
  { existing: true, content: 'branch.ks\n', value: null },
  { existing: true, content: 'stale\n', value: 'branch.ks\n' },
  { existing: false, content: '', value: 'branch.ks\n' },
])('protects undo on a read-only tab switch only for a synchronized destination ($existing, $content)', async ({ existing, content, value }) => {
  const mount = await openSplit(true)
  mountEditor(mount, existing, content)
  // The wrapper assigns the new model after render and calls setValue for
  // every defined read-only value, even when that would erase identical text's history.
  const pane = await switchFile()
  expect(pane.getAttribute('data-readonly')).toBe('true')
  expect(pane.getAttribute('data-value')).toBe(value)
})
