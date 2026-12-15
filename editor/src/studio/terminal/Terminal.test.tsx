// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { TerminalPane, type TerminalBridge, type TerminalEvent, type TerminalReply, type TerminalRequest } from './index'
import type { StudioResult } from '../bridge'

// The renderer owns the complete terminal lifecycle. Only the browser's
// external xterm surface and the Electron bridge are replaced in jsdom.
const x = vi.hoisted(() => ({
  options: {} as { theme?: { background: string; foreground: string } },
  dispose: vi.fn(), focus: vi.fn(), write: vi.fn(), paste: vi.fn(), clear: vi.fn(),
  input: (_text: string) => {}, key: (_event: KeyboardEvent) => true,
  osc: new Map<number, () => boolean>(), dcs: vi.fn(), resize: () => {},
  dims: { cols: 84, rows: 14 },
}))
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80
    rows = 24
    options: typeof x.options
    constructor(options: typeof x.options) { this.options = x.options = options }
    parser = { registerOscHandler: (id: number, cb: () => boolean) => x.osc.set(id, cb), registerDcsHandler: x.dcs }
    dispose = x.dispose
    focus = x.focus
    blur() {}
    clear = x.clear
    write(text: string, flushed?: () => void) { x.write(text); flushed?.() }
    paste(text: string) { x.paste(text); x.input(text) }
    loadAddon() {}
    getSelection() { return '选中文本' }
    hasSelection() { return true }
    onData(fn: typeof x.input) { x.input = fn; return { dispose() {} } }
    attachCustomKeyEventHandler(fn: typeof x.key) { x.key = fn }
    resize(cols: number, rows: number) { this.cols = cols; this.rows = rows }
    buffer = { active: { length: 1, getLine: () => ({ translateToString: () => '测试输出' }) } }
    open(target: HTMLElement) { target.append(document.createElement('textarea')) }
  },
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { proposeDimensions() { return x.dims } } }))

type Reply = StudioResult<TerminalReply>
function fixture() {
  let resolve!: (reply: Reply) => void
  const open = new Promise<Reply>(done => { resolve = done })
  let send!: (event: TerminalEvent) => void
  const unsubscribe = vi.fn()
  const terminal = vi.fn(async (_sessionId: string, request: TerminalRequest): Promise<Reply> =>
    request.action === 'open' ? open : { ok: true, value: null })
  const bridge: TerminalBridge = { terminal, onTerminalEvent(handler) { send = handler; return unsubscribe } }
  const show = (visible = true, sessionId = 's') => <TerminalPane bridge={bridge} sessionId={sessionId} visible={visible} />
  const { rerender, unmount } = render(show())
  return {
    terminal, unsubscribe, unmount,
    start: async () => {
      fireEvent.click(screen.getByRole('button', { name: '新建终端' }))
      await waitFor(() => expect(terminal).toHaveBeenCalledWith('s', { action: 'open', cols: 84, rows: 14 }))
    },
    emit: (event: TerminalEvent) => act(() => send(event)),
    reply: (value: TerminalReply = { id: 'one', shell: 'pwsh' }) => act(async () => { resolve({ ok: true, value }); await open }),
    reject: () => act(async () => { resolve({ ok: false, error: { code: 'TERMINAL_START', message: 'Shell 不可用' } }); await open }),
    display: (visible: boolean, id?: string) => rerender(show(visible, id)),
  }
}

beforeEach(() => {
  x.dims = { cols: 84, rows: 14 }
  x.osc.clear()
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { x.resize = callback }
    observe() {}
    disconnect() {}
  })
})
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals() })

it('updates a running terminal for the system appearance without starting another shell', async () => {
  const media = Object.assign(new EventTarget(), { matches: false })
  vi.stubGlobal('matchMedia', vi.fn(() => media))
  const ui = fixture()
  await ui.start()
  await ui.reply()
  const initial = x.options
  expect(initial.theme?.background).toBe('#ffffff')
  ui.display(false)
  act(() => { media.matches = true; media.dispatchEvent(new Event('change')) })
  ui.display(true)
  expect(x.options).toBe(initial)
  expect(x.options.theme?.foreground).toBe('#f5f5f7')
  expect(x.options.theme?.background).toBe('#19191b')
  expect(ui.terminal.mock.calls.filter(([, event]) => event.action === 'open')).toHaveLength(1)
  expect(x.dispose).not.toHaveBeenCalled()
})

it('distinguishes an explicit stop from a command that returned an exit code', async () => {
  const ui = fixture()
  await ui.start()
  await ui.reply()
  fireEvent.click(screen.getByRole('button', { name: '终止终端' }))
  ui.emit({ kind: 'exit', sessionId: 's', id: 'one', code: -1073741510 })
  await screen.findByText('终端已停止')
})

