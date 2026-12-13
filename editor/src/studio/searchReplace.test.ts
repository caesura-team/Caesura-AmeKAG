import { expect, it, vi } from 'vitest'
import { prepareReplacements, type SearchGroup } from './searchReplace'
import type { StudioBridge } from './bridge'

const read = () => vi.fn<StudioBridge['readDocument']>()
const group = (path: string, offsets: number[], revision?: string): SearchGroup => ({
  path, revision,
  matches: offsets.map(offset => ({ offset, line: 1, column: offset + 1, text: '猫', before: '', after: '' })),
})

it('prepares independent immutable ranges in original UTF-16 order and uses literal replacement text', async () => {
  const readDocument = read().mockResolvedValue({ ok: true, value: { path: 'intro.ks', text: '\uFEFF猫\r\n猫\r', revision: 'disk' } })
  const buffers = new Map([['x.lua', '🌙猫·猫']])
  const literal = '$1 $& $$ \\ 🐱'
  const files = await prepareReplacements({ readDocument }, 's', buffers,
    [group('x.lua', [2, 4]), group('intro.ks', [2], 'disk')], literal, () => true)
  expect(files).toEqual([
    { path: 'x.lua', source: '🌙猫·猫', edits: [2, 4].map(rangeOffset => ({ rangeOffset, rangeLength: 1, text: literal })) },
    { path: 'intro.ks', source: '猫\n猫\n', revision: 'disk', edits: [{ rangeOffset: 2, rangeLength: 1, text: literal }] },
  ])
  expect(readDocument).toHaveBeenCalledTimes(1)
  expect(buffers.get('x.lua')).toBe('🌙猫·猫')
})

it('rejects a changed disk revision, missing buffer, wrong document or invalid offsets', async () => {
  const readDocument = read()
  const plan = (groups: SearchGroup[]) => prepareReplacements({ readDocument }, 's', new Map([['a.ks', '猫猫']]),
    groups, '', () => true)
  for (const offsets of [[0, 0], [-1], [3], [1, 0]]) await expect(plan([group('a.ks', offsets)])).rejects.toThrow()
  await expect(plan([group('b.ks', [0])])).rejects.toThrow()
  expect(readDocument).not.toHaveBeenCalled()
  readDocument.mockResolvedValueOnce({ ok: true, value: { path: 'b.ks', revision: 'new', text: '猫' } })
  await expect(plan([group('b.ks', [0], 'old')])).rejects.toThrow(/重新搜索/)
  readDocument.mockResolvedValueOnce({ ok: true, value: { path: 'other.ks', revision: 'old', text: '猫' } })
  await expect(plan([group('b.ks', [0], 'old')])).rejects.toThrow()
})

it('bounds the number of retained files and total UTF-8 data before calling the editor', async () => {
  const readDocument = read()
  await expect(prepareReplacements({ readDocument }, 's', new Map(),
    Array.from({ length: 33 }, (_, i) => group(i + '.ks', [0], 'disk')), '猫咪', () => true)).rejects.toThrow(/32/)
  expect(readDocument).not.toHaveBeenCalled()
  const source = '猫'.repeat(3 * 1024 * 1024)
  await expect(prepareReplacements({ readDocument }, 's', new Map([['huge.ks', source]]),
    [group('huge.ks', [0])], '猫咪', () => true)).rejects.toThrow(/8 MiB/)
  await expect(prepareReplacements({ readDocument }, 's', new Map([['huge.ks', '猫']]),
    [group('huge.ks', [0])], '\uD800', () => true)).rejects.toThrow()
})
