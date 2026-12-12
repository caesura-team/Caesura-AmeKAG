const childProcess = require('node:child_process')
const { constants } = require('node:fs')
const fs = require('node:fs/promises')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { studioError } = require('./workspace.cjs')

const executablePaths = new Map([
  ['win32', ['VSCodium.exe']],
  ['linux', ['codium']],
  ['darwin', ['VSCodium.app', 'Contents', 'MacOS', 'Electron']],
])

function workbenchExecutable(workbenchRoot, platform = process.platform) {
  const components = executablePaths.get(platform)
  if (!components) {
    throw studioError('WORKBENCH_UNSUPPORTED', 'The advanced workbench does not support this host.')
  }
  return path.resolve(workbenchRoot, ...components)
}

function absolutePath(value) {
  return typeof value === 'string' && !value.includes('\0') && path.isAbsolute(value)
}

function contains(root, candidate) {
  const relative = path.relative(root, candidate)
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)
}

async function bundledWorkbench(workbenchRoot) {
  if (!absolutePath(workbenchRoot)) {
    throw studioError('WORKBENCH_UNAVAILABLE', 'The bundled advanced workbench is unavailable.')
  }
  // Resolve the host layout before the filesystem checks so unsupported
  // platforms retain their own error rather than looking uninstalled.
  workbenchExecutable(workbenchRoot)
  try {
    if (!(await fs.lstat(workbenchRoot)).isDirectory()) throw new Error('Invalid bundle root')
    const root = await fs.realpath(workbenchRoot)
    const executable = await fs.realpath(workbenchExecutable(root))
    if (!contains(root, executable) || !(await fs.stat(executable)).isFile()) {
      throw new Error('Invalid bundled executable')
    }
    await fs.access(executable, constants.X_OK)
    return { root, executable }
  } catch {
    throw studioError('WORKBENCH_UNAVAILABLE', 'The bundled advanced workbench is unavailable.')
  }
}

async function localProject(projectRoot) {
  try {
    if (!absolutePath(projectRoot)) throw new Error('Invalid project path')
    const real = await fs.realpath(projectRoot)
    const url = pathToFileURL(real)
    if (url.hostname || !(await fs.stat(real)).isDirectory()) throw new Error('Invalid project folder')
    return { root: real, uri: url.href }
  } catch {
    throw studioError('WORKBENCH_INVALID_PROJECT', 'Select a local project folder first.')
  }
}

async function makePlainDirectory(directory) {
  try {
    await fs.mkdir(directory, { mode: 0o700 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  if (!(await fs.lstat(directory)).isDirectory() || path.relative(directory, await fs.realpath(directory))) {
    throw new Error('Invalid profile directory')
  }
}

async function isolatedProfile(profileRoot, projectRoot, bundleRoot) {
  try {
    if (!absolutePath(profileRoot)) throw new Error('Invalid profile root')
    const supplied = path.resolve(profileRoot)
    const parent = await fs.realpath(path.dirname(supplied))
    const root = path.join(parent, path.basename(supplied))
    for (const other of [projectRoot, bundleRoot]) {
      if (contains(other, root) || contains(root, other)) throw new Error('Profile overlap')
    }
    await makePlainDirectory(root)
    const userData = path.join(root, 'user-data')
    const extensions = path.join(root, 'extensions')
    await makePlainDirectory(userData)
    await makePlainDirectory(extensions)
    return { userData, extensions }
  } catch {
    throw studioError('WORKBENCH_PROFILE_INVALID', 'The advanced workbench profile could not be opened.')
  }
}

function workbenchEnvironment({ studioExecutable, studioArgs, engineRoot, engineExecutable, python, node }) {
  if (![studioExecutable, engineRoot, engineExecutable, python, node].every(absolutePath) ||
      !Array.isArray(studioArgs) || !studioArgs.every(value => typeof value === 'string' && !value.includes('\0'))) {
    throw studioError('WORKBENCH_INVALID_CONTEXT', 'Studio authoring tools are unavailable to the workbench.')
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => {
    const name = key.toUpperCase()
    // A launcher may carry transient Git overrides, including empty values
    // that the desktop extension host cannot propagate as a complete set.
    return !/^(?:ELECTRON_|VSCODE_|VSCODIUM_|CAESURA_WORKBENCH_|DYLD_|GIT_CONFIG_(?:COUNT$|KEY_|VALUE_))/u.test(name) &&
      !['NODE_OPTIONS', 'NODE_PATH', 'LD_PRELOAD', 'LD_AUDIT'].includes(name)
  }))
  return {
    ...env,
    CAESURA_WORKBENCH_STUDIO_EXE: studioExecutable,
    CAESURA_WORKBENCH_STUDIO_ARGS: JSON.stringify(studioArgs),
    CAESURA_WORKBENCH_ENGINE_ROOT: engineRoot,
    CAESURA_WORKBENCH_ENGINE_EXE: engineExecutable,
    CAESURA_WORKBENCH_PYTHON: python,
    CAESURA_WORKBENCH_NODE: node,
  }
}

async function launchWorkbench(options) {
  const env = workbenchEnvironment(options)
  const { root, executable } = await bundledWorkbench(options.workbenchRoot)
  const project = await localProject(options.projectRoot)
  const profile = await isolatedProfile(options.profileRoot, project.root, root)
  const args = [
    '--new-window',
    '--disable-updates',
    '--user-data-dir', profile.userData,
    '--extensions-dir', profile.extensions,
    '--folder-uri', project.uri,
  ]
  return new Promise((resolve, reject) => {
    const failed = () => reject(studioError('WORKBENCH_LAUNCH_FAILED', 'Could not start the advanced workbench.'))
    try {
      const child = childProcess.spawn(executable, args, {
        cwd: root, env, shell: false, stdio: 'ignore', detached: true,
      })
      child.once('error', failed)
      child.once('spawn', () => {
        child.unref()
        resolve({ launched: true })
      })
    } catch {
      failed()
    }
  })
}

module.exports = { launchWorkbench, workbenchExecutable, workbenchEnvironment }
