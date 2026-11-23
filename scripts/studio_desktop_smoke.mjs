#!/usr/bin/env node
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { prepareMediaFixture, verifyMediaFixture } from '../editor/electron/asset-preview.smoke.mjs'

const [app, evidence, ...modes] = process.argv.slice(2)
const upgradeIndex = modes.indexOf('--upgrade-from')
const upgradeFrom = upgradeIndex >= 0 ? modes.splice(upgradeIndex, 2)[1] : undefined
if (upgradeIndex >= 0 && !upgradeFrom) throw new Error('--upgrade-from needs an older Studio executable.')
if (!app || !evidence || modes.some(mode => !['--visual', '--canvas', '--assets'].includes(mode))) {
  throw new Error('Usage: studio_desktop_smoke.mjs <packaged Studio.exe> <new evidence folder> [--visual] [--canvas] [--assets] [--upgrade-from <older Studio.exe>]')
}
const executable = path.resolve(app)
const evidenceDirectory = path.resolve(evidence)
const project = path.join(evidenceDirectory, '我的短篇 工程')
await mkdir(evidenceDirectory)
await mkdir(project)
await writeFile(path.join(project, 'caesura.project.json'), JSON.stringify({ name: '我的短篇 工程' }))
const original = '\uFEFF*start\r\n[ch name="旁白" text="纸上有一封信。"]\r\n[p]\r\n'
const inserted = '[ch name="旁白" text="从 Studio 保存后的台词 🌙"]\r\n'
const filename = path.join(project, 'story.ks')
await writeFile(filename, original)

async function until(operation, description) {
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    const result = await operation()
    if (result) return result
    await pause(110)
  }
  throw new Error('Timed out waiting for ' + description)
}

async function withStudio(name, action, binary = executable) {
  const studio = spawn(binary, [
    '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
    '--user-data-dir=' + path.join(evidenceDirectory, 'profile'), '--project', project,
  ], { stdio: ['ignore', 'pipe', 'pipe'] })
  let logs = ''
  let socket
  studio.stdout.setEncoding('utf8').on('data', chunk => { logs += chunk })
  studio.stderr.setEncoding('utf8').on('data', chunk => { logs += chunk })
  const exited = new Promise((resolve, reject) => {
    studio.once('error', reject)
    studio.once('close', resolve)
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
      } catch { return null }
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
      await action({ call, evaluate })
    } catch (error) {
      const pageText = await evaluate('document.body?.innerText').catch(() => null)
      await writeFile(path.join(evidenceDirectory, name + '-failure.txt'), pageText || '(empty document)')
      throw error
    } finally {
      const screenshot = await call('Page.captureScreenshot', { format: 'png' })
      await writeFile(path.join(evidenceDirectory, name + '.png'), Buffer.from(screenshot.data, 'base64'))
    }
    // Closing the last window can destroy its CDP target before it replies.
    // The owned Electron exit below is the success signal for this action.
    socket.send(JSON.stringify({ id: ++next, method: 'Runtime.evaluate', params: { expression: 'window.close()' } }))
    const outcome = await Promise.race([exited, pause(7000).then(() => 'timeout')])
    assert.equal(outcome, 0, 'Studio exited cleanly')
  } finally {
    socket?.close()
    if (studio.exitCode === null && studio.signalCode === null) studio.kill()
    await exited.catch(() => {})
    await writeFile(path.join(evidenceDirectory, name + '.log'), logs)
  }
}

await withStudio('save', async ({ call, evaluate }) => {
  await call('Page.bringToFront')
  await call('Emulation.setFocusEmulationEnabled', { enabled: true })
  const point = await evaluate(`(() => {
    const bounds = document.querySelector(".monaco-editor .view-line").getBoundingClientRect()
    return { x: bounds.left + 15, y: bounds.top + bounds.height / 2 }
  })()`)
  await call('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', clickCount: 1 })
  await call('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', clickCount: 1 })
  const end = process.platform === 'darwin'
    ? { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40, modifiers: 4 }
    : { key: 'End', code: 'End', windowsVirtualKeyCode: 35, modifiers: 2 }
  await call('Input.dispatchKeyEvent', { type: 'keyDown', ...end })
  await call('Input.dispatchKeyEvent', { type: 'keyUp', ...end })
  await call('Input.insertText', { text: inserted.replace('\r\n', '\n') })
  const save = 'Array.from(document.querySelectorAll("button")).find(button => button.textContent.trim() === "保存")'
  await until(() => evaluate('!(' + save + ').disabled'), 'the file to become dirty')
  await evaluate('(' + save + ').click()')
  await until(async () => (await readFile(filename, 'utf8')) === original + inserted, 'the updated raw file on disk')
}, upgradeFrom && path.resolve(upgradeFrom))

async function verifySavedDialogue({ evaluate }) {
  await until(async () => {
    const content = await evaluate(
      'Array.from(document.querySelectorAll(".monaco-editor .view-line")).map(line => line.textContent).join("\\n")',
    )
    return content.replaceAll('\u00a0', ' ').includes('从 Studio 保存后的台词 🌙')
  }, 'the saved dialogue in the reopened editor')
  assert.equal(await readFile(filename, 'utf8'), original + inserted)
}
await withStudio('reopen', verifySavedDialogue)
if (upgradeFrom) {
  await withStudio('rollback', verifySavedDialogue, path.resolve(upgradeFrom))
  console.log('The prior and new installed payloads both reopened the same unchanged project and profile.')
}
console.log('Studio package completed real Monaco edit, save and reopen in', evidenceDirectory)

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
    await evaluate(`(${button('查看引擎画面')}).click()`)
    const point = await until(() => evaluate(`(() => {
      const marker = document.querySelector('[aria-label="移动 Aina"]')
      if (!marker) return null
      const rect = marker.getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    })()`), 'the engine-linked sprite anchor')
    await call('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 })
    const destination = { x: point.x + 72, y: point.y + 36 }
    await call('Input.dispatchMouseEvent', { ...destination, type: 'mouseMoved', button: 'left', buttons: 1 })
    await call('Input.dispatchMouseEvent', { ...destination, type: 'mouseReleased', button: 'left', clickCount: 1 })
    await until(() => evaluate(`!(${button('保存')}).disabled`), 'two unsaved coordinate edits')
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
