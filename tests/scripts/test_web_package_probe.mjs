import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createCdpWebSocket } from '../../scripts/cdp_websocket.mjs'

// Protocol fixtures exercise the real CLI. No Chrome, engine, game runtime,
// package HTTP server, or browser-equivalent success is claimed here.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const script = join(root, 'scripts/web_package_probe.mjs')
const invoke = args => new Promise((done, reject) => {
  const child = spawn(process.execPath, [script, ...args], { windowsHide: true })
  let stdout = '', stderr = ''
  child.stdout.on('data', x => { stdout += x })
  child.stderr.on('data', x => { stderr += x })
  child.on('error', reject)
  const timer = setTimeout(() => { child.kill(); reject(new Error('Probe CLI did not terminate')) }, 12000)
  child.on('close', code => { clearTimeout(timer); done({ code, stdout, stderr }) })
})
// Use the same OS canonical spelling as the CLI, including Windows 8.3 TEMP.
const directory = t => { const path = realpathSync.native(mkdtempSync(join(tmpdir(), 'caesura-web-probe-'))); t.after(() => rmSync(path, { recursive: true, force: true })); return path }
const argumentsFor = out => ['--url', 'http://127.0.0.1:12345/games/example/', '--cdp-url', 'http://127.0.0.1:12346', '--browser-pid', '4242', '--output', out]

function packet(value) {
  const payload = Buffer.from(JSON.stringify(value))
  if (payload.length < 126) return Buffer.concat([Buffer.from([0x81, payload.length]), payload])
  const head = Buffer.alloc(payload.length <= 65535 ? 4 : 10); head[0] = 0x81
  if (payload.length <= 65535) { head[1] = 126; head.writeUInt16BE(payload.length, 2) }
  else { head[1] = 127; head.writeBigUInt64BE(BigInt(payload.length), 2) }
  return Buffer.concat([head, payload])
}
// Stay above Fetch/WebSocket-blocked ports and spread the 64 attempts over
// the high range. Windows runners may exclude an entire contiguous block.
// The deliberate restricted-port tests supply their own candidates.
const ordinaryFixturePorts = Array.from({ length: 64 }, (_, index) => 49152 + 256 * index)
async function protocolFixture(t, responder, versionOverride, ports = ordinaryFixturePorts, upgradeResponse = null) {
  const commands = [], requests = [], upgrades = [], sockets = new Set()
  const server = createServer((req, res) => {
    requests.push(req.url)
    if (typeof versionOverride === 'function') { versionOverride(req, res); return }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(versionOverride || { Browser: 'ProtocolFixture/0', webSocketDebuggerUrl: `ws://127.0.0.1:${server.address().port}/devtools/browser/fixture` }))
  })
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
  server.on('upgrade', (req, socket) => {
    upgrades.push({ path: req.url, headers: { ...req.headers } })
    if (upgradeResponse) { upgradeResponse(req, socket); return }
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    let buffer = Buffer.alloc(0)
    socket.on('data', input => {
      buffer = Buffer.concat([buffer, input])
      while (buffer.length >= 2) {
        let size = buffer[1] & 127, offset = 2
        if (size === 126) { if (buffer.length < 4) return; size = buffer.readUInt16BE(2); offset = 4 }
        if (size === 127) { socket.destroy(); return }
        const masked = !!(buffer[1] & 128), maskBytes = masked ? 4 : 0
        if (buffer.length < offset + maskBytes + size) return
        const opcode = buffer[0] & 15, mask = buffer.subarray(offset, offset + maskBytes)
        const data = Buffer.from(buffer.subarray(offset + maskBytes, offset + maskBytes + size))
        buffer = buffer.subarray(offset + maskBytes + size)
        if (masked) for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4]
        if (opcode === 8) { socket.end(Buffer.from([0x88, 0])); return }
        if (opcode !== 1) continue
        const call = JSON.parse(data.toString()); commands.push(call)
        const response = responder(call)
        if (response === 'close') { socket.destroy(); return }
        if (response) {
          for (const event of response.events || []) socket.write(packet(event))
          const { events, ...answer } = response
          socket.write(packet({ id: call.id, ...answer }))
        }
      }
    })
  })
  const bindAttempts = []
  for (const port of ports) {
    try {
      await new Promise((done, reject) => {
        const failed = error => { server.off('listening', ready); reject(error) }
        const ready = () => { server.off('error', failed); done() }
        server.once('error', failed); server.once('listening', ready)
        server.listen({ port, host: '127.0.0.1', exclusive: true })
      })
      bindAttempts.push({ requested: port, bound: server.address().port }); break
    } catch (error) {
      bindAttempts.push({ requested: port, error: error.code })
      if (!['EADDRINUSE', 'EACCES'].includes(error.code)) throw error
    }
  }
  assert.ok(server.listening, 'No configured fixture port could be owned; existing listeners were untouched: ' + JSON.stringify(bindAttempts))
  t.after(async () => { for (const socket of sockets) socket.destroy(); await new Promise(done => server.close(done)) })
  return { cdp: `http://127.0.0.1:${server.address().port}`, commands, requests, upgrades, bindAttempts }
}

function fixtureArgs(out, fixture) { const args = argumentsFor(out); args[3] = fixture.cdp; return args }
function readReport(out, invocation = null) {
  try { return JSON.parse(readFileSync(join(out, 'report.json'), 'utf8')) }
  catch (error) { throw new Error('Missing/invalid probe report: ' + String(error) + '; CLI=' + JSON.stringify(invocation), { cause: error }) }
}

function actionsFile(base, value = { schema: 1, steps: [{ click: '#route-a' }] }, name = 'actions.json') {
  const path = join(base, name), bytes = Buffer.from(typeof value === 'string' ? value : JSON.stringify(value))
  writeFileSync(path, bytes)
  return { path, sha256: createHash('sha256').update(bytes).digest('hex'), args: ['--actions', path, '--actions-sha256', createHash('sha256').update(bytes).digest('hex')] }
}

