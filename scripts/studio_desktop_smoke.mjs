#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, chmod, copyFile, lstat, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as pause } from 'node:timers/promises'
import { promisify } from 'node:util'
import { prepareMediaFixture, verifyMediaFixture } from '../editor/electron/asset-preview.smoke.mjs'

const [app, evidence, ...modes] = process.argv.slice(2)
const upgradeIndex = modes.indexOf('--upgrade-from')
const upgradeFrom = upgradeIndex >= 0 ? modes.splice(upgradeIndex, 2)[1] : undefined
if (upgradeIndex >= 0 && !upgradeFrom) throw new Error('--upgrade-from needs an older Studio executable.')
const checks = [
  '--visual', '--canvas', '--assets', '--timeline', '--graph', '--legacy-roundtrip',
  '--recovery', '--linux-export-dialog', '--linux-cjk-font', '--workbench', '--workbench-launch', '--integrated',
  '--language', '--authoring', '--inline', '--win-terminal', '--split', '--tasks', '--composition', '--launcher', '--mcp',
]
if (!app || !evidence || modes.some(mode => !checks.includes(mode))) {
  throw new Error('Usage: studio_desktop_smoke.mjs <packaged Studio executable> <new evidence folder> ' +
    checks.map(mode => `[${mode}]`).join(' ') + ' [--upgrade-from <older Studio executable>]')
}
const xdotool = process.env.CAESURA_STUDIO_XDOTOOL
if (modes.includes('--linux-export-dialog') && (process.platform !== 'linux' || !xdotool || !path.isAbsolute(xdotool))) {
  throw new Error('--linux-export-dialog requires Linux and an absolute CAESURA_STUDIO_XDOTOOL executable path')
}
if (modes.includes('--linux-cjk-font') && process.platform !== 'linux') {
  throw new Error('--linux-cjk-font checks the packaged fallback on Linux without a system CJK font')
}
const executable = path.resolve(app)
const evidenceDirectory = path.resolve(evidence)
const selected = path.join(evidenceDirectory, '我的短篇 工程')
let project = selected
await mkdir(evidenceDirectory)
await mkdir(project)
await writeFile(path.join(project, 'caesura.project.json'), JSON.stringify({ name: '我的短篇 工程' }))
const original = '\uFEFF*start\r\n[ch name="旁白" text="纸上有一封信。"]\r\n[p]\r\n'
const inserted = '[ch name="旁白" text="从 Studio 保存后的台词 🌙"]\r\n'
const legacyFile = path.join(selected, 'story.ks')
let filename = upgradeFrom ? legacyFile : path.join(project, 'story.Ksn')
await writeFile(filename, original)
const profile = path.join(evidenceDirectory, 'profile')

// Copy only files generated in this smoke test. Do not copy a real author's
// profile, follow profile links, back up browser caches or overwrite a backup.
async function snapshotSettings(source, destination) {
  await mkdir(destination, { mode: 0o700 })
  const inventory = {}
  async function copy(relative) {
    const file = path.join(source, relative)
    const target = path.join(destination, relative)
    const info = await lstat(file)
    if (info.isDirectory()) {
      await mkdir(target, { mode: 0o700 })
      for (const entry of (await readdir(file)).sort()) await copy(path.join(relative, entry))
      return
    }
    assert.ok(info.isFile() && info.nlink === 1, 'Unexpected fixture profile entry: ' + relative)
    const content = await readFile(file)
    await writeFile(target, content, { flag: 'wx', mode: 0o600 })
    assert.deepEqual(await readFile(target), content)
    inventory[relative] = createHash('sha256').update(content).digest('hex')
  }
  const names = await readdir(source)
  assert.ok(names.includes('recent-projects.json'))
  for (const name of ['recent-projects.json', 'drafts', 'Local Storage', 'Preferences']) {
    if (names.includes(name)) await copy(name)
  }
  return inventory
}

async function until(operation, description) {
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    const result = await operation()
    if (result) return result
    await pause(110)
  }
  throw new Error('Timed out waiting for ' + description)
}

function atEditorLine(evaluate, expected) {
  return evaluate(`(() => {
    const editor = document.querySelector(".monaco-editor")
    const cursor = editor?.querySelector(".cursors-layer .cursor")
    if (!editor?.matches(":focus-within") || !cursor) return false
    const top = cursor.getBoundingClientRect().top
    return Array.from(editor.querySelectorAll(".view-line")).some(line => {
      const bounds = line.getBoundingClientRect()
      return Math.abs(bounds.top - top) < 2 &&
        line.textContent.replaceAll(String.fromCharCode(160), " ").includes(${JSON.stringify(expected)})
    })
  })()`)
}

async function withStudio(name, action, binary = executable, forceExit = false, settings = profile) {
  try {
    await runStudio(name, action, binary, forceExit, settings)
  } catch (error) {
    if (error.code !== 'STUDIO_CDP_BLOCKED_PORT') throw error
    // Chromium and fetch apply different rules to ephemeral ports. Retry
    // only when fetch explicitly refused the port, before any UI action.
    await copyFile(path.join(evidenceDirectory, name + '.log'),
      path.join(evidenceDirectory, name + '-blocked-cdp-port.log'))
    await runStudio(name, action, binary, forceExit, settings)
  }
}

async function runStudio(name, action, binary, forceExit, settings) {
  const studio = spawn(binary, [
    '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
    '--user-data-dir=' + settings, '--project', project,
  ], { stdio: ['ignore', 'pipe', 'pipe'] })
  let logs = ''
  let socket
  // Keep the action failure first even if capturing the failed page, shutting
  // down with unsaved edits or writing the final log also fails.
  const failures = []
  const recordFailure = error => { failures.push(error) }
  studio.stdout.setEncoding('utf8').on('data', chunk => { logs += chunk })
  studio.stderr.setEncoding('utf8').on('data', chunk => { logs += chunk })
  const exited = new Promise((resolve, reject) => {
    studio.once('error', reject)
    // The independent workbench window may outlive Studio and inherit a
    // diagnostic pipe on Windows. Check Studio's actual exit in this case.
    studio.once(name === 'workbench-launch' ? 'exit' : 'close', resolve)
  })
  exited.catch(() => {})

  try {
    const port = await until(() => /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/u.exec(logs)?.[1], 'Studio devtools')
    const page = await until(async () => {
      try {
        const list = await fetch('http://127.0.0.1:' + port + '/json/list', {
          signal: AbortSignal.timeout(1200),
        }).then(response => response.json())
        return list.find(item => item.type === 'page' && item.url === 'caesura://studio/index.html')
      } catch (error) {
        if (error.cause?.message === 'bad port') {
          throw Object.assign(new Error(`The temporary Studio DevTools port ${port} was blocked.`),
            { code: 'STUDIO_CDP_BLOCKED_PORT' })
        }
        return null
      }
    }, 'the packaged render target')
    socket = new WebSocket(page.webSocketDebuggerUrl)
    const pending = new Map()
    let next = 0
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data)
      pending.get(message.id)?.(message)
    })
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true })
      socket.addEventListener('error', reject, { once: true })
    })
    async function call(method, params) {
      const id = ++next
      let timer
      try {
        return await new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(new Error('Studio CDP timeout in ' + method)), 5000)
          pending.set(id, message => {
            if (message.error) reject(new Error(JSON.stringify(message.error)))
            else resolve(message.result)
          })
          socket.send(JSON.stringify({ id, method, params }))
        })
      } finally {
        clearTimeout(timer)
        pending.delete(id)
      }
    }
    async function evaluate(expression) {
      const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails))
      return result.result.value
    }
    try {
      await call('Page.bringToFront')
      await call('Emulation.setFocusEmulationEnabled', { enabled: true })
      // An unpainted hidden renderer can have a Monaco model without any
      // viewport spans. Request a compositor image while boot is settling.
      await call('Page.captureScreenshot', { format: 'png' })
      await until(() => evaluate('Boolean(document.querySelector(".monaco-editor .view-line"))'), 'the Monaco input')
      await action({ call, evaluate, pid: studio.pid })
    } catch (error) {
      const pageText = await evaluate('document.body?.innerText').catch(() => null)
      await writeFile(path.join(evidenceDirectory, name + '-failure.txt'), pageText || '(empty document)').catch(recordFailure)
      throw error
    } finally {
      await call('Page.captureScreenshot', { format: 'png' })
        .then(({ data }) => writeFile(path.join(evidenceDirectory, name + '.png'), Buffer.from(data, 'base64')))
        .catch(recordFailure)
    }
    if (forceExit) {
      assert.equal(studio.kill('SIGKILL'), true, 'Abruptly terminate the owned Studio process')
    } else {
      // Closing the last window can destroy the CDP target before it replies.
      socket.send(JSON.stringify({ id: ++next, method: 'Runtime.evaluate', params: { expression: 'window.close()' } }))
    }
    const outcome = await Promise.race([exited, pause(7000, 'timeout', { ref: false })])
    if (forceExit) {
      assert.equal(outcome, null, 'Studio must exit by signal')
      assert.equal(studio.signalCode, 'SIGKILL')
    } else {
      assert.equal(outcome, 0, 'Studio exited cleanly')
    }
  } catch (error) {
    failures.unshift(error)
  } finally {
    try {
      socket?.close()
      if (name === 'workbench-launch') {
        studio.stdout.destroy()
        studio.stderr.destroy()
      }
      if (studio.exitCode === null && studio.signalCode === null) studio.kill()
      const closed = await Promise.race([exited.then(() => true, () => true), pause(7000, false, { ref: false })])
      if (!closed) {
        studio.stdout.destroy()
        studio.stderr.destroy()
        throw new Error('Studio output pipes did not close after termination')
      }
    } catch (error) {
      recordFailure(error)
    }
    await writeFile(path.join(evidenceDirectory, name + '.log'), logs).catch(recordFailure)
  }
  if (failures.length === 1) throw failures[0]
  if (failures.length) throw new AggregateError(failures, name + ' failed: ' + failures[0].message, { cause: failures[0] })
}

