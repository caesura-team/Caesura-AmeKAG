const test = require('node:test')
const assert = require('node:assert/strict')
const { JSDOM } = require('jsdom')
const { createDebugPreview } = require('./debug-preview.cjs')

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

function fixture(onClose, onVisual) {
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
  return { panels, clicks, preview: createDebugPreview(vscode, (x, y) => clicks.push([x, y]), onClose, onVisual) }
}

test('visual panel renders linked nodes, cues and editable actors, rejecting stale inputs', () => {
  const actions = []
  const { panels, preview } = fixture(undefined, action => actions.push(action))
  const state = {
    revision: 5, width: 1920, height: 1080, file: 'story.ks', reason: 'step',
    current: { label: '*start', cmd: 'ch', key: 'current', line: 9 },
    nodes: [{ key: 'n1', label: '*start', line: 1, current: true }, { key: 'n2', label: '*end', line: 10 }],
    edges: [{ key: 'e0', from: 'n1', to: 'n2', target: '*end', kind: 'jump' }],
    cues: [{ key: 'c2', cmd: 'csp', line: 2, layer: '3' }, { key: 'c3', line: 9, current: true, cmd: 'ch', detail: '<script>bad</script>' }],
    actors: [{ name: '夏音', key: 'a0', layer: '3', line: 2, x: 480, y: 270, z: 1, visible: true, editable: true, opacity: 255 }],
  }
  preview.show(png, false, state)
  const [panel] = panels
  const { window } = new JSDOM(panel.webview.html, { runScripts: 'dangerously',
    beforeParse(view) {
      panel.view = view
      view.acquireVsCodeApi = () => ({ postMessage: panel.receive })
    } })
  const el = selector => window.document.querySelector(selector)
  el('img').dispatchEvent(new window.Event('load'))
  assert.equal(el('[data-node="n1"]').getAttribute('aria-current'), 'true')
  assert.equal(el('[data-cue="c3"]').getAttribute('aria-current'), 'true')
  assert.equal(el('[data-actor="a0"]').style.left, '25%')
  el('[data-node="n2"]').click()
  assert.equal(actions.at(-1).key, 'n2')
  el('[data-cue="c2"]').click()
  assert.equal(actions.at(-1).action, 'reveal')
  el('[data-break="c2"]').click()
  assert.equal(actions.at(-1).action, 'breakpoint')
  el('[data-actor="a0"]').click()
  const input = el('input[name=x]')
  input.value = '720'
  input.dispatchEvent(new window.Event('change'))
  assert.equal(actions.at(-1).changes.x, 720)
  assert.equal(actions.at(-1).revision, 5)
  const pin = el('[data-actor="a0"]')
  el('img').getBoundingClientRect = () => ({ width: 640, height: 360 })
  pin.setPointerCapture = () => {}
  const pointer = { button: 0, pointerId: 11, clientX: 80, clientY: 40 }
  pin.onpointerdown(pointer)
  pin.onpointermove({ ...pointer, clientX: 100, clientY: 55 })
  pin.onpointerup(pointer)
  assert.equal(actions.at(-1).changes.x, 540)
  assert.equal(actions.at(-1).changes.y, 315)
  preview.update({ ...state, selected: 'c2' })
  assert.ok(el('[data-cue="c2"]').classList.contains('selected'))
  preview.error('invalid layer')
  assert.equal(el('[role=status]').textContent, 'invalid layer')
  assert.equal(window.document.querySelectorAll('script').length, 1)
  const count = actions.length
  panel.receive({ type: 'visual', revision: 4, action: 'adjust', key: 'a0', changes: { x: 8 } })
  preview.running()
  panel.receive({ type: 'visual', revision: 5, action: 'adjust', key: 'a0', changes: { x: 9 } })
  assert.equal(actions.length, count)
  preview.dispose()
  window.close()
})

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