it('starts only from explicit user input and drains only matching early output', async () => {
  const ui = fixture()
  ui.display(false); ui.display(true)
  expect(ui.terminal).not.toHaveBeenCalled()
  await ui.start()
  ui.emit({ kind: 'output', sessionId: 'old', id: 'one', data: 'old' })
  ui.emit({ kind: 'output', sessionId: 's', id: 'other', data: 'other' })
  ui.emit({ kind: 'output', sessionId: 's', id: 'one', data: '欢迎' })
  await ui.reply()
  expect(x.write.mock.calls.flat()).toEqual(['欢迎'])
  expect(x.osc.get(52)?.()).toBe(true)
  expect(x.osc.get(8)?.()).toBe(true)
  expect(x.dcs).toHaveBeenCalled()
  act(() => x.input('\x03'))
  act(() => x.input('\x1b[A'))
  expect(ui.terminal).toHaveBeenCalledWith('s', { action: 'input', id: 'one', data: '\x03' })
  expect(ui.terminal).toHaveBeenCalledWith('s', { action: 'input', id: 'one', data: '\x1b[A' })
  ui.display(false)
  expect(x.dispose).not.toHaveBeenCalled()
  ui.emit({ kind: 'output', sessionId: 's', id: 'one', data: '后台' })
  expect(x.write).toHaveBeenCalledWith('后台')
  ui.display(true)
  x.dims = { cols: 94, rows: 19 }
  act(() => x.resize())
  await waitFor(() => expect(ui.terminal).toHaveBeenCalledWith('s', { action: 'resize', id: 'one', cols: 94, rows: 19 }))
  ui.unmount()
  expect(ui.terminal).toHaveBeenCalledWith('s', { action: 'close', id: 'one' })
  expect(x.dispose).toHaveBeenCalledOnce()
  expect(ui.unsubscribe).toHaveBeenCalledOnce()
})

it('stops a project that closed before its shell replied, without attaching it to its successor', async () => {
  const ui = fixture()
  await ui.start()
  ui.display(true, 's2')
  await ui.reply()
  await waitFor(() => expect(ui.terminal).toHaveBeenCalledWith('s', { action: 'close', id: 'one' }))
  expect(x.dispose).toHaveBeenCalledOnce()
  expect(x.focus).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: '新建终端' })).toBeTruthy()
})

it('preserves a fast exit while startup is pending and rejects later output', async () => {
  const ui = fixture()
  await ui.start()
  ui.emit({ kind: 'output', sessionId: 's', id: 'one', data: '测试输出' })
  ui.emit({ kind: 'exit', sessionId: 's', id: 'one', code: 7 })
  await ui.reply()
  await waitFor(() => expect(x.dispose).toHaveBeenCalledOnce())
  ui.emit({ kind: 'output', sessionId: 's', id: 'one', data: 'expired' })
  expect(x.write).not.toHaveBeenCalledWith('expired')
  expect(screen.getByText(/退出.*7/)).toBeTruthy()
})

it('requires paste confirmation, rejects controls and oversize, and cannot paste into another project', async () => {
  const ui = fixture()
  await ui.start()
  await ui.reply()
  const area = document.querySelector('textarea')!
  const paste = (text: string) => fireEvent.paste(area, { clipboardData: { getData: () => text } })
  paste('测试\n命令')
  expect(ui.terminal).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: '确认粘贴' }))
  expect(x.paste).toHaveBeenCalledWith('测试\n命令')
  paste('a\x1b[201~\n')
  expect(screen.queryByRole('button', { name: '确认粘贴' })).toBeNull()
  paste('界'.repeat(12000))
  expect(screen.queryByRole('button', { name: '确认粘贴' })).toBeNull()
  act(() => x.input('界'.repeat(12000)))
  expect(ui.terminal).toHaveBeenCalledTimes(2)
  paste('later')
  ui.display(true, 's2')
  expect(screen.queryByRole('button', { name: '确认粘贴' })).toBeNull()
})

it('does not leak an unapproved shell and releases the session on explicit termination', async () => {
  const refused = fixture()
  await refused.start()
  await refused.reply(null)
  expect(screen.getByRole('button', { name: '新建终端' })).toBeTruthy()
  expect(x.dispose).toHaveBeenCalledOnce()
  refused.unmount()
  const ui = fixture()
  await ui.start()
  await ui.reply()
  fireEvent.click(screen.getByRole('button', { name: '终止终端' }))
  await waitFor(() => expect(ui.terminal).toHaveBeenCalledWith('s', { action: 'close', id: 'one' }))
  await waitFor(() => expect(x.dispose).toHaveBeenCalledTimes(2))
  expect(ui.unsubscribe).toHaveBeenCalledOnce()
})

