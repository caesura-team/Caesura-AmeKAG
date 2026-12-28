const { execFile } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')

const bounds = { x: 16384, y: 16384, z: 999 }
const limit = 2 * 1024 * 1024
const stale = () => new Error('立绘来源不明确，请重新调试或手动编辑剧本。')

function validate(actor, group = false) {
  if (!actor?.editable || actor.placementBlocked || !['csp', 'csl'].includes(actor.placementCommand) ||
      typeof actor.scene !== 'string' || typeof actor.placementScene !== 'string' ||
      !Number.isSafeInteger(actor.index) || actor.index < 1 ||
      !Number.isSafeInteger(actor.placementIndex) || actor.placementIndex < 1) throw stale()
  if (actor.placementCommand === 'csp' &&
      (actor.index !== actor.placementIndex || actor.scene !== actor.placementScene)) throw stale()
  if (!Array.isArray(actor.changed) || (!group && !actor.changed.length)) throw new Error('请先调整立绘坐标或图层顺序。')
  if (new Set(actor.changed).size !== actor.changed.length) throw stale()
  for (const key of actor.changed) {
    if (!Object.hasOwn(bounds, key) || !Number.isInteger(actor[key]) || Math.abs(actor[key]) > bounds[key]) {
      throw new Error('立绘坐标无效或超出范围。')
    }
  }
  if (actor.placementCommand === 'csl' && actor.changed.length && actor.changed.every(key => key === 'z')) {
    throw new Error('移动指令 [csl] 只能写回 X、Y，请回到 [csp] 后单独调整图层顺序。')
  }
}

function placementEdits(tag, actor, group = false) {
  validate(actor, group)
  if (tag.cmd !== actor.placementCommand || tag.layer !== actor.layer || tag.name !== actor.name) throw stale()
  const edits = []
  let suffix = ''
  for (const key of Object.keys(bounds)) {
    if (key === 'z' && tag.cmd === 'csl') continue
    const field = tag.fields[key]
    if (group && key !== 'z' && !field) throw new Error(actor.name + ' 缺少坐标字面量，请先在剧本里指定 X 和 Y。')
    const original = actor['placement' + key.toUpperCase()]
    if (original !== undefined && (field || key !== 'z') && Number(field?.expected ?? 0) !== original) throw stale()
    if (!actor.changed.includes(key)) continue
    const text = String(actor[key])
    if (!field) suffix += ' ' + key + '=' + text
    else if (Number(field.expected) !== actor[key]) edits.push({ ...field, text })
  }
  if (suffix) edits.push({ start: tag.insert, end: tag.insert, expected: '', text: suffix })
  if (!group && !edits.length) throw new Error('立绘坐标与剧本一致，无需写回。')
  return edits.sort((left, right) => left.start - right.start)
}

async function readCopy(game, name, signal) {
  const expected = path.join(game, name)
  const file = await fs.realpath(expected)
  const relative = path.relative(game, file)
  if (relative.startsWith('..' + path.sep) || path.isAbsolute(relative) || path.relative(expected, file)) throw stale()
  const stat = await fs.stat(file)
  if (!stat.isFile() || stat.size > limit) throw new Error('仅支持 2 MiB 以内的剧本。')
  return fs.readFile(file, {signal})
}

function locate(engine, index, source, signal) {
  const binary = path.join(engine, 'external/lua', process.platform === 'win32' ? 'lua.exe' : 'lua')
  return new Promise((resolve, reject) => {
    const args = Array.isArray(index) ? ['--group', ...index.map(String)] : [String(index)]
    const child = execFile(binary, ['-E', path.join(__dirname, 'placement.lua'), ...args], {
      cwd: engine, shell: false, windowsHide: true, timeout: 8000, maxBuffer: limit, signal,
    }, (error, stdout) => {
      if (signal?.aborted) return reject(signal.reason)
      if (error) return reject(new Error('无法分析立绘指令，请检查本机剧本工具。'))
      try {
        const tag = JSON.parse(stdout)
        if (tag.error) return reject(new Error(tag.error))
        resolve(tag)
      } catch { reject(stale()) }
    })
    child.stdin.on('error', reject)
    child.stdin.end(source)
  })
}

