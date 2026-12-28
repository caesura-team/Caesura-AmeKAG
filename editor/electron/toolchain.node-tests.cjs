const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')

const hash = value => createHash('sha256').update(value).digest('hex')
const studioVersion = '0.1.0'
const engineVersion = '1.2.1'
const platform = 'linux'
const arch = 'x64'
const binary = Buffer.alloc(128)
binary.set([0x7f, 69, 76, 70, 2, 1])
binary.writeUInt16LE(62, 18)
const groups = ['workspace', 'native', 'web', 'debug', 'terminal']

async function fixture(t, edit = () => {}) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-tools-'))
  t.after(() => fs.rm(base, { force: true, recursive: true }))
  const app = path.join(base, 'app')
  const resources = path.join(base, 'resources')
  const at = relative => path.join(resources, relative)
  async function write(target, bytes) {
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, bytes, { mode: 0o755 })
    return hash(bytes)
  }
  async function files(prefix, names) {
    const map = {}
    for (const name of names) {
      const data = /\.(so\.0|node|dll)$/.test(name) ? binary : 'original'
      map[name] = await write(at(prefix + '/' + name), data)
    }
    return map
  }
  const web = await files('engine', ['web/dist/index.html', 'web/dist/capabilities-build.json',
    'web/dist/web-assets/glue.wasm', 'web/dist/web-assets/app.js', 'web/dist/scripts/index.json'])
  const manifest = {
    schema: 1, protocolVersion: 1, platform: 'linux-x64', studioVersion, engineVersion, luaVersion: '5.4.7',
    engineSha256: await write(at('engine/CaesuraAmeKAG'), binary),
    luaSha256: await write(at('engine/external/lua/lua'), binary),
    python: { version: 'Python 3.12.16', sha256: await write(at('toolchain/python/bin/python3'), binary) },
    pythonFiles: await files('toolchain/python', ['lib/python3.12/os.py']),
    node: { version: 'v22.23.2', sha256: await write(at('toolchain/node/bin/node'), binary) },
    runtime: await files('engine', ['libSDL3.so.0', 'external/lua/libhost.so.0', 'assets/fonts/NotoSansCJKsc-Regular.otf',
      'assets/icon-512.png','cmake/macos/CaesuraFinder.dsstore']),
    scripts: await files('engine/scripts', ['caesura.py', 'caesura_build.py', 'studio_export.py', 'studio_ksn.py', 'caesura_mcp.py',
      'studio_text_transaction.py','studio_game_identity.py','studio_timeline.lua',
      'studio_player_distribution.py','studio_player_icons.py','studio_player_update.py','studio_player_signature.mjs',
      'package_verification.py','player_payload.json',
      'studio_mobile_project.py','studio_android_unsigned.py','android_elf.py','mobile_templates/ios/CMakeLists.txt',
      'mobile_templates/android/MainActivity.java','studio_route_explorer.lua','studio_route_guard.lua',
      'studio_route_trace.lua','studio_route_random.lua',
      'studio_preview_build.py', 'studio_preview_layers.lua', 'config.lua', 'kag/init.lua',
      'kag_runner.lua', 'validation_process.py', 'package_game.mjs', 'studio_scene_outline.lua', 'studio_semantics.lua',
      'studio_localization.lua', 'studio_localization.py', 'studio_diagnostics.py', 'sandbox.lua', 'kag.lua',
      'studio_asset_references.py', 'studio_asset_references.lua', 'web_capability_profile.mjs']),
    templates: await files('engine/tools/project_templates', ['manifest.json', 'basic/assets/bg/station.png',
      ...['basic', 'blank', 'showcase'].flatMap(name =>
        ['entry.lua', 'story.Ksn', 'caesura.project.json'].map(file => name + '/' + file))]),
    web, webProfileSha256: web['web/dist/capabilities-build.json'],
    professional: await files('professional', ['language.cjs', 'session.cjs', 'debug-expression.cjs',
      'debug-model.cjs', 'debug-visual.cjs', 'debug-session.lua', 'debug-stage.lua', 'debug-history.lua',
      'debug-breakpoints.lua', 'debug-route.lua', 'placement.cjs', 'placement.lua', 'kag-service.lua', 'semantic-index.mjs',
      'inspection-worker.cjs']),
    terminal: await files('studio-pty', ['package.json', 'terminal-worker.cjs', 'build/Release/pty.node', 'lib/index.js']),
  }
  await edit(manifest, { at, write })
  const manifestPath = at('engine/STUDIO-TOOLCHAIN.json')
  const digest = await write(manifestPath, JSON.stringify(manifest))
  await write(path.join(app, 'package.json'), JSON.stringify({
    version: studioVersion, caesuraToolchainSha256: digest, caesuraEngineVersion: engineVersion,
  }))
  const script = path.join(app, 'electron/toolchain.cjs')
  await write(script, await fs.readFile(path.join(__dirname, 'toolchain.cjs')))
  const { inspectToolchain } = require(script)
  return { manifest, manifestPath, at, base, run: args =>
    inspectToolchain({ resources, studioVersion, platform, arch, ...args }) }
}

