import { describe, expect, it } from 'vitest'
import { planTimelineSwap, type TimelineCue } from './timeline'

const first = {
  cmd: 'bg', label: '*start', start: 7, end: 29, expected: '[bg storage="bg.png"]', group: 1, order: 1,
} satisfies TimelineCue
const next = {
  cmd: 'playse', label: '*start', start: 31, end: 58, expected: '[playse storage="cue.wav"]', group: 1, order: 2,
} satisfies TimelineCue

describe('timeline ordering', () => {
  it('swaps two commands without rewriting the bytes between them', () => {
    expect(planTimelineSwap(first, next)).toEqual([
      { start: first.start, end: first.end, expected: first.expected, text: next.expected },
      { start: next.start, end: next.end, expected: next.expected, text: first.expected },
    ])
  })

  it('rejects moves across a barrier or scene', () => {
    expect(() => planTimelineSwap(first, { ...next, group: 2 })).toThrow()
    expect(() => planTimelineSwap(first, { ...next, order: 3 })).toThrow()
    expect(() => planTimelineSwap(first, { ...next, label: '*other' })).toThrow()
    expect(() => planTimelineSwap(first, { ...next, expected: undefined })).toThrow()
  })
})