test('real CLI refuses missing/duplicate/unknown options', async t => {
  const base = directory(t)
  for (const args of [[], [...argumentsFor(join(base, 'a')), '--browser-pid', '4242'], [...argumentsFor(join(base, 'b')), '--browser', 'chrome']]) {
    const result = await invoke(args); assert.notEqual(result.code, 0); assert.match(result.stdout + result.stderr, /argument|option|Missing/i)
  }
})
test('real CLI refuses nonloopback or ambiguous deployment/CDP URLs and invalid PID', async t => {
  const base = directory(t)
  for (const [at, value] of [[1, 'https://example.invalid/'], [1, 'http://127.0.0.1:12345/games/../'], [1, 'http://user@127.0.0.1/'], [3, 'http://127.0.0.1:12346/json/list'], [5, '0'], [5, '42.2']]) {
    const args = argumentsFor(join(base, String(at) + '-' + createHash('sha1').update(value).digest('hex'))); args[at] = value
    const result = await invoke(args); assert.notEqual(result.code, 0); assert.match(result.stdout + result.stderr, /URL|loopback|PID|path/i)
  }
})
test('existing output evidence is preserved before contacting CDP', async t => {
  const base = directory(t), out = join(base, 'existing'); mkdirSync(out); writeFileSync(join(out, 'original'), 'keep')
  const result = await invoke(argumentsFor(out)); assert.notEqual(result.code, 0); assert.equal(readFileSync(join(out, 'original'), 'utf8'), 'keep'); assert.match(result.stdout + result.stderr, /exist|new output/i)
})
test('offline requires the exact target and prior successful boot record', async t => {
  const base = directory(t), out = join(base, 'offline')
  const result = await invoke([...argumentsFor(out), '--phase', 'offline']); assert.notEqual(result.code, 0); assert.match(result.stdout + result.stderr, /target|previous/i)
})

test('offline reload disables network and HTTP cache while preserving service worker handling', async t => {
  const base = directory(t), out = join(base, 'offline-controls'), target = 'owned-player'
  const url = argumentsFor(out)[1]
  let reloaded = false, online = true
  const f = await protocolFixture(t, call => {
    if (call.method === 'SystemInfo.getProcessInfo') return { result: { processInfo: [{ type: 'browser', id: 4242 }] } }
    if (call.method === 'Target.getTargetInfo') return { result: { targetInfo: { targetId: target, type: 'page', url } } }
    if (call.method === 'Target.attachToTarget') return { result: { sessionId: 'owned-session' } }
    if (call.method === 'Page.getFrameTree') return { result: { frameTree: { frame: { id: 'frame', loaderId: reloaded ? 'after' : 'before' } } } }
    if (call.method === 'Page.reload') { reloaded = true; return { result: {} } }
    if (call.method === 'Network.emulateNetworkConditionsByRule') return { result: { ruleIds: ['offline-rule'] } }
    if (call.method === 'Network.overrideNetworkState') { online = false; return { result: {} } }
    if (call.method === 'Runtime.evaluate' && call.params.expression === '({url:location.href,online:navigator.onLine})') {
      return { result: { result: { value: { url, online } } } }
    }
    if (call.method === 'Runtime.evaluate') return { error: { message: 'fixture stops after reload; no game acceptance' } }
    return { result: {} }
  })
  const prior = join(base, 'prior.json')
  writeFileSync(prior, JSON.stringify({ schema: 'caesura.web-package-probe.v1', status: 'BOOT_READY', phase: 'boot',
    target_id: target, browser_pid: 4242, browser_pid_verified: true, url, cdp_url: f.cdp,
    browser_ws_url: f.cdp.replace('http:', 'ws:') + '/devtools/browser/fixture', slot: { sha256: 'a'.repeat(64) } }))
  const result = await invoke([...fixtureArgs(out, f), '--phase', 'offline', '--target-id', target, '--previous', prior])
  assert.notEqual(result.code, 0)
  const reload = f.commands.find(x => x.method === 'Page.reload')
  assert.ok(reload, JSON.stringify(readReport(out, result)))
  assert.equal(reload.params.ignoreCache, false, 'hard reload bypasses the service worker entirely')
  assert.equal(reload.params.loaderId, 'before')
  assert.equal(f.commands.find(x => x.method === 'Network.setCacheDisabled').params.cacheDisabled, true)
  assert.equal(f.commands.find(x => x.method === 'Network.setBypassServiceWorker').params.bypass, false)
  const transport = f.commands.findIndex(x => x.method === 'Network.emulateNetworkConditionsByRule')
  const navigator = f.commands.findIndex(x => x.method === 'Network.overrideNetworkState')
  const reloadIndex = f.commands.indexOf(reload)
  assert.ok(transport >= 0 && navigator > transport && reloadIndex > navigator, 'transport and navigator controls must both precede reload')
  assert.deepEqual(f.commands[transport].params, { offline: true,
    matchedNetworkConditions: [{ urlPattern: '', latency: 0, downloadThroughput: 0, uploadThroughput: 0 }] })
  assert.deepEqual(f.commands[navigator].params, { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 })
  assert.deepEqual([f.commands[transport].sessionId, f.commands[navigator].sessionId, reload.sessionId], ['owned-session', 'owned-session', 'owned-session'])
  assert.equal(f.commands.some(x => x.method === 'Network.emulateNetworkConditions'), false)
  const report = readReport(out, result)
  assert.equal(report.offline_controls.before.online, true)
  assert.equal(report.offline_controls.after_override.online, false)
  assert.deepEqual(report.offline_controls.rule_ids, ['offline-rule'])
})

