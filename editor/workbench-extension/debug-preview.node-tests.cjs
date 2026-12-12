const test = require('node:test')
const assert = require('node:assert/strict')
const { JSDOM } = require('jsdom')
const { createDebugPreview } = require('./debug-preview.cjs')

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

function fixture(onClose) {
  const clicks = []
  const panels = []
  const vscode = { ViewColumn: { Beside: -2 }, window: {
    createWebviewPanel(type, title, column, options) {
      const panel = {
        column, options, visible: true, sent: [], disposed: false,
        onDidDispose(callback) { this.close = callback },
        onDidChangeViewState(callback) { this.change = callback },
        dispose() { this.disposed = true; this.close() },
        webview: {
          onDidReceiveMessage(callback) { panel.receive = callback },
          async postMessage(message) {
            panel.sent.push(message)
            const view = panel.view
            if (view) view.dispatchEvent(new view.MessageEvent('message', { data: message }))
            return true
          },
        },
      }
      panels.push(panel)
      return panel
    },
  } }
  return { panels, clicks, preview: createDebugPreview(vscode, (x, y) => clicks.push([x, y]), onClose) }
}

test('notify the debugger only when the user closes the preview', () => {
  let closed = 0
  const { preview, panels } = fixture(() => closed++)
  preview.show(png, true)
  panels[0].dispose()
  assert.equal(closed, 1)
  preview.show(png, true)
  preview.dispose()
  assert.equal(closed, 1)
})

test('native frames wait for the webview handshake, stay out of HTML and survive tab changes', () => {
  const { preview, panels } = fixture()
  preview.show(png, true)
  const [panel] = panels
  assert.deepEqual(panel.column, { viewColumn: -2, preserveFocus: true })
  assert.deepEqual(panel.options.localResourceRoots, [])
  assert.equal(panel.options.enableScripts, true)
  assert.match(panel.webview.html, /default-src 'none'/)
  assert.match(panel.webview.html, /script-src 'nonce-/)
  assert.ok(!panel.webview.html.includes(png))
  assert.equal(panel.sent.length, 0)
  panel.receive({ type: 'ready' })
  assert.equal(panel.sent.at(-1).frame, png)
  panel.change({ webviewPanel: panel }) // focus without hiding
  assert.equal(panel.sent.length, 1)
  panel.visible = false
  panel.change({ webviewPanel: panel })
  preview.show(png, false)
  assert.equal(panel.sent.length, 1)
  panel.visible = true
  panel.change({ webviewPanel: panel })
  assert.equal(panel.sent.at(-1).waiting, false) // retained document
  panel.receive({ type: 'ready' }) // reloaded document
  assert.equal(panel.sent.at(-1).waiting, false)
  assert.equal(panels.length, 1)
  preview.dispose()
  assert.equal(panel.disposed, true)
  preview.show(png, true)
  assert.equal(panels.length, 1)
})

test('host rejects duplicate, stale, hidden, paused and out-of-range clicks', () => {
  const { preview, panels, clicks } = fixture()
  preview.show(png, true)
  const [panel] = panels
  panel.receive({ type: 'ready' })
  const valid = { type: 'input', id: panel.sent.at(-1).id, x: 1279, y: 719 }
  for (const invalid of [null, {}, { ...valid, x: -1 }, { ...valid, x: 1280 }, { ...valid, y: 720 },
    { ...valid, y: '0' }, { ...valid, x: 1.5 }, { ...valid, type: 'other' }]) panel.receive(invalid)
  assert.deepEqual(clicks, [])
  panel.receive(valid)
  panel.receive(valid)
  preview.show(png, false)
  panel.receive({ ...valid, id: panel.sent.at(-1).id })
  preview.show(png, true)
  panel.receive(valid)
  panel.visible = false
  panel.receive({ ...valid, id: panel.sent.at(-1).id })
  panel.dispose()
  preview.show(png, true)
  const current = panels[1]
  current.receive({ type: 'ready' })
  panel.visible = true
  const next = { ...valid, id: current.sent.at(-1).id }
  panel.receive(next)
  assert.deepEqual(clicks, [[1279, 719]])
  current.receive(next)
  assert.equal(clicks.length, 2)
  preview.dispose()
})

test('webview scales to game pixels and advances with Enter or Space only on an interactive frame', () => {
  const { preview, panels, clicks } = fixture()
  preview.show(png, true)
  const [panel] = panels
  const { window } = new JSDOM(panel.webview.html, {
    runScripts: 'dangerously',
    beforeParse(view) {
      panel.view = view
      view.acquireVsCodeApi = () => ({ postMessage: panel.receive })
    },
  })
  const image = window.document.querySelector('img')
  assert.equal(image.src, 'data:image/png;base64,' + png)
  image.getBoundingClientRect = () => ({ left: 70, top: 100, width: 640, height: 360 })
  const key = (key, repeat = false) => window.dispatchEvent(new window.KeyboardEvent('keydown', { key, repeat }))
  const click = () => image.dispatchEvent(new window.MouseEvent('click', { clientX: 230, clientY: 370, bubbles: true }))
  const loaded = () => image.dispatchEvent(new window.Event('load'))
  loaded()
  key('Enter', true)
  click()
  assert.deepEqual(clicks, [[320, 540]])
  preview.show(png, false)
  loaded()
  key('Enter')
  click()
  assert.equal(clicks.length, 1)
  for (const code of ['Enter', ' ']) {
    preview.show(png, true)
    loaded()
    key(code)
  }
  assert.deepEqual(clicks.slice(1), [[640, 360], [640, 360]])
  preview.dispose()
  window.close()
})