async function placementSource(session, files, actor, signal) {
  const scene = actor.placementScene
  const file = files.get(scene)
  if (!file || !files.has(actor.scene) || (scene !== file.name && !scene.startsWith('assets/script/'))) throw stale()
  const relative = file.name.split('/').slice(2).join('/')
  if (!/\.ksn?$/i.test(relative)) throw stale()
  if (path.relative(file.path, path.join(session.root, relative)) ||
      (scene !== file.name && scene !== relative)) throw stale()
  const game = await fs.realpath(session.game)
  const raw = await readCopy(game, file.name, signal)
  // Cross-scene [call] may use the assets/script alias outside projects/.
  // Its copy must still match the file we are about to propose editing.
  if (scene !== file.name && !raw.equals(await readCopy(game, scene, signal))) throw stale()
  const source = new TextDecoder('utf-8', {fatal:true}).decode(raw).replace(/\r\n?/g, '\n')
  if (source.includes('\0')) throw stale()
  return { path:relative, source, revision:createHash('sha256').update(raw).digest('hex') }
}

async function planPlacement(session, files, actor, signal) {
  signal?.throwIfAborted()
  validate(actor)
  const {path:relative, revision, source} = await placementSource(session, files, actor, signal)
  const tag = await locate(session.engine, actor.placementIndex, source, signal)
  signal?.throwIfAborted()
  return {
    path: relative, revision, line: tag.line,
    edits: placementEdits(tag, actor),
  }
}

// Group placement is a proposal only. Never send N sequential adjustments
// to the live VM: an invalid final actor must leave the entire scene alone.
async function planPlacements(session, files, view, targets, signal) {
  signal?.throwIfAborted()
  if (!Array.isArray(targets) || targets.length < 2 || targets.length > view.actors.length ||
      view.running || view.waiting || view.reason === 'exception') throw stale()
  const actors = new Map(view.actors.map(item => [item.key, item]))
  const origins = new Set()
  const inside = point => Number.isFinite(point.x) && Number.isFinite(point.y) &&
    point.x >= 0 && point.y >= 0 && point.x < view.width && point.y < view.height
  const selected = targets.map(target => {
    const actor = actors.get(target?.key)
    if (!actor || !actor.source || actor.placementBlocked || actor.mirrored || !actor.visible || !(actor.opacity > 0) ||
        !inside(actor) || !inside(target) || !Number.isInteger(target.x) || !Number.isInteger(target.y) ||
        Object.keys(target).some(key => !['key','x','y'].includes(key)) || origins.has(actor.placementIndex) ||
        !files.has(actor.scene)) throw stale()
    actors.delete(actor.key)
    origins.add(actor.placementIndex)
    const changed = ['x','y'].filter(axis => target[axis] !== actor['placement' + axis.toUpperCase()])
    const next = {...actor, x:target.x, y:target.y, changed}
    validate(next, true)
    return next
  })
  const first = selected[0]
  if (selected.some(actor => actor.placementScene !== first.placementScene || actor.source !== first.source)) {
    throw new Error('请选择同一份剧本中的立绘。')
  }
  const {path:relative, revision, source} = await placementSource(session, files, first, signal)
  if (relative !== first.source) throw stale()
  const tags = await locate(session.engine, selected.map(actor => actor.placementIndex), source, signal)
  signal?.throwIfAborted()
  if (!Array.isArray(tags) || tags.length !== selected.length) throw stale()
  const edits = tags.flatMap((tag, i) => placementEdits(tag, selected[i], true)).sort((a,b) => a.start - b.start)
  if (!edits.length) throw new Error('立绘坐标与剧本一致，无需写回。')
  if (edits.some((edit,i) => i && edits[i - 1].end > edit.start)) throw stale()
  return {path:relative, revision, line:Math.min(...tags.map(tag => tag.line)), edits}
}

module.exports = { planPlacement, planPlacements, placementEdits }