for (const [name, failedMethod, code] of [
  ['transport unsupported', 'Network.emulateNetworkConditionsByRule', -32601],
  ['transport error', 'Network.emulateNetworkConditionsByRule', -32000],
  ['navigator unsupported', 'Network.overrideNetworkState', -32601],
  ['navigator error', 'Network.overrideNetworkState', -32000],
  ['navigator unchanged', null, null],
  ['missing transport rule', null, null],
]) test('offline controls fail closed before reload: ' + name, async t => {
  const base = directory(t), out = join(base, 'offline-controls'), target = 'owned-player'
  const url = argumentsFor(out)[1]
  const f = await protocolFixture(t, call => {
    if (call.method === failedMethod) return { error: { code, message: name } }
    if (call.method === 'SystemInfo.getProcessInfo') return { result: { processInfo: [{ type: 'browser', id: 4242 }] } }
    if (call.method === 'Target.getTargetInfo') return { result: { targetInfo: { targetId: target, type: 'page', url } } }
    if (call.method === 'Target.attachToTarget') return { result: { sessionId: 'owned-session' } }
    if (call.method === 'Page.getFrameTree') return { result: { frameTree: { frame: { id: 'frame', loaderId: 'before' } } } }
    if (call.method === 'Page.reload') return { error: { message: 'fixture observed forbidden reload without established offline controls' } }
    if (call.method === 'Network.emulateNetworkConditionsByRule') return { result: { ruleIds: name === 'missing transport rule' ? [] : ['offline-rule'] } }
    if (call.method === 'Runtime.evaluate') return { result: { result: { value: { url, online: true } } } }
    return { result: {} }
  })
  const prior = join(base, 'prior.json')
  writeFileSync(prior, JSON.stringify({ schema: 'caesura.web-package-probe.v1', status: 'BOOT_READY', phase: 'boot',
    target_id: target, browser_pid: 4242, browser_pid_verified: true, url, cdp_url: f.cdp,
    browser_ws_url: f.cdp.replace('http:', 'ws:') + '/devtools/browser/fixture', slot: { sha256: 'a'.repeat(64) } }))
  const result = await invoke([...fixtureArgs(out, f), '--phase', 'offline', '--target-id', target, '--previous', prior])
  const report = readReport(out, result)
  assert.notEqual(result.code, 0); assert.equal(report.status, 'PROBE_FAIL')
  assert.equal(f.commands.some(x => x.method === 'Page.reload'), false, 'an unestablished offline condition must not navigate')
  assert.equal(f.commands.some(x => x.method === 'Network.emulateNetworkConditions'), false, 'no deprecated fallback')
  assert.equal(report.probe_session_detached, true)
  assert.match(JSON.stringify(report.errors), failedMethod ? new RegExp(name) : name === 'navigator unchanged' ? /offline navigator state before reload/ : /offline transport rule/)
  if (failedMethod === 'Network.emulateNetworkConditionsByRule' || name === 'missing transport rule') {
    assert.equal(f.commands.some(x => x.method === 'Network.overrideNetworkState'), false)
  }
})
test('returned remote browser websocket cannot redirect the explicit endpoint', async t => {
  const base = directory(t), out = join(base, 'endpoint')
  const f = await protocolFixture(t, () => null, { webSocketDebuggerUrl: 'ws://example.invalid/devtools/browser/no' })
  const result = await invoke(fixtureArgs(out, f)); assert.notEqual(result.code, 0); assert.equal(f.commands.length, 0); assert.match(JSON.stringify(readReport(out)), /endpoint|WebSocket/i)
})
test('ordinary CDP fixtures can own ports in separate ranges at the same time', async t => {
  const first = await protocolFixture(t, () => null)
  const second = await protocolFixture(t, () => null)
  const ports = [first, second].map(f => Number(new URL(f.cdp).port))
  assert.ok(Math.abs(ports[0] - ports[1]) >= 64, 'One excluded block could deny both ports: ' + ports)
  assert.deepEqual(first.requests, [])
  assert.deepEqual(second.requests, [])
})

test('wrong browser PID is rejected before any Target or Runtime mutation', async t => {
  const base = directory(t), out = join(base, 'wrong-pid')
  const f = await protocolFixture(t, call => call.method === 'SystemInfo.getProcessInfo' ? { result: { processInfo: [{ type: 'browser', id: 9999 }] } } : { error: { message: 'Unexpected command' } })
  const result = await invoke(fixtureArgs(out, f)); assert.notEqual(result.code, 0)
  assert.ok(Number(new URL(f.cdp).port) >= 49152, 'Ordinary fixture must use its declared WebSocket-compatible range')
  assert.deepEqual(f.commands.map(x => x.method), ['SystemInfo.getProcessInfo'], JSON.stringify({ endpoint: f.cdp, requests: f.requests, report: readReport(out, result), invocation: result })); assert.equal(readReport(out).browser_pid_verified, false)
})
test('ambiguous browser process response is refused without page fallback', async t => {
  const base = directory(t), out = join(base, 'multiple-pids')
  const f = await protocolFixture(t, () => ({ result: { processInfo: [{ type: 'browser', id: 4242 }, { type: 'browser', id: 4243 }] } }))
  const result = await invoke(fixtureArgs(out, f)); assert.notEqual(result.code, 0); assert.equal(f.commands.length, 1); assert.deepEqual(f.requests, ['/json/version'])
})
test('unsupported PID protocol fails closed and never enumerates old pages', async t => {
  const base = directory(t), out = join(base, 'unsupported')
  const f = await protocolFixture(t, () => ({ error: { code: -32601, message: 'SystemInfo unsupported' } }))
  const result = await invoke(fixtureArgs(out, f)); assert.notEqual(result.code, 0); assert.equal(f.commands.length, 1, JSON.stringify(readReport(out))); assert.equal(readReport(out).status, 'PROBE_FAIL')
})
test('connection lost after verified PID preserves the failed target creation attempt', async t => {
  const base = directory(t), out = join(base, 'closed')
  const f = await protocolFixture(t, call => call.method === 'SystemInfo.getProcessInfo' ? { result: { processInfo: [{ type: 'browser', id: 4242 }] } } : 'close')
  const result = await invoke(fixtureArgs(out, f)); assert.notEqual(result.code, 0); assert.deepEqual(f.commands.map(x => x.method), ['SystemInfo.getProcessInfo', 'Target.createTarget'], JSON.stringify(readReport(out))); assert.equal(readReport(out).browser_pid_verified, true)
})

