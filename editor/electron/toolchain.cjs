// Packaged Studio only. This module never resolves commands through PATH,
// loads code from resources, or exposes local paths or error text to the UI.
const fs = require('node:fs/promises')
const { constants } = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const app = require('../package.json')

const targets = new Map([['win32/x64', 'windows-x64'], ['linux/x64', 'linux-x64'], ['darwin/arm64', 'macos-arm64']])
const features = ['workspace', 'native', 'web', 'debug', 'terminal']
const authoring = ['native', 'web', 'debug']
const desktop = ['workspace', 'native', 'debug']
const nodeFeatures = ['web', 'terminal']
const requiredScripts = ['caesura.py', 'caesura_build.py', 'studio_export.py', 'studio_ksn.py', 'caesura_mcp.py', 'studio_preview_build.py',
  'studio_text_transaction.py','studio_game_identity.py','studio_timeline.lua',
  'studio_player_distribution.py','studio_player_icons.py','studio_player_update.py','studio_player_signature.mjs',
  'package_verification.py','player_payload.json',
  'studio_mobile_project.py','studio_android_unsigned.py','android_elf.py','mobile_templates/ios/CMakeLists.txt',
  'mobile_templates/android/MainActivity.java','studio_route_explorer.lua','studio_route_guard.lua',
  'studio_route_trace.lua','studio_route_random.lua',
  'config.lua', 'kag/init.lua', 'kag_runner.lua', 'studio_preview_layers.lua', 'validation_process.py',
  'studio_scene_outline.lua', 'studio_semantics.lua', 'kag.lua', 'sandbox.lua', 'studio_diagnostics.py', 'studio_localization.lua',
  'studio_localization.py', 'studio_asset_references.lua', 'studio_asset_references.py']
const requiredTemplates = ['manifest.json', 'basic/assets/bg/station.png', ...['basic', 'blank', 'showcase'].flatMap(name =>
  ['caesura.project.json', 'entry.lua', 'story.Ksn'].map(file => name + '/' + file))]
const requiredServices = ['language.cjs', 'kag-service.lua', 'session.cjs', 'debug-model.cjs',
  'debug-expression.cjs', 'debug-session.lua', 'debug-stage.lua', 'debug-history.lua',
  'debug-breakpoints.lua', 'debug-route.lua', 'debug-visual.cjs', 'placement.cjs', 'placement.lua', 'semantic-index.mjs',
  'inspection-worker.cjs']
const hex = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const version = value => typeof value === 'string' && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(value)
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const safeName = name => name.length <= 1024 && name.split('/').every(part =>
  part && part !== '.' && part !== '..' && !/[\\:\x00-\x1f]/.test(part))
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

function supportedNode(label) {
  const match = typeof label === 'string' && /^v(22|24)\.(\d{1,5})\.(\d{1,5})$/.exec(label)
  if (!match) return false
  return match[1] === '22' ? +match[2] > 22 || (+match[2] === 22 && +match[3] >= 2) : +match[2] >= 15
}

function arm64Slice(bytes) {
  const magic = bytes.readUInt32BE()
  if (magic === 0xcffaedfe && bytes.readUInt32LE(4) === 0x0100000c) return [0, bytes.length]
  if (magic === 0xfeedfacf && bytes.readUInt32BE(4) === 0x0100000c) return [0, bytes.length]
  if (![0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca].includes(magic)) return null
  const stride = [0xcafebabe, 0xbebafeca].includes(magic) ? 20 : 32
  const read = offset => bytes[0] === 0xca ? bytes.readUInt32BE(offset) : bytes.readUInt32LE(offset)
  const wide = offset => Number(bytes[0] === 0xca ? bytes.readBigUInt64BE(offset) : bytes.readBigUInt64LE(offset))
  const count = read(4)
  if (!count || count > 32 || 8 + count * stride > bytes.length) return null
  let found = null
  for (let i = 0; i < count; ++i) {
    const pos = 8 + i * stride
    if (read(pos) !== 0x0100000c) continue
    if (found) return null
    found = stride === 20 ? [read(pos + 8), read(pos + 12)] : [wide(pos + 8), wide(pos + 16)]
  }
  return found
}

function matchesMachine(bytes, target) {
  if (bytes.length < 64) return false
  if (target === 'windows-x64') {
    const offset = bytes.readUInt32LE(60)
    return bytes.readUInt16LE(0) === 0x5a4d && offset >= 64 && offset + 6 <= bytes.length &&
      bytes.readUInt32LE(offset) === 0x4550 && bytes.readUInt16LE(offset + 4) === 0x8664
  }
  if (target === 'linux-x64') {
    return bytes.readUInt32BE(0) === 0x7f454c46 && bytes.readUInt16BE(4) === 0x0201 &&
      bytes.readUInt16LE(18) === 62
  }
  return arm64Slice(bytes) !== null
}