async function appendSource({ call, evaluate }, text) {
  await call('Page.bringToFront')
  await call('Emulation.setFocusEmulationEnabled', { enabled: true })
  // The project tree and composer can still change the editor's bounds once
  // Monaco has painted its first spans. Do not type until the click really landed.
  await until(async () => {
    const point = await evaluate(`(() => {
      const line = document.querySelector(".monaco-editor .view-line")
      if (!line || document.fonts.status !== 'loaded') return
      const bounds = line.getBoundingClientRect()
      const x = bounds.left + 15, y = bounds.top + bounds.height / 2
      if (bounds.height && document.elementFromPoint(x,y)?.closest('.monaco-editor')) return { x, y }
    })()`)
    if (!point) return false
    await call('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', buttons: 1, button: 'left', clickCount: 1 })
    await call('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', buttons: 0, button: 'left', clickCount: 1 })
    return evaluate('!!document.activeElement?.closest(".monaco-editor")')
  }, 'a focused Monaco input at its final layout position')
  const end = process.platform === 'darwin'
    ? { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40, modifiers: 4 }
    : { key: 'End', code: 'End', windowsVirtualKeyCode: 35, modifiers: 2 }
  await call('Input.dispatchKeyEvent', { type: 'keyDown', ...end })
  await call('Input.dispatchKeyEvent', { type: 'keyUp', ...end })
  await call('Input.insertText', { text: text.replaceAll('\r\n', '\n') })
}

const button = label => `Array.from(document.querySelectorAll("button")).find(button => button.textContent.trim() === ${JSON.stringify(label)})`
const save = button('保存')
const checkRecovery = modes.includes('--recovery')

async function saveDocument(evaluate, text) {
  await evaluate(`(${save}).click()`)
  await until(() => evaluate(`(${save}).disabled && document.querySelector('.studio-status').textContent.includes('已保存')`),
    'the save to complete')
  assert.equal(await readFile(filename, 'utf8'), text)
}

async function waitForVisibleFixture(evaluate, source, description) {
  const expected = source.replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/)
  await until(async () => {
    // Monaco emits one .view-line per visual row. A narrow window can wrap a
    // dialogue across rows, but each source line must still end at a row boundary.
    const rows = await evaluate(
      'Array.from(document.querySelectorAll(".monaco-editor .view-line"), row => row.textContent)',
    )
    let index = 0
    return expected.every(line => {
      let rendered = ''
      while (index < rows.length && rendered.length < line.length) {
        rendered += rows[index++].replaceAll('\u00a0', ' ')
      }
      return rendered === line
    })
  }, description)
}

async function withWindowsFileInUse(action, { file = filename, exclusive = false } = {}) {
  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const hold = `
    $ErrorActionPreference = 'Stop'
    $stream = [IO.File]::Open($env:CAESURA_STUDIO_SMOKE_FILE, 'Open', 'Read', $env:CAESURA_STUDIO_SMOKE_SHARE)
    try {
      [Console]::WriteLine('locked')
      [void][Console]::ReadLine()
    } finally { $stream.Dispose() }
  `
  const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-Command', hold], {
    env: { ...process.env, CAESURA_STUDIO_SMOKE_FILE: file, CAESURA_STUDIO_SMOKE_SHARE: exclusive ? 'None' : 'ReadWrite' },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stderr = ''
  let pipeError
  child.stdin.on('error', error => { pipeError = error })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  const closed = new Promise((resolve, reject) => {
    child.once('close', resolve)
    child.once('error', reject)
  })
  const ready = new Promise(resolve => {
    let stdout = ''
    child.stdout.setEncoding('utf8').on('data', chunk => {
      stdout += chunk
      if (stdout.includes('\n')) resolve(stdout.trim())
    })
  })
  try {
    assert.equal(await Promise.race([ready, closed, pause(5000, 'timeout', { ref: false })]),
      'locked', 'The test file handle must deny replacement before saving')
    await action()
  } finally {
    child.stdin.end()
    const outcome = await Promise.race([closed, pause(5000, 'timeout', { ref: false })])
    if (outcome === 'timeout') {
      child.kill()
      const killed = await Promise.race([closed, pause(5000, 'timeout', { ref: false })])
      assert.notEqual(killed, 'timeout', 'The owned file handle helper did not exit after termination')
    }
    assert.equal(outcome, 0, 'The file handle must close before the save retry. ' + stderr)
    if (pipeError) throw pipeError
  }
}

if (!checkRecovery || upgradeFrom) {
  await withStudio('save', async (context) => {
    await appendSource(context, inserted)
    const { evaluate } = context
    await until(() => evaluate('!(' + save + ').disabled'), 'the file to become dirty')
    await saveDocument(evaluate, original + inserted)
  }, upgradeFrom && path.resolve(upgradeFrom))

  async function verifySavedDialogue({ evaluate }) {
    await waitForVisibleFixture(evaluate, original + inserted, 'the saved dialogue in the reopened editor')
    assert.equal(await readFile(filename, 'utf8'), original + inserted)
  }
  if (upgradeFrom) {
    const backup = path.join(evidenceDirectory, 'prior-profile')
    const inventory = await snapshotSettings(profile, backup)
    await writeFile(path.join(evidenceDirectory, 'prior-profile.sha256.json'), JSON.stringify(inventory, null, 2))
    if (checkRecovery) {
      const restored = path.join(evidenceDirectory, 'restored-profile')
      await withStudio('upgrade-abrupt-exit', verifySavedDialogue, executable, true)
      assert.equal(await readFile(filename, 'utf8'), original + inserted)
      assert.deepEqual(await snapshotSettings(backup, restored), inventory)
      await withStudio('restore-prior-profile', verifySavedDialogue, path.resolve(upgradeFrom), false, restored)
      console.log('Restored the verified pre-upgrade profile to a fresh directory after interrupting the new application.')
    }
  }
  await withStudio('reopen', verifySavedDialogue)
  if (upgradeFrom) {
    await withStudio('rollback', verifySavedDialogue, path.resolve(upgradeFrom))
    // The previous release only understands .ks. The new one must open a
    // separate .Ksn copy, including after interruption and rollback.
    project = selected + '-Ksn'
    filename = path.join(project, 'story.Ksn')
    assert.equal(await readFile(legacyFile, 'utf8'), original + inserted)
    assert.equal(await readFile(filename, 'utf8'), original + inserted)
    assert.equal(JSON.parse(await readFile(path.join(project, 'caesura.project.json'), 'utf8')).entry, 'story.Ksn')
    assert.deepEqual((await readdir(evidenceDirectory)).filter(name => name.startsWith(path.basename(selected) + '-')), [path.basename(project)])
    console.log('The previous application reopened the unchanged original. The new application opened its migrated .Ksn copy.')
  }
  console.log('Studio package completed real Monaco edit, save and reopen in', evidenceDirectory)
}

