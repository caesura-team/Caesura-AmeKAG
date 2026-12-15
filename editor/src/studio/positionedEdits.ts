import type { SourceChange } from './sourceText'

export interface PositionedEdit {
  start: number
  end: number
  expected: string
  text: string
}

export function planSourceEdits(source: string, edits: readonly PositionedEdit[]): SourceChange[] {
  const bytes = new TextEncoder().encode(source)
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  let byte = 0
  let unit = 0
  let previous = -1

  // Decode only the disjoint segments between sorted positions. Monaco takes
  // UTF-16 indices, with all ranges relative to the same unmodified document.
  return [...edits].sort((a, b) => a.start - b.start).map(({ start, end, expected, text }) => {
    if (!Number.isInteger(start) || !Number.isInteger(end)
      || start === previous || start < byte || end < start || end > bytes.length) {
      throw new Error('源代码位置已变化或发生重叠。')
    }
    previous = start
    unit += decoder.decode(bytes.subarray(byte, start)).length
    const original = decoder.decode(bytes.subarray(start, end))
    if (original !== expected) throw new Error('源代码内容已变化，请重新分析。')
    const change = { rangeOffset: unit, rangeLength: original.length, text }
    byte = end
    unit += original.length
    return change
  })
}