test('raw network callback errors cannot disappear from the failed probe receipt', async t => {
  const base = directory(t), out = join(base, 'callback-error')
  const f = await protocolFixture(t, call => {
    if (call.method === 'SystemInfo.getProcessInfo') return { result: { processInfo: [{ type: 'browser', id: 4242 }] } }
    if (call.method === 'Target.createTarget') return { result: { targetId: 'new-only' } }
    if (call.method === 'Target.attachToTarget') return { result: { sessionId: 'owned-session' } }
    if (call.method === 'Network.enable') return { result: {}, events: [{ sessionId: 'owned-session', method: 'Network.loadingFailed', params: { requestId: 'missing-start', errorText: 'fixture-request-failed', canceled: false } }] }
    if (call.method === 'Page.navigate') return { result: { frameId: 'frame' } }
    return { result: {} }
  })
  const result = await invoke(fixtureArgs(out, f)); assert.notEqual(result.code, 0)
  const report = readReport(out)
  assert.equal(report.status, 'PROBE_FAIL'); assert.ok(report.callback_errors.length > 0, JSON.stringify(report))
  assert.match(readFileSync(join(out, 'cdp.jsonl'), 'utf8'), /fixture-request-failed/)
  assert.equal(report.probe_session_detached, true)
  assert.equal(f.commands.some(x => x.method === 'Target.getTargets' || x.method === 'Browser.close' || x.method === 'Target.closeTarget'), false)
})
test('offline cannot borrow a boot record for another exact target', async t => {
  const base = directory(t), out = join(base, 'wrong-target'), previous = join(base, 'previous.json')
  writeFileSync(previous, JSON.stringify({ schema: 'caesura.web-package-probe.v1', status: 'BOOT_READY', phase: 'boot', target_id: 'different', browser_pid: 4242, browser_pid_verified: true, url: 'http://127.0.0.1:12345/games/example/', cdp_url: 'http://127.0.0.1:12346', browser_ws_url: 'ws://127.0.0.1:12346/devtools/browser/id', slot: { sha256: '0'.repeat(64) } }))
  const result = await invoke([...argumentsFor(out), '--phase', 'offline', '--target-id', 'requested', '--previous', previous])
  assert.notEqual(result.code, 0); assert.match(result.stdout + result.stderr, /boot record.*target/i)
})

test('actions require paired explicit file and locked SHA before any CDP request', async t => {
  const base = directory(t), action = actionsFile(base)
  const f = await protocolFixture(t, () => ({ error: { message: 'must not contact CDP' } }))
  for (const [i, extra] of [['file', ['--actions', action.path]], ['sha', ['--actions-sha256', action.sha256]],
    ['bad-sha', ['--actions', action.path, '--actions-sha256', 'invalid']],
    ['mismatch', ['--actions', action.path, '--actions-sha256', '0'.repeat(64)]]]) {
    const result = await invoke([...fixtureArgs(join(base, i), f), ...extra])
    assert.notEqual(result.code, 0); assert.match(result.stdout + result.stderr, /actions.*(?:pair|SHA|hash)|both.*actions/i)
  }
  assert.equal(f.requests.length, 0)
})

test('actions reject unbounded or unknown executable configuration', async t => {
  const base = directory(t), f = await protocolFixture(t, () => ({ error: { message: 'must not contact CDP' } }))
  const invalid = [
    '{', [], { schema: true, steps: [{ click: '#a' }] }, { schema: 2, steps: [{ click: '#a' }] },
    { schema: 1, steps: [] }, { schema: 1, steps: Array.from({ length: 21 }, () => ({ click: '#a' })) },
    { schema: 1, steps: [{ click: '#a' }], eval: 'anything' },
    { schema: 1, steps: [{ click: '' }] }, { schema: 1, steps: [{ click: 'x'.repeat(513) }] },
    { schema: 1, steps: [{ click: '#a', wait: { selector: '#b', text: 'b' } }] },
    { schema: 1, steps: [{ click: { selector: '#a' } }] },
    { schema: 1, steps: [{ click: { selector: '#a', surface: '#stage', force: true } }] },
    { schema: 1, steps: [{ eval: 'localStorage.setItem("x","y")' }] },
    { schema: 1, steps: [{ wait: { selector: '#b' } }] },
    { schema: 1, steps: [{ wait: { selector: '#b', text: '', timeout: 30000 } }] },
    { schema: 1, steps: [{ wait: { selector: '#b', text: 'x'.repeat(2049) } }] },
    ' '.repeat(65537),
  ]
  for (const [i, value] of invalid.entries()) {
    const action = actionsFile(base, value, `invalid-${i}.json`)
    const result = await invoke([...fixtureArgs(join(base, `invalid-out-${i}`), f), ...action.args])
    assert.notEqual(result.code, 0); assert.match(result.stdout + result.stderr, /actions/i)
    assert.doesNotMatch(result.stdout + result.stderr, /unique supported --option/)
  }
  assert.equal(f.requests.length, 0)
})

test('actions preserve their initially locked identity and fail on actual input replacement during the probe', async t => {
  const base = directory(t), out = join(base, 'changed-actions'), action = actionsFile(base)
  const f = await protocolFixture(t, call => {
    writeFileSync(action.path, JSON.stringify({ schema: 1, steps: [{ click: '#other-route' }] }))
    return { result: { processInfo: [{ type: 'browser', id: 9999 }] } }
  })
  const result = await invoke([...fixtureArgs(out, f), ...action.args])
  assert.notEqual(result.code, 0)
  const report = readReport(out)
  assert.equal(report.actions.sha256, action.sha256)
  assert.equal(report.actions.input_stable, false)
  assert.match(JSON.stringify(report.errors), /actions.*changed/i)
  assert.equal(report.status, 'PROBE_FAIL')
  assert.deepEqual(f.commands.map(x => x.method), ['SystemInfo.getProcessInfo'])
})

