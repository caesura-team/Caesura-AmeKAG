'use strict'

// Only this bundled interpreter runs. Its fixed input grammar contains a
// single literal or numeric check and the current text, never executable
// source, a filename, a URL, a command, module names or template code.
function inspect({ text, check, limit }) {
  if (typeof text !== 'string' || text.length > 2097152 || !Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw Error('request')
  }
  const { kind, value, max } = check
  if (kind === 'literal') {
    if (typeof value !== 'string' || !value.length || value.length > 256) throw Error('literal')
  } else if (kind === 'lineLength') {
    if (!Number.isInteger(max) || max < 1 || max > 10000) throw Error('length')
  } else if (kind !== 'trailingSpace') {
    throw Error('unsupported')
  }

  const matches = []
  let number = 1
  for (let start = 0; start < text.length; number++) {
    const newline = text.indexOf('\n', start)
    const line = text.slice(start, newline < 0 ? text.length : newline)
    start = newline < 0 ? text.length : newline + 1
    if (kind === 'literal') {
      for (let pos = line.indexOf(value); pos !== -1; pos = line.indexOf(value, pos + value.length)) {
        if (matches.length === limit) return { matches, truncated: true }
        matches.push([number, pos + 1, pos + value.length + 1])
      }
    } else {
      let offset = line.length
      if (kind === 'trailingSpace') {
        while (offset && (line[offset - 1] === ' ' || line[offset - 1] === '\t')) offset--
      } else if (line.length > max) {
        offset = 0
        let count = 0
        // Count code points, then locate the excess in Monaco's UTF-16 units.
        for (const point of line) {
          if (++count > max) break
          offset += point.length
        }
      }
      if (offset < line.length) {
        if (matches.length === limit) return { matches, truncated: true }
        matches.push([number, offset + 1, line.length + 1])
      }
    }
  }
  return { matches, truncated: false }
}

async function run() {
  const blocked = ['fs.read', 'fs.write', 'child', 'worker', 'addons', 'wasi', 'net']
  if (!process.permission || blocked.some(scope => process.permission.has(scope))) throw Error('permission')
  const chunks = []
  let bytes = 0
  for await (const chunk of process.stdin) {
    bytes += chunk.length
    if (bytes > 13 * 1024 * 1024) throw Error('size')
    chunks.push(chunk)
  }
  const result = inspect(JSON.parse(Buffer.concat(chunks).toString('utf8')))
  process.stdout.write(JSON.stringify(result))
}

run().catch(() => { process.exitCode = 1 })
