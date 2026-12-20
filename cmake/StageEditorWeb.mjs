// Detached editor builds cannot import a JS module or read the capability
// catalog from the developer's checkout at run time. Stage only the files
// enumerated by the verified player, without node_modules or test projects.
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, unlinkSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { copyDirectorySync } from '../scripts/copy_tree.mjs'
import { verifyWebCapabilityProfile } from '../scripts/web_capability_profile.mjs'

const source = fileURLToPath(new URL('..', import.meta.url))
const output = realpathSync(process.argv[2])
const player = join(source, 'web', 'dist')
const target = join(output, 'web', 'dist')
function outside(base, candidate) {
  const path = relative(base, candidate)
  return isAbsolute(path) || path === '..' || path.startsWith('..' + sep)
}
if (!outside(source, output) || !outside(output, source)) {
  throw new Error('The desktop output must be independent of the source tree')
}
const profile = JSON.parse(readFileSync(join(player, 'capabilities-build.json'), 'utf8'))
verifyWebCapabilityProfile(player, profile)

function checkTree(dir) {
  const stat = lstatSync(dir, { throwIfNoEntry: false })
  if (!stat) return
  if (!stat.isDirectory() || relative(dir, realpathSync(dir))) throw new Error('Redirected build directory: ' + dir)
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name)
    if (entry.isDirectory()) checkTree(file)
    else if (!entry.isFile() || lstatSync(file).nlink !== 1) throw new Error('Unexpected build file: ' + file)
  }
}
for (const name of ['web', 'config']) checkTree(join(output, name))
for (const name of Object.keys(profile.source_files)) {
  if (name.startsWith('scripts/')) continue // installed by the native build
  const file = join(output, name)
  if (!name.startsWith('web/') && name !== 'config/runtime-capabilities.json' &&
      !['package.json', 'package-lock.json', 'npm-shrinkwrap.json'].includes(name)) {
    throw new Error('Unexpected Web build input: ' + name)
  }
  mkdirSync(dirname(file), { recursive: true })
  const previous = lstatSync(file, { throwIfNoEntry: false })
  if (previous && (!previous.isFile() || previous.nlink !== 1)) throw new Error('Invalid build output: ' + file)
  copyFileSync(join(source, name), file)
}
// A changed Vite build leaves obsolete named chunks behind on a plain
// recursive copy. Remove only the previous build's recorded chunks.
const before = join(target, 'capabilities-build.json')
if (existsSync(before)) {
  const old = JSON.parse(readFileSync(before, 'utf8'))
  for (const name of Object.keys(old.bundle_files ?? {})) {
    if (/^web-assets\/[a-z0-9_.-]+\.(?:js|css|wasm)$/i.test(name) && !Object.hasOwn(profile.bundle_files, name)) {
      const file = join(target, name)
      if (existsSync(file) && createHash('sha256').update(readFileSync(file)).digest('hex') === old.bundle_files[name]) {
        unlinkSync(file)
      }
    }
  }
}
copyDirectorySync(player, target)
verifyWebCapabilityProfile(target, profile, { sourceRoot: output })
