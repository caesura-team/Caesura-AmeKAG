// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import type * as monaco from 'monaco-editor'
import { expect, it, vi } from 'vitest'
import { useSourceEditor } from './sourceEditor'

it('replays deferred symbol shortcuts through Monaco even for command-only registrations', () => {
  const { result, unmount } = renderHook(() =>
    useSourceEditor('session', 'story.ks', vi.fn(), 1, false, vi.fn(), ['story.ks']))
  const trigger = vi.fn()
  const view = {
    getAction: () => null, trigger, getModel: () => undefined,
    onDidChangeModel: vi.fn(), onDidDispose: vi.fn(),
  } as unknown as monaco.editor.IStandaloneCodeEditor
  const api = { editor: { getModels: () => [] } } as unknown as typeof monaco
  result.current.bindEditor(view, api, 1)
  const actions = ['editor.action.revealDefinition', 'editor.action.goToReferences', 'editor.action.rename'] as const
  for (const id of actions) {
    result.current.runAction(id)
    expect(trigger).toHaveBeenLastCalledWith('keyboard', id, {})
  }
  expect(trigger).toHaveBeenCalledTimes(3)
  unmount()
})
