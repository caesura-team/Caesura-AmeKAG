// Build-time identity for the actual Web player and its Lua runtime.
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, existsSync, lstatSync, openSync, readSync, closeSync, fstatSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { catalogSha256 } from '../web/capability-catalog.js'

const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const hashBytes = bytes => createHash('sha256').update(bytes).digest('hex')
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const sorted = value => Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
const verifiedProfiles = new WeakSet()
const excludedWebDirectories = new Set(['dist', 'node_modules', 'test', 'tests', 'test-support',
  'test-results', 'playwright-report', 'coverage', 'artifacts', '__pycache__'])
const buildHelpers = ['scripts/copy_tree.mjs', 'scripts/offline_manifest.mjs', 'scripts/web_capability_profile.mjs',
  'scripts/player_payload.json', 'config/runtime-capabilities.json']
const policy = JSON.parse(readFileSync(new URL('./player_payload.json', import.meta.url), 'utf8'))
if (policy.schema !== 1 || !Array.isArray(policy.runtimeScripts) || !policy.runtimeScripts.length ||
    !policy.runtimeScripts.every(name => /^(?:kag\/(?:commands\/)?)?[a-z0-9_]+\.lua$/.test(name))) {
  throw new Error('Invalid Web runtime script inventory. Reinstall the authoring tools.')
}
export const playerRuntimeScripts = Object.freeze(policy.runtimeScripts.map(name => 'scripts/' + name))
export const playerResourceTrees = Object.freeze(['demo', 'assets', 'cache/story'])

const PRIVATE = new Set([...policy.privateDirectories, ...policy.privateNames])
const PUBLIC = new Set([...policy.extensions, ...policy.publicNames])
const MAGICS = policy.deniedMagic.map(value => Buffer.from(value, 'hex'))
export function privateInput(name) {
  const lower = name.toLowerCase()
  const index = lower.lastIndexOf('.')
  const stem = index < 0 ? lower : lower.slice(0, index)
  return lower.startsWith('.') || PRIVATE.has(lower) || policy.privateStems.includes(stem) ||
    /\.(?:local|private|secret|secrets)$/.test(stem) ||
    policy.privateSuffixes.some(ext => lower.endsWith(ext) || lower.includes(ext + '.'))
}
export function privateScene(relativeName) {
  const names = relativeName.split(/[\\/]/)
  return policy.profileRoots.includes(names[0].toLowerCase()) || names.some(privateInput)
}

export function checkPayloadFile(file) {
  const observed = lstatSync(file, { bigint: true })
  if (!observed.isFile() || observed.nlink !== 1n) throw new Error('Refusing linked player input: ' + file)
  const fd = openSync(file, 'r')
  try {
    const current = fstatSync(fd, { bigint: true })
    if (current.dev !== observed.dev || current.ino !== observed.ino) throw new Error('Player input changed: ' + file)
    const bytes = Buffer.alloc(1024)
    const header = bytes.subarray(0, readSync(fd, bytes, 0, bytes.length, 0))
    if (header.length >= 64 && header.subarray(0, 2).toString('latin1') === 'MZ') {
      const offset = header.readUInt32LE(60)
      const signature = Buffer.alloc(4)
      if (offset >= 64 && BigInt(offset + 4) <= current.size && readSync(fd, signature, 0, 4, offset) === 4 &&
          signature.toString('latin1') === 'PE\0\0') throw new Error('Executable or signing data in player input: ' + file)
    }
    if (MAGICS.some(magic => header.subarray(0, magic.length).equals(magic)) ||
        /-----BEGIN (?:[A-Z0-9 ]*PRIVATE KEY|CERTIFICATE)-----/.test(header.toString('latin1'))) {
      throw new Error('Executable or signing data in player input: ' + file)
    }
  } finally { closeSync(fd) }
}

