import { expect, it, vi } from 'vitest'
import type { editor } from 'monaco-editor'
import { sourceCommands } from './sourceCommands'

function fixture() {
  const action = { label: 'Toggle Line Comment', alias: 'Comment Line', id: 'editor.action.commentLine',
    isSupported: vi.fn(() => true), run: vi.fn(async () => {}) }
  const model = { isDisposed: vi.fn(() => false) }
  const view = {
    getModel: vi.fn(() => model), focus: vi.fn(),
    getSupportedActions: () => [action, { ...action, id: 'editor.action.quickCommand' },
      { ...action, id: 'editor.action.openLink' }, { ...action, id: 'arbitrary' }],
  } as unknown as editor.IStandaloneCodeEditor
  const report = vi.fn()
  let active: editor.IStandaloneCodeEditor | undefined = view
  return { action, model, view, report, change: () => { active = undefined }, commands: sourceCommands(() => active, report) }
}

it('only routes local text actions from this editor and refocuses before checking support', async () => {
  const { action, view, commands, report } = fixture()
  expect(commands).toHaveLength(1)
  expect(commands[0].label).toBe('切换行注释')
  expect(commands[0].keywords).toContain('Toggle Line Comment')
  action.isSupported.mockImplementation(() => vi.mocked(view.focus).mock.calls.length === 1)
  await commands[0].run()
  expect(action.run).toHaveBeenCalledOnce()
  expect(report).not.toHaveBeenCalled()
})

it('refuses disposed models, switched views and commands disabled while the palette was open', async () => {
  for (const reason of ['disposed', 'switched', 'disabled']) {
    const { action, model, commands, change, report } = fixture()
    if (reason === 'disposed') model.isDisposed.mockReturnValue(true)
    if (reason === 'switched') change()
    if (reason === 'disabled') action.isSupported.mockReturnValue(false)
    await commands[0].run()
    expect(action.run).not.toHaveBeenCalled()
    expect(report).toHaveBeenCalledOnce()
  }
})