function expectIssue(result, impacted, code, component) {
  for (const group of groups) {
    const problems = result.checks[group]
    if (impacted.includes(group)) {
      assert.ok(problems.some(item => item.code === code && item.component === component),
        group + ' should include ' + code + '/' + component + ': ' + JSON.stringify(problems))
    } else assert.deepEqual(problems, [], group)
  }
}

test('a sealed offline installation is usable, missing optional Node isolates Web and terminal', async t => {
  const { run, at } = await fixture(t)
  assert.deepEqual(await run(), { studioVersion, engineVersion, platform: 'linux-x64',
    checks: { workspace: [], native: [], web: [], debug: [], terminal: [] } })
  await fs.unlink(at('toolchain/node/bin/node'))
  expectIssue(await run(), ['web', 'terminal'], 'MISSING', 'node')
})

test('player update authorization pins only verified Node bytes and refuses a changed verifier', async t => {
  const { run, at, manifest } = await fixture(t)
  const inspect = () => run({ scope: 'updates' })
  assert.equal((await run()).nodeSha256, undefined)
  assert.equal((await inspect()).nodeSha256, manifest.node.sha256)
  await fs.unlink(at('engine/web/dist/index.html'))
  assert.equal((await inspect()).nodeSha256, manifest.node.sha256)
  await fs.writeFile(at('engine/scripts/studio_player_signature.mjs'), 'not the verifier')
  assert.equal((await inspect()).nodeSha256, undefined)
  await fs.writeFile(at('engine/scripts/studio_player_signature.mjs'), 'original')
  await fs.appendFile(at('toolchain/node/bin/node'), 'changed')
  assert.equal((await inspect()).nodeSha256, undefined)
})

test('replacing the executable and rewriting the external manifest cannot grant trust', async t => {
  const { run, at, manifest, manifestPath } = await fixture(t)
  const other = Buffer.from(binary)
  other[108] = 1
  await fs.writeFile(at('engine/CaesuraAmeKAG'), other)
  expectIssue(await run(), ['workspace', 'native', 'debug'], 'CHANGED', 'engine')
  manifest.engineSha256 = hash(other)
  await fs.writeFile(manifestPath, JSON.stringify(manifest))
  const result = await run()
  expectIssue(result, groups, 'CHANGED', 'manifest')
  assert.equal(result.engineVersion, null)
})

test('Lua checks read their own dependencies on each request without erasing full failures', async t => {
  const { run, at, manifestPath } = await fixture(t)
  const lua = () => run({ scope: 'lua' })
  const ok = await run()
  for (const name of ['engine/CaesuraAmeKAG', 'engine/libSDL3.so.0', 'toolchain/node/bin/node',
    'toolchain/python/bin/python3', 'engine/scripts/studio_export.py', 'engine/scripts/package_game.mjs',
    'engine/tools/project_templates/basic/story.Ksn', 'engine/web/dist/index.html', 'studio-pty/terminal-worker.cjs']) {
    await fs.unlink(at(name))
  }
  const full = await run()
  assert.ok(groups.every(group => full.checks[group].length))
  assert.deepEqual(await lua(), ok)
  for (const [name, component] of [
    ['engine/external/lua/lua', 'lua'], ['engine/external/lua/libhost.so.0', 'lua'],
    ['engine/scripts/studio_scene_outline.lua', 'scripts'], ['professional/kag-service.lua', 'debug'],
  ]) {
    const file = at(name)
    const bytes = await fs.readFile(file)
    const changed = Buffer.from(bytes)
    changed[bytes.length - 1] ^= 1
    await fs.writeFile(file, changed)
    expectIssue(await lua(), ['debug'], 'CHANGED', component)
    await fs.writeFile(file, bytes)
    assert.deepEqual(await lua(), ok)
  }
  assert.deepEqual(await run(), full)
  await fs.appendFile(manifestPath, ' ')
  assert.deepEqual((await lua()).checks.debug, [{ code: 'CHANGED', component: 'manifest' }])
})