test('actions are bound to the previous offline session instead of being silently substituted', async t => {
  const base = directory(t), previous = join(base, 'previous-actions.json'), action = actionsFile(base)
  const f = await protocolFixture(t, () => ({ error: { message: 'must not contact CDP' } }))
  const prior = { schema: 'caesura.web-package-probe.v1', status: 'BOOT_READY', phase: 'boot', target_id: 'owned-target', browser_pid: 4242, browser_pid_verified: true,
    url: 'http://127.0.0.1:12345/games/example/', cdp_url: f.cdp, browser_ws_url: f.cdp.replace('http:', 'ws:') + '/devtools/browser/fixture', slot: { sha256: '0'.repeat(64) },
    actions: { path: action.path, sha256: action.sha256 } }
  writeFileSync(previous, JSON.stringify(prior))
  for (const [i, extra] of [['omitted', []], ['other', actionsFile(base, { schema: 1, steps: [{ click: '#other' }] }, 'other.json').args]]) {
    const result = await invoke([...fixtureArgs(join(base, i), f), '--phase', 'offline', '--target-id', 'owned-target', '--previous', previous, ...extra])
    assert.notEqual(result.code, 0); assert.match(result.stdout + result.stderr, /actions.*(?:prior|previous|boot)|(?:prior|previous|boot).*actions/i)
  }
  assert.equal(f.requests.length, 0)
})

