// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StudioApp } from '../StudioApp'
import type { StudioBridge, StudioResult, StudioWorkspace, ToolReport } from '../bridge'

vi.mock('@monaco-editor/react', () => ({
  default: ({ value, theme }: { value: string; theme: string }) =>
    <textarea aria-label="剧本文本" data-theme={theme} value={value} readOnly />,
}))
vi.mock('../../ide/kagLanguage', () => ({ registerKagLanguage: vi.fn() }))
const ok = <T,>(value: T): StudioResult<T> => ({ ok: true, value })
const recent = [
  { projectId: 'one', name: '同名工程', root: 'D:/写作/夏日', missing: false },
  { projectId: 'two', name: '同名工程', root: 'D:/编剧/冬夜', missing: false },
  { projectId: 'lost', name: '移动的车站', root: 'E:/旧的地址', missing: true },
]
const opened: StudioWorkspace = { ...recent[0], sessionId: 'new', documents: ['story.ks'], entry: 'story.ks' }
const healthy: ToolReport = { studioVersion: '0.1.0', engineVersion: '1.2.1', platform: 'windows-x64',
  checks: { workspace: [], native: [], web: [], debug: [], terminal: [], git: [] } }
const damaged: ToolReport = { ...healthy, checks: { ...healthy.checks,
  web: [{ component: 'node', code: 'CHANGED' }], git: [{ component: 'git', code: 'MISSING' }] } }
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const click = (name: string | RegExp) => fireEvent.click(button(name))
function start(overrides: Partial<StudioBridge> = {}) {
  const api: StudioBridge = {
    openProject: vi.fn(async () => ok(opened)), reopenProject: vi.fn(async () => ok(opened)),
    recentProjects: vi.fn(async () => ok(recent)), closeProject: async () => ok(null),
    createProject: vi.fn(async () => ok(opened)), revealRecent: vi.fn(async () => ok(null)),
    duplicateRecent: vi.fn(async () => ok({ ...opened, root: 'E:/副本', name: '副本' })),
    relocateRecent: vi.fn(async () => ok(null)), toolReport: vi.fn(async () => ok(healthy)),
    exportDiagnostics: vi.fn(async () => ok(true)), previewStart: vi.fn(), startExport: vi.fn(), exportStatus: vi.fn(),
    loadDraft: async () => ok(null), storeDraft: vi.fn(), clearDraft: vi.fn(), saveDocument: vi.fn(),
    readDocument: async () => ok({ path: opened.entry, text: '欢迎上车', revision: 'r' }),
    ...overrides,
  }
  render(<StudioApp bridge={api} />)
  return api
}
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals() })

it('keeps the first launch quiet and gives equal keyboard access to the two main actions', async () => {
  start({ recentProjects: async () => ok([]), openGuide: vi.fn() })
  await screen.findByText('尚未打开过工程')
  expect(screen.queryByText('开始创作')).toBeNull()
  expect(screen.queryByText('本机环境')).toBeNull()
  expect(screen.queryByRole('searchbox')).toBeNull()
  expect(screen.getByRole('heading', { name: 'Caesura Studio' })).toBeTruthy()
  expect(screen.getByRole('heading', { name: '最近工程' })).toBeTruthy()
  expect(document.querySelector('.studio-welcome img')?.getAttribute('src')).toContain('studio-icon.png')
  for (const name of ['打开工程', '新建工程', '工具体检', '命令面板', '帮助']) expect(button(name)).toBeTruthy()
})

it('makes Ctrl+N and Ctrl+O available on the start page without triggering repeated requests', async () => {
  const api = start()
  await screen.findByText('1.2.1')
  fireEvent.keyDown(window, { key: 'n', ctrlKey: true })
  const dialog = screen.getByRole('dialog', { name: '新建工程' })
  fireEvent.keyDown(window, { key: 'o', ctrlKey: true })
  expect(api.openProject).not.toHaveBeenCalled()
  fireEvent.keyDown(dialog, { key: 'Escape' })
  fireEvent.keyDown(window, { key: 'o', ctrlKey: true, repeat: true })
  expect(api.openProject).not.toHaveBeenCalled()
  fireEvent.keyDown(window, { key: 'o', ctrlKey: true })
  await screen.findByDisplayValue('欢迎上车')
  expect(api.openProject).toHaveBeenCalledTimes(1)
})

