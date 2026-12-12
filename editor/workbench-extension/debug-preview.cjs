const { randomBytes } = require('node:crypto')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const visualScript = readFileSync(path.join(__dirname, 'debug-panel.js'), 'utf8')
const visualStyle = readFileSync(path.join(__dirname, 'debug-panel.css'), 'utf8')

function previewHtml() {
  const nonce = randomBytes(18).toString('base64')
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
  <style nonce="${nonce}">
    ${visualStyle}
  </style>
</head>
<body>
  <header><span id="state">KAG</span><button id="source"></button><span id="command"></span></header>
  <div id="stage">
    <img alt="KAG 游戏画面" role="button" tabindex="0" aria-disabled="true" draggable="false">
    <div id="pins"></div>
  </div>
  <p role="status">正在获取画面…</p>
  <main>
    <section><h2>剧情节点<span id="scene"></span></h2><div id="graph" class="scroll"></div></section>
    <section><h2>演出时间轴<span id="cue"></span></h2><div id="tracks" class="scroll"></div></section>
    <section><h2>立绘属性<span id="scope"></span></h2><div id="actors"></div><div id="properties"></div></section>
  </main>
  <script nonce="${nonce}">
    (() => {
      const vscode = acquireVsCodeApi()
      const image = document.querySelector('img')
      const status = document.querySelector('p')
      ${visualScript}
      let active
      function setInput(id, text) {
        active = id
        image.setAttribute('aria-disabled', String(!active))
        status.textContent = text
      }
      window.addEventListener('message', ({ data }) => {
        if (data?.type === 'running') {
          setInput(null, '运行中…')
          suspend()
          return
        }
        if (data?.type === 'error') { status.textContent = data.message; return }
        if (data?.type === 'update') { paint(data.visual); return }
        if (data?.type !== 'frame') return
        if (data.visual) paint(data.visual)
        setInput(null, '正在更新画面…')
        image.onload = () => {
          if (data.visual?.running) setInput(null, '运行中 · 暂停后可调整立绘')
          else if (data.waiting) setInput(data.id, '点击画面选择或继续，也可按空格或回车推进')
          else setInput(null, data.visual?.actors.some(a => a.editable) ? '拖动立绘定位点，或在下方调整属性' : '使用调试工具栏继续或单步执行')
        }
        image.onerror = () => setInput(null, '无法显示游戏画面')
        image.src = 'data:image/png;base64,' + data.frame
      })
      function input(x, y) {
        if (!active) return
        const id = active
        setInput(null, '正在推进…')
        vscode.postMessage({ type: 'input', id, x, y })
      }
      image.addEventListener('click', event => {
        const rect = image.getBoundingClientRect()
        input(Math.floor((event.clientX - rect.left) * 1280 / rect.width),
          Math.floor((event.clientY - rect.top) * 720 / rect.height))
      })
      window.addEventListener('keydown', event => {
        if (event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
            event.target?.closest?.('input,button,select,textarea')) return
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          input(640, 360)
        }
      })
      vscode.postMessage({ type: 'ready' })
    })()
  </script>
</body>
</html>`
}

function createDebugPreview(vscode, onInput, onClose, onVisual) {
  let panel, latest, ready = false, disposed = false, sequence = 0

  function send() {
    if (panel?.visible && ready && latest) {
      // A hidden webview may be unloaded during delivery. The recreated
      // document sends a new ready message and receives the latest frame.
      panel.webview.postMessage(latest).then(undefined, () => {})
    }
  }

  function open() {
    const view = vscode.window.createWebviewPanel('caesura.studio.kagPreview', 'KAG 调试预览',
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, localResourceRoots: [] })
    panel = view
    ready = false
    view.onDidDispose(() => {
      if (panel !== view) return
      panel = latest = undefined
      if (!disposed) onClose?.()
    })
    let visible = view.visible
    view.onDidChangeViewState(() => {
      if (view !== panel || visible === view.visible) return
      visible = view.visible
      if (visible) send()
    })
    view.webview.onDidReceiveMessage(message => {
      if (panel !== view || disposed) return
      if (message?.type === 'ready') {
        ready = true
        return send()
      }
      if (!view.visible || !ready || !latest) return
      if (message?.type === 'visual' && latest.visual && message.revision === latest.visual.revision) {
        onVisual?.(message)
        return
      }
      if (!latest.waiting || message?.type !== 'input' || message.id !== latest.id) return
      const { x, y } = message
      if (!Number.isInteger(x) || x < 0 || x >= 1280 || !Number.isInteger(y) || y < 0 || y >= 720) return
      latest = { ...latest, waiting: false }
      onInput(x, y, latest.visual?.revision)
    })
    view.webview.html = previewHtml()
  }

  return {
    canSample() { return !disposed && (!panel || panel.visible) },
    show(frame, waiting, visual) {
      if (disposed) return
      latest = { type: 'frame', id: ++sequence, frame, waiting: waiting === true, visual }
      if (!panel) open()
      else send()
    },
    running() {
      latest = { type: 'running' }
      send()
    },
    update(visual) {
      if (!latest?.visual || latest.visual.revision !== visual.revision) return
      latest.visual = visual
      if (panel?.visible && ready) panel.webview.postMessage({ type: 'update', visual }).then(undefined, () => {})
    },
    error(message) {
      if (panel?.visible && ready) panel.webview.postMessage({ type: 'error', message }).then(undefined, () => {})
    },
    dispose() {
      if (disposed) return
      disposed = true
      panel?.dispose()
      panel = latest = undefined
    },
  }
}

module.exports = { createDebugPreview }
