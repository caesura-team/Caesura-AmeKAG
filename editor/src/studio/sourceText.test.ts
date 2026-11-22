import { describe, expect, it } from 'vitest'
import { applySourceChanges, displaySource } from './sourceText'

describe('Monaco and source file line ending conversion', () => {
  it('preserves mixed untouched line endings around multi-cursor emoji edits', () => {
    const source = '\uFEFF甲🎮\r\n乙\n丙\r丁'
    expect(displaySource(source)).toBe('甲🎮\n乙\n丙\n丁')
    expect(applySourceChanges(source, '甲⭐\n乙\n丙\n戊', [
      { rangeOffset: 1, rangeLength: 2, text: '⭐' },
      { rangeOffset: 8, rangeLength: 1, text: '戊' },
    ])).toBe('\uFEFF甲⭐\r\n乙\n丙\r戊')
  })

  it('uses the local line ending for an inserted line', () => {
    const source = '甲\r\n乙\n丙'
    expect(applySourceChanges(source, '甲\n新增\n乙\n丙', [
      { rangeOffset: 1, rangeLength: 0, text: '\n新增' },
    ])).toBe('甲\r\n新增\r\n乙\n丙')
  })
})