async function actionProtocol(t, base, steps, failure) {
  const action = actionsFile(base, { schema: 1, steps }), out = join(base, 'action-sequence'), clicks = []
  let selected = null
  const f = await protocolFixture(t, call => {
    if (call.method === 'SystemInfo.getProcessInfo') return { result: { processInfo: [{ type: 'browser', id: 4242 }] } }
    if (call.method === 'Target.createTarget') return { result: { targetId: 'new-only' } }
    if (call.method === 'Target.attachToTarget') return { result: { sessionId: 'owned-session' } }
    if (call.method === 'Page.navigate') return { result: { frameId: 'frame' } }
    if (call.method === 'DOM.getDocument') return { result: { root: { nodeId: 1 } } }
    if (call.method === 'DOM.querySelector') {
      selected = call.params.selector
      if (selected === '#save-now') return { error: { message: 'fixture intentionally stops before product save' } }
      if (failure === 'stale-span' && selected.startsWith('#stage')) return { result: { nodeId: selected === '#stage' ? 10 : 20 } }
      return { result: { nodeId: selected === failure ? 0 : 2 } }
    }
    if (call.method === 'DOM.scrollIntoViewIfNeeded' && failure === 'stale-span' && call.params.nodeId === 20) {
      return { error: { code: -32000, message: 'Could not find node with given id' } }
    }
    if (call.method === 'Input.dispatchMouseEvent' && call.params.type === 'mouseReleased') clicks.push(selected)
    if (call.method === 'Runtime.evaluate') {
      const expression = call.params.expression
      if (expression.includes('document.elementFromPoint')) {
        // Input uses the freshly observed target geometry, which can differ
        // from the stable ancestor selected only for scrolling.
        const target = expression.match(/querySelectorAll\(("(?:\\.|[^"\\])*")\)/)
        if (target) selected = JSON.parse(target[1])
        return { result: { result: { value: { x: 50, y: 50, w: 20, h: 20, visible: true,
        inside: selected === '#refresh-slots' || failure !== 'surface-obscured', matches: 1, vw: 1280, vh: 900,
        surface_matches: failure === 'surface-ambiguous' ? 2 : 1, surface_contains: failure !== 'surface-outside' } } } }
      }
      if (expression.includes('actionSelector')) return { result: { result: { value: { visible: failure !== 'wait-timeout', contains: failure !== 'wait-timeout', matches: 1, text_excerpt: 'Route A 存档点 arrived' } } } }
      return { result: { result: { value: { url: 'http://127.0.0.1:12345/games/example/', ready: 'complete', status: 'parked: select', scene: 'story',
        errors: [], coreErrors: [], log: '', slot: null, slotInput: '1', wasmPin: 'http://127.0.0.1:12345/games/example/web-assets/glue.wasm',
        audio: { hook: true, state: 'running' }, viewport: { width: 1280, height: 900 },
        presentation: [{ tag: 'DIV', text: 'Visible fixture', rect: { x: 0, y: 0, width: 100, height: 50, display: 'block', visibility: 'visible', opacity: '1' } }] } } } }
    }
    return { result: {} }
  })
  const result = await invoke([...fixtureArgs(out, f), ...action.args, '--timeout-ms', '1500'])
  assert.notEqual(result.code, 0, 'fixture never simulates product-save success')
  return { result, report: readReport(out, result), commands: f.commands, clicks, action }
}

test('actions execute only the explicit trusted UI sequence after audio and before saving', async t => {
  const base = directory(t), steps = [{ click: '#route-a' }, { wait: { selector: '#stage .message', text: '存档点' } }, { click: '#continue-to-save' }]
  const result = await actionProtocol(t, base, steps)
  assert.deepEqual(result.clicks, ['#refresh-slots', '#route-a', '#continue-to-save'])
  assert.equal(result.report.actions.status, 'ACTIONS_PASS')
  assert.equal(result.report.actions.input_stable, true)
  assert.deepEqual(result.report.actions.steps.map(x => x.status), ['ACTION_PASS', 'ACTION_PASS', 'ACTION_PASS'])
  assert.match(JSON.stringify(result.report.errors), /intentionally stops before product save/)
  assert.equal(result.commands.filter(x => x.method === 'Input.dispatchMouseEvent').length, 9)
  const waitRead = result.commands.find(x => x.method === 'Runtime.evaluate' && x.params.expression.includes('actionSelector'))
  assert.ok(waitRead); assert.match(waitRead.params.expression, /#stage \.message/)
})

test('actions fail on missing controls or unsatisfied text without attempting a save', async t => {
  const base = directory(t)
  for (const [name, steps, failure] of [['missing', [{ click: '#missing' }], '#missing'],
    ['timeout', [{ wait: { selector: '#stage', text: 'not present' } }], 'wait-timeout']]) {
    const folder = join(base, name); mkdirSync(folder)
    const result = await actionProtocol(t, folder, steps, failure)
    assert.equal(result.report.actions.status, 'ACTIONS_FAIL')
    assert.equal(result.report.actions.steps[0].status, 'ACTION_FAIL')
    assert.equal(result.report.actions.input_stable, true)
    assert.equal(result.commands.some(x => x.method === 'DOM.querySelector' && x.params.selector === '#save-now'), false)
    assert.deepEqual(result.clicks, ['#refresh-slots'])
  }
})

test('actions surface clicks require the explicit unique containing surface and reject outside overlays', async t => {
  const base = directory(t), selector = '#stage .caesura-message span:nth-child(1)'
  const steps = [{ click: { selector, surface: '#stage' } }]
  const okay = join(base, 'okay'); mkdirSync(okay)
  const positive = await actionProtocol(t, okay, steps)
  assert.deepEqual(positive.clicks, ['#refresh-slots', selector])
  assert.equal(positive.report.actions.status, 'ACTIONS_PASS')
  const point = positive.commands.find(x => x.method === 'Runtime.evaluate' && x.params.expression.includes('surfaceSelector="#stage"'))
  assert.ok(point, 'the declared surface must be observed during hit testing')
  for (const failure of ['surface-outside', 'surface-obscured', 'surface-ambiguous']) {
    const folder = join(base, failure); mkdirSync(folder)
    const negative = await actionProtocol(t, folder, steps, failure)
    assert.equal(negative.report.actions.status, 'ACTIONS_FAIL')
    assert.deepEqual(negative.clicks, ['#refresh-slots'])
    assert.equal(negative.commands.some(x => x.method === 'DOM.querySelector' && x.params.selector === '#save-now'), false)
  }
})

test('actions scroll the explicit stable surface before freshly observing a replaced message span', async t => {
  const base = directory(t), selector = '#stage .caesura-message span:nth-child(1)'
  const stable = join(base, 'stable'); mkdirSync(stable)
  const result = await actionProtocol(t, stable, [{ click: { selector, surface: '#stage' } }], 'stale-span')
  assert.equal(result.report.actions.status, 'ACTIONS_PASS', JSON.stringify(result.report))
  assert.deepEqual(result.clicks, ['#refresh-slots', selector])
  assert.equal(result.commands.some(x => x.method === 'DOM.scrollIntoViewIfNeeded' && x.params.nodeId === 20), false)
  const scroll = result.commands.findIndex(x => x.method === 'DOM.scrollIntoViewIfNeeded' && x.params.nodeId === 10)
  const geometry = result.commands.findIndex(x => x.method === 'Runtime.evaluate' && x.params.expression.includes('surfaceSelector="#stage"'))
  assert.ok(scroll >= 0 && geometry > scroll, 'current span geometry is sampled only after scrolling the declared stable surface')
  assert.match(JSON.stringify(result.report.errors), /intentionally stops before product save/)
  const legacy = join(base, 'no-declared-surface'); mkdirSync(legacy)
  const refusal = await actionProtocol(t, legacy, [{ click: selector }], 'stale-span')
  assert.equal(refusal.report.actions.status, 'ACTIONS_FAIL')
  assert.match(JSON.stringify(refusal.report.errors), /Could not find node with given id/)
  assert.deepEqual(refusal.clicks, ['#refresh-slots'], 'no surface is guessed or selected without explicit configuration')
})

test('actions keep a failed final receipt when the real locked input is deleted during CDP', async t => {
  const base = directory(t), out = join(base, 'deleted-actions'), action = actionsFile(base)
  const f = await protocolFixture(t, () => {
    rmSync(action.path)
    return { result: { processInfo: [{ type: 'browser', id: 9999 }] } }
  })
  const result = await invoke([...fixtureArgs(out, f), ...action.args])
  const report = readReport(out, result)
  assert.notEqual(result.code, 0); assert.equal(report.status, 'PROBE_FAIL')
  assert.equal(report.actions.sha256, action.sha256); assert.equal(report.actions.input_stable, false)
  assert.match(JSON.stringify(report.errors), /actions final identity.*ENOENT/)
})

for (const [onlineAfterReload,wrongGame] of [[false,false],[true,false],[false,true]]) test(
  'actions offline validates the same locked file without replaying its boot UI sequence' +
  (onlineAfterReload ? ' and rejects restored online state' : wrongGame ? ' and rejects identical bytes from another game' : ''), async t => {
  const base = directory(t), out = join(base, 'offline-actions'), action = actionsFile(base), previous = join(base, 'boot-session.json')
  const slot = JSON.stringify({ scene: 'story', token: 1 }), clicks = []
  let selected = null, frames = 0
  const f = await protocolFixture(t, call => {
    if (call.method === 'SystemInfo.getProcessInfo') return { result: { processInfo: [{ type: 'browser', id: 4242 }] } }
    if (call.method === 'Target.getTargetInfo') return { result: { targetInfo: { targetId: 'owned-target', type: 'page', url: 'http://127.0.0.1:12345/games/example/' } } }
    if (call.method === 'Target.attachToTarget') return { result: { sessionId: 'owned-session' } }
    if (call.method === 'Page.getFrameTree') return { result: { frameTree: { frame: { id: 'frame', loaderId: ++frames === 1 ? 'old' : 'fresh' } } } }
    if (call.method === 'Network.emulateNetworkConditionsByRule') return { result: { ruleIds: ['offline-rule'] } }
    if (call.method === 'DOM.getDocument') return { result: { root: { nodeId: 1 } } }
    if (call.method === 'DOM.querySelector') { selected = call.params.selector; return { result: { nodeId: 2 } } }
    if (call.method === 'Input.dispatchMouseEvent' && call.params.type === 'mouseReleased') clicks.push(selected)
    if (call.method === 'Runtime.evaluate') {
      const expression = call.params.expression
      if (expression === '({url:location.href,online:navigator.onLine})') return { result: { result: { value: { url: 'http://127.0.0.1:12345/games/example/', online: false } } } }
      if (expression.includes('navigator.serviceWorker.ready')) return { error: { message: 'fixture ends after offline slot verification' } }
      if (expression.includes('document.elementFromPoint')) return { result: { result: { value: { x: 50, y: 50, w: 20, h: 20, visible: true, inside: true, matches: 1, vw: 1280, vh: 900 } } } }
      return { result: { result: { value: { url: 'http://127.0.0.1:12345/games/example/', ready: 'complete', status: 'parked: l', scene: 'story',
        errors: [], coreErrors: [], log: '', gameId:wrongGame ? 'a423072f-a1c9-4793-bdaa-3e1c1846caf2' : null,
        slot, slotInput: '1', online: onlineAfterReload, wasmPin: 'http://127.0.0.1:12345/games/example/web-assets/glue.wasm',
        audio: { hook: true, state: 'running' }, viewport: { width: 1280, height: 900 },
        presentation: [{ tag: 'DIV', text: 'Visible fixture', rect: { x: 0, y: 0, width: 100, height: 50, display: 'block', visibility: 'visible', opacity: '1' } }] } } } }
    }
    return { result: {} }
  })
  writeFileSync(previous, JSON.stringify({ schema: 'caesura.web-package-probe.v1', status: 'BOOT_READY', phase: 'boot', target_id: 'owned-target', browser_pid: 4242, browser_pid_verified: true,
    url: 'http://127.0.0.1:12345/games/example/', cdp_url: f.cdp, browser_ws_url: f.cdp.replace('http:', 'ws:') + '/devtools/browser/fixture',
    slot: { sha256: createHash('sha256').update(slot).digest('hex') }, actions: { path: action.path, sha256: action.sha256 } }))
  const result = await invoke([...fixtureArgs(out, f), '--phase', 'offline', '--target-id', 'owned-target', '--previous', previous, ...action.args])
  const report = readReport(out, result)
  assert.notEqual(result.code, 0, 'fixture does not simulate service worker/game acceptance')
  assert.match(JSON.stringify(report.errors), wrongGame ? /offline reload retained the original saved bytes/
    : onlineAfterReload ? /offline document reports network disabled/ : /fixture ends after offline slot verification/)
  assert.equal(report.offline_controls.after_override.online, false)
  assert.equal(report.offline_controls.after_reload.online, onlineAfterReload)
  assert.deepEqual(clicks, ['#refresh-slots'])
  assert.equal(report.actions.status, 'NOT_RUN'); assert.deepEqual(report.actions.steps, [])
  assert.equal(report.actions.input_stable, true); assert.equal(report.actions.sha256, action.sha256)
  assert.equal(f.commands.some(x => x.method === 'Target.createTarget'), false)
})

test('CDP control HTTP reaches Fetch-restricted ports and retains the separate WebSocket failure cause', async t => {
  const base = directory(t), out = join(base, 'restricted-port')
  const f = await protocolFixture(t, () => ({ error: { message: 'WebSocket should remain restricted' } }), undefined,
    [6665, 6666, 6667, 6668, 6669, 6697])
  await assert.rejects(fetch(f.cdp + '/json/version'), error => {
    t.diagnostic(JSON.stringify({ endpoint: f.cdp, bind_attempts: f.bindAttempts, fetch_error: error.message, fetch_cause: error.cause?.message }))
    return error.cause?.message === 'bad port'
  })
  assert.equal(f.requests.length, 0, 'Fetch rejects the port before any TCP HTTP request')
  // Undici's error type/message differs across Node versions. Capture the
  // actual native cause on this runtime, then require the CLI to preserve it.
  const websocketCause = await new Promise((done, reject) => {
    const socket = new WebSocket(f.cdp.replace('http:', 'ws:') + '/devtools/browser/fixture')
    const timer = setTimeout(() => { socket.close(); reject(new Error('Expected native WebSocket port rejection')) }, 3000)
    socket.addEventListener('open', () => { clearTimeout(timer); socket.close(); reject(new Error('Restricted WebSocket unexpectedly connected')) }, { once: true })
    socket.addEventListener('error', event => { clearTimeout(timer); done(event.error) }, { once: true })
  })
  assert.ok(websocketCause instanceof Error, 'native WebSocket must supply a diagnostic cause')
  const result = await invoke(fixtureArgs(out, f)), report = readReport(out, result)
  assert.notEqual(result.code, 0, 'the native WebSocket restriction must not be reported as a passing probe')
  assert.deepEqual(f.requests, ['/json/version'], JSON.stringify(report))
  assert.equal(report.browser_ws_url, f.cdp.replace('http:', 'ws:') + '/devtools/browser/fixture')
  assert.match(JSON.stringify(report.errors), /CDP WebSocket connection failed/)
  assert.ok(report.errors.some(error => error.includes('Caused by: ' + String(websocketCause))), JSON.stringify(report.errors))
  assert.equal(report.status, 'PROBE_FAIL'); assert.equal(report.browser_pid_verified, false)
  assert.equal(f.commands.length, 0)
})

test('CDP control HTTP rejects redirects and bounds declared or streamed response bodies', async t => {
  const base = directory(t)
  for (const [name, reply, expected] of [
    ['redirect', (request, response) => { response.writeHead(302, { Location: 'http://outside.invalid/must-not-follow' }); response.end() }, /CDP endpoint HTTP 302/],
    ['declared', (request, response) => { response.writeHead(200, { 'Content-Length': 1048577 }); response.flushHeaders() }, /CDP version response.*(?:large|limit|exceed)/],
    ['streamed', (request, response) => { response.writeHead(200); response.end('x'.repeat(1048577)) }, /CDP version response.*(?:large|limit|exceed)/],
  ]) {
    const out = join(base, name), f = await protocolFixture(t, () => null, reply)
    const result = await invoke(fixtureArgs(out, f)), report = readReport(out, result)
    assert.notEqual(result.code, 0); assert.match(JSON.stringify(report.errors), expected)
    assert.deepEqual(f.requests, ['/json/version']); assert.equal(f.commands.length, 0)
  }
})

test('CDP control HTTP deadline also bounds a response that begins but never ends', async t => {
  const base = directory(t), out = join(base, 'stalled')
  const f = await protocolFixture(t, () => null, (request, response) => { response.writeHead(200); response.write('{') })
  const start = performance.now()
  const result = await invoke([...fixtureArgs(out, f), '--timeout-ms', '1000']), report = readReport(out, result)
  assert.notEqual(result.code, 0); assert.match(JSON.stringify(report.errors), /CDP.*timed out/)
  assert.ok(performance.now() - start < 5000, 'a started body must not evade the explicit total deadline')
  assert.equal(f.commands.length, 0)
})

test('CDP control HTTP errors retain the original socket failure cause', async t => {
  const base = directory(t), out = join(base, 'reset')
  const f = await protocolFixture(t, () => null, request => request.socket.destroy())
  const result = await invoke(fixtureArgs(out, f)), report = readReport(out, result)
  assert.notEqual(result.code, 0); assert.equal(report.status, 'PROBE_FAIL')
  assert.match(JSON.stringify(report.errors), /CDP control request failed/)
  assert.match(JSON.stringify(report.errors), /Caused by:.*socket hang up/)
  assert.deepEqual(f.requests, ['/json/version']); assert.equal(f.commands.length, 0)
})


function transportUrl(fixture) { return fixture.cdp.replace('http:', 'ws:') + '/devtools/browser/fixture' }
function rejectedUpgrade(socket) {
  return new Promise((done, reject) => {
    const timer = setTimeout(() => { socket.close(); reject(new Error('Upgrade rejection deadline')) }, 5000)
    socket.addEventListener('open', () => { clearTimeout(timer); socket.close(); done(false) }, { once: true })
    socket.addEventListener('error', () => { clearTimeout(timer); done(true) }, { once: true })
  })
}
function upgradeHeaders(request, { extension, badAccept = false } = {}) {
  const accept = badAccept ? 'invalid-accept' : createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
  return `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n${extension ? 'Sec-WebSocket-Extensions: ' + extension + '\r\n' : ''}\r\n`
}

test('CDP builtin transport omits deflate and receives a full large body plus a following response', async t => {
  const body = 'x'.repeat(5 * 1024 * 1024), digest = createHash('sha256').update(body).digest('hex')
  const f = await protocolFixture(t, call => ({ result: call.id === 1 ? { body } : { healthy: true } }))
  const socket = createCdpWebSocket(transportUrl(f)), responses = []
  await new Promise((done, reject) => {
    const timer = setTimeout(() => { socket.close(); reject(new Error('Large CDP body deadline')) }, 5000)
    socket.addEventListener('error', event => { clearTimeout(timer); reject(event.error || new Error('Builtin socket error')) })
    socket.addEventListener('open', () => socket.send(JSON.stringify({ id: 1, method: 'body' })))
    socket.addEventListener('message', event => {
      try {
        const value = JSON.parse(event.data); responses.push(value)
        if (value.id === 1) {
          assert.equal(value.result.body.length, body.length)
          assert.equal(createHash('sha256').update(value.result.body).digest('hex'), digest)
          socket.send(JSON.stringify({ id: 2, method: 'health' }))
        } else { assert.equal(value.id, 2); assert.equal(value.result.healthy, true); socket.close() }
      } catch (error) { clearTimeout(timer); socket.close(); reject(error) }
    })
    socket.addEventListener('close', event => { clearTimeout(timer); event.wasClean ? done() : reject(new Error('Unclean fixture close')) })
  })
  assert.equal(responses.length, 2); assert.equal(socket.extensions, '')
  assert.equal(f.upgrades.length, 1); assert.equal(f.upgrades[0].headers['sec-websocket-extensions'], undefined)
})

test('CDP dispatcher rejects unsolicited compression despite builtin originally advertising it', async t => {
  const f = await protocolFixture(t, () => null, undefined, ordinaryFixturePorts,
    (req, socket) => socket.write(upgradeHeaders(req, { extension: 'permessage-deflate' })))
  assert.equal(await rejectedUpgrade(createCdpWebSocket(transportUrl(f))), true)
  assert.equal(f.upgrades[0].headers['sec-websocket-extensions'], undefined)
})

test('CDP builtin still rejects a forged accept and dispatcher refuses non101 without following redirect', async t => {
  const bad = await protocolFixture(t, () => null, undefined, ordinaryFixturePorts,
    (req, socket) => socket.write(upgradeHeaders(req, { badAccept: true })))
  assert.equal(await rejectedUpgrade(createCdpWebSocket(transportUrl(bad))), true)
  const redirect = await protocolFixture(t, () => null, undefined, ordinaryFixturePorts,
    (_req, socket) => socket.end('HTTP/1.1 302 Found\r\nLocation: /devtools/browser/other\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'))
  assert.equal(await rejectedUpgrade(createCdpWebSocket(transportUrl(redirect))), true)
  assert.equal(redirect.upgrades.length, 1); assert.deepEqual(redirect.requests, [])
})

test('CDP dispatcher refuses non-exact endpoints before opening a socket', async t => {
  const f = await protocolFixture(t, () => null), url = transportUrl(f)
  for (const value of [url.replace('127.0.0.1', 'localhost'), url.replace('/devtools/browser/fixture', '/other'),
    url + '?query=1', url + '#fragment', url.replace('ws://', 'ws://user:pass@')]) {
    assert.throws(() => createCdpWebSocket(value), /exact explicit loopback browser endpoint/)
  }
  assert.deepEqual(f.upgrades, []); assert.deepEqual(f.requests, [])
})
