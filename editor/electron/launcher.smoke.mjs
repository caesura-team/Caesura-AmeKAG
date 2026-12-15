import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'

const displays = [[1638, 960, 1], [960, 600, 1], [760, 540, 1], [854, 480, 1.5], [641, 401, 1.5]]

async function choose(evaluate, preset) {
  await evaluate(`(() => {
    const control = document.querySelector('[aria-label="工作区布局"]')
    control.value = ${JSON.stringify(preset)}
    control.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
}

async function verifyWorkspace({ call, evaluate }, output, until) {
  await until(() => evaluate('!!document.querySelector(".studio-layout-switch select:enabled")'), 'layout tools')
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
  const layouts = []
  for (const [width, height, deviceScaleFactor] of displays) {
    await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false })
    for (const view of ['start', 'tools', 'wizard']) {
      if (view === 'wizard') {
        await click('.start-scene .studio-primary')
        await until(() => evaluate('!!document.querySelector(".studio-create[open] input")'), 'project name')
      }
      if (view === 'tools') {
        await evaluate('document.querySelector(".start-inspect").focus()')
        await click('.start-inspect')
        await until(() => evaluate('document.querySelectorAll(".studio-check-rows section").length === 6'), 'six offline checks')
      }
      const image = await call('Page.captureScreenshot', { format: 'png' })
      await writeFile(path.join(output, view + '-' + width + 'x' + height + '.png'), Buffer.from(image.data, 'base64'))
      const measures = await evaluate(`Array.from(document.querySelectorAll(
        "body, .studio-app, .start-scroll, .studio-welcome, .start-columns, .studio-check-dialog, .studio-check-rows, .studio-check-dialog footer, .studio-create"
      ), el => ({ name: el.className || el.tagName, width: el.clientWidth, content: el.scrollWidth }))`)
      layouts.push({ width, height, deviceScaleFactor, view, measures })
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
  console.log('Verified the launch center, offline inspection and keyboard return at five display sizes.')
}
