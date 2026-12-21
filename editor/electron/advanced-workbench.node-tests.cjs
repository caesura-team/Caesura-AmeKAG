const assert = require('node:assert/strict')
const childProcess = require('node:child_process')
const { EventEmitter } = require('node:events')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { pathToFileURL } = require('node:url')
const { launchWorkbench, workbenchExecutable } = require('./advanced-workbench.cjs')

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'Caesura 高级工坊 '))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const workbenchRoot = path.join(root, '发布包', 'workbench')
  const profileRoot = path.join(root, '独立用户数据')
  const projectRoot = path.join(root, '我的 工程 # &')
  const runtimeRoot = path.join(root, '运行环境')
  const binary = workbenchExecutable(workbenchRoot)
  await fs.mkdir(path.dirname(binary), { recursive: true })
  await fs.mkdir(projectRoot)
  await fs.writeFile(binary, 'placeholder for the spawn boundary', { mode: 0o700 })
  const settings = {
    workbenchRoot, profileRoot, projectRoot,
    studioExecutable: path.join(runtimeRoot, 'Caesura Studio'),
    studioArgs: [path.join(runtimeRoot, '作者界面'), '--example', '含 "引号"'],
    engineRoot: runtimeRoot,
    engineExecutable: path.join(runtimeRoot, '引擎'),
    python: path.join(runtimeRoot, 'Python'),
    node: path.join(runtimeRoot, 'Node'),
  }
  return { root, binary, settings }
}

test('only the supported platform-specific bundled executable paths are selected', () => {
  const given = path.join('Caesura 发行版', '嵌套', '..', 'workbench')
  const root = path.resolve(given)
  assert.equal(workbenchExecutable(given, 'win32'), path.join(root, 'VSCodium.exe'))
  assert.equal(workbenchExecutable(given, 'linux'), path.join(root, 'codium'))
  assert.equal(workbenchExecutable(given, 'darwin'), path.join(root, 'VSCodium.app', 'Contents', 'MacOS', 'VSCodium'))
  assert.throws(() => workbenchExecutable(given, 'android'), { code: 'WORKBENCH_UNSUPPORTED' })
})

test('Studio and its workbench extension ship the project license alongside vendor notices', async () => {
  const editor = path.resolve(__dirname, '..')
  const license = await fs.readFile(path.join(editor, '..', 'LICENSE'))
  const resource = require('../electron-builder.cjs').extraResources.find(item => item.to === 'LICENSE')
  assert.ok(resource)
  assert.deepEqual(await fs.readFile(path.resolve(editor, resource.from)), license)
  assert.deepEqual(await fs.readFile(path.join(editor, 'workbench-extension', 'LICENSE')), license)
})

test('the Mac package preserves empty VSCodium localization folders and never fabricates missing resources', async t => {
  const { afterPack } = require('../electron-builder.cjs')
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'studio-locale-'))
  t.after(() => fs.rm(root, {recursive:true, force:true}))
  const original = process.env.CAESURA_STUDIO_WORKBENCH_ROOT
  t.after(() => {
    if (original === undefined) delete process.env.CAESURA_STUDIO_WORKBENCH_ROOT
    else process.env.CAESURA_STUDIO_WORKBENCH_ROOT = original
  })
  process.env.CAESURA_STUDIO_WORKBENCH_ROOT = path.join(root, 'input')
  const parts = ['VSCodium.app', 'Contents', 'Resources']
  const source = path.join(root, 'input', ...parts)
  const target = path.join(root, 'out', 'workbench', ...parts)
  for (const item of ['en.lproj', 'zh_CN.lproj', 'de.lproj', 'unrelated']) {
    await fs.mkdir(path.join(source, item), {recursive:true})
  }
  await fs.writeFile(path.join(source, 'de.lproj', 'Localizable.strings'), 'keep me')
  await fs.mkdir(path.join(target, 'en.lproj'), {recursive:true})
  const ctx = {appOutDir:path.join(root,'out'), packager:{ getResourcesDir:dir => dir }}
  await afterPack({...ctx, electronPlatformName:'linux'})
  assert.deepEqual(await fs.readdir(target), ['en.lproj'])
  await afterPack({...ctx, electronPlatformName:'darwin'})
  assert.deepEqual((await fs.readdir(target)).sort(), ['en.lproj', 'zh_CN.lproj'])
  assert.deepEqual(await fs.readdir(path.join(target,'zh_CN.lproj')), [])
})