// Both the Vite player and the author game pass through this filter.
// Cache output has just one generated file and must not carry stale stories.
export function webPlayerInput(file, entry, kind, onExcluded) {
  const name = entry.name.toLowerCase()
  checkMediaEntry(entry.name, entry)
  if (kind === 'cache/story' && (entry.name !== 'story.lua' || !entry.isFile())) return false
  if (kind === 'demo' && policy.profileRoots.includes(name)) return false
  const ordinary = kind === 'assets' && !entry.isDirectory() && /^\.caesura-studio-[0-9a-f]{1,31}\.tmp$/.test(name)
  const ext = name.slice(name.lastIndexOf('.'))
  if (!ordinary && privateInput(name)) {
    if (!name.startsWith('.') && !PRIVATE.has(name) && policy.extensions.includes(ext)) onExcluded?.()
    return false
  }
  if (entry.isDirectory()) return true
  if (!entry.isFile()) throw new Error('Refusing linked or non-regular player input: ' + file)
  if (kind === 'assets' && (ext === '.tmp' || ext === '.bak')) {
    if (!ordinary && privateInput(name.slice(0, -4))) return false
  } else if (!PUBLIC.has(ext) && !PUBLIC.has(name)) {
    if (kind === 'demo') return false
    throw new Error('Unsupported player asset: ' + file + '. Move source files outside assets/ or export supported media.')
  }
  checkPayloadFile(file)
  return true
}
export function checkStudioEntry(name) {
  if (/^\.caesura-(?:studio-transaction$|studio-tx-|identity-.*\.bak$)/i.test(name)) {
    throw new Error('Unfinished Studio transaction: ' + name + '. Keep the recovery files and reopen the project before exporting.')
  }
}
export function checkMediaEntry(name, info) {
  checkStudioEntry(name)
  if (/^\.caesura-project-[0-9a-f]{64}\.bak$/i.test(name)) {
    throw new Error('Private Studio project backup in assets: ' + name)
  }
  const marker = /^\.caesura-studio-[0-9a-f]{32}\.(tmp|bak)$/.exec(name)
  if (marker && (marker[1] === 'tmp' ? info.isFile() : info.isDirectory())) {
    // outputTree also runs inside publishOutputs, which must unwind on failure.
    throw new Error('Unfinished Studio asset transaction: ' + name + '. Keep the recovery files and restore the asset before exporting.')
  }
}

// A prebuilt Web player can be copied into Studio in its entirety. Check
// these trees too, even though game exports overlay their own resources.
function checkResourceTrees(root) {
  const roots = ['assets', 'cache', 'demo', 'scripts', 'web-assets']
  const generated = ['index.html', 'manifest.webmanifest', 'offline-assets.js', 'sw.js',
    'capabilities-build.json', 'CAPABILITIES.json', 'MANIFEST.txt', '.caesura-output.json']
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory() && roots.includes(entry.name)) continue
    if (!entry.isFile() || !generated.includes(entry.name)) throw new Error('Unexpected Web runtime input at player root')
  }
  const cache = join(root, 'cache')
  if (existsSync(cache) && readdirSync(cache, { withFileTypes: true }).some(entry =>
    !entry.isDirectory() || entry.name !== 'story')) throw new Error('Unexpected Web runtime input in cache')
  function visit(directory, kind) {
    ordinaryDirectory(directory)
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = join(directory, entry.name)
      if (!webPlayerInput(file, entry, kind)) throw new Error('Private file in built player')
      if (entry.isDirectory()) visit(file, kind)
    }
  }
  for (const kind of playerResourceTrees) {
    const directory = join(root, kind)
    try {
      if (lstatSync(directory, { throwIfNoEntry: false })) visit(directory, kind)
    } catch {
      throw new Error('Unexpected Web runtime input in ' + kind + '. Rebuild the player from clean source assets.')
    }
  }
}

const requiredSources = ['web/index.html', 'web/vite.config.js', 'web/gen-index.mjs', 'web/package.json',
  ...playerRuntimeScripts, ...buildHelpers]
