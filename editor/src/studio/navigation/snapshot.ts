import type { StudioDocument } from '../bridge'
import { displaySource, applySourceChanges, type SourceChange } from '../sourceText'
import type { PositionedEdit } from '../positionedEdits'

function invalid(): never {
  throw new Error('位置无效或文稿已更新，请重新定位。')
}

function bound(value: number, max: number) {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) invalid()
}

function floor(values: readonly number[], needle: number) {
  let lo = 0, hi = values.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (values[mid] <= needle) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}

const size = (cp: number) => cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4

// The service speaks UTF-8 bytes of LF-normalized display text. Monaco uses
// UTF-16. Sparse checkpoints bound a conversion to 128 code units even when
// an entire chapter is a single line. No offset inside a scalar is legal.
export function sourceCoordinates(raw: string) {
  if (/[\u0000\ud800-\udfff]/u.test(raw)) invalid()
  const display = displaySource(raw)
  const bom = raw.startsWith('\ufeff') ? 1 : 0
  const extra: number[] = []
  for (const cr of raw.matchAll(/\r\n/g)) extra.push(cr.index! - bom - extra.length)
  const lines = [0], byUnit = [0], byByte = [0]
  let length = 0
  for (let pos = 0; pos < display.length;) {
    if (pos - byUnit[byUnit.length - 1] >= 128) { byUnit.push(pos); byByte.push(length) }
    const cp = display.codePointAt(pos)!
    pos += cp > 65535 ? 2 : 1
    if (cp === 10) lines.push(pos)
    length += size(cp)
  }
  function convert(value: number, isByte: boolean) {
    bound(value, isByte ? length : display.length)
    const checkpoint = floor(isByte ? byByte : byUnit, value)
    let unit = byUnit[checkpoint], byte = byByte[checkpoint]
    while ((isByte ? byte : unit) < value) {
      const cp = display.codePointAt(unit)!
      unit += cp > 65535 ? 2 : 1
      byte += size(cp)
    }
    if ((isByte ? byte : unit) !== value) invalid()
    return isByte ? unit : byte
  }
  const units = (byte: number) => convert(byte, true)
  const bytes = (unit: number) => convert(unit, false)
  function position(byte: number) {
    const unit = units(byte)
    const row = floor(lines, unit)
    return { line: row + 1, column: unit - lines[row] + 1 }
  }
  function offset(line: number, column: number) {
    bound(line - 1, lines.length - 1)
    const start = lines[line - 1]
    bound(column - 1, (lines[line] ?? display.length + 1) - 1 - start)
    return bytes(start + column - 1)
  }
  function rawOffset(byte: number) {
    const unit = units(byte)
    return bom + unit + floor(extra, unit - 1) + 1
  }
  function fromRaw(rawUnit: number) {
    bound(rawUnit, raw.length)
    if (raw[rawUnit] === '\n' && raw[rawUnit - 1] === '\r') invalid()
    let lo = 0, hi = extra.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (extra[mid] + mid + bom < rawUnit) lo = mid + 1
      else hi = mid
    }
    return bytes(rawUnit - bom - lo)
  }
  return { display, length, units, bytes, position, offset, rawOffset, fromRaw }
}

export interface TextIdentity {
  sessionId: string
  path: string
  diskRevision: string
  modelVersion: number
}
export interface DocumentSnapshot extends TextIdentity {
  raw: string
  map: ReturnType<typeof sourceCoordinates>
  digest: string
  dirty: boolean
}
export type TextPatch = TextIdentity & PositionedEdit & { textDigest: string }

export async function documentSnapshot(sessionId: string, saved: StudioDocument, raw: string, modelVersion: number): Promise<DocumentSnapshot> {
  const map = sourceCoordinates(raw)
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(map.display))
  const digest = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('')
  return { sessionId, path: saved.path, diskRevision: saved.revision, modelVersion, raw, map, digest, dirty: raw !== saved.text }
}

export function patches(snapshot: DocumentSnapshot, edits: readonly PositionedEdit[]): TextPatch[] {
  const { sessionId, path, diskRevision, modelVersion, digest: textDigest } = snapshot
  return edits.map(({ start, end, text, expected }) => ({
    sessionId, path, diskRevision, modelVersion, textDigest, start, end, text, expected,
  }))
}

export function verifyPatch(snapshot: DocumentSnapshot, edits: readonly TextPatch[]) {
  const changes: SourceChange[] = []
  const map = snapshot.map
  let previous = -1, cursor = 0, text = ''
  if (!edits.length) invalid()
  for (const edit of [...edits].sort((a, b) => a.start - b.start)) {
    if (edit.sessionId !== snapshot.sessionId || edit.path !== snapshot.path ||
        edit.diskRevision !== snapshot.diskRevision || edit.modelVersion !== snapshot.modelVersion ||
        edit.textDigest !== snapshot.digest || edit.start === previous || typeof edit.text !== 'string' ||
        /[\u0000\r\ud800-\udfff]/u.test(edit.text)) invalid()
    const start = map.units(edit.start), end = map.units(edit.end)
    if (start < cursor || end < start || map.display.slice(start, end) !== edit.expected) invalid()
    text += map.display.slice(cursor, start) + edit.text
    changes.push({ rangeOffset: start, rangeLength: end - start, text: edit.text })
    previous = edit.start
    cursor = end
  }
  text += map.display.slice(cursor)
  const raw = applySourceChanges(snapshot.raw, text, changes)
  if (displaySource(raw) !== text || new TextEncoder().encode(raw).length > 2 * 1024 * 1024) invalid()
  return { raw, changes, text }
}

type BufferState = { saved: StudioDocument; text: string; version?: number }

// A change followed by undo is still a new model lifetime. An old answer
// must not revive just because the user has put the same words back.
export function revise() {
  let serial = 0, session: string | undefined
  let open = new Map<string, BufferState & { version: number }>()
  return function observe<T extends BufferState>(sessionId: string | undefined, files: readonly T[]) {
    const next = new Map<string, BufferState & { version: number }>()
    const result = files.map(doc => {
      const old = session === sessionId && open.get(doc.saved.path)
      const version = old && old.text === doc.text && old.saved.revision === doc.saved.revision ? old.version : ++serial
      const observed = doc.version === version ? doc as T & { version: number } : { ...doc, version }
      next.set(doc.saved.path, observed)
      return observed
    })
    session = sessionId
    open = next
    return result
  }
}
