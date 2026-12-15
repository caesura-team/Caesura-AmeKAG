import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { documentSnapshot, revise, sourceCoordinates, verifyPatch } from './snapshot'

const raw = '\ufeff甲🙂B\r\n[jump target=*a][call target=*b]\r*尾\n'
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const doc = { path: 'story.ks', text: raw, revision: hash(raw) }

describe('revision-bound KAG coordinates', () => {
  it('round trips UTF-8, Monaco positions and BOM/CRLF/CR raw offsets at every scalar boundary', () => {
    const map = sourceCoordinates(raw)
    expect(map.display).toBe('甲🙂B\n[jump target=*a][call target=*b]\n*尾\n')
    let u = 0, b = 0, line = 1, column = 1
    for (const c of map.display + '\0') {
      expect(map.units(b)).toBe(u)
      expect(map.bytes(u)).toBe(b)
      expect(map.position(b)).toEqual({ line, column })
      expect(map.offset(line, column)).toBe(b)
      expect(map.fromRaw(map.rawOffset(b))).toBe(b)
      if (c === '\n') { line++; column = 1 } else column += c.length
      u += c.length
      b += Buffer.byteLength(c)
    }
    expect(map.units(7)).toBe(3)
    expect(map.rawOffset(7)).toBe(4)
    expect(map.rawOffset(9)).toBe(7)
    for (const bad of [-1, 1, 4, 5, 6, 2e6, .5, NaN]) expect(() => map.units(bad)).toThrow()
    expect(() => map.bytes(2)).toThrow()
    expect(() => map.offset(1, 3)).toThrow()
    expect(() => map.offset(1, 6)).toThrow()
    expect(() => map.fromRaw(6)).toThrow()
    expect(() => map.fromRaw(0)).toThrow()
  })

  it('keeps a bounded offset lookup over long lines and handles empty and lone BOM files', () => {
    const text = ('🎉夏天x'.repeat(257) + '\r\n').repeat(140)
    const map = sourceCoordinates(text)
    const length = Buffer.byteLength(map.display)
    expect(map.offset(141, 1)).toBe(length)
    expect(map.rawOffset(length)).toBe(text.length)
    for (const s of ['', '\ufeff']) expect(sourceCoordinates(s).rawOffset(0)).toBe(s.length)
    expect(() => sourceCoordinates('bad\ud800')).toThrow()
  })

  it('checks the expected snippet, disk revision, model version and digest before changing raw bytes', async () => {
    const snap = await documentSnapshot('A', doc, raw, 4)
    expect(snap.digest).toBe(hash(snap.map.display))
    expect(snap.digest).not.toBe(snap.diskRevision)
    const identity = { sessionId: 'A', path: doc.path, modelVersion: 4, diskRevision: doc.revision, textDigest: snap.digest }
    const range = { ...identity, start: 7, end: 8, expected: 'B', text: '山' }
    const next = verifyPatch(snap, [range])
    expect(next.raw).toBe(raw.replace('B', '山'))
    expect(next.changes[0]).toEqual({ rangeOffset: 3, rangeLength: 1, text: '山' })
    for (const change of [{ modelVersion: 5 }, { diskRevision: hash('') }, { textDigest: hash(raw) },
      { sessionId: 'B' }, { path: '../bad.ks' }, { expected: 'A' }, { start: 5 }, { text: '\0' }]) {
      expect(() => verifyPatch(snap, [{ ...range, ...change }])).toThrow()
    }
    const insert = { ...range, end: 7, expected: '' }
    expect(() => verifyPatch(snap, [insert, insert])).toThrow()
    expect(() => verifyPatch(snap, [insert, range])).toThrow()
    expect(() => verifyPatch(snap, [range, range])).toThrow()
  })

  it('treats edit then undo, close then reopen and session replacement as new document versions', () => {
    const tick = revise()
    const first = tick('A', [{ saved: doc, text: doc.text }])[0]
    expect(first.version).toBeGreaterThan(0)
    const same = tick('A', [{ ...first, saving: true }])[0]
    expect(same.version).toBe(first.version)
    const changed = tick('A', [{ ...same, text: '另一句' }])[0]
    expect(changed.version).toBeGreaterThan(first.version)
    const undo = tick('A', [first])[0]
    expect(undo.version).toBeGreaterThan(changed.version)
    tick('A', [])
    const reopen = tick('A', [first])[0]
    expect(reopen.version).toBeGreaterThan(undo.version)
    expect(tick('B', [first])[0].version).toBeGreaterThan(reopen.version)
  })
})
