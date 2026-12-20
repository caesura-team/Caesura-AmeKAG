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
  default: ({ path, onMount, options }: { path: string; onMount: OnMount; options: Record<string,string> }) =>
    <div data-testid="editor" data-path={path} data-enter={options.acceptSuggestionOnEnter}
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

it.each([true, false])('binds the latest split target after a late Monaco mount (existing model %s)', async existing => {
  const project = { sessionId: 's', projectId: 'p', root: '/fixture', name: 'Demo',
    entry: 'story.ks', documents: ['story.ks', 'branch.ks'] }
  const ok = <T,>(value: T) => ({ok: true, value} as const)
  const bridge = {
    openProject: async () => ok(project),
    recentProjects: async () => ok([]),
    loadDraft: async () => ok(null),
    readDocument: async (_session: string, path: string) => ok({path, text: path + '\r\n', revision:'1'}),
  } as unknown as StudioBridge
  render(<StudioApp bridge={bridge} />)
  fireEvent.click(screen.getByRole('button', { name: '打开工程' }))
  await screen.findByTestId('editor')
  fireEvent.keyDown(window, { key: '\\', ctrlKey: true })
  const lateMount = mounts.get('2')!
  fireEvent.click(screen.getByRole('button', {name:'branch.ks'}))
  const uri = modelUri('s','branch.ks')
  await waitFor(() => expect(screen.getAllByTestId('editor')[1].getAttribute('data-path')).toBe(uri))
  for (const pane of screen.getAllByTestId('editor')) {
    expect(pane.getAttribute('data-enter')).toBe('off')
    expect(pane.getAttribute('data-words')).toBe('off')
  }
  const old = {isDisposed: () => false, uri:{path:'/s/story.ks'}}
  const target = {isDisposed: () => false, uri:{path:'/s/branch.ks'}}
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
  act(() => lateMount(editor as unknown as Parameters<OnMount>[0], api as unknown as Parameters<OnMount>[1]))
  expect(attached).toBe(target)
  expect(editor.onWillChangeModel).toHaveBeenCalledTimes(1)
  if (existing) expect(createModel).not.toHaveBeenCalled()
  else expect(createModel).toHaveBeenCalledWith('branch.ks\n','kag',uri)
})