if (modes.includes('--mcp')) {
  const { studioUI } = await import('../editor/electron/authoring.smoke.mjs')
  await withStudio('agent-config', async ui => {
    const { call, evaluate } = ui
    const { shortcut, key, wait, shown, capture } = studioUI(ui, until, evidenceDirectory)
    await shortcut('P', true)
    await wait('.studio-quick-field input')
    await call('Input.insertText', { text: 'MCP' })
    await shown('.studio-quick [aria-selected="true"]', 'MCP')
    await key('Enter', 'Enter', 13)
    await wait('.studio-mcp[open]')
    const settings = '.studio-mcp-options select'
    const clients = await evaluate('Array.from(document.querySelector("' + settings + '").options, o => o.value)')
    assert.deepEqual(clients, ['codex', 'cursor', 'vscode', 'claude', 'gemini', 'opencode', 'opencode-v1',
      'cline', 'roo', 'windsurf', 'json'])
    const choose = async (which, value) => evaluate('(() => {const el=document.querySelectorAll("' + settings + '")[' +
      which + ']; el.value=' + JSON.stringify(value) + '; el.dispatchEvent(new Event("change",{bubbles:true}));})()')
    let previous
    let program
    async function config(client, write = false) {
      const text = await until(async () => {
        const current = await evaluate('document.querySelector(".studio-mcp textarea")?.value')
        return current && current !== previous ? current : null
      }, 'configuration for ' + client)
      previous = text
      const mode = await evaluate('document.querySelectorAll("' + settings + '")[1].value')
      assert.equal(mode, write ? 'write' : 'read')
      let command, args
      if (client === 'codex') {
        const lines = text.trim().split(/\r?\n/)
        assert.equal(lines[0], '[mcp_servers.caesura]')
        command = JSON.parse(lines[1].split(' = ').slice(1).join(' = '))
        args = JSON.parse(lines[2].split(' = ').slice(1).join(' = '))
      } else {
        const parsed = JSON.parse(text)
        if (client.startsWith('opencode')) {
          const servers = client === 'opencode' ? parsed.mcp.servers : parsed.mcp
          ;[command, ...args] = servers.caesura.command
        } else {
          const servers = client === 'vscode' ? parsed.servers : parsed.mcpServers
          ;({ command, args } = servers.caesura)
        }
      }
      assert.ok(path.isAbsolute(command))
      assert.match(path.basename(command), /^CaesuraAmeKAG(?:\.exe)?$/)
      assert.equal(path.basename(path.dirname(command)), 'engine')
      assert.ok((await stat(command)).isFile())
      assert.equal(program ?? command, command)
      program = command
      assert.equal(args[0], '--mcp')
      assert.equal(path.relative(project, args[1]), '')
      assert.deepEqual(args.slice(2), write ? ['--write'] : [])
    }
    await config('codex')
    await capture('agent-config-read')
    await choose(1, 'write')
    await config('codex', true)
    await capture('agent-config-write')
    for (const client of clients.slice(1)) {
      // Several JSON clients produce byte-identical snippets. Switch through
      // Codex to ensure the awaited response always belongs to the new client.
      if (client !== 'cursor') {
        await choose(0, 'codex')
        await config('codex')
      }
      await choose(0, client)
      await config(client)
    }
    await key('Escape', 'Escape', 27)
    await until(() => evaluate('!document.querySelector(".studio-mcp")'), 'the MCP dialog to close')
    assert.equal(await readFile(filename, 'utf8'), original + inserted)
    console.log('Verified 11 agent configurations, exact engine and project paths, read-only default and permission reset.')
  })
}

if (modes.includes('--launcher')) {
  const { verifyLauncher } = await import('../editor/electron/launcher.smoke.mjs')
  const saved = checkRecovery && !upgradeFrom ? original : original + inserted
  await withStudio('launch-center', async context => {
    // Monaco can briefly paint only the last line while restoring the cursor.
    // Take the appearance baseline only after the whole short fixture is visible.
    await waitForVisibleFixture(context.evaluate, saved, 'all reopened fixture lines before switching appearance')
    await verifyLauncher(context, evidenceDirectory, until)
  })
  assert.equal(await readFile(filename, 'utf8'), saved)
}

