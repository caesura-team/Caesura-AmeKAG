import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'

const displays = [[900, 536, 1], [1638, 960, 1], [960, 600, 1], [760, 540, 1], [854, 480, 1.5], [641, 401, 1.5]]

async function appearance(call, evaluate, until, scheme) {
  await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] })
  await until(() => evaluate('document.querySelector(".studio-app").dataset.appearance === ' + JSON.stringify(scheme)),
    'the ' + scheme + ' system appearance')
}

async function readyArtwork(evaluate, selector) {
  const dimensions = await evaluate(`(async () => {
    const scene = document.querySelector(${JSON.stringify(selector)})
    const image = new Image()
    const value = getComputedStyle(scene).backgroundImage
    if (!value.startsWith('url(')) return null
    image.src = value.slice(4, -1).replace(/^"|"$/g, '')
    await image.decode()
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    return [image.naturalWidth, image.naturalHeight]
  })()`)
  assert.ok(dimensions && dimensions[0] >= 1280 && dimensions[1] >= 700, 'missing artwork in ' + selector)
  if (selector === '.create-frame') assert.ok(Math.abs(dimensions[0] / dimensions[1] - 16 / 9) < 0.02)
}

async function choose(evaluate, preset) {
  await evaluate(`(() => {
    const control = document.querySelector('[aria-label="工作区布局"]')
    control.value = ${JSON.stringify(preset)}
    control.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
}

async function verifyWorkspace({ call, evaluate }, output, until) {
  await until(() => evaluate('!!document.querySelector(".studio-layout-switch select:enabled")'), 'layout tools')
  const before = await evaluate('document.querySelector(".monaco-editor").innerText')
  for (const scheme of ['light', 'dark']) {
    await appearance(call, evaluate, until, scheme)
    const theme = scheme === 'dark' ? 'vs-dark' : 'vs'
    await until(() => evaluate('document.querySelector(".monaco-editor")?.classList.contains(' + JSON.stringify(theme) + ')'),
      'the ' + scheme + ' editor')
    assert.equal(await evaluate('document.querySelector(".monaco-editor").innerText'), before)
    const image = await call('Page.captureScreenshot', { format: 'png' })
    await writeFile(path.join(output, 'editor-' + scheme + '.png'), Buffer.from(image.data, 'base64'))
  }
  for (const [width, height, deviceScaleFactor] of displays) {
    await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false })
    for (const [preset, panel] of [['writing', '.studio-explorer'], ['stage', '.studio-composer'], ['debug', '.kag-sidebar']]) {
      await choose(evaluate, preset)
      await until(() => evaluate('document.querySelector(' + JSON.stringify(panel) + ')?.clientWidth > 0'), preset + ' panel')
      const usable = await evaluate(`Array.from(document.querySelectorAll('.studio-titlebar,.studio-workspace,.studio-app'))
        .every(item => item.scrollWidth <= item.clientWidth + 1) && document.querySelector('.studio-document').clientWidth >= 245`)
      assert.ok(usable, preset + ' layout at ' + width)
    }
    await evaluate('document.querySelector(".studio-layout-switch button").click()')
    const image = await call('Page.captureScreenshot', { format: 'png' })
    await writeFile(path.join(output, 'workspace-' + width + '.png'), Buffer.from(image.data, 'base64'))
    await until(() => evaluate(`(() => {
      const workspace = document.querySelector('.studio-workspace')
      return workspace.scrollWidth <= workspace.clientWidth + 1
        && !!document.querySelector('.studio-document .monaco-editor')
        && (!document.querySelector('.studio-layout-switch select').value)
    })()`), 'the reset layout at ' + width)
  }
  await call('Emulation.clearDeviceMetricsOverride')
}

// Run inside the packaged application after it has reopened a saved fixture.
// Metrics are CSS pixels. Two narrow views also use a 150% device scale.
export async function verifyLauncher({ call, evaluate }, output, until) {
  await verifyWorkspace({ call, evaluate }, output, until)
  const click = selector => evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()')
  await until(() => evaluate('!!Array.from(document.querySelectorAll("button")).find(b => b.textContent.trim() === "关闭工程" && !b.disabled)'), 'a closable project')
  await evaluate('Array.from(document.querySelectorAll("button")).find(b => b.textContent.trim() === "关闭工程").click()')
  await until(() => evaluate('!!document.querySelector(".start-project:enabled")'), 'a verified recent project')
  await evaluate('document.fonts.ready.then(() => true)')
  const icon = await evaluate(`(async () => {
    const img = document.querySelector('.start-mark')
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 64
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0, 64, 64)
    const alpha = ctx.getImageData(0, 0, 64, 64).data.filter((_, i) => i % 4 === 3)
    return { width: img.naturalWidth, height: img.naturalHeight,
      clear: alpha.filter(a => a < 8).length, ink: alpha.filter(a => a > 200).length,
      corners: [alpha[0], alpha[63], alpha[4032], alpha[4095]] }
  })()`)
  assert.equal(icon.width, icon.height)
  assert.ok(icon.clear > 1800 && icon.ink > 700 && icon.corners.every(channel => channel === 0), JSON.stringify(icon))
  assert.equal(await evaluate('document.querySelector(".studio-welcome").textContent.includes("开始创作")'), false)
  const layouts = []
  for (const [width, height, deviceScaleFactor] of displays) {
    await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false })
    const scheme = width === 900 || width === 760 || width === 854 ? 'light' : 'dark'
    await appearance(call, evaluate, until, scheme)
    for (const view of ['start', 'tools', 'wizard']) {
      if (view === 'wizard') {
        await click('.start-actions .studio-primary')
        await until(() => evaluate('!!document.querySelector(".studio-create[open] input")'), 'project name')
        await readyArtwork(evaluate, '.create-frame')
      }
      if (view === 'tools') {
        await evaluate('document.querySelector(".start-inspect").focus()')
        await click('.start-inspect')
        await until(() => evaluate('document.querySelectorAll(".studio-check-rows section").length === 6'), 'six offline checks')
      }
      const image = await call('Page.captureScreenshot', { format: 'png' })
      await writeFile(path.join(output, view + '-' + width + 'x' + height + '.png'), Buffer.from(image.data, 'base64'))
      const measures = await evaluate(`Array.from(document.querySelectorAll(
        "body, .studio-app, .start-scroll, .studio-welcome, .start-home, .start-recents, .studio-check-dialog, .studio-check-rows, .studio-check-dialog footer, .studio-create"
      ), el => ({ name: el.className || el.tagName, width: el.clientWidth, content: el.scrollWidth }))`)
      layouts.push({ width, height, deviceScaleFactor, view, scheme, icon, measures })
      await writeFile(path.join(output, 'launcher.json'), JSON.stringify(layouts, null, 2))
      for (const row of measures) {
        assert.ok(row.width && row.content <= row.width + 1, view + ' ' + width + ': ' + JSON.stringify(row))
      }
      if (view === 'tools') {
        await click('[aria-label="关闭工具体检"]')
        await until(() => evaluate('document.activeElement?.matches(".start-inspect")'), 'restored launch center focus')
      }
      if (view === 'wizard') {
        await click('[aria-label="关闭新建工程"]')
        await until(() => evaluate('!document.querySelector(".studio-create")'), 'project creation cancelled')
      }
    }
  }
  await call('Emulation.clearDeviceMetricsOverride')
  await call('Emulation.setEmulatedMedia', { features: [] })
  console.log('Verified both system appearances, transparent mark, launch center, wizard and tools at six display sizes.')
}
