// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { QuickAccess } from './QuickAccess'

afterEach(cleanup)

it('can reach every path without mounting a whole large project and resets on a narrower query', () => {
  const paths = Array.from({ length: 4000 }, (_, i) => 'chapters/scene-' + i + '.ks')
  const open = vi.fn()
  render(<QuickAccess mode="files" paths={paths} recent={[]} commands={[]} onOpen={open} onClose={vi.fn()} onSymbol={vi.fn()} />)
  const field = screen.getByRole('combobox')
  fireEvent.keyDown(field, { key: 'ArrowUp' })
  const last = screen.getByRole('option', { selected: true })
  expect(last.textContent).toContain('scene-3999.ks')
  expect(last.getAttribute('aria-setsize')).toBe('4000')
  expect(field.getAttribute('aria-activedescendant')).toBe(last.id)
  expect(screen.getAllByRole('option').length).toBeLessThan(100)
  fireEvent.keyDown(field, { key: 'PageUp' })
  expect(screen.getByRole('option', { selected: true })).not.toBe(last)
  fireEvent.change(field, { target: { value: 'scene-1926.ks:9:12' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(open).toHaveBeenCalledWith(paths[1926], 9, 12)
})

it('finds a localized editor command by the original action name or identifier', () => {
  const run = vi.fn()
  const commands = [{ id: 'editor.action.commentLine', label: '切换行注释', group: '源码', keywords: ['Toggle Line Comment'], run }]
  render(<QuickAccess mode="commands" paths={[]} recent={[]} commands={commands} onOpen={vi.fn()} onClose={vi.fn()} onSymbol={vi.fn()} />)
  const field = screen.getByRole('combobox')
  for (const text of ['Toggle Line Comment', 'editor.action.commentLine', '切换行注释']) {
    fireEvent.change(field, { target: { value: '>' + text } })
    expect(screen.getByRole('option').textContent).toContain('切换行注释')
    fireEvent.keyDown(field, { key: 'Enter' })
  }
  expect(run).toHaveBeenCalledTimes(3)
})