// Only the signed Mac package carries these offsets. They were taken from
// the trusted input at packaging, never selected by the replacement image.
function matchesSignedImage(bytes, anchor) {
  const { length, linkEdit, signature, sha256 } = anchor
  const slice = arm64Slice(bytes)
  if (!slice || slice[0] + slice[1] > bytes.length || !hex(sha256) ||
      ![length, linkEdit, signature].every(n => Number.isSafeInteger(n) && n >= 32)) return false
  const image = bytes.subarray(slice[0], slice[0] + slice[1])
  if (length + 8 > image.length || linkEdit + 72 > length || signature + 16 > length ||
      image.readUInt32LE(signature + 8) !== length ||
      image.readUInt32LE(signature + 12) + length !== image.length ||
      image.readUInt32BE(length) !== 0xfade0cc0) return false
  const body = image.subarray(0, length)
  body.fill(0, linkEdit + 32, linkEdit + 40).fill(0, linkEdit + 48, linkEdit + 56)
  body.fill(0, signature + 12, signature + 16)
  return digest(body) === sha256
}

function inside(root, file) {
  const relative = path.relative(root, file)
  return relative && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)
}

function ioIssue(error) {
  return error.code === 'ENOENT' || error.code === 'ENOTDIR' ? 'MISSING' : 'UNREADABLE'
}

// Detect extra executable modules that could shadow a packaged import. Do
// not follow directory links or descend into an unbounded replacement tree.
async function verifyInventory(root, job) {
  const pending = ['']
  let examined = 0
  while (pending.length) {
    const prefix = pending.pop()
    const folder = path.join(root, job.folder, prefix)
    if (path.relative(folder, await fs.realpath(folder))) return 'INVALID'
    const entries = await fs.readdir(folder, { withFileTypes: true })
    examined += entries.length
    if (examined > 20000) return 'INVALID'
    for (const item of entries) {
      const name = prefix + item.name
      if (item.isDirectory()) {
        if (job.deep) pending.push(name + '/')
      } else if (job.pattern.test(item.name) && !Object.hasOwn(job.files, name)) {
        return 'CHANGED'
      }
    }
  }
}

// Keep only observed identities and hashes. Re-stat the file on every check.
const cache = new Map()
function stamp(info) {
  return [info.dev, info.ino, info.size, info.ctimeNs, info.mtimeNs, info.mode].join('/')
}

