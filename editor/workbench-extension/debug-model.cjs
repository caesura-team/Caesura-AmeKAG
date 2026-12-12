const { execFile } = require('node:child_process')
const fs = require('node:fs/promises')
const path = require('node:path')

function tokenPositions(source, offsets) {
  const bytes = Buffer.from(source)
  let cursor = 0, line = 1, column = 1
  return offsets.map(offset => {
    if (offset === null) return null // macro body, recorded without dispatch
    const parts = bytes.toString('utf8', cursor, offset).split('\n')
    line += parts.length - 1
    column = (parts.length === 1 ? column : 1) + parts.at(-1).length
    cursor = offset
    return { line, column }
  })
}

function sourceFiles(root, info) {
  const files = new Map()
  const invalid = part => !part || part === '.' || part === '..' || /[\\/:\x00-\x1f]/.test(part)
  if (invalid(info.game)) throw new Error('Invalid KAG game directory.')
  for (const scene of info.scenes) {
    if (!/\.ks$/i.test(scene) || scene.split('/').some(invalid)) throw new Error('Invalid KAG scene path.')
    const name = 'projects/' + info.game + '/' + scene
    const file = { path: path.join(root, scene), name }
    files.set(name, file)
    if (scene.startsWith('assets/script/')) files.set(scene, file)
  }
  return files
}

async function positions(session, file, signal) {
  if (file.positions) return file.positions
  const source = (await fs.readFile(path.join(session.game, file.name), 'utf8')).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  if (Buffer.byteLength(source) > 2 * 1024 * 1024) throw new Error('KAG debug source exceeds 2 MiB.')
  const lua = path.join(session.engine, 'external/lua', process.platform === 'win32' ? 'lua.exe' : 'lua')
  const offsets = await new Promise((resolve, reject) => {
    const child = execFile(lua, ['-E', path.join(__dirname, 'kag-service.lua'), 'debug'], {
      cwd: session.engine, windowsHide: true, timeout: 8000, maxBuffer: 8 * 1024 * 1024, signal,
    }, (error, stdout) => {
      if (error) return reject(error)
      try { resolve(JSON.parse(stdout)) } catch (err) { reject(err) }
    })
    child.stdin.on('error', reject)
    child.stdin.end(source)
  })
  file.positions = tokenPositions(source, offsets)
  return file.positions
}

function breakpoints(positions, requested) {
  return requested.map(({ line, column, condition, hitCondition, logMessage }) => {
    if (condition || hitCondition || logMessage) return { verified: false, message: 'Only unconditional KAG breakpoints are supported.' }
    const index = positions.findIndex(p => p?.line === line && (!column || p.column >= column))
    if (index < 0) return { verified: false, message: 'No KAG command starts here.' }
    return { verified: true, ...positions[index], index: index + 1 }
  })
}

function table(value) { return value !== null && typeof value === 'object' }
function parseSnapshot(text) {
  return JSON.parse(text, (_key, value, context) => {
    if (typeof value === 'number' && !Number.isSafeInteger(value) && /^-?\d+$/.test(context?.source)) {
      return BigInt(context.source)
    }
    return value
  })
}
const identifier = /^[\p{L}_][\p{L}\p{N}_]*$/u
const scopeNames = ['lf', 'mp', 'f', 'sf', 'tf']

class Snapshot {
  constructor(data, allocate) {
    this.allocate = allocate
    this.references = new Map()
    this.frames = data.frames.map(frame => ({
      ...frame, id: allocate(), scopes: { lf: frame.lf, mp: frame.mp, f: data.f, sf: data.sf, tf: data.tf },
    }))
  }

  frame(id) {
    const frame = id === undefined ? this.frames[0] : this.frames.find(item => item.id === id)
    if (!frame) throw new Error('Expired KAG frame.')
    return frame
  }

  describe(value, path) {
    if (typeof value === 'bigint') return { result: String(value), type: 'number', variablesReference: 0 }
    if (!table(value)) return { result: JSON.stringify(value) ?? 'nil',
      type: value === undefined ? 'nil' : typeof value, variablesReference: 0 }
    const variablesReference = this.allocate()
    this.references.set(variablesReference, { value, path })
    return { result: 'table (' + Object.keys(value).length + ')', type: 'table', variablesReference }
  }

  scopes(id) {
    const { scopes } = this.frame(id)
    return scopeNames.map(name => ({
      name, expensive: false, variablesReference: this.describe(scopes[name], name).variablesReference,
    }))
  }

  variables(id) {
    const entry = this.references.get(id)
    if (!entry) throw new Error('Expired KAG variables.')
    return Object.entries(entry.value).map(([name, item]) => {
      const suffix = identifier.test(name) ? '.' + name : /^\d+$/.test(name) ? '[' + name + ']' : null
      const evaluateName = entry.path && suffix ? entry.path + suffix : undefined
      const { result, type, variablesReference } = this.describe(item, evaluateName)
      return { name, value: result, type, variablesReference, evaluateName }
    })
  }

  evaluate({ frameId, expression }) {
    const input = expression.trim()
    const parts = input.replace(/\[(\d+)\]/g, '.$1').split('.')
    if (input.length > 512 || !scopeNames.includes(parts[0]) ||
        parts.slice(1).some(name => !identifier.test(name) && !/^\d+$/.test(name))) {
      throw new Error('Use a read-only KAG variable path such as f.score or lf.items[1].')
    }
    let value = this.frame(frameId).scopes
    for (const name of parts) value = table(value) && Object.hasOwn(value, name) ? value[name] : undefined
    return this.describe(value, input)
  }
}

module.exports = { tokenPositions, sourceFiles, positions, breakpoints, Snapshot, parseSnapshot }
