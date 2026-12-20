// Detached editor builds cannot import a JS module or read the capability
// catalog from the developer's checkout at run time. Stage only the files
// enumerated by the verified player, without node_modules or test projects.
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync } from 'node:fs'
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
// Older builds copied the entire Lua tree, including author-only scripts.
// A directory overlay would leave those files in the delivered runtime.
// Derive names from real directory entries, never an old manifest, and
// preserve displaced files outside the player for inspection.
let previous
function separateObsolete(from, to) {
  if (!existsSync(to)) return
  for (const entry of readdirSync(to, { withFileTypes: true })) {
    const current = join(from, entry.name)
    const staged = join(to, entry.name)
    if (!existsSync(current)) {
      previous ??= mkdtempSync(join(output, '.previous-web-'))
      const backup = join(previous, relative(target, staged))
      if (outside(target, staged) || outside(previous, backup)) throw new Error('Invalid build tree entry')
      mkdirSync(dirname(backup), { recursive: true })
      renameSync(staged, backup)
    } else if (entry.isDirectory()) {
      separateObsolete(current, staged)
    }
  }
}
separateObsolete(player, target)
copyDirectorySync(player, target)
verifyWebCapabilityProfile(target, profile, { sourceRoot: output })
