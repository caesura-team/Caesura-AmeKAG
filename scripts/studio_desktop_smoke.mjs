#!/usr/bin/env node
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { prepareMediaFixture, verifyMediaFixture } from '../editor/electron/asset-preview.smoke.mjs'

const [app, evidence, mode] = process.argv.slice(2)
if (!app || !evidence || (mode && mode !== '--visual')) {
  throw new Error('Usage: studio_desktop_smoke.mjs <packaged Studio.exe> <new evidence folder> [--visual]')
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

async function withStudio(name, action) {
  const studio = spawn(executable, [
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
    await until(() => evaluate('Boolean(document.querySelector(".monaco-editor .view-line"))'), 'the Monaco input')
    try {
      await action({ call, evaluate })
    } finally {
      const screenshot = await call('Page.captureScreenshot', { format: 'png' })
      await writeFile(path.join(evidenceDirectory, name + '.png'), Buffer.from(screenshot.data, 'base64'))
    }
    await evaluate('setTimeout(() => window.close(), 0); true')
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
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35, modifiers: 2 })
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'End', code: 'End', windowsVirtualKeyCode: 35, modifiers: 2 })
  await call('Input.insertText', { text: inserted.replace('\r\n', '\n') })
  const save = 'Array.from(document.querySelectorAll("button")).find(button => button.textContent.trim() === "保存")'
  await until(() => evaluate('!(' + save + ').disabled'), 'the file to become dirty')
  await evaluate('(' + save + ').click()')
  await until(async () => (await readFile(filename, 'utf8')) === original + inserted, 'the updated raw file on disk')
})

await withStudio('reopen', async ({ evaluate }) => {
  await until(async () => {
    const content = await evaluate(
      'Array.from(document.querySelectorAll(".monaco-editor .view-line")).map(line => line.textContent).join("\\n")',
    )
    return content.replaceAll('\u00a0', ' ').includes('从 Studio 保存后的台词 🌙')
  }, 'the saved dialogue in the reopened editor')
  assert.equal(await readFile(filename, 'utf8'), original + inserted)
})
console.log('Studio package completed real Monaco edit, save and reopen in', evidenceDirectory)

if (mode === '--visual') {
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