if (checkRecovery) {
  const before = await readFile(filename, 'utf8')
  const draftLine = '[ch name="旁白" text="突然退出前的草稿 🌾"]\r\n'
  const externalBeforeReopen = before + '[ch name="旁白" text="退出后由外部编辑器保存"]\r\n'
  const externalBeforeSave = before + '[ch name="旁白" text="重新打开后的外部修改"]\r\n'
  const draftText = before + draftLine
  const drafts = path.join(evidenceDirectory, 'profile', 'drafts')
  let draftFile
  await withStudio('recovery-abrupt-exit', async (context) => {
    await appendSource(context, draftLine)
    await until(async () => {
      try {
        const journal = createHash('sha256').update('story.Ksn').digest('hex') + '.json'
        for (const projectId of await readdir(drafts)) {
          const dir = path.join(drafts, projectId)
          if (!(await readdir(dir)).includes(journal)) continue
          const candidate = path.join(dir, journal)
          const draft = JSON.parse(await readFile(candidate, 'utf8'))
          if (draft.path !== 'story.Ksn' || draft.text !== draftText) continue
          draftFile = candidate
          return true
        }
        return false
      } catch (error) {
        if (error.code === 'ENOENT') return false
        throw error
      }
    }, 'the durable Monaco draft')
    assert.equal(await readFile(filename, 'utf8'), before)
    await copyFile(draftFile, path.join(evidenceDirectory, 'journal-before-crash.json'))
    const mode = (await stat(filename)).mode & 0o777
    await chmod(filename, mode & ~0o222)
    try {
      await context.evaluate(`(${save}).click()`)
      await until(() => context.evaluate('document.body.innerText.includes("The file is read-only.")'),
        'the read-only save rejection')
      assert.equal(await readFile(filename, 'utf8'), before)
      assert.equal(JSON.parse(await readFile(draftFile, 'utf8')).text, draftText)
    } finally {
      await chmod(filename, mode)
    }
  }, executable, true)
  await writeFile(filename, externalBeforeReopen)
  await withStudio('recovery-conflict', async ({ evaluate, call }) => {
    await until(() => evaluate(`Boolean(${button('恢复草稿')})`), 'the recovery prompt')
    const compare = async (disk, local) => {
      await until(() => evaluate(`(() => {
        const versions = document.querySelectorAll('.studio-review pre')
        return versions.length === 2 && versions[0].textContent.includes(${JSON.stringify(disk)})
          && versions[1].textContent.includes(${JSON.stringify(local)})
      })()`), 'the two distinct versions')
    }
    await compare('退出后由外部编辑器保存', '突然退出前的草稿')
    await evaluate(`(${button('恢复草稿')}).click()`)
    await until(() => evaluate(`!(${save}).disabled`), 'the recovered dirty document')
    assert.equal(await readFile(filename, 'utf8'), externalBeforeReopen)
    await writeFile(filename, externalBeforeSave)
    await evaluate(`(${save}).click()`)
    await compare('重新打开后的外部修改', '突然退出前的草稿')
    const screenshot = await call('Page.captureScreenshot', { format: 'png' })
    await writeFile(path.join(evidenceDirectory, 'recovery-versions.png'), Buffer.from(screenshot.data, 'base64'))
    assert.equal(await readFile(filename, 'utf8'), externalBeforeSave)
    await evaluate(`(${button('保留我的内容')}).click()`)
    await until(() => evaluate(`!(${save}).disabled`), 'an explicit decision on the conflict')
    assert.equal(await readFile(filename, 'utf8'), externalBeforeSave)
    if (process.platform === 'win32') {
      await withWindowsFileInUse(async () => {
        await evaluate(`(${save}).click()`)
        await until(() => evaluate('document.body.innerText.includes("The document could not be replaced.")'),
          'the Windows sharing-mode replacement failure')
        assert.equal(await readFile(filename, 'utf8'), externalBeforeSave)
        assert.equal(JSON.parse(await readFile(draftFile, 'utf8')).text, draftText)
        assert.equal(await evaluate(`!(${save}).disabled`), true)
        const failure = await call('Page.captureScreenshot', { format: 'png' })
        await writeFile(path.join(evidenceDirectory, 'recovery-write-failure.png'), Buffer.from(failure.data, 'base64'))
      })
    }
    await saveDocument(evaluate, draftText)
    await until(async () => {
      try { await access(draftFile); return false }
      catch (error) { if (error.code === 'ENOENT') return true; throw error }
    }, 'the saved draft journal to clear')
  })
  await withStudio('recovery-cold-reopen', async ({ evaluate }) => {
    await until(() => evaluate('document.querySelector(".monaco-editor").textContent.includes("突然退出前的草稿")'),
      'the saved draft in the newly started editor')
    assert.equal(await evaluate(`Boolean(${button('恢复草稿')})`), false)
    assert.equal(await readFile(filename, 'utf8'), draftText)
  })
  console.log('Studio package recovered an abrupt exit, protected an external edit, and reopened the explicitly saved draft.')

  if (process.platform === 'win32') {
    // Lock the second draft *after* project inventory, when opening a chapter
    // can fail independently of the project-level recovery check.
    const chapter = '第二章.Ksn'
    const chapterFile = path.join(project, chapter)
    const openChapter = `document.querySelector('.studio-tree-open[title="${chapter}"]')`
    const activeChapter = `document.querySelector('.studio-tree-open[aria-current="page"]')?.title`
    const journal = path.join(path.dirname(draftFile), createHash('sha256').update(chapter).digest('hex') + '.json')
    const pending = original + draftLine
    await writeFile(chapterFile, original)
    await withStudio('draft-lock-prepare', async context => {
      await until(() => context.evaluate(`Boolean(${openChapter})`), 'the second chapter in the explorer')
      await context.evaluate(`${openChapter}.click()`)
      await until(async () => await context.evaluate(activeChapter) === chapter, 'the second chapter selected')
      await waitForVisibleFixture(context.evaluate, original, 'the second chapter text')
      await appendSource(context, draftLine)
      await until(async () => {
        const raw = await readFile(journal, 'utf8').catch(error => {
          if (error.code !== 'ENOENT') throw error
        })
        return raw && JSON.parse(raw).text === pending
      }, 'the second chapter journal')
    }, executable, true)
    const bytes = await readFile(journal)
    await withStudio('draft-lock-retry', async ({ evaluate, call }) => {
      await waitForVisibleFixture(evaluate, draftText, 'the active first chapter')
      await withWindowsFileInUse(async () => {
        await evaluate(`${openChapter}.click()`)
        await until(() => evaluate('!!document.querySelector(".studio-message[role=alert]")'), 'the read failure')
        assert.equal(await evaluate(`Boolean(${button('重试读取')})`), true, 'Retry must reload the unread draft')
        assert.equal(await evaluate(activeChapter), 'story.Ksn')
        const image = await call('Page.captureScreenshot', {format:'png'})
        await writeFile(path.join(evidenceDirectory, 'draft-lock-blocked.png'), Buffer.from(image.data, 'base64'))
      }, {file:journal, exclusive:true})
      await evaluate(`(${button('重试读取')}).click()`)
      await until(() => evaluate(`Boolean(${button('恢复草稿')})`), 'the recovered second chapter')
      assert.deepEqual(await readFile(journal), bytes)
      assert.equal(await readFile(chapterFile, 'utf8'), original)
      await evaluate(`(${button('恢复草稿')}).click()`)
      await until(() => evaluate(`!(${save}).disabled`), 'the recovered chapter ready to save')
      await evaluate(`(${save}).click()`)
      await until(async () => {
        try { await lstat(journal); return false }
        catch (error) { if (error.code !== 'ENOENT') throw error }
        return true
      }, 'removal of the saved second chapter journal')
      assert.equal(await readFile(chapterFile, 'utf8'), pending)
    })
    assert.equal(await readFile(filename, 'utf8'), draftText)
    console.log('An exclusive Windows lock could not replace an unread draft. Retry recovered the exact second chapter.')
  }
}

if (modes.includes('--workbench-launch')) {
  await withStudio('workbench-launch', async ({ evaluate }) => {
    const launch = '(' + button('外部编辑器') + ' || ' + button('专业工作区') + ')'
    await until(() => evaluate(`Boolean(${launch}) && !(${launch}).disabled`), 'the bundled workbench action')
    await evaluate(`(${launch}).click()`)
    await until(() => evaluate('document.body.innerText.includes("专业工作区已启动")'), 'the workbench process')
    const storage = path.join(evidenceDirectory, 'profile', 'advanced-workbench', 'user-data', 'User', 'workspaceStorage')
    await until(async () => {
      for (const item of await readdir(storage).catch(() => [])) {
        const metadata = await readFile(path.join(storage, item, 'workspace.json'), 'utf8').catch(() => '')
        if (metadata) {
          const folder = JSON.parse(metadata).folder
          if (folder && path.relative(fileURLToPath(folder), project) === '') return true
        }
      }
      return false
    }, 'the workbench opening the selected local project')
    await writeFile(path.join(project, 'new-chapter.Ksn'), '*next\n[end]\n')
    await writeFile(filename, '*start\n[ch text="从专业工作区保存"]\n[end]\n')
    await evaluate('window.dispatchEvent(new Event("focus"))')
    await until(() => evaluate(`Array.from(document.querySelectorAll('.studio-tree-open')).some(file =>
      file.title === 'new-chapter.Ksn') && Array.from(document.querySelectorAll('.monaco-editor .view-line')).some(
        line => line.textContent.includes('从专业工作区保存'))`), 'external chapter and saved dialogue refresh')
    console.log('Studio launched Code-OSS for the selected project using the packaged entry point.')
  })
}

if (modes.includes('--composition')) {
  const { verifyComposition } = await import('../editor/electron/authoring.smoke.mjs')
  await verifyComposition({ filename, evidenceDirectory, withStudio, until })
}

if (modes.includes('--tasks')) {
  const { verifyTasks } = await import('../editor/electron/authoring.smoke.mjs')
  await verifyTasks({ project, filename, evidenceDirectory, withStudio, until })
}

if (modes.includes('--split')) {
  const { verifyGroups } = await import('../editor/electron/authoring.smoke.mjs')
  await verifyGroups({ project, filename, evidenceDirectory, withStudio, until })
}

if (modes.includes('--win-terminal')) {
  assert.equal(process.platform, 'win32')
  const { verifyWindowsTerminal } = await import('../editor/electron/authoring.smoke.mjs')
  await verifyWindowsTerminal({ project, evidenceDirectory, withStudio, until })
}

if (modes.includes('--authoring')) {
  const { verifyAuthoring } = await import('../editor/electron/authoring.smoke.mjs')
  await verifyAuthoring({ project, filename, evidenceDirectory, withStudio, until })
}

if (modes.includes('--inline')) {
  const { verifyInline } = await import('../editor/electron/authoring.smoke.mjs')
  await verifyInline({ project, filename, evidenceDirectory, withStudio, until })
}

if (modes.includes('--language')) {
  const { verifyLanguage } = await import('../editor/electron/integrated.smoke.mjs')
  await verifyLanguage({ project, filename, evidenceDirectory, withStudio, until, saveDocument })
}

if (modes.includes('--integrated')) {
  const { verifyIntegrated } = await import('../editor/electron/integrated.smoke.mjs')
  await verifyIntegrated({ project, filename, evidenceDirectory, withStudio, until, saveDocument })
}