async function verifyFile(root, target, task) {
  const file = path.join(root, task.name)
  const real = await fs.realpath(file)
  // A portable Python can use bin/python3 -> python3.12. The resolved file
  // must still live in that same distribution, never in the host system.
  if (path.relative(file, real) && !(task.linkRoot && inside(path.join(root, task.linkRoot), real))) {
    return 'INVALID'
  }
  const initial = await fs.stat(real, { bigint: true })
  if (!initial.isFile() || initial.size > 512n * 1024n * 1024n) return 'INVALID'
  if (task.executable && process.platform !== 'win32' && !(initial.mode & 0o111n)) return 'INVALID'
  const key = stamp(initial)
  const cached = cache.get(real)
  if (cached?.stamp === key && cached.sha256 === task.sha256 &&
      (!task.machine || cached.machine === target)) {
    task.observed = cached.observed
    return
  }
  const handle = await fs.open(real, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
  try {
    if (stamp(await handle.stat({ bigint: true })) !== key) return 'CHANGED'
    if (task.macCode || initial.size < 1048576n) {
      const bytes = await handle.readFile()
      if (task.machine && !matchesMachine(bytes, target)) return 'ARCHITECTURE'
      task.observed = digest(bytes)
      if (task.observed !== task.sha256 && !(task.macCode && matchesSignedImage(bytes, task.macCode))) {
        return 'CHANGED'
      }
    } else {
      const hash = createHash('sha256')
      const stream = handle.createReadStream({ autoClose: false, highWaterMark: 1048576 })
      let first = true
      for await (const chunk of stream) {
        if (first && task.machine && !matchesMachine(chunk, target)) return 'ARCHITECTURE'
        first = false
        hash.update(chunk)
      }
      task.observed = hash.digest('hex')
      if (task.observed !== task.sha256) return 'CHANGED'
    }
    if (stamp(await handle.stat({ bigint: true })) !== key) return 'CHANGED'
    if (cache.size >= 8192) cache.clear()
    cache.set(real, { stamp: key, sha256: task.sha256, observed:task.observed, machine: task.machine ? target : null })
  } finally {
    await handle.close()
  }
}

// The Lua-only hot path reports through checks.debug. Its empty sibling
// lists do not authorize other launches. Reports are never cached or shared.
async function inspectToolchain({ resources, studioVersion, platform = process.platform, arch = process.arch, scope }) {
  const luaOnly = scope === 'lua'
  const target = targets.get(platform + '/' + arch)
  const checks = Object.fromEntries(features.map(name => [name, []]))
  const result = { studioVersion: version(studioVersion) ? studioVersion : 'unknown',
    engineVersion: null, platform: target || 'unsupported', checks }
  function issue(affected, code, component) {
    for (const name of luaOnly ? ['debug'] : affected) {
      if (!checks[name].some(item => item.code === code && item.component === component)) {
        checks[name].push({ code, component })
      }
    }
    return result
  }
  if (!target) return issue(features, 'PLATFORM', 'manifest')
  if (!version(studioVersion) || studioVersion !== app.version) return issue(features, 'VERSION', 'studio')
  if (!hex(app.caesuraToolchainSha256) || !version(app.caesuraEngineVersion)) {
    return issue(features, 'INVALID', 'manifest')
  }
  let root, manifest
  try {
    if (typeof resources !== 'string' || !path.isAbsolute(resources)) return issue(features, 'INVALID', 'manifest')
    root = await fs.realpath(resources)
    const file = path.join(root, 'engine', 'STUDIO-TOOLCHAIN.json')
    if (path.relative(file, await fs.realpath(file))) return issue(features, 'INVALID', 'manifest')
    const stat = await fs.lstat(file)
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return issue(features, 'INVALID', 'manifest')
    const bytes = await fs.readFile(file)
    if (digest(bytes) !== app.caesuraToolchainSha256) return issue(features, 'CHANGED', 'manifest')
    manifest = JSON.parse(bytes.toString('utf8'))
  } catch (error) {
    return issue(features, error instanceof SyntaxError ? 'INVALID' : ioIssue(error), 'manifest')
  }
  if (!object(manifest) || manifest.schema !== 1) return issue(features, 'INVALID', 'manifest')
  if (manifest.protocolVersion !== 1) return issue(features, 'PROTOCOL', 'manifest')
  if (manifest.platform !== target) return issue(features, 'PLATFORM', 'manifest')
  if (manifest.studioVersion !== studioVersion) return issue(features, 'VERSION', 'studio')
  if (manifest.engineVersion !== app.caesuraEngineVersion) return issue(features, 'VERSION', 'engine')
  result.engineVersion = manifest.engineVersion

  const jobs = []
  function add(name, sha256, affected, component, options = {}) {
    if (!safeName(name) || !hex(sha256)) return issue(affected, 'INVALID', component)
    const macCode = target === 'macos-arm64' && options.machine && manifest.macCode?.[sha256]
    jobs.push({ name, sha256, affected, component, macCode, ...options })
  }
  function inventory(folder, files, required, affected, component, options = {}) {
    if (!object(files) || required.some(name => !Object.hasOwn(files, name))) {
      return issue(affected, 'INVALID', component)
    }
    for (const [name, value] of Object.entries(files)) {
      if (component === 'scripts' && luaOnly && !name.endsWith('.lua')) continue
      if (component === 'runtime' && name.startsWith('external/lua/')) continue
      const machine = /\.(dll|dylib|so(\.\d+)*|pyd|node)$/i.test(name) || name.endsWith('/spawn-helper')
      const webOnly = component === 'scripts' && name.endsWith('.mjs')
      add(folder + '/' + name, value, webOnly ? ['web'] : affected, component,
        { machine, executable: name.endsWith('/spawn-helper'), ...options })
    }
    const patterns = {
      scripts: luaOnly ? /\.(lua|dll|so|dylib)$/i : /\.(py[co]?|mjs|js|cjs|lua|ksn?|pyd|dll|so|dylib)$/i,
      python: /\.(py[co]?|pth|pyd|dll|dylib|so(\.\d+)*|zip)$/i,
      runtime: /\.(dll|dylib|so(\.\d+)*)$/i, lua: /\.(dll|dylib|so(\.\d+)*)$/i, templates: /\.(json|lua|ksn?|png)$/i,
      debug: /./, terminal: /./,
    }
    const pattern = patterns[component]
    if (pattern) jobs.push({ folder, files, pattern, affected, component, deep: component !== 'runtime' })
  }
  const win = platform === 'win32'
  const binary = { machine: true, executable: true }
  add('engine/external/lua/lua' + (win ? '.exe' : ''), manifest.luaSha256, authoring, 'lua', binary)
  if (typeof manifest.luaVersion !== 'string' || !/^5\.4\.\d+$/.test(manifest.luaVersion)) {
    issue(authoring, 'VERSION', 'lua')
  }
  if (!object(manifest.runtime)) issue(authoring, 'INVALID', 'lua')
  else {
    const prefix = 'external/lua/'
    const libraries = Object.fromEntries(Object.entries(manifest.runtime)
      .filter(([key]) => key.startsWith(prefix)).map(([key, value]) => [key.slice(prefix.length), value]))
    inventory('engine/external/lua', libraries, [], authoring, 'lua', win ? {} : { linkRoot: 'engine' })
  }
  const scripts = luaOnly ? requiredScripts.filter(name => name.endsWith('.lua')) : requiredScripts
  inventory('engine/scripts', manifest.scripts, scripts, authoring, 'scripts')
  inventory('professional', manifest.professional, requiredServices, ['debug'], 'debug')
  if (!luaOnly) {
    add('engine/CaesuraAmeKAG' + (win ? '.exe' : ''), manifest.engineSha256, desktop, 'engine', binary)
    if (!object(manifest.python) || typeof manifest.python.version !== 'string' ||
        !/^Python 3\.12\.\d+$/.test(manifest.python.version)) issue(authoring, 'VERSION', 'python')
    const pythonLinks = win ? {} : { linkRoot: 'toolchain/python' }
    add('toolchain/python/' + (win ? 'python.exe' : 'bin/python3'), manifest.python?.sha256, authoring,
      'python', { ...binary, ...pythonLinks })
    inventory('toolchain/python', manifest.pythonFiles, [], authoring, 'python', pythonLinks)
    const sdl = win ? /^SDL3\.dll$/i : platform === 'darwin' ? /^libSDL3[^/]*\.dylib$/ : /^libSDL3\.so\./
    if (!object(manifest.runtime) || !Object.keys(manifest.runtime).some(name => sdl.test(name))) {
      issue(desktop, 'INVALID', 'runtime')
    }
    inventory('engine', manifest.runtime, ['assets/fonts/NotoSansCJKsc-Regular.otf','assets/icon-512.png',
      ...(target === 'macos-arm64' ? ['cmake/macos/CaesuraFinder.dsstore'] : [])], desktop,
      'runtime', win ? {} : { linkRoot: 'engine' })
    inventory('engine/tools/project_templates', manifest.templates, requiredTemplates, ['native', 'debug'], 'templates')
  }
  if (!luaOnly && !Object.hasOwn(manifest, 'node')) {
    issue(nodeFeatures, 'NOT_BUNDLED', 'node')
  } else if (!luaOnly) {
    if (!supportedNode(manifest.node?.version)) issue(nodeFeatures, 'VERSION', 'node')
    add('toolchain/node/' + (win ? 'node.exe' : 'bin/node'), manifest.node?.sha256, nodeFeatures, 'node', binary)
    const native = win ? ['conpty.node', 'conpty_console_list.node'] :
      platform === 'darwin' ? ['pty.node', 'spawn-helper'] : ['pty.node']
    inventory('studio-pty', manifest.terminal, ['package.json', 'terminal-worker.cjs', 'lib/index.js',
      ...native.map(name => 'build/Release/' + name)], ['terminal'], 'terminal')
    if (!hex(manifest.scripts?.['package_game.mjs']) || !hex(manifest.scripts?.['web_capability_profile.mjs'])) {
      issue(['web'], 'INVALID', 'scripts')
    }
    if (!hex(manifest.webProfileSha256) ||
        manifest.web?.['web/dist/capabilities-build.json'] !== manifest.webProfileSha256) {
      issue(['web'], 'INVALID', 'web')
    }
    inventory('engine', manifest.web, ['web/dist/index.html', 'web/dist/web-assets/glue.wasm',
      'web/dist/scripts/index.json', 'web/dist/capabilities-build.json'], ['web'], 'web')
  }

  // Limit open files and hashing buffers. Report in manifest order even if
  // the filesystem completes out of order.
  let next = 0
  async function worker() {
    while (next < jobs.length) {
      const job = jobs[next++]
      try { job.code = job.folder ? await verifyInventory(root, job) : await verifyFile(root, target, job) }
      catch (error) { job.code = ioIssue(error) }
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker))
  for (const job of jobs) if (job.code) issue(job.affected, job.code, job.component)
  // Pin the exact verified executable, including the final macOS signature.
  // The Web player and terminal do not participate in offline verification.
  if (scope === 'updates' && !checks.native.length &&
      !checks.web.some(item => item.component === 'node') &&
      jobs.some(job => job.name === 'engine/scripts/studio_player_signature.mjs' && !job.code)) {
    result.nodeSha256 = jobs.find(job => job.component === 'node')?.observed
  }
  return result
}

module.exports = { inspectToolchain }
