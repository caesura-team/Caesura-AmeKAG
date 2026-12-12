const { randomBytes } = require('node:crypto')

function previewHtml() {
  const nonce = randomBytes(18).toString('base64')
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
  <style nonce="${nonce}">
    body { margin: 0; padding: 0; min-height: 100vh; display: grid; place-content: center;
      background: var(--vscode-editor-background); color: var(--vscode-descriptionForeground) }
    img { width: min(100vw, calc((100vh - 4rem) * 16 / 9)); aspect-ratio: 16 / 9; display: block }
    img[aria-disabled="false"] { cursor: pointer }
    img:focus-visible { outline: 2px solid var(--vscode-focusBorder); outline-offset: -2px }
    p { margin: .75rem; text-align: center; font-size: var(--vscode-font-size) }
  </style>
</head>
<body>
  <img alt="KAG 游戏画面" role="button" tabindex="0" aria-disabled="true" draggable="false">
  <p role="status">正在获取画面…</p>
  <script nonce="${nonce}">
    (() => {
      const vscode = acquireVsCodeApi()
      const image = document.querySelector('img')
      const status = document.querySelector('p')
      let active
      function setInput(id, text) {
        active = id
        image.setAttribute('aria-disabled', String(!active))
        status.textContent = text
      }
      window.addEventListener('message', ({ data }) => {
        if (data?.type !== 'frame') return
        setInput(null, '正在更新画面…')
        image.onload = () => {
          if (data.waiting) setInput(data.id, '点击画面选择或继续，也可按空格或回车推进')
          else setInput(null, '请在调试工具栏继续或单步执行')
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
        if (event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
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

function createDebugPreview(vscode, onInput, onClose) {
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
      if (!view.visible || !ready || !latest?.waiting || message?.type !== 'input' || message.id !== latest.id) return
      const { x, y } = message
      if (!Number.isInteger(x) || x < 0 || x >= 1280 || !Number.isInteger(y) || y < 0 || y >= 720) return
      latest = { ...latest, waiting: false }
      onInput(x, y)
    })
    view.webview.html = previewHtml()
  }

  return {
    show(frame, waiting) {
      if (disposed) return
      latest = { type: 'frame', id: ++sequence, frame, waiting: waiting === true }
      if (!panel) open()
      else send()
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