if (modes.includes('--workbench')) {
  // Other modes can leave a debug fixture with comments above *start.
  // This test explicitly opens story:1 and checks that exact line.
  await writeFile(filename, original + inserted)
  const chapter = '篇章/chapter02.Ksn'
  const unopened = '篇章/chapter03.Ksn'
  const chapterText = '*turn\r\n[ch text="展开旧地图"]\r\n[end]\r\n'
  const searchNeedle = '旧书钥匙🌙'
  await mkdir(path.join(project, '篇章'))
  await writeFile(path.join(project, chapter), chapterText)
  await writeFile(path.join(project, unopened), `[ch text="${searchNeedle}"]\r\n[end]\r\n`)
  const modifier = process.platform === 'darwin' ? 4 : 2
  const divider = 'document.querySelector(\'[aria-label="调整左侧栏宽度"]\')'
  const paletteInput = 'document.querySelector(".studio-quick-field input")'
  let navigatorWidth

  async function press(call, key, code, windowsVirtualKeyCode, modifiers = 0) {
    const event = { key, code, windowsVirtualKeyCode, modifiers }
    await call('Input.dispatchKeyEvent', { ...event, type: 'keyDown' })
    await call('Input.dispatchKeyEvent', { ...event, type: 'keyUp' })
  }

  async function capture(call, name) {
    const screenshot = await call('Page.captureScreenshot', { format: 'png' })
    await writeFile(path.join(evidenceDirectory, name + '.png'), Buffer.from(screenshot.data, 'base64'))
  }

  await withStudio('workbench', async ({ call, evaluate }) => {
    await press(call, 'p', 'KeyP', 80, modifier)
    await until(() => evaluate(`document.activeElement === ${paletteInput}`), 'quick open focus')
    await call('Input.insertText', { text: 'chpt2:2' })
    await until(() => evaluate('document.querySelector(".studio-quick [aria-selected=true]")?.innerText.includes("chapter02.Ksn")'), 'the fuzzy match')
    await capture(call, 'workbench-quick-open')
    await press(call, 'Enter', 'Enter', 13)
    await until(() => atEditorLine(evaluate, '展开旧地图'), 'quick open at line 2')
    assert.equal(await evaluate(`document.querySelector('.studio-tree-open[aria-current="page"]').title`), chapter)

    await press(call, 'O', 'KeyO', 79, modifier | 8)
    await until(() => evaluate('document.querySelector(".studio-quick [aria-selected=true]")?.innerText.includes("turn")'), 'the KAG scene label')
    await press(call, 'Enter', 'Enter', 13)
    await until(() => atEditorLine(evaluate, '*turn'), 'navigation to the actual KAG label')

    await press(call, 'p', 'KeyP', 80, modifier)
    await until(() => evaluate(`document.activeElement === ${paletteInput}`), 'quick open before switching tabs')
    await call('Input.insertText', { text: 'story:1' })
    await press(call, 'Enter', 'Enter', 13)
    await until(() => atEditorLine(evaluate, '*start'), 'switch to the existing story tab')
    await press(call, 'p', 'KeyP', 80, modifier)
    await until(() => evaluate(`document.activeElement === ${paletteInput}`), 'quick open for a previously viewed tab')
    await call('Input.insertText', { text: 'chpt2:2' })
    await press(call, 'Enter', 'Enter', 13)
    await until(() => atEditorLine(evaluate, '展开旧地图'), 'exact navigation after restoring a tab view state')

    await appendSource({ call, evaluate }, `; ${searchNeedle}\r\n`)
    await press(call, 'F', 'KeyF', 70, modifier | 8)
    await until(() => evaluate('document.activeElement?.classList.contains("studio-search-input")'), 'project search focus')
    await call('Input.insertText', { text: searchNeedle })
    await until(() => evaluate('document.querySelectorAll(".studio-search-match").length === 2'), 'matches in the unsaved buffer and unopened file')
    await capture(call, 'workbench-project-search')
    const result = `Array.from(document.querySelectorAll('.studio-search-result')).find(button => button.getAttribute('aria-label')?.startsWith(${JSON.stringify(unopened + ':')}))`
    await evaluate(`(${result}).click()`)
    await until(() => atEditorLine(evaluate, searchNeedle), 'navigation to the unopened search result')
    assert.equal(await readFile(path.join(project, chapter), 'utf8'), chapterText, 'Searching must not save a dirty draft')

    await press(call, 'F1', 'F1', 112)
    await until(() => evaluate(`document.activeElement === ${paletteInput}`), 'the command palette')
    assert.equal(await evaluate(`Array.from(document.querySelectorAll('.quick-input-widget')).some(widget => widget.getClientRects().length > 0)`), false,
      'Only the Studio command palette should open over Monaco')
    await call('Input.insertText', { text: '保存全部' })
    await press(call, 'Enter', 'Enter', 13)
    await until(async () => (await readFile(path.join(project, chapter), 'utf8')).includes(searchNeedle), 'save all via the palette')

    navigatorWidth = await evaluate(`Number(${divider}.getAttribute('aria-valuenow'))`)
    await evaluate(`${divider}.focus()`)
    await press(call, 'ArrowRight', 'ArrowRight', 39)
    await until(() => evaluate(`Number(${divider}.getAttribute('aria-valuenow')) > ${navigatorWidth}`), 'keyboard-adjusted navigator width')
    navigatorWidth = await evaluate(`Number(${divider}.getAttribute('aria-valuenow'))`)
    await call('Emulation.setDeviceMetricsOverride', { width: 960, height: 600, deviceScaleFactor: 1, mobile: false })
    await until(() => evaluate('document.querySelector(".studio-editor").clientWidth >= 300 && document.documentElement.scrollWidth === innerWidth'), 'compact workbench layout')
    assert.ok(await evaluate(`(() => {
      const bar = document.querySelector('nav.studio-toolbar')
      return bar && bar.scrollWidth <= bar.clientWidth + 1 && bar.clientHeight <= 44 &&
        Array.from(bar.querySelectorAll('button')).every(b => b.title && b.ariaLabel)
    })()`), 'compact workbench actions must fit one row and retain keyboard and hover labels')
    await evaluate(`${divider}.focus()`)
    await press(call, 'End', 'End', 35)
    const compactWidth = await evaluate(`Number(${divider}.getAttribute('aria-valuemax'))`)
    await until(() => evaluate(`Number(${divider}.getAttribute('aria-valuenow')) === ${compactWidth} && document.querySelector('#studio-navigator').clientWidth === ${compactWidth}`),
      'compact pane width matches its accessible value')
    await press(call, 'ArrowLeft', 'ArrowLeft', 37)
    await until(() => evaluate(`Number(${divider}.getAttribute('aria-valuenow')) < ${compactWidth}`), 'single-key shrink from the compact maximum')
    await until(() => evaluate(`(() => {
      const tabs = document.querySelector('.studio-tabs').getBoundingClientRect()
      const active = document.querySelector('.studio-tab[data-active=true]').getBoundingClientRect()
      return active.left >= tabs.left - 1 && active.right <= tabs.right + 1
    })()`), 'active tab stays visible at the compact width')
    await capture(call, 'workbench-compact')
    await call('Emulation.clearDeviceMetricsOverride')
    navigatorWidth = await evaluate(`Number(${divider}.getAttribute('aria-valuenow'))`)
    await press(call, 'b', 'KeyB', 66, modifier)
    await until(() => evaluate('document.querySelector("#studio-navigator").hidden'), 'the collapsed navigator')
  })

  await withStudio('workbench-reopen', async ({ call, evaluate }) => {
    assert.equal(await evaluate('document.querySelector("#studio-navigator").hidden'), true)
    await press(call, 'b', 'KeyB', 66, modifier)
    await until(() => evaluate(`Number(${divider}.getAttribute('aria-valuenow')) === ${navigatorWidth}`), 'the persisted navigator width')
  })
}

