import { useLayoutEffect, useRef, useState, type ClipboardEvent } from 'react'
import type { Terminal } from '@xterm/xterm'
import { request } from '../bridge'
import { terminalTheme, useSystemAppearance } from '../appearance'
import type { TerminalBridge, TerminalEvent, TerminalRequest } from './index'
import '@xterm/xterm/css/xterm.css'
import './terminal.css'

interface Props {
  bridge: TerminalBridge
  sessionId: string
  visible: boolean
}

interface Shell {
  id?: string
  term?: Terminal
  resize?: () => void
  observer?: ResizeObserver
  unsubscribe?: () => void
  closing?: boolean
  exited?: boolean
}

const maxInput = 32 * 1024
const encoder = new TextEncoder()
function tooLarge(data: string, limit = maxInput) {
  return data.length > limit || encoder.encode(data).length > limit
}

// Retain a bounded, plain-text transcript after releasing xterm and its listeners.
function transcript(term: Terminal) {
  const buffer = term.buffer.active
  const lines: string[] = []
  let size = 0
  for (let row = buffer.length - 1; row >= 0 && size < 64 * 1024; row--) {
    const line = buffer.getLine(row)?.translateToString(true) ?? ''
    lines.push(line)
    size += line.length + 1
  }
  return lines.reverse().join('\n').trimEnd()
}

export function TerminalPane(props: Props) {
  return <ProjectTerminal key={props.sessionId} {...props} />
}