it('keeps the terminal at a stable size while a paste decision is pending and cancels it when hidden', async () => {
  const ui = fixture()
  await ui.start()
  await ui.reply()
  const area = document.querySelector('textarea')!
  fireEvent.paste(area, { clipboardData: { getData: () => '粘贴内容' } })
  x.dims = { cols: 1, rows: 1 }
  act(() => x.resize())
  expect(ui.terminal).toHaveBeenCalledTimes(1)
  ui.display(false)
  act(() => x.input('hidden'))
  x.dims = { cols: 600, rows: 210 }
  act(() => x.resize())
  expect(ui.terminal).toHaveBeenCalledTimes(1)
  ui.display(true)
  expect(screen.queryByRole('button', { name: '确认粘贴' })).toBeNull()
  expect(x.paste).not.toHaveBeenCalled()
  expect(ui.terminal).toHaveBeenCalledWith('s', { action: 'resize', id: 'one', cols: 500, rows: 200 })
  x.dims = { cols: 1, rows: 1 }
  act(() => x.resize())
  expect(ui.terminal).toHaveBeenCalledWith('s', { action: 'resize', id: 'one', cols: 20, rows: 3 })
})

it('copies only on explicit user action and rejects text dropped into the PTY', async () => {
  const ui = fixture()
  const copy = vi.fn(() => true)
  const original = Object.getOwnPropertyDescriptor(document, 'execCommand')
  Object.defineProperty(document, 'execCommand', { value: copy, configurable: true })
  try {
    await ui.start()
    await ui.reply()
    ui.emit({ kind: 'output', sessionId: 's', id: 'one', data: '\x1b]52;c;dGVzdA==\x07' })
    expect(copy).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '复制选中' }))
    expect(copy).toHaveBeenCalledWith('copy')
    expect(x.key(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, shiftKey: true }))).toBe(false)
    expect(copy).toHaveBeenCalledTimes(2)
    expect(x.key(new KeyboardEvent('keydown', { key: 'v', metaKey: true }))).toBe(false)
    expect(x.key(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true }))).toBe(true)
    const area = document.querySelector('textarea')!
    expect(fireEvent.drop(area, { dataTransfer: { getData: () => 'not input' } })).toBe(false)
    expect(ui.terminal).toHaveBeenCalledTimes(1)
  } finally {
    if (original) Object.defineProperty(document, 'execCommand', original)
    else Reflect.deleteProperty(document, 'execCommand')
  }
})

it('keeps one shell on a delayed approval, reports startup failure and offers retry', async () => {
  const ui = fixture()
  await ui.start()
  const button = screen.getByRole('button', { name: '新建终端' }) as HTMLButtonElement
  expect(button.disabled).toBe(true)
  fireEvent.click(button)
  await ui.reject()
  expect(ui.terminal).toHaveBeenCalledTimes(1)
  expect(ui.unsubscribe).toHaveBeenCalledOnce()
  expect(x.dispose).toHaveBeenCalledOnce()
  expect(screen.getByRole('alert').textContent).toBe('Shell 不可用')
  expect((screen.getByRole('button', { name: '新建终端' }) as HTMLButtonElement).disabled).toBe(false)
})

it('retains the live session on a failed close, ignores stale replies and clears manual paste state', async () => {
  const ui = fixture()
  await ui.start()
  await ui.reply()
  fireEvent.click(screen.getByRole('button', { name: '清屏' }))
  expect(x.clear).toHaveBeenCalledOnce()
  fireEvent.paste(document.querySelector('textarea')!, { clipboardData: { getData: () => '取消' } })
  fireEvent.keyDown(screen.getByRole('button', { name: '取消' }), { key: 'Escape' })
  expect(screen.queryByRole('button', { name: '确认粘贴' })).toBeNull()
  expect(x.paste).not.toHaveBeenCalled()
  ui.terminal.mockResolvedValueOnce({ ok: false, error: { code: 'IO', message: '请重试终止' } })
  fireEvent.click(screen.getByRole('button', { name: '终止终端' }))
  expect((await screen.findByRole('alert')).textContent).toBe('请重试终止')
  expect(x.dispose).not.toHaveBeenCalled()
  ui.terminal.mockResolvedValueOnce({ ok: false, error: { code: 'STALE_SESSION', message: '终端已关闭' } })
  act(() => x.input('a'))
  await waitFor(() => expect(x.dispose).toHaveBeenCalledOnce())
  expect(ui.unsubscribe).toHaveBeenCalledOnce()
})

it('bounds early buffered output, stops on overflow and never writes it to the screen', async () => {
  const ui = fixture()
  await ui.start()
  ui.emit({ kind: 'output', sessionId: 's', id: 'one', data: 'a'.repeat(1024 * 1024 + 1) })
  await ui.reply()
  await waitFor(() => expect(ui.terminal).toHaveBeenCalledWith('s', { action: 'close', id: 'one' }))
  expect((await screen.findByRole('alert')).textContent).toContain('缓冲上限')
  expect(x.write.mock.calls.every(([data]) => data.length === 0)).toBe(true)
})