it('tracks system changes in place while retaining the search and the open editor model', async () => {
  const media = Object.assign(new EventTarget(), { matches: false })
  vi.stubGlobal('matchMedia', vi.fn(() => media))
  const api = start()
  await screen.findByText('1.2.1')
  const app = screen.getByRole('main')
  expect(app.dataset.appearance).toBe('light')
  const filter = screen.getByRole('searchbox')
  fireEvent.change(filter, { target: { value: '冬夜' } })
  act(() => { media.matches = true; media.dispatchEvent(new Event('change')) })
  expect(app.dataset.appearance).toBe('dark')
  expect(screen.getByDisplayValue('冬夜')).toBe(filter)
  fireEvent.keyDown(filter, { key: 'Enter' })
  const editor = await screen.findByDisplayValue('欢迎上车')
  expect(editor.getAttribute('data-theme')).toBe('vs-dark')
  act(() => { media.matches = false; media.dispatchEvent(new Event('change')) })
  expect(app.dataset.appearance).toBe('light')
  expect(screen.getByDisplayValue('欢迎上车')).toBe(editor)
  expect(editor.getAttribute('data-theme')).toBe('vs')
  expect(api.reopenProject).toHaveBeenCalledTimes(1)
})

it('searches recent names and paths and opens the right original without an implicit copy', async () => {
  const api = start()
  await screen.findByText('1.2.1')
  expect(screen.getAllByText('同名工程')).toHaveLength(2)
  const filter = screen.getByRole('searchbox', { name: '搜索工程' })
  fireEvent.change(filter, { target: { value: '冬夜' } })
  expect(screen.queryByText('D:/写作/夏日')).toBeNull()
  click(/同名工程.*冬夜/)
  await screen.findByDisplayValue('欢迎上车')
  expect(api.reopenProject).toHaveBeenCalledWith('two')
  expect(api.duplicateRecent).not.toHaveBeenCalled()
})

it('reveals or duplicates a saved project only through the host record id', async () => {
  const api = start()
  await screen.findByText('D:/写作/夏日')
  const row = screen.getByText('D:/写作/夏日').closest('li')!
  fireEvent.click(within(row).getByRole('button', { name: /更多操作/ }))
  fireEvent.click(screen.getByRole('menuitem', { name: '打开所在目录' }))
  await waitFor(() => expect(api.revealRecent).toHaveBeenCalledWith('one'))
  expect(api.reopenProject).not.toHaveBeenCalled()
  fireEvent.click(within(row).getByRole('button', { name: /更多操作/ }))
  fireEvent.click(screen.getByRole('menuitem', { name: '创建副本' }))
  await screen.findByDisplayValue('欢迎上车')
  expect(api.duplicateRecent).toHaveBeenCalledWith('one')
  expect(api.reopenProject).not.toHaveBeenCalled()
})