const pathKey = (root, file) => relative(root, file).split(/[\\/]/).join('/')
function regularFile(path) {
  if (!lstatSync(path).isFile()) throw new Error('Web profile requires an ordinary file: ' + path)
}
function ordinaryDirectory(path) {
  if (!lstatSync(path).isDirectory()) throw new Error('Web profile requires an ordinary directory: ' + path)
}
function hashMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const entries = Object.entries(value)
  return entries.length > 0 && entries.every(([key, digest]) =>
    key && !isAbsolute(key) && !key.includes('\\') && !key.includes(':')
    && key.split('/').every(part => part && part !== '.' && part !== '..')
    && typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest))
}
function equalFiles(expected, actual, label) {
  if (!hashMap(expected) || Object.keys(expected).length !== Object.keys(actual).length) {
    throw new Error(label + ' has an incomplete file inventory')
  }
  for (const [file, digest] of Object.entries(actual)) {
    if (!Object.hasOwn(expected, file) || expected[file] !== digest) throw new Error(label + ' changed: ' + file)
  }
}
export function collectWebSourceFiles(sourceRoot = ROOT) {
  const files = {}
  function add(file) { regularFile(file); files[pathKey(sourceRoot, file)] = hash(file) }
  function walk(directory, web) {
    ordinaryDirectory(directory)
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      if (web && (excludedWebDirectories.has(entry.name) || /\.(?:test|spec)\./.test(entry.name))) continue
      const file = join(directory, entry.name)
      if (entry.isSymbolicLink()) throw new Error('Web source profile cannot follow linked inputs')
      if (entry.isDirectory()) walk(file, web)
      else if (entry.isFile() && (web || entry.name.endsWith('.lua'))) add(file)
    }
  }
  walk(join(sourceRoot, 'web'), true)
  walk(join(sourceRoot, 'scripts'), false)
  for (const file of buildHelpers) add(join(sourceRoot, file))
  for (const file of ['package.json', 'package-lock.json', 'npm-shrinkwrap.json']) {
    if (existsSync(join(sourceRoot, file))) add(join(sourceRoot, file))
  }
  for (const file of requiredSources) {
    if (!files[file]) throw new Error('Web source profile is missing a required input: ' + file)
  }
  return Object.freeze(sorted(files))
}
export function verifyWebSourceFiles(sourceFiles, sourceRoot = ROOT) {
  equalFiles(sourceFiles, collectWebSourceFiles(sourceRoot), 'Web player build source')
  return true
}
// Rollup's actual project modules must belong to the deterministic source set.
// Third-party implementation bytes are bound by the final compiled player files;
// package manifests/locks are included above, rather than an entire node_modules tree.
export function verifyWebSourceModules(sourceFiles, moduleIds, sourceRoot = ROOT) {
  for (const id of moduleIds) {
    if (typeof id !== 'string' || id.startsWith('\0') || id === '__vite-browser-external') continue
    const file = id.split('?')[0]
    if (file.split(/[\\/]/).includes('node_modules')) continue
    if (!isAbsolute(file) || !Object.hasOwn(sourceFiles, pathKey(sourceRoot, file))) {
      throw new Error('Built Web module is outside the captured source inventory: ' + id)
    }
  }
  return true
}
export function webCatalogSha256() {
  const source = new URL('../config/runtime-capabilities.json', import.meta.url)
  if (existsSync(source)) {
    const actual = createHash('sha256').update(readFileSync(source, 'utf8').replace(/\r\n/g, '\n')).digest('hex')
    if (actual !== catalogSha256) throw new Error('Runtime capability catalog is stale; regenerate its Lua/JS data')
  }
  return catalogSha256
}
function playerFiles(root, sourceRoot) {
  checkResourceTrees(root)
  regularFile(join(root, 'index.html'))
  const files = { 'index.html': hash(join(root, 'index.html')) }
  function walk(directory) {
    ordinaryDirectory(directory)
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw new Error('Web capability profile cannot follow linked runtime files')
      const file = join(directory, entry.name)
      if (entry.isDirectory()) walk(file)
      else if (entry.isFile()) {
        const key = relative(root, file).split(/[\\/]/).join('/')
        if (key.startsWith('scripts/') && key !== 'scripts/index.json' && !playerRuntimeScripts.includes(key)) {
          throw new Error('Unexpected Web runtime script: ' + key)
        }
        if (key.startsWith('web-assets/') && !/\.(?:js|css|wasm|txt|png|svg|woff2?)$/.test(key)) {
          throw new Error('Unexpected Web runtime input in web-assets')
        }
        files[key] = hash(file)
      }
    }
  }
  walk(join(root, 'web-assets'))
  walk(join(root, 'scripts'))
  // A previous build and its inventory can agree even after a license update.
  // Bind the shipped notice to the checkout or installed engine supplying it.
  const license = join(sourceRoot, 'LICENSE')
  if (lstatSync(license, { throwIfNoEntry: false })) {
    regularFile(license)
    if (files['web-assets/licenses/Caesura.txt'] !== hash(license)) {
      throw new Error('Web player license differs from the project LICENSE; rebuild the player')
    }
  }
  for (const file of ['sw.js', 'manifest.webmanifest']) {
    if (existsSync(join(root, file))) { regularFile(join(root, file)); files[file] = hash(join(root, file)) }
  }
  for (const required of ['web-assets/glue.wasm', 'scripts/index.json', ...playerRuntimeScripts]) {
    if (!files[required]) throw new Error('Web capability profile is missing a required runtime file: ' + required)
  }
  if (!Object.keys(files).some(key => key.startsWith('web-assets/') && key.endsWith('.js'))) {
    throw new Error('Web capability profile is missing the built player module')
  }
  return sorted(files)
}