test('an installation missing the terminal module boundary blocks only the terminal', async t => {
  const { run } = await fixture(t, async (manifest, {at}) => {
    delete manifest.terminal['package.json']
    await fs.unlink(at('studio-pty/package.json'))
  })
  expectIssue(await run(), ['terminal'], 'INVALID', 'terminal')
})

test('component failures keep unrelated tools available and never include filenames or OS messages', async t => {
  const { run, at } = await fixture(t)
  for (const [file, component, impacted] of [
    ['engine/scripts/kag/init.lua', 'scripts', ['native', 'web', 'debug']],
    ['engine/tools/project_templates/basic/story.Ksn', 'templates', ['native', 'debug']],
    ['engine/tools/project_templates/basic/assets/bg/station.png', 'templates', ['native', 'debug']],
    ['engine/web/dist/web-assets/app.js', 'web', ['web']],
    ['toolchain/python/lib/python3.12/os.py', 'python', ['native', 'web', 'debug']],
    ['professional/session.cjs', 'debug', ['debug']],
    ['studio-pty/terminal-worker.cjs', 'terminal', ['terminal']],
    ['studio-pty/package.json', 'terminal', ['terminal']],
  ]) {
    await fs.writeFile(at(file), 'sensitive: developer file contents')
    const result = await run()
    expectIssue(result, impacted, 'CHANGED', component)
    assert.ok(!JSON.stringify(result).includes(file) && !JSON.stringify(result).includes('sensitive'))
    await fs.writeFile(at(file), 'original')
  }
  await fs.writeFile(at('engine/external/lua/lua'), Buffer.alloc(128))
  expectIssue(await run(), ['native', 'web', 'debug'], 'ARCHITECTURE', 'lua')
})

test('unknown host, editor, engine, protocol and external tool versions fail closed', async t => {
  const { run } = await fixture(t)
  expectIssue(await run({ platform: 'linux', arch: 'arm64' }), groups, 'PLATFORM', 'manifest')
  expectIssue(await run({ studioVersion: '0.2.0' }), groups, 'VERSION', 'studio')
  for (const [edit, impacted, code, component] of [
    [m => { m.protocolVersion = 2 }, groups, 'PROTOCOL', 'manifest'],
    [m => { m.engineVersion = '99.0.0' }, groups, 'VERSION', 'engine'],
    [m => { m.node.version = 'v99.0.0' }, ['web', 'terminal'], 'VERSION', 'node'],
    [m => { m.python.version = 'Python 3.99.0' }, ['native', 'web', 'debug'], 'VERSION', 'python'],
    [m => { m.luaVersion = '9.0.0' }, ['native', 'web', 'debug'], 'VERSION', 'lua'],
  ]) {
    const probe = await fixture(t, edit)
    expectIssue(await probe.run(), impacted, code, component)
  }
})

test('untrusted paths and malicious version labels never enter diagnostics', async t => {
  const bad = await fixture(t, m => { m.scripts['../../private-secret.lua'] = hash('a') })
  const result = await bad.run()
  assert.ok(result.checks.native.length > 0)
  assert.doesNotMatch(JSON.stringify(result), /private-secret|studio-tools-/)
  const version = await fixture(t, m => { m.engineVersion = 'token/sensitive-value' })
  const invalid = await version.run()
  assert.equal(invalid.engineVersion, null)
  assert.doesNotMatch(JSON.stringify(invalid), /sensitive-value/)
})

