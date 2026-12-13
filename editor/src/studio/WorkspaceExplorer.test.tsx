// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { WorkspaceExplorer } from './WorkspaceExplorer'

afterEach(cleanup)

const documents = ['story.ks', '序章/同名.ks', 'tools/new.lua', '序章/结尾/同名.ks', 'entry.lua']

describe('WorkspaceExplorer', () => {
  it('sorts folders first and opens the exact Unicode path for duplicate names', () => {
    const onOpen = vi.fn()
    render(<WorkspaceExplorer documents={documents} activePath={null} busy={false} onOpen={onOpen} />)

    expect(screen.getAllByRole('button').map((button) => button.title)).toEqual([
      'tools', '序章', 'entry.lua', 'story.ks',
    ])
    expect(screen.getByRole('button', { name: 'story.ks' }).textContent).toBe('story.ks')

    const chapter = screen.getByRole('button', { name: '序章' })
    expect(chapter.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(chapter)
    expect(chapter.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: '序章/结尾' }))

    const first = screen.getByRole('button', { name: '序章/同名.ks' })
    const second = screen.getByRole('button', { name: '序章/结尾/同名.ks' })
    expect(first.textContent).toBe('同名.ks')
    expect(second.textContent).toBe('同名.ks')
    fireEvent.click(first)
    fireEvent.click(second)
    expect(onOpen.mock.calls).toEqual([['序章/同名.ks'], ['序章/结尾/同名.ks']])

    fireEvent.click(chapter)
    expect(screen.queryByRole('button', { name: '序章/结尾/同名.ks' })).toBeNull()
  })

  it('reveals an active file at mount and follows navigation into another folder', () => {
    const onOpen = vi.fn()
    const { rerender } = render(
      <WorkspaceExplorer documents={documents} activePath="序章/结尾/同名.ks" busy={false} onOpen={onOpen} />,
    )
    expect(screen.getByRole('button', { name: '序章/结尾/同名.ks' }).getAttribute('aria-current')).toBe('page')
    expect(screen.queryByRole('button', { name: 'tools/new.lua' })).toBeNull()

    rerender(<WorkspaceExplorer documents={documents} activePath="tools/new.lua" busy={true} onOpen={onOpen} />)
    const active = screen.getByRole<HTMLButtonElement>('button', { name: 'tools/new.lua' })
    expect(active.getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('button', { name: '序章/结尾/同名.ks' }).hasAttribute('aria-current')).toBe(false)
    expect(active.disabled).toBe(true)
    fireEvent.click(active)
    expect(onOpen).not.toHaveBeenCalled()
  })
})
