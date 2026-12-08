import { describe, expect, it } from 'vitest'
import { planSourceEdits } from './positionedEdits'

const startOf = (source: string, token: string) => new TextEncoder().encode(source.slice(0, source.indexOf(token))).length

describe('positioned source changes', () => {
  it('rewrites only the analyzed literals after Unicode and preserves comments', () => {
    const source = '; 保存 🎮\n[csp name="原" x=20 y=50] ; 原注释'
    const x = startOf(source, '20')
    const y = startOf(source, '50')
    expect(planSourceEdits(source, [
      { start: y, end: y + 2, expected: '50', text: '-10' },
      { start: x, end: x + 2, expected: '20', text: '88' },
    ])).toEqual([
      { rangeOffset: source.indexOf('20'), rangeLength: 2, text: '88' },
      { rangeOffset: source.indexOf('50'), rangeLength: 2, text: '-10' },
    ])
  })

  it('rejects stale, overlapping and split UTF-8 spans before applying any mutation', () => {
    expect(() => planSourceEdits('甲乙', [{ start: 1, end: 3, expected: '甲', text: 'x' }])).toThrow()
    expect(() => planSourceEdits('x=5', [{ start: 2, end: 3, expected: '2', text: 'x' }])).toThrow()
    expect(() => planSourceEdits('x=5', [
      { start: 0, end: 3, expected: 'x=5', text: '6' },
      { start: 2, end: 3, expected: '5', text: '9' },
    ])).toThrow()
  })
})