if (modes.includes('--visual')) {
  await writeFile(filename, '*start\n[end]\n')
  await withStudio('visual', async ({ evaluate }) => {
    const panel = 'document.querySelector(".studio-composer")'
    const submit = panel + '.querySelector("button[type=submit]")'
    const choose = async (selector, value) => {
      await until(() => evaluate(`(() => {
        const el = ${selector}
        if (!el || !Array.from(el.options).some(option => option.value === ${JSON.stringify(value)})) return false
        el.value = ${JSON.stringify(value)}
        el.dispatchEvent(new Event("change", { bubbles: true }))
        return true
      })()`), 'option ' + value)
    }
    const field = name => panel + '.querySelector("[name=' + name + ']")'
    const fill = async (name, value) => {
      const selector = field(name)
      await until(() => evaluate(`Boolean(${selector})`), 'input ' + name)
      await evaluate(`${selector}.value = ${JSON.stringify(value)}`)
    }
    const insert = async () => {
      await until(() => evaluate(`Boolean(${submit} && !${submit}.disabled)`), 'enabled Insert action')
      await evaluate(`${submit}.click()`)
    }
    const action = panel + '.querySelector("label > select")'
    const scene = panel + '.querySelector("form label > select")'
    await choose(action, 'label')
    for (const label of ['forest', 'city']) {
      await fill('label', label)
      await insert()
    }
    await choose(action, 'dialogue')
    const endings = [['*forest', '她说 "走吧"，约定是 \'明天\'。'], ['*city', '街灯亮了。']]
    for (const [label, dialogue] of endings) {
      await choose(scene, label)
      await fill('name', '讲述者')
      await fill('text', dialogue)
      await insert()
    }
    await choose(action, 'choice')
    await choose(scene, '*start')
    await fill('first', '走向森林')
    await fill('second', '进城')
    await choose(field('target1'), '*forest')
    await choose(field('target2'), '*city')
    await insert()
    const save = 'Array.from(document.querySelectorAll("button")).find(button => button.textContent.trim() === "保存")'
    await evaluate(`(${save}).click()`)
    await until(async () => {
      const source = await readFile(filename, 'utf8')
      return source.includes('走向森林') && source.includes('街灯亮了。') && source.includes(endings[0][1])
    }, 'two authored branches on disk')
    const source = await readFile(filename, 'utf8')
    assert.ok(source.indexOf('[select]') < source.indexOf('*forest\n'), 'Choice precedes both endings')
    assert.ok(source.match(/\[sel\b/gu)?.length === 2, 'Choice has two edges')
  })
  console.log('Studio package authored and saved two distinct endings through visual controls.')
  const media = await prepareMediaFixture(project)
  await withStudio('media', context => verifyMediaFixture(context, media, until))
  console.log('Studio package displayed its project image and streamed its project audio.')
}

if (modes.includes('--canvas')) {
  const source = '*start\n[csp name="Aina" x=210 y=170 storage="assets/fg/girl_uniform.png"]\n[ch text="画布定位"]\n[p]\n[end]\n'
  await writeFile(filename, source)
  await withStudio('canvas', async ({ call, evaluate }) => {
    await call('Page.bringToFront')
    await call('Emulation.setFocusEmulationEnabled', { enabled: true })
    const button = label => `Array.from(document.querySelectorAll("button")).find(button => button.textContent.trim() === ${JSON.stringify(label)})`
    await until(() => evaluate(`(${button('查看引擎画面')})?.disabled === false`), 'the engine frame command to become available')
    await evaluate(`(${button('查看引擎画面')}).click()`)
    const point = await until(() => evaluate(`(() => {
      const marker = document.querySelector('.studio-frame-anchor[data-editable=true][aria-label="移动 Aina · 图层 0"]')
      if (!marker) return null
      const rect = marker.getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    })()`), 'the engine-linked sprite anchor')
    await call('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 })
    const destination = { x: point.x + 72, y: point.y + 36 }
    await call('Input.dispatchMouseEvent', { ...destination, type: 'mouseMoved', button: 'left', buttons: 1 })
    await call('Input.dispatchMouseEvent', { ...destination, type: 'mouseReleased', button: 'left', clickCount: 1 })
    await until(() => evaluate(`(() => {
      const review = document.querySelector('.studio-edit-review')
      return review?.innerText.includes('1 份文稿 · 2 处更改')
        && !!review.querySelector('button.studio-primary:enabled')
    })()`), 'review of both coordinates in one script')
    assert.equal(await readFile(filename, 'utf8'), source)
    await evaluate('document.querySelector(".studio-edit-review button.studio-primary").click()')
    await until(() => evaluate(`!(${button('保存')}).disabled`), 'two unsaved coordinate edits')
    assert.equal(await readFile(filename, 'utf8'), source)
    await evaluate(`(${button('保存')}).click()`)
    const changed = await until(async () => {
      const content = await readFile(filename, 'utf8')
      return content !== source && content
    }, 'the moved sprite coordinates on disk')
    assert.equal(changed.replace(/x=\d+ y=\d+/u, 'x=210 y=170'), source)
    const [, x, y] = changed.match(/x=(\d+) y=(\d+)/u)
    assert.ok(Number(x) > 210 && Number(y) > 170, 'the sprite moved down and right')
  })
  console.log('Studio package dragged a live engine layer and saved both coordinates in one edit.')
}

if (modes.includes('--assets')) {
  const media = await prepareMediaFixture(project)
  const originalText = `*start\n[bg storage="${media.image}"]\n[ch text="背景测试"]\n[p]\n[end]\n`
  await writeFile(filename, originalText)
  await withStudio('rename', async ({ evaluate }) => {
    const button = label => `Array.from(document.querySelectorAll("button")).find(button => button.textContent.trim() === ${JSON.stringify(label)})`
    const press = async label => {
      const expression = button(label)
      await until(() => evaluate(`Boolean((${expression}) && !(${expression}).disabled)`), label)
      await evaluate(`(${expression}).click()`)
    }
    await evaluate(`(() => {
      const action = document.querySelector(".studio-composer > label select")
      action.value = "bg"
      action.dispatchEvent(new Event("change", { bubbles: true }))
    })()`)
    await until(() => evaluate(`(() => {
      const select = document.querySelector(".studio-composer select[name=asset]")
      if (!select || !Array.from(select.options).some(option => option.value === ${JSON.stringify(media.image)})) return false
      select.value = ${JSON.stringify(media.image)}
      select.dispatchEvent(new Event("change", { bubbles: true }))
      return true
    })()`), 'the original asset selector')
    await press('素材引用')
    await until(() => evaluate('document.querySelector("[role=dialog]")?.innerText.includes("1 条静态引用")'), 'the exact source reference')
    await evaluate(`(() => {
      const field = document.querySelector("[role=dialog] input")
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, "新背景.png")
      field.dispatchEvent(new Event("input", { bubbles: true }))
    })()`)
    await press('预览重命名')
    await press('应用已审阅重命名')
    await until(async () => (await readFile(filename, 'utf8')) === originalText.replace(media.image, 'assets/bg/新背景.png'),
      'the exact script rewrite')
    await access(path.join(project, 'assets/bg/新背景.png'))
    await assert.rejects(access(path.join(project, media.image)), { code: 'ENOENT' })
  })
  await writeFile(filename, originalText.replace(media.image, 'assets/bg/缺失背景.png'))
  await withStudio('diagnostics', async ({ evaluate }) => {
    await evaluate('Array.from(document.querySelectorAll("button")).find(b => b.textContent.trim() === "问题检查").click()')
    await until(() => evaluate('document.querySelector("[role=dialog]")?.innerText.includes("缺失背景.png")'),
      'missing asset surfaced in the actual problems panel')
  })
  console.log('Studio package reviewed and applied asset rename and diagnosed a missing project asset.')
}

if (modes.includes('--timeline')) {
  const backgrounds = [
    { file: 'assets/bg/红.png', color: '#c04030' },
    { file: 'assets/bg/蓝.png', color: '#20a0c0' },
  ]
  const first = `[bg storage="${backgrounds[0].file}"]`
  const second = `[bg storage="${backgrounds[1].file}"]`
  const scene = (before, after) => [
    '\uFEFF*start', '; 保留注释 🌙', before, '  ' + after,
    '[ch text="检查演出顺序"]', '[p]', '[end]', '',
  ].join('\r\n')
  const initial = scene(first, second)
  const reordered = scene(second, first)
  const timeline = 'document.querySelector(".studio-timeline")'
  const cueFiles = `Array.from(${timeline}?.querySelectorAll("li .studio-cue-location span") ?? [])
    .slice(0, 2).map(element => element.textContent)`
  const save = 'Array.from(document.querySelectorAll("button")).find(button => button.textContent.trim() === "保存")'
  const preview = 'Array.from(document.querySelectorAll("button")).find(button => button.textContent.trim() === "查看引擎画面")'
  const inOrder = (evaluate, expected) => until(async () => {
    const shown = await evaluate(cueFiles)
    return shown.length === 2 && shown.every((file, index) => file === expected[index].file)
  }, 'the two ordered background cues')
  const readPixel = async (evaluate) => {
    await evaluate(`(${preview}).click()`)
    return until(() => evaluate(`(() => {
      const image = document.querySelector(".studio-frame-stage img")
      if (!image?.complete || !image.naturalWidth) return null
      const canvas = document.createElement("canvas")
      canvas.width = canvas.height = 1
      const context = canvas.getContext("2d")
      context.drawImage(image, Math.floor(image.naturalWidth / 2), Math.floor(image.naturalHeight / 4),
        1, 1, 0, 0, 1, 1)
      return Array.from(context.getImageData(0, 0, 1, 1).data)
    })()`), 'a pixel from the rendered native frame')
  }

  await writeFile(filename, initial)
  await mkdir(path.join(project, 'assets/bg'), { recursive: true })
  await withStudio('timeline', async ({ call, evaluate }) => {
    for (const background of backgrounds) {
      const png = await evaluate(`(() => {
        const canvas = document.createElement("canvas")
        canvas.width = 128
        canvas.height = 72
        const context = canvas.getContext("2d")
        context.fillStyle = ${JSON.stringify(background.color)}
        context.fillRect(0, 0, canvas.width, canvas.height)
        return canvas.toDataURL().split(",")[1]
      })()`)
      await writeFile(path.join(project, background.file), Buffer.from(png, 'base64'))
    }
    await inOrder(evaluate, backgrounds)
    const originalPixel = await readPixel(evaluate)
    assert.ok(originalPixel[2] > originalPixel[0] + 30, 'the initial final background is blue')
    await evaluate('Array.from(document.querySelectorAll(".studio-frame button")).find(button => button.textContent.trim() === "返回编辑器").click()')
    await evaluate(`${timeline}.open = true`)
    const moveDown = index => `${timeline}.querySelectorAll("li")[${index}].querySelector('[aria-label="下移 背景"]')`
    assert.equal(await evaluate(`${moveDown(1)}.disabled`), true, 'a background cannot move past the dialogue')
    const swap = async () => {
      await until(() => evaluate(`!${moveDown(0)}.disabled`), 'the adjacent background move')
      await evaluate(`${moveDown(0)}.click()`)
      await inOrder(evaluate, [...backgrounds].reverse())
    }
    await swap()
    assert.equal(await readFile(filename, 'utf8'), initial, 'reordering does not write before Save')
    assert.equal(await evaluate(`(${preview}).disabled`), true, 'preview requires a saved document')
    await evaluate(`${timeline}.querySelector(".studio-cue-location").click()`)
    await until(() => atEditorLine(evaluate, second), 'timeline navigation to the moved blue background')
    const undo = { key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: process.platform === 'darwin' ? 4 : 2 }
    await call('Input.dispatchKeyEvent', { ...undo, type: 'rawKeyDown' })
    await call('Input.dispatchKeyEvent', { ...undo, type: 'keyUp' })
    await inOrder(evaluate, backgrounds)
    assert.equal(await evaluate(`(${save}).disabled`), true, 'one undo restores both tags')
    await swap()
    await evaluate(`(${save}).click()`)
    await until(async () => (await readFile(filename, 'utf8')) === reordered, 'the reordered source with unchanged BOM, CRLF and comment')
    await until(() => evaluate(`!(${preview}).disabled`), 'the saved frame action')
    const savedPixel = await readPixel(evaluate)
    assert.ok(savedPixel[0] > savedPixel[2] + 30, 'the saved final background is red')
    await writeFile(path.join(evidenceDirectory, 'timeline-pixels.json'), JSON.stringify({ originalPixel, savedPixel }))
  })
  await withStudio('timeline-reopen', async ({ evaluate }) => {
    await inOrder(evaluate, [...backgrounds].reverse())
    assert.equal(await readFile(filename, 'utf8'), reordered)
    const pixel = await readPixel(evaluate)
    assert.ok(pixel[0] > pixel[2] + 30, 'the reopened project renders the saved red background')
  })
  console.log('Studio reordered adjacent cues, undid the single edit, and rendered the saved order after reopening.')
}

async function verifyGraphRetarget(name, initial, expected, verifyUndo = false) {
  await writeFile(filename, initial)
  await withStudio(name, async ({ evaluate, call }) => {
    await evaluate(`(${button('剧情图')}).click()`)
    const node = label => `Array.from(document.querySelectorAll(".studio-graph-board button")).find(
      candidate => candidate.querySelector("strong")?.textContent === ${JSON.stringify(label)})`
    const selectNode = async (label) => {
      await until(() => evaluate(`Boolean(${node(label)})`), 'the graph scene ' + label)
      await evaluate(`(${node(label)}).click()`)
    }
    const link = target => `Array.from(document.querySelectorAll(".studio-graph-link")).find(
      candidate => candidate.textContent.includes(${JSON.stringify(target)}))`
    await selectNode('*dynamic')
    await until(() => evaluate(`(${link('$f.route')})?.textContent.includes("运行时确定")`),
      'the runtime-dependent target')
    assert.equal(await evaluate(`Boolean((${link('$f.route')}).querySelector("form"))`), false)
    await selectNode('*start')
    const literal = link('跳转 → *left')
    const changed = link('跳转 → *right')
    const retarget = async () => {
      await until(() => evaluate(`Boolean((${literal})?.querySelector("form button[type=submit]:enabled"))`),
        'the editable graph connection')
      await evaluate(`(() => {
        const form = (${literal}).querySelector("form")
        form.querySelector("select").value = "*right"
        form.querySelector("button[type=submit]:enabled").click()
      })()`)
      await until(() => evaluate(`Boolean(${changed})`), 'the updated graph connection')
      assert.equal(await readFile(filename, 'utf8'), initial, 'graph changes wait for Save')
      await evaluate(`(${changed}).querySelector("button").click()`)
      await until(() => atEditorLine(evaluate, '[jump target="*right"]'), 'graph navigation to the updated jump')
    }
    await retarget()
    if (verifyUndo) {
      const undo = { key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: process.platform === 'darwin' ? 4 : 2 }
      await call('Input.dispatchKeyEvent', { ...undo, type: 'rawKeyDown' })
      await call('Input.dispatchKeyEvent', { ...undo, type: 'keyUp' })
      await until(() => evaluate(`(${save}).disabled && Array.from(document.querySelectorAll(".monaco-editor .view-line"))
        .some(line => line.textContent.replaceAll(String.fromCharCode(160), " ").trim() === '[jump target="*left"]')`),
        'one undo restores the saved document in Monaco')
      assert.deepEqual(await readFile(filename), Buffer.from(initial, 'utf8'))
      // Navigating to source closes the graph before Monaco receives the shortcut.
      await evaluate(`(${button('剧情图')}).click()`)
      await selectNode('*start')
      await until(() => evaluate(`Boolean(${literal})`), 'the reopened graph reflects the undo')
      await retarget()
    }
    await saveDocument(evaluate, expected)
    assert.deepEqual(await readFile(filename), Buffer.from(expected, 'utf8'))
  })
}

if (modes.includes('--graph')) {
  const initial = [
    '*start', '[jump target="*left"]', '*left', '[ch text="旧路线"]', '[end]',
    '*right', '[ch text="新路线"]', '[end]', '*dynamic', '[jump target="$f.route"]', '[end]', '',
  ].join('\n')
  await verifyGraphRetarget('graph', initial, initial.replace('target="*left"', 'target="*right"'))
  console.log('Studio flagged a dynamic graph target and saved a literal retarget through its exact source range.')
}

if (modes.includes('--legacy-roundtrip')) {
  const prefix = [
    '\uFEFF; 旧版工程 🌙 手稿注释 [jump target="*left"]',
    '[macro legacy_line args="name"]',
    '  [ch text="旧版宏"]',
    '[endmacro]',
    '[iscript]',
    '  local example = \'[jump target="*left"]\' -- Lua 原样保留',
    '[endscript]',
    '*start',
  ]
  const suffix = [
    '*left', '[ch text="旧路线"]', '[end]',
    '*right', '[ch text="新路线"]', '[end]',
    '*dynamic', '[jump target="$f.route"]', '[end]',
    '*plugin_example', '[old_plugin_command payload="用户扩展 🌾"]', '[end]', '',
  ]
  const manuscript = target => [...prefix, `  [jump target="${target}"]`, ...suffix].join('\r\n')
  const initial = manuscript('*left')
  const expected = manuscript('*right')
  await writeFile(path.join(evidenceDirectory, 'legacy-before.Ksn'), initial)
  await verifyGraphRetarget('legacy-graph', initial, expected, true)
  await withStudio('legacy-cold-reopen', async ({ evaluate }) => {
    await until(() => evaluate(`Array.from(document.querySelectorAll(".monaco-editor .view-line")).some(
      line => line.textContent.includes('target="*right"'))`), 'the retargeted jump in the cold editor')
    assert.deepEqual(await readFile(filename), Buffer.from(expected, 'utf8'))
  })
  console.log('Studio retargeted and undid one legacy jump, then saved and cold-reopened without rewriting macro, Lua or unknown command bytes.')
}

if (modes.includes('--linux-export-dialog')) {
  const expectedText = '断网后从桌面 Studio 导出的台词。'
  const fixture = `*start\n[ch name="旁白" text="${expectedText}"]\n[p]\n[end]\n`
  const actions = path.join(evidenceDirectory, 'browser-actions.json')
  const actionBytes = JSON.stringify({ schema: 1, steps: [{ wait: { selector: '.caesura-message', text: expectedText } }] })
  const digest = data => createHash('sha256').update(data).digest('hex')
  const runX11 = promisify(execFile)
  const x11 = (...args) => runX11(xdotool, args, { timeout: 5000 })
  // The driver operates on a private Xvfb display reserved for this test.
  const findDialog = async title => {
    try {
      const { stdout } = await x11('search', '--onlyvisible', '--name', '^' + title + '$')
      const matches = stdout.trim().split('\n')
      assert.equal(matches.length, 1, 'Expected one native folder selector')
      assert.match(matches[0], /^\d+$/u)
      return matches[0]
    } catch (error) {
      if (error.code === 1) return false
      throw error
    }
  }
  const outputs = {}
  await writeFile(filename, fixture)
  await writeFile(actions, actionBytes)
  await withStudio('linux-export-dialog', async ({ evaluate, call }) => {
    for (const { kind, title, launch, suffix } of [
      { kind: 'native', title: '选择游戏导出目录', launch: '导出 Linux 游戏', suffix: '-linux.zip' },
      { kind: 'web', title: '选择 Web 导出目录', launch: '导出 Web 游戏', suffix: '-web.zip' },
    ]) {
      const output = path.join(evidenceDirectory, kind)
      await mkdir(output)
      await until(() => evaluate(`(${button(launch)})?.disabled === false`), launch)
      await evaluate(`(${button(launch)}).click()`)
      const window = await until(() => findDialog(title), title)
      await x11('windowfocus', '--sync', window)
      await x11('key', '--clearmodifiers', 'ctrl+l')
      await x11('type', '--clearmodifiers', '--', output)
      await x11('key', '--clearmodifiers', 'Return')
      const remaining = await findDialog(title)
      if (remaining) {
        assert.equal(remaining, window, 'The original folder selector must remain in focus')
        // GTK can enter the typed directory and keep the dialog open for confirmation.
        const { stdout } = await x11('getwindowgeometry', '--shell', window)
        const width = Number(/^WIDTH=(\d+)$/mu.exec(stdout)?.[1])
        const height = Number(/^HEIGHT=(\d+)$/mu.exec(stdout)?.[1])
        assert.ok(width > 150 && height > 100, 'Expected GTK folder dialog dimensions')
        await x11('mousemove', '--window', window, String(width - 49), String(height - 23), 'click', '1')
      }
      await until(async () => !(await findDialog(title)), 'the native folder selector to close')
      await until(() => evaluate(`(() => {
        const panel = document.querySelector('.studio-export-progress')
        return panel?.querySelector('strong[role=status]')?.textContent === '导出完成'
          && panel.querySelector('p')?.textContent.includes(${JSON.stringify(output)})
      })()`), 'Studio confirms the completed export in the folder chosen through the native dialog')
      const archives = (await readdir(output)).filter(name => name.endsWith(suffix))
      assert.equal(archives.length, 1)
      const archive = path.join(output, archives[0])
      const archiveSha256 = digest(await readFile(archive))
      assert.equal(await evaluate(`Array.from(document.querySelectorAll('.studio-export-progress code'))
        .some(item => item.textContent === ${JSON.stringify(archiveSha256)})`), true)
      assert.equal(await readFile(filename, 'utf8'), fixture)
      const image = await call('Page.captureScreenshot', { format: 'png' })
      await writeFile(path.join(evidenceDirectory, kind + '-export-complete.png'), Buffer.from(image.data, 'base64'))
      outputs[kind] = { archive, archiveSha256 }
    }
  })
  await writeFile(path.join(evidenceDirectory, 'offline-export.json'),
    JSON.stringify({ ...outputs.web, native: outputs.native, actions, actionsSha256: digest(actionBytes) }, null, 2))
  console.log('Studio exported native and Web ZIPs through its Linux desktop and native folder chooser.')
}

if (modes.includes('--linux-cjk-font')) {
  await withStudio('linux-cjk-font', async ({ evaluate, call }) => {
    await evaluate('document.fonts.ready.then(() => true)')
    await call('DOM.enable')
    await call('CSS.enable')
    const { root } = await call('DOM.getDocument')
    const fonts = {}
    const samples = {
      toolbar: button('打开工程'),
      heading: 'document.querySelector(".studio-files h2")',
      editor: 'Array.from(document.querySelectorAll(".monaco-editor .view-line span"))' +
        '.find(node => node.children.length === 0 && /[\\u3400-\\u9fff]/u.test(node.textContent))',
      latin: 'Array.from(document.querySelectorAll(".monaco-editor .view-line span"))' +
        '.find(node => node.children.length === 0 && /^\\*?start$/u.test(node.textContent))',
    }
    for (const [target, sample] of Object.entries(samples)) {
      fonts[target] = await until(async () => {
        // Monaco can replace spans after the fallback font first becomes available.
        const found = await evaluate(`(() => {
          const sample = ${sample}
          if (!sample) return false
          sample.dataset.smokeCjk = ${JSON.stringify(target)}
          return true
        })()`)
        if (!found) return false
        const { nodeId } = await call('DOM.querySelector', {
          nodeId: root.nodeId,
          selector: `[data-smoke-cjk="${target}"]`,
        })
        if (!nodeId) return false
        const usage = (await call('CSS.getPlatformFontsForNode', { nodeId })).fonts
        return usage.length ? usage : false
      }, 'Chinese text in ' + target)
    }
    await writeFile(path.join(evidenceDirectory, 'cjk-platform-fonts.json'), JSON.stringify(fonts, null, 2))
    for (const target of ['toolbar', 'heading', 'editor']) {
      const values = fonts[target]
      assert.ok(values.some(font => font.isCustomFont && /Noto Sans CJK/u.test(font.familyName) && font.glyphCount > 0),
        `Expected bundled CJK glyphs in ${target}. ${JSON.stringify(values)}`)
    }
    assert.ok(fonts.latin.every(font => !font.isCustomFont && /Mono|Consolas|Menlo/u.test(font.familyName)),
      'Latin code must retain its system monospace font. ' + JSON.stringify(fonts.latin))
  })
  console.log('Studio rendered toolbar, project heading and Monaco Chinese glyphs using the bundled CJK font.')
}

if (upgradeFrom) assert.equal(await readFile(legacyFile, 'utf8'), original + inserted, 'The legacy project must remain unchanged')