test('unsigned scripts cannot be added next to the installed helpers, while Web-only damage stays local', async t => {
  const { run, at } = await fixture(t)
  for (const [extra, component, affected] of [
    ['engine/scripts/secrets.py', 'scripts', ['native', 'web', 'debug']],
    ['professional/loader.cjs', 'debug', ['debug']],
    ['studio-pty/lib/extra.js', 'terminal', ['terminal']],
  ]) {
    await fs.writeFile(at(extra), 'not part of the package')
    expectIssue(await run(), affected, 'CHANGED', component)
    await fs.unlink(at(extra))
  }
  await fs.unlink(at('engine/scripts/package_game.mjs'))
  expectIssue(await run(), ['web'], 'MISSING', 'scripts')
})

test('a linked external helper folder is rejected even when its bytes match', async t => {
  const { run, at, base } = await fixture(t)
  const outside = path.join(base, 'external-tools')
  await fs.rename(at('professional'), outside)
  await fs.symlink(outside, at('professional'), process.platform === 'win32' ? 'junction' : 'dir')
  expectIssue(await run(), ['debug'], 'INVALID', 'debug')
})

test('checks neither start tools nor accept an unpinned replacement, including a native-only kit', async t => {
  const cp = require('node:child_process')
  for (const method of ['exec', 'spawn', 'execFile', 'fork', 'spawnSync', 'execSync', 'execFileSync']) {
    t.mock.method(cp, method, () => assert.fail('health checks must not launch tools'))
  }
  const { run } = await fixture(t, m => { delete m.node; delete m.terminal; delete m.web; delete m.webProfileSha256 })
  expectIssue(await run(), ['web', 'terminal'], 'NOT_BUNDLED', 'node')
})

test('signed macOS can re-sign its arm64 code but cannot swap that code', async t => {
  function mach(size) {
    const bytes = Buffer.alloc(256 + size)
    const header = [0xfeedfacf, 0x0100000c, 0, 2, 2, 88, 0, 0, 0x19, 72]
    header.forEach((v, i) => bytes.writeUInt32LE(v, i * 4))
    bytes.write('__LINKEDIT', 40)
    bytes.writeUInt32LE(size, 64)
    bytes.writeUInt32LE(256, 72)
    bytes.writeUInt32LE(size, 80)
    const signature = [0x1d, 16, 256, size]
    signature.forEach((v, i) => bytes.writeUInt32LE(v, 104 + i * 4))
    bytes.writeUInt32BE(0xfade0cc0, 256)
    bytes.writeUInt32BE(size, 260)
    return bytes
  }
  const { run, at } = await fixture(t, async (m, { write, at }) => {
    m.platform = 'macos-arm64'
    delete m.node
    const bytes = mach(32)
    for (const item of ['engine/CaesuraAmeKAG', 'engine/external/lua/lua', 'toolchain/python/bin/python3']) {
      await write(at(item), bytes)
    }
    m.engineSha256 = m.luaSha256 = m.python.sha256 = hash(bytes)
    delete m.runtime['libSDL3.so.0']
    await fs.unlink(at('engine/libSDL3.so.0'))
    delete m.runtime['external/lua/libhost.so.0']
    await fs.unlink(at('engine/external/lua/libhost.so.0'))
    m.runtime['libSDL3.dylib'] = await write(at('engine/libSDL3.dylib'), bytes)
    const identity = mach(32).subarray(0, 256)
    identity.fill(0, 64, 72).fill(0, 80, 88).fill(0, 116, 120)
    m.macCode = { [hash(bytes)]: { length: 256, linkEdit: 32, signature: 104, sha256: hash(identity) } }
  })
  const host = { platform: 'darwin', arch: 'arm64' }
  const executable = at('engine/CaesuraAmeKAG')
  const signed = mach(128)
  await fs.writeFile(executable, signed)
  const result = await run(host)
  expectIssue(result, ['web', 'terminal'], 'NOT_BUNDLED', 'node')
  signed[134] ^= 1
  await fs.writeFile(executable, signed)
  assert.deepEqual((await run(host)).checks.workspace, [{ code: 'CHANGED', component: 'engine' }])
})