export function createWebCapabilityProfile(root, { sourceFiles, sourceRoot = ROOT } = {}) {
  verifyWebSourceFiles(sourceFiles, sourceRoot)
  return { schema: 1, target: 'web', platform: 'browser', scope: 'build',
    catalog_sha256: webCatalogSha256(), compiled: {}, source_files: sorted(sourceFiles), bundle_files: playerFiles(root, sourceRoot) }
}

export function verifyWebCapabilityProfile(root, profile, { sourceRoot = ROOT } = {}) {
  if (profile?.schema !== 1 || profile.target !== 'web' || profile.platform !== 'browser'
    || profile.scope !== 'build' || profile.catalog_sha256 !== webCatalogSha256()
    || !profile.compiled || typeof profile.compiled !== 'object' || Array.isArray(profile.compiled)
    || Object.keys(profile.compiled).length !== 0) {
    throw new Error('Web player capability profile does not match this runtime catalog; rebuild the player')
  }
  verifyWebSourceFiles(profile.source_files, sourceRoot)
  equalFiles(profile.bundle_files, playerFiles(root, sourceRoot), 'Web player after capability profiling')
  const verified = Object.freeze({ schema: 1, target: 'web', platform: 'browser', scope: 'build',
    catalog_sha256: profile.catalog_sha256, compiled: Object.freeze({}),
    source_files: Object.freeze(sorted(profile.source_files)), bundle_files: Object.freeze(sorted(profile.bundle_files)) })
  verifiedProfiles.add(verified)
  return verified
}

function checkedCopyFiles(root, verifiedBuildProfile, { indexHtml, scriptsIndex, sourceRoot = ROOT } = {}) {
  if (!verifiedProfiles.has(verifiedBuildProfile)) throw new Error('A verified Web build profile is required')
  verifyWebSourceFiles(verifiedBuildProfile.source_files, sourceRoot)
  const expected = { ...verifiedBuildProfile.bundle_files }
  for (const [file, bytes] of [['index.html', indexHtml], ['scripts/index.json', scriptsIndex]]) {
    if (bytes !== undefined) {
      if (typeof bytes !== 'string' && !Buffer.isBuffer(bytes)) throw new Error('Expected transformed player bytes are invalid')
      expected[file] = hashBytes(bytes)
    }
  }
  const actual = playerFiles(root, sourceRoot)
  equalFiles(expected, actual, 'Copied Web player')
  return actual
}

export function verifyCopiedPlayer(root, verifiedBuildProfile, options = {}) {
  checkedCopyFiles(root, verifiedBuildProfile, options)
  return true
}

export function createPackagedWebCapabilityProfile(root, verifiedBuildProfile, options = {}) {
  const copiedFiles = checkedCopyFiles(root, verifiedBuildProfile, options)
  return { schema: 1, target: 'web', platform: 'browser', scope: 'build',
    catalog_sha256: verifiedBuildProfile.catalog_sha256, compiled: {},
    source_files: sorted(verifiedBuildProfile.source_files), bundle_files: copiedFiles }
}
