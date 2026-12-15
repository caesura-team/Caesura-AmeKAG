import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'

// Run inside the packaged application after it has reopened a saved fixture.
// Metrics are CSS pixels. Two narrow views also use a 150% device scale.
export async function verifyLauncher({ call, evaluate }, output, until) {
  const click = selector => evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()')
  await until(() => evaluate('!!Array.from(document.querySelectorAll("button")).find(b => b.textContent.trim() === "关闭工程" && !b.disabled)'), 'a closable project')
  await evaluate('Array.from(document.querySelectorAll("button")).find(b => b.textContent.trim() === "关闭工程").click()')
  await until(() => evaluate('!!document.querySelector(".start-project:enabled")'), 'a verified recent project')
  await evaluate('document.fonts.ready.then(() => true)')
  const layouts = []
  for (const [width, height, deviceScaleFactor] of [[1638, 960, 1], [960, 600, 1], [760, 540, 1], [854, 480, 1.5], [641, 401, 1.5]]) {
    await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false })
    for (const view of ['start', 'tools']) {
      if (view === 'tools') {
        await evaluate('document.querySelector(".start-inspect").focus()')
        await click('.start-inspect')
        await until(() => evaluate('document.querySelectorAll(".studio-check-rows section").length === 6'), 'six offline checks')
      }
      const image = await call('Page.captureScreenshot', { format: 'png' })
      await writeFile(path.join(output, view + '-' + width + 'x' + height + '.png'), Buffer.from(image.data, 'base64'))
      const measures = await evaluate(`Array.from(document.querySelectorAll(
        "body, .studio-app, .start-scroll, .studio-welcome, .start-columns, .studio-check-dialog, .studio-check-rows, .studio-check-dialog footer"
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
    }
  }
  await call('Emulation.clearDeviceMetricsOverride')
  console.log('Verified the launch center, offline inspection and keyboard return at five display sizes.')
}