it('retains a missing record on cancelled relocation, never opening or creating its old folder', async () => {
  const api = start()
  const relocate = await screen.findByRole('button', { name: /重新定位/ })
  fireEvent.click(relocate)
  await waitFor(() => expect(api.relocateRecent).toHaveBeenCalledWith('lost'))
  expect(api.reopenProject).not.toHaveBeenCalled()
  expect(api.createProject).not.toHaveBeenCalled()
  expect(screen.getByText('E:/旧的地址')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('associates each relocation button with the right project path even for identical names', async () => {
  start({ recentProjects: async () => ok(recent.slice(0, 2).map(row => ({ ...row, missing: true }))) })
  const buttons = await screen.findAllByRole('button', { name: '重新定位' })
  expect(buttons).toHaveLength(2)
  buttons.forEach((button, index) => {
    const description = document.getElementById(button.getAttribute('aria-describedby') ?? '')
    expect(description?.textContent).toContain(recent[index].name)
    expect(description?.textContent).toContain(recent[index].root)
  })
})

it('explains a degraded capability, rechecks in place and exports only through a host dialog', async () => {
  const report = vi.fn<NonNullable<StudioBridge['toolReport']>>()
    .mockResolvedValueOnce(ok(damaged)).mockResolvedValueOnce(ok(damaged)).mockResolvedValueOnce(ok(healthy))
  const api = start({ toolReport: report })
  await screen.findByText('1.2.1')
  click('工具体检')
  const dialog = screen.getByRole('dialog', { name: '工具体检' })
  expect(await within(dialog).findByText(/Node.js 未通过校验/)).toBeTruthy()
  expect(within(dialog).getByText('未安装')).toBeTruthy()
  click('导出诊断')
  await waitFor(() => expect(api.exportDiagnostics).toHaveBeenCalledWith())
  await screen.findByText('诊断已导出')
  click('重新检查')
  await waitFor(() => expect(within(dialog).getAllByText('可用')).toHaveLength(6))
  fireEvent.keyDown(dialog, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(report.mock.calls).toEqual([[false], [true], [true]])
})

it('offers MCP through tool checks after opening a project, without adding a toolbar action', async () => {
  const config = vi.fn(async () => ok('codex config'))
  start({mcpConfig:config})
  await screen.findByText('1.2.1')
  click('工具体检')
  const initial = screen.getByRole('dialog',{name:'工具体检'})
  await waitFor(() => expect(within(initial).getAllByText('可用')).toHaveLength(6))
  expect(within(initial).queryByRole('button',{name:/连接 AI/})).toBeNull()
  fireEvent.keyDown(initial,{key:'Escape'})
  expect(button('打开工程').hasAttribute('disabled')).toBe(false)
  click('打开工程')
  await screen.findByDisplayValue('欢迎上车')
  expect(screen.queryByRole('button',{name:/连接 AI/})).toBeNull()
  click('工具体检')
  await waitFor(() => expect(button('连接 AI 助手 · MCP').hasAttribute('disabled')).toBe(false))
  expect(config).not.toHaveBeenCalled()
  click('连接 AI 助手 · MCP')
  await screen.findByDisplayValue('codex config')
  expect(config).toHaveBeenCalledWith(opened.sessionId,'codex',false)
  expect(screen.getAllByRole('dialog')).toHaveLength(1)
})

it('keeps writing and native preview available when Node or Git is absent', async () => {
  start({ toolReport: async () => ok(damaged) })
  await screen.findByText('1.2.1')
  click('打开工程')
  await screen.findByDisplayValue('欢迎上车')
  expect(button('运行预览').hasAttribute('disabled')).toBe(false)
  expect(button('导出 Windows 游戏').hasAttribute('disabled')).toBe(false)
  expect(button('导出 Web 游戏').hasAttribute('disabled')).toBe(true)
  expect(button('导出 Web 游戏').title).toContain('工具体检')
  click('工具体检')
  expect(screen.getByRole('dialog')).toBeTruthy()
})

it('reports unavailable checks without inventing a healthy install or a recent item', async () => {
  const api = start({ recentProjects: async () => ok([]), toolReport: async () => ({
    ok: false, error: { code: 'FAILED', message: 'sensitive install location' },
  }) })
  await screen.findByText('尚未打开过工程')
  await screen.findByText('无法完成体检')
  expect(screen.queryByText(/sensitive install location/)).toBeNull()
  expect(screen.queryAllByRole('listitem')).toHaveLength(0)
  expect(api.createProject).not.toHaveBeenCalled()
})

it('does not launch a stale host action when an unavailable engine is reported', async () => {
  const api = start({ toolReport: async () => ok({ ...healthy,
    checks: { ...healthy.checks, workspace: [{ code: 'ARCHITECTURE', component: 'engine' }] },
  }) })
  await screen.findByText('1.2.1')
  expect(button('打开工程').hasAttribute('disabled')).toBe(true)
  await act(async () => click('新建工程'))
  expect(api.createProject).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog', { name: '新建工程' })).toBeNull()
  click('工具体检')
  expect(await screen.findByText(/架构/)).toBeTruthy()
})

it('updates an obsolete healthy badge when a later inspection finds a damaged runtime', async () => {
  const report = vi.fn<NonNullable<StudioBridge['toolReport']>>().mockResolvedValueOnce(ok(healthy))
    .mockResolvedValueOnce(ok(damaged))
  start({ toolReport: report })
  await screen.findByText('1.2.1')
  click('工具体检')
  await screen.findByText(/Node.js 未通过校验/)
  expect(report).toHaveBeenLastCalledWith(true)
})

it('prevents retrying a failed Web export after the check detects a missing tool', async () => {
  const report = vi.fn<NonNullable<StudioBridge['toolReport']>>().mockResolvedValueOnce(ok(healthy))
    .mockResolvedValue(ok(damaged))
  const api = start({ toolReport: report, startExport: vi.fn(async () => ({
    ok: false as const, error: { code: 'TOOLS_NOT_FOUND', message: 'Missing Node' },
  })) })
  await screen.findByText('1.2.1')
  click('打开工程')
  await screen.findByDisplayValue('欢迎上车')
  click('导出 Web 游戏')
  await screen.findByText('Web 游戏导出失败')
  click('工具体检')
  await screen.findByText(/Node.js 未通过校验/)
  click('关闭工具体检')
  expect(button('重新选择导出目录').hasAttribute('disabled')).toBe(true)
  click('重新选择导出目录')
  expect(api.startExport).toHaveBeenCalledTimes(1)
})

it('warns about retained incomplete drafts without blocking the saved document', async () => {
  start({ openProject: async () => ok({ ...opened, draftRemainder: true }) })
  await screen.findByText('1.2.1')
  click('打开工程')
  await screen.findByDisplayValue('欢迎上车')
  expect(screen.getByText(/未完成的草稿文件/)).toBeTruthy()
})
