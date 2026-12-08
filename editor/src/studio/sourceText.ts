export interface SourceChange {
  rangeOffset: number
  rangeLength: number
  text: string
}

export function displaySource(raw: string): string {
  return raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
}

export function applySourceChanges(
  source: string,
  next: string,
  changes?: readonly SourceChange[],
): string {
  const previous = displaySource(source)
  if (previous === next) return source

  // Work in normalized UTF-16 offsets, including Monaco's positions around
  // emoji. Only a BOM and the extra CR in a CRLF affect the offset.
  const bomLength = source.startsWith('\uFEFF') ? 1 : 0
  const crlfOffsets: number[] = []
  for (const match of source.matchAll(/\r\n/g)) {
    crlfOffsets.push(match.index - bomLength - crlfOffsets.length)
  }
  const toRawOffset = (offset: number) => {
    let low = 0
    let high = crlfOffsets.length
    while (low < high) {
      const middle = (low + high) >>> 1
      if (crlfOffsets[middle] < offset) low = middle + 1
      else high = middle
    }
    return offset + bomLength + low
  }

  // Monaco offsets refer to the pre-edit model. Apply changes right to left
  // so every range remains valid, including multi-cursor changes.
  function splice(edits: readonly SourceChange[]) {
    let raw = source
    for (const edit of [...edits].sort((a, b) => b.rangeOffset - a.rangeOffset)) {
      const start = toRawOffset(edit.rangeOffset)
      const end = toRawOffset(edit.rangeOffset + edit.rangeLength)
      const eol = /\r\n|\n|\r/.exec(source.slice(start))?.[0]
        ?? /(?:\r\n|\n|\r)(?![\s\S]*[\r\n])/.exec(source.slice(0, start))?.[0]
        ?? '\n'
      raw = raw.slice(0, start) + edit.text.replace(/\r\n?|\n/g, () => eol) + raw.slice(end)
    }
    return raw
  }

  if (changes?.length) {
    const patched = splice(changes)
    if (displaySource(patched) === next) return patched
  }

  // Recover or apply a supplied text value by replacing its changed range.
  // Use the unchanged prefix and suffix to leave adjacent raw lines intact.
  let prefix = 0
  while (prefix < previous.length && prefix < next.length && previous[prefix] === next[prefix]) prefix++
  let suffix = 0
  while (prefix + suffix < previous.length && prefix + suffix < next.length &&
    previous[previous.length - suffix - 1] === next[next.length - suffix - 1]) suffix++
  return splice([{
    rangeOffset: prefix,
    rangeLength: previous.length - prefix - suffix,
    text: next.slice(prefix, next.length - suffix),
  }])
}