function ProjectTerminal({ bridge, sessionId, visible }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const owner = useRef<Shell>()
  const appearance = useSystemAppearance()
  const currentTheme = useRef(appearance)
  useLayoutEffect(() => {
    currentTheme.current = appearance
    const term = owner.current?.term
    if (term) term.options.theme = terminalTheme(appearance)
  }, [appearance])
  const shown = useRef(visible)
  const [phase, setPhase] = useState<'idle' | 'opening' | 'active' | 'closing'>('idle')
  const [shell, setShell] = useState('')
  const [error, setError] = useState('')
  const [exited, setExited] = useState<{ code?: number; text: string }>()
  const [paste, setPaste] = useState<string>()
  const supported = !!(bridge.terminal && bridge.onTerminalEvent)
  const running = phase === 'active'

  const send = (message: TerminalRequest) => request(() => bridge.terminal!(sessionId, message))

  function release(run: Shell) {
    if (owner.current !== run) return
    owner.current = undefined
    run.unsubscribe?.()
    run.observer?.disconnect()
    run.term?.dispose()
    host.current?.replaceChildren()
  }

  useLayoutEffect(() => () => {
    const run = owner.current
    if (!run) return
    release(run)
    if (run.id && !run.closing && !run.exited) void send({ action: 'close', id: run.id })
  }, [sessionId])

  useLayoutEffect(() => {
    shown.current = visible
    if (!visible) {
      setPaste(undefined)
      owner.current?.term?.blur()
    } else if (running && paste === undefined) {
      owner.current?.resize?.()
      owner.current?.term?.focus()
    }
  }, [visible, running, paste])

  function finish(run: Shell, code?: number) {
    if (owner.current !== run || run.exited || !run.term) return
    run.exited = true
    run.term.options.disableStdin = true
    setPhase('closing')
    setPaste(undefined)
    // A fast command can exit before the final write was painted.
    const done = () => {
      if (owner.current !== run) return
      setExited({ code: run.closing ? undefined : code, text: transcript(run.term!) })
      release(run)
      setPhase('idle')
    }
    try { run.term.write('', done) }
    catch { done() }
  }

  async function stop(run: Shell | undefined) {
    if (!run || !run.id || run.closing || run.exited || run !== owner.current) return
    run.closing = true
    setPaste(undefined)
    setPhase('closing')
    const reply = await send({ action: 'close', id: run.id })
    if (owner.current !== run || run.exited) return
    if (reply.ok || reply.error.code === 'STALE_SESSION') finish(run)
    else {
      run.closing = false
      setPhase('active')
      setError(reply.error.message)
    }
  }

  function copy(run?: Shell) {
    if (!run?.term || owner.current !== run || !shown.current) return
    if (!run.term.hasSelection()) {
      setError('请先在终端中选择文字。')
      return
    }
    // Trigger xterm's native copy handler only from a user gesture.
    run.term.focus()
    try {
      if (!document.execCommand('copy')) throw new Error()
      setError('')
    } catch {
      setError('无法复制选中的文字。')
    }
  }

  async function start() {
    if (!supported || !shown.current || owner.current) return
    const run: Shell = {}
    owner.current = run
    setError('')
    setExited(undefined)
    setPhase('opening')
    try {
      const [{ Terminal }, { FitAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')])
      if (owner.current !== run || !host.current) return
      const term = run.term = new Terminal({
        cursorBlink: true, fontSize: 13, lineHeight: 1.18, scrollback: 3000,
        fontFamily: 'Menlo, Consolas, "Liberation Mono", "DejaVu Sans Mono", "Caesura Studio CJK", monospace',
        theme: terminalTheme(currentTheme.current),
        linkHandler: { activate: () => {} },
      })
      // The parser handles escape sequences across arbitrarily split writes.
      // No OSC links, clipboard addon, image addon or DCS pass-through.
      for (const n of [8, 52]) term.parser.registerOscHandler(n, () => true)
      for (const final of ['t', 'p', 'q']) term.parser.registerDcsHandler({ final }, () => true)
      const fit = new FitAddon()
      term.loadAddon(fit)
      term.open(host.current)

      function forward(message: TerminalRequest) {
        if (owner.current !== run || run.closing || run.exited) return
        void send(message).then(reply => {
          if (owner.current !== run || run.exited || run.closing || reply.ok) return
          setError(reply.error.message)
          if (reply.error.code === 'STALE_SESSION') finish(run)
        })
      }

      run.resize = () => {
        if (!shown.current || host.current?.hidden || owner.current !== run || run.closing || run.exited) return
        const dims = fit.proposeDimensions()
        if (!dims || !Number.isFinite(dims.cols) || !Number.isFinite(dims.rows)) return
        const cols = Math.min(500, Math.max(20, Math.floor(dims.cols)))
        const rows = Math.min(200, Math.max(3, Math.floor(dims.rows)))
        if (term.cols === cols && term.rows === rows) return
        term.resize(cols, rows)
        if (run.id) forward({ action: 'resize', id: run.id, cols, rows })
      }
      run.resize()
      term.attachCustomKeyEventHandler(event => {
        if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'c') {
          event.preventDefault()
          if (event.type === 'keydown' && !event.repeat) copy(run)
          return false
        }
        // Allow Chromium to emit paste. The capture handler requires confirmation.
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') return false
        return !!run.id && !run.exited && !run.closing && shown.current
      })
      term.onData(data => {
        if (owner.current !== run || !run.id || !data || !shown.current || run.exited || run.closing) return
        if (tooLarge(data)) return setError('单次终端输入不能超过 32 KiB。')
        forward({ action: 'input', id: run.id, data })
      })

      const early: TerminalEvent[] = []
      let queued = 0
      function receive(event: TerminalEvent) {
        if (event.sessionId !== sessionId || owner.current !== run || run.exited) return
        if (!run.id) {
          if (event.kind === 'output') queued += event.data.length
          if (queued <= 1024 * 1024 && early.length < 1024) early.push(event)
          else queued = Infinity
          return
        }
        if (event.id !== run.id) return
        if (event.kind === 'exit') return finish(run, event.code)
        try { term.write(event.data) }
        catch { setError('终端输出过快，部分内容未显示。') }
      }
      // The child may print a prompt or exit before the open reply arrives.
      run.unsubscribe = bridge.onTerminalEvent!(receive)
      const reply = await send({ action: 'open', cols: term.cols, rows: term.rows })
      if (owner.current !== run) {
        if (reply.ok && reply.value) void send({ action: 'close', id: reply.value.id })
        return
      }
      if (!reply.ok || !reply.value) {
        release(run)
        setPhase('idle')
        if (!reply.ok) setError(reply.error.message)
        return
      }
      run.id = reply.value.id
      setShell(reply.value.shell)
      setPhase('active')
      if (!Number.isFinite(queued)) {
        setError('启动时输出超出缓冲上限，终端已停止。')
        return void stop(run)
      }
      for (const event of early) receive(event)
      early.length = 0
      if (!run.exited && typeof ResizeObserver !== 'undefined') {
        run.observer = new ResizeObserver(run.resize)
        run.observer.observe(host.current)
      }
    } catch {
      if (owner.current !== run) return
      release(run)
      if (run.id && !run.exited) void send({ action: 'close', id: run.id })
      setPhase('idle')
      setError('无法加载终端。请检查 Studio 安装文件。')
    }
  }

  function interceptPaste(event: ClipboardEvent) {
    event.preventDefault()
    event.stopPropagation()
    if (!running || !visible || paste !== undefined) return
    const content = event.clipboardData.getData('text/plain')
    if (!content) return
    // Reserve 12 bytes for xterm's bracketed paste markers. Reject hidden
    // control sequences and bidi overrides before offering a preview.
    if (tooLarge(content, maxInput - 12)) return setError('剪贴板文本过大，请分段粘贴（单次小于 32 KiB）。')
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069\ud800-\udfff]/u.test(content)) {
      return setError('剪贴板含控制字符，已取消粘贴。')
    }
    setError('')
    setPaste(content)
  }

  function resolvePaste(accept: boolean) {
    const run = owner.current
    setPaste(undefined)
    if (!visible || !run?.id || run.exited || run.closing) return
    if (accept && paste) run.term?.paste(paste)
  }

  return (
    <section className="studio-terminal" aria-label="本地终端" hidden={!visible}
      onDropCapture={event => { event.preventDefault(); event.stopPropagation() }}
      onKeyDown={event => {
        event.stopPropagation()
        if (paste && event.key === 'Escape') { event.preventDefault(); resolvePaste(false) }
      }} onPasteCapture={interceptPaste}>
      <div className="terminal-toolbar">
        <span role="status" title={shell}>{phase === 'opening' ? '正在请求授权…' :
          phase === 'closing' ? '正在终止…' : running ? shell : exited ?
            (exited.code === undefined ? '终端已停止' : '终端已退出 · ' + exited.code) : '本地 Shell'}</span>
        {running ? <>
          <button type="button" onClick={() => copy(owner.current)} title="Ctrl+Shift+C">复制选中</button>
          <button type="button" onClick={() => { owner.current?.term?.clear(); owner.current?.term?.focus() }}>清屏</button>
          <button type="button" onClick={() => void stop(owner.current)}>终止终端</button>
        </> : <button type="button" disabled={phase !== 'idle' || !supported} onClick={() => void start()}>新建终端</button>}
      </div>
      {error && <div className="terminal-error" role="alert">{error}</div>}
      {phase === 'idle' && !exited && <p className="terminal-hint">{supported ?
        '终端将在工程目录中以你的系统权限运行。只在信任工程时启动，并核对粘贴的命令。' :
        '当前安装未提供本地终端。'}</p>}
      {exited && <pre className="terminal-transcript">{exited.text}</pre>}
      <div className="terminal-screen" ref={host} hidden={phase === 'idle' || !!paste} />
      {paste && <div className="terminal-paste" role="group" aria-label="粘贴预览">
        <div>
          <span>{/[\r\n]/.test(paste) ? '包含换行，粘贴后可能立即执行。' : '核对即将发往终端的文本'}</span>
          <button type="button" autoFocus onClick={() => resolvePaste(false)}>取消</button>
          <button type="button" onClick={() => resolvePaste(true)}>确认粘贴</button>
        </div>
        <pre>{paste}</pre>
      </div>}
    </section>
  )
}