test('passes a literal Unicode folder and fixed context without inheriting injection variables', async t => {
  const { binary, settings } = await fixture(t)
  const inherited = ['NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE', 'VSCODE_IPC_HOOK_CLI',
    'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'CAESURA_WORKBENCH_NODE']
  const prior = inherited.map(name => process.env[name])
  for (const name of inherited) process.env[name] = 'unwanted'
  t.after(() => inherited.forEach((name, index) => {
    if (prior[index] === undefined) delete process.env[name]
    else process.env[name] = prior[index]
  }))

  let spawned
  let unref = false
  const child = new EventEmitter()
  child.unref = () => { unref = true }
  t.mock.method(childProcess, 'spawn', (executable, args, options) => {
    spawned = { executable, args, options }
    queueMicrotask(() => child.emit('spawn'))
    return child
  })
  assert.deepEqual(await launchWorkbench(settings), { launched: true })
  assert.equal(spawned.executable, await fs.realpath(binary))
  const privateRoot = await fs.realpath(settings.profileRoot)
  assert.deepEqual(spawned.args, [
    '--new-window',
    '--disable-updates',
    '--user-data-dir', path.join(privateRoot, 'user-data'),
    '--extensions-dir', path.join(privateRoot, 'extensions'),
    '--folder-uri', pathToFileURL(await fs.realpath(settings.projectRoot)).href,
  ])
  assert.equal(spawned.options.shell, false)
  assert.notEqual(spawned.options.windowsHide, true)
  assert.equal(spawned.options.cwd, await fs.realpath(settings.workbenchRoot))
  assert.equal(spawned.options.stdio, 'ignore')
  assert.equal(spawned.options.detached, true)
  assert.equal(unref, true)
  const env = spawned.options.env
  assert.equal(env.CAESURA_WORKBENCH_STUDIO_EXE, settings.studioExecutable)
  assert.deepEqual(JSON.parse(env.CAESURA_WORKBENCH_STUDIO_ARGS), settings.studioArgs)
  assert.equal(env.CAESURA_WORKBENCH_ENGINE_ROOT, settings.engineRoot)
  assert.equal(env.CAESURA_WORKBENCH_ENGINE_EXE, settings.engineExecutable)
  assert.equal(env.CAESURA_WORKBENCH_PYTHON, settings.python)
  assert.equal(env.CAESURA_WORKBENCH_NODE, settings.node)
  for (const name of inherited.slice(0, -1)) assert.equal(Object.hasOwn(env, name), false)
  for (const name of inherited) assert.equal(process.env[name], 'unwanted')
  assert.ok((await fs.lstat(path.join(privateRoot, 'extensions'))).isDirectory())
  assert.ok((await fs.lstat(path.join(privateRoot, 'user-data'))).isDirectory())
})

test('refuses missing executables and an executable container redirected outside its bundle', async t => {
  const { root, binary, settings } = await fixture(t)
  const launch = t.mock.method(childProcess, 'spawn', () => assert.fail('Unexpected spawn'))
  await fs.unlink(binary)
  await assert.rejects(launchWorkbench(settings), { code: 'WORKBENCH_UNAVAILABLE' })

  const external = path.join(root, 'outside')
  await fs.mkdir(external)
  await fs.writeFile(path.join(external, path.basename(binary)), 'outside', { mode: 0o700 })
  const candidateParent = path.dirname(binary)
  await fs.rmdir(candidateParent)
  await fs.symlink(external, candidateParent, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(launchWorkbench(settings), { code: 'WORKBENCH_UNAVAILABLE' })
  assert.equal(launch.mock.callCount(), 0)
})

test('does not redirect the private profile into the selected project or bundle', async t => {
  const { settings } = await fixture(t)
  const launch = t.mock.method(childProcess, 'spawn', () => assert.fail('Unexpected spawn'))
  await assert.rejects(launchWorkbench({
    ...settings, profileRoot: path.join(settings.projectRoot, 'profile'),
  }), { code: 'WORKBENCH_PROFILE_INVALID' })
  await assert.rejects(launchWorkbench({
    ...settings, profileRoot: path.join(settings.workbenchRoot, 'profile'),
  }), { code: 'WORKBENCH_PROFILE_INVALID' })
  await fs.mkdir(settings.profileRoot)
  await fs.symlink(settings.projectRoot, path.join(settings.profileRoot, 'extensions'),
    process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(launchWorkbench(settings), { code: 'WORKBENCH_PROFILE_INVALID' })
  assert.equal(launch.mock.callCount(), 0)
})

test('sanitizes failure emitted by the actual spawn boundary', async t => {
  const { settings, binary } = await fixture(t)
  t.mock.method(childProcess, 'spawn', () => {
    const child = new EventEmitter()
    queueMicrotask(() => child.emit('error', new Error('Access denied to ' + binary)))
    return child
  })
  await assert.rejects(launchWorkbench(settings), { code: 'WORKBENCH_LAUNCH_FAILED',
    message: 'Could not start the advanced workbench.' })
})
