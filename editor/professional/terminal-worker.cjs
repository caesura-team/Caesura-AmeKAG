// Executed in a separate bundled Node process. Neither a workspace file nor
// renderer input can choose a program, arguments, environment or search path.
const path = require('node:path')
const win = process.platform === 'win32'
const mac = process.platform === 'darwin'
const shell = win ? path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  : mac ? '/bin/zsh' : '/bin/bash'
const argv = win ? ['-NoLogo', '-NoProfile'] : mac ? ['-f'] : ['--noprofile', '--norc']
const pty = require(path.basename(__dirname) === 'studio-pty' ? './lib/index.js' : 'node-pty')
let terminal, closing = false, ended = false, paused = false
let buffered = 0

function close() {
  if (!terminal || closing || ended) return
  closing = true
  terminal.kill()
  if (!win) setTimeout(() => {
    if (!ended) { try { terminal.kill('SIGKILL') } catch { /* already gone */ } }
  }, 1500).unref()
}

function finish(message) {
  if (ended) return
  ended = true
  if (process.connected) process.send(message, () => { if (process.connected) process.disconnect() })
}

function output(data) {
  if (!process.connected || closing || ended) return
  buffered += data.length
  if (buffered > 256 * 1024 && !paused) { terminal.pause(); paused = true }
  process.send({ kind: 'output', data }, error => {
    buffered -= data.length
    if (error) close()
    if (paused && !ended && !closing && buffered < 64 * 1024) { paused = false; terminal.resume() }
  })
}

process.once('disconnect', close)
process.on('message', input => {
  try {
    if (!terminal && input.action === 'open') {
      const env = { ...process.env, TERM: 'xterm-256color', TERM_PROGRAM: 'Caesura Studio', COLORTERM: 'truecolor' }
      if (!win) env.SHELL = shell
      terminal = pty.spawn(shell, argv, { name: 'xterm-256color', env, cwd: input.root,
        cols: input.cols, rows: input.rows })
      terminal.onData(output)
      terminal.onExit(({ exitCode }) => finish({ kind: 'exit', code: exitCode }))
      process.send({ kind: 'ready', shell: path.basename(shell) })
    } else if (input.action === 'close') close()
    else if (!closing && !ended && input.action === 'resize') terminal.resize(input.cols, input.rows)
    else if (!closing && !ended && input.action === 'input') terminal.write(input.data)
  } catch {
    close()
    finish({ kind: 'failed' })
  }
})
