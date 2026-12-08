import { describe, expect, it } from 'vitest'
import { composeAction, sceneInsertion } from './sceneActions'

describe('visual story actions', () => {
  it('quotes punctuation losslessly and inserts one page break', () => {
    expect(composeAction('dialogue', { name: 'Aina', text: `"It's [ready]" ]=] 🎮`, page: 'yes' }, []))
      .toBe(`[ch name="Aina" text=[==["It's [ready]" ]=] 🎮]==]]\n[p]`)
  })

  it('creates one branch block with two known target labels', () => {
    expect(composeAction('choice', { first: '左路', second: '右路', target1: '*left', target2: '*right' }, ['*left', '*right']))
      .toBe('[select]\n[sel target=*left text="左路"]\n[sel target=*right text="右路"]\n[endselect]')
    expect(() => composeAction('choice', { first: '左路', second: '右路', target1: '*left', target2: '*missing' }, ['*left']))
      .toThrow('目标场景不存在')
  })

  it('preserves UTF-8 boundaries and inserts before the terminal tag', () => {
    const text = '*start\n; 这里 🎮\n[end]'
    const offset = new TextEncoder().encode('*start\n; 这里 🎮\n').length
    expect(sceneInsertion(text, offset, '[p]')).toEqual({ position: text.indexOf('[end]'), text: '[p]\n' })
    expect(() => sceneInsertion('🎮', 1, '[p]')).toThrow()
  })

  it('rejects an opaque or duplicate label and supports appending a new ending', () => {
    expect(() => composeAction('label', { label: '*forest' }, ['*forest'])).toThrow('场景名称已存在')
    expect(() => composeAction('label', { label: '森林' }, [])).toThrow('场景标识')
    expect(composeAction('label', { label: 'forest' }, [])).toBe('*forest\n[end]')
  })
})
