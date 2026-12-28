// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StudioApp } from './StudioApp'
import type { StudioAssetReferenceReport, StudioBridge, StudioDocument, StudioDraft, StudioExportJob, StudioResult, StudioTranslationReport } from './bridge'

// @monaco-editor/react's model is replaced at the browser boundary. Writes
// still travel through the Studio workbench and its typed desktop bridge.
vi.mock('@monaco-editor/react', () => ({
  default: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
    <textarea aria-label="剧本文本" value={value} onChange={(event) => onChange(event.target.value)} />
  ),
}))
vi.mock('../ide/kagLanguage', () => ({ registerKagLanguage: vi.fn() }))

const project = {
  sessionId: 'session-1',
  projectId: 'project-1',
  root: 'E:/创作项目',
  name: '初次创作',
  entry: 'story.ks',
  documents: ['story.ks', 'second.ks'],
}

const ok = <T,>(value: T): StudioResult<T> => ({ ok: true, value })

function bridge(overrides: Partial<StudioBridge> = {}): StudioBridge {
  return {
    openProject: vi.fn(async () => ok(project)),
    reopenProject: vi.fn(async () => ok(project)),
    closeProject: vi.fn(async () => ok(null)),
    recentProjects: vi.fn(async () => ok([])),
    readDocument: vi.fn(async (_session, path) => ok({ path, text: '\uFEFF原句\r\n; 下一行\r\n', revision: 'original' })),
    saveDocument: vi.fn(async (_session, path, text) => ok({ path, text, revision: 'written' })),
    loadDraft: vi.fn(async () => ok(null)),
    storeDraft: vi.fn(async () => ok(null)),
    clearDraft: vi.fn(async () => ok(null)),
    ...overrides,
  }
}

async function open() {
  fireEvent.click(screen.getByRole('button', { name: '打开工程' }))
  return screen.findByRole('textbox', { name: '剧本文本' })
}

afterEach(cleanup)

describe('Studio workbench', () => {
  afterEach(() => window.localStorage.clear())

  function connectMcp() {
    fireEvent.keyDown(window, {key:'P', ctrlKey:true, shiftKey:true})
    const input = screen.getByRole('combobox', {name:'命令面板'})
    fireEvent.change(input, {target:{value:'>MCP'}})
    fireEvent.keyDown(input, {key:'Enter'})
  }

  it('shows the engine MCP configuration only for an open project and requires an explicit write choice', async () => {
    const config = vi.fn(async (_id:string, client:string, write:boolean) => ok('raw ' + client + (write ? ' --write' : '')))
    render(<StudioApp bridge={bridge({mcpConfig:config})} />)
    expect(screen.queryByText(/连接 AI 助手/)).toBeNull()
    await open()
    expect(config).not.toHaveBeenCalled()
    connectMcp()
    const dialog = await screen.findByRole('dialog', {name:'连接 AI 助手 · MCP'})
    const output = await screen.findByDisplayValue('raw codex') as HTMLTextAreaElement
    expect(output.readOnly).toBe(true)
    expect(config).toHaveBeenCalledWith(project.sessionId, 'codex', false)
    const clients = screen.getByRole('combobox', {name:'客户端'}) as HTMLSelectElement
    expect(clients.options.length).toBe(11)
    fireEvent.change(screen.getByRole('combobox',{name:'访问权限'}), {target:{value:'write'}})
    await screen.findByDisplayValue('raw codex --write')
    expect(config).toHaveBeenLastCalledWith(project.sessionId, 'codex', true)
    fireEvent.change(clients, {target:{value:'vscode'}})
    await screen.findByDisplayValue('raw vscode')
    expect(config).toHaveBeenLastCalledWith(project.sessionId, 'vscode', false)
    const writeText = vi.fn(async () => {})
    const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    Object.defineProperty(navigator, 'clipboard', {configurable:true, value:{writeText}})
    try {
      fireEvent.click(screen.getByRole('button',{name:'复制配置'}))
      await waitFor(() => expect(writeText).toHaveBeenCalledWith('raw vscode'))
      expect(writeText).toHaveBeenCalledOnce()
      await screen.findByText('配置已复制')
    } finally {
      if (previous) Object.defineProperty(navigator, 'clipboard', previous)
      else Reflect.deleteProperty(navigator, 'clipboard')
    }
    fireEvent.keyDown(dialog, {key:'Escape'})
    expect(screen.queryByLabelText('MCP 配置')).toBeNull()
    connectMcp()
    await screen.findByDisplayValue('raw codex')
    expect(config).toHaveBeenLastCalledWith(project.sessionId, 'codex', false)
  })

  it('discards late MCP output after changing clients and never shows the old path after switching projects', async () => {
    let finish!: (value: StudioResult<string>) => void
    const pending = new Promise<StudioResult<string>>(resolve => { finish = resolve })
    const mcpConfig = vi.fn<NonNullable<StudioBridge['mcpConfig']>>()
      .mockReturnValueOnce(pending).mockResolvedValueOnce(ok('new client')).mockReturnValueOnce(pending)
      .mockResolvedValueOnce(ok('other project'))
    const openProject = vi.fn<StudioBridge['openProject']>().mockResolvedValueOnce(ok(project))
      .mockResolvedValueOnce(ok({...project,projectId:'two',sessionId:'other',root:'D:/其他工程',name:'另一本书'}))
    render(<StudioApp bridge={bridge({openProject,mcpConfig})} />)
    await open()
    connectMcp()
    expect((screen.getByRole('button',{name:'复制配置'}) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('客户端'), {target:{value:'cursor'}})
    await screen.findByDisplayValue('new client')
    fireEvent.change(screen.getByLabelText('客户端'), {target:{value:'claude'}})
    expect(screen.queryByDisplayValue('new client')).toBeNull()
    fireEvent.click(screen.getByRole('button',{name:'关闭 MCP 配置'}))
    fireEvent.click(screen.getByRole('button',{name:'打开工程'}))
    await screen.findByText('另一本书')
    connectMcp()
    await screen.findByDisplayValue('other project')
    await act(async () => finish(ok('old path')))
    expect(screen.queryByDisplayValue('old path')).toBeNull()
    expect(screen.getByDisplayValue('other project')).toBeTruthy()
    expect(mcpConfig).toHaveBeenLastCalledWith('other','codex',false)
  })

  it('keeps recovery sessions read-only, retries a failed request and offers manual copying', async () => {
    const mcpConfig = vi.fn<NonNullable<StudioBridge['mcpConfig']>>()
      .mockResolvedValueOnce({ok:false,error:{code:'TOOLS_NOT_FOUND',message:'internal path'}})
      .mockResolvedValueOnce(ok('read-only config'))
    render(<StudioApp bridge={bridge({mcpConfig,openProject:async () => ok({...project,recovery:{blocked:true,message:'恢复中'}})})} />)
    await open()
    connectMcp()
    await screen.findByText(/未能生成配置/)
    expect(screen.queryByText(/internal path/)).toBeNull()
    expect((screen.getByLabelText('访问权限') as HTMLSelectElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button',{name:'重试'}))
    const text = await screen.findByDisplayValue('read-only config') as HTMLTextAreaElement
    fireEvent.click(screen.getByRole('button',{name:'复制配置'}))
    await screen.findByText(/已选中配置/)
    expect(text.selectionStart).toBe(0)
    expect(text.selectionEnd).toBe(text.value.length)
    expect(mcpConfig.mock.calls.every(([, , writable]) => !writable)).toBe(true)
  })

  it('imports an old script from the launcher, keeps its source and shows where to find old drafts', async () => {
    const result = { ...project, root: 'E:/初次创作-Ksn', entry: '短篇.Ksn', documents: ['短篇.Ksn'],
      imported: {source: 'E:/初次创作.ks', draftCount: 1} }
    const reveal = vi.fn(async () => ok(null))
    const api = bridge({importScript: async () => ok(result), revealOriginalDrafts: reveal})
    render(<StudioApp bridge={api} />)
    fireEvent.click(screen.getByRole('button', {name: '导入 .ks 剧本'}))
    await screen.findByRole('textbox', {name: '剧本文本'})
    expect(api.readDocument).toHaveBeenCalledWith(project.sessionId, '短篇.Ksn')
    expect(screen.getByText(/原件已保留/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', {name: '查看原工程草稿'}))
    await waitFor(() => expect(reveal).toHaveBeenCalledWith(project.sessionId))
  })

  it('keeps selection cancellation inert and enables retry in the script picker after an import collision', async () => {
    const importScript = vi.fn<NonNullable<StudioBridge['importScript']>>()
      .mockResolvedValueOnce({ok:false,error:{code:'KSN_CONFLICT',message:'文件名冲突'}})
      .mockResolvedValueOnce(ok(null))
    const api = bridge({importScript})
    render(<StudioApp bridge={api} />)
    fireEvent.click(screen.getByRole('button', {name: '导入 .ks 剧本'}))
    const retry = await screen.findByRole('button', {name: '重新选择剧本'})
    fireEvent.click(retry)
    await waitFor(() => expect(importScript).toHaveBeenCalledTimes(2))
    expect(api.openProject).not.toHaveBeenCalled()
    expect(api.readDocument).not.toHaveBeenCalled()
  })

  it('queues a script import behind draft resolution and keeps the active text after picker cancellation', async () => {
    const importScript = vi.fn(async () => ok(null))
    const api = bridge({importScript})
    render(<StudioApp bridge={api} />)
    const editor = await open() as HTMLTextAreaElement
    fireEvent.change(editor, {target:{value:'先保留这一句。'}})
    const invoke = () => {
      fireEvent.keyDown(window, {key:'P', ctrlKey:true, shiftKey:true})
      const query = screen.getByRole('combobox', {name:'命令面板'})
      fireEvent.change(query, {target:{value:'>导入 .ks 剧本'}})
      fireEvent.keyDown(query, {key:'Enter'})
    }
    invoke()
    fireEvent.click(await screen.findByRole('button', {name:'取消'}))
    expect(importScript).not.toHaveBeenCalled()
    invoke()
    fireEvent.click(await screen.findByRole('button', {name:'保留草稿'}))
    await waitFor(() => expect(importScript).toHaveBeenCalledOnce())
    expect(api.storeDraft).toHaveBeenCalledWith(project.sessionId, expect.objectContaining({text:'\uFEFF先保留这一句。'}))
    expect(api.saveDocument).not.toHaveBeenCalled()
    expect(editor.value).toBe('先保留这一句。')
  })

  it('shows one side at a time on a narrow display and restores the expanded layout on resize', async () => {
    const width = window.innerWidth
    const resize = (value: number) => {
      Object.defineProperty(window, 'innerWidth', { value, configurable: true })
      fireEvent(window, new Event('resize'))
    }
    try {
      resize(641)
      render(<StudioApp bridge={bridge({
        sceneBoundaries: vi.fn(async () => ok({ labels: [], scenes: [], appendOffset: 0 })),
      })} />)
      await open()
      const sidebar = () => screen.getByLabelText('工程剧本').closest('[hidden]')
      const right = () => screen.getByLabelText('剧情制作').closest('[hidden]')
      expect(sidebar()).not.toBeNull()
      expect(right()).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: '剧本' }))
      expect(sidebar()).toBeNull()
      expect(right()).not.toBeNull()
      fireEvent.click(screen.getByRole('button', { name: '显示剧情制作栏' }))
      expect(sidebar()).not.toBeNull()
      expect(right()).toBeNull()
      resize(1450)
      expect(sidebar()).toBeNull()
      expect(right()).toBeNull()
    } finally { resize(width) }
  })

  it('switches workspaces without closing views, removing breakpoints or saving drafts', async () => {
    const api = bridge({ debugStart: vi.fn(), debugCommand: vi.fn(), onDebugEvent: () => () => {},
      sceneBoundaries: vi.fn(async () => ok({ labels: [], scenes: [], appendOffset: 0 })) })
    render(<StudioApp bridge={api} />)
    const editor = await open()
    fireEvent.change(editor, { target: { value: '一段未保存的新对白' } })
    fireEvent.keyDown(window, { key: 'F9' })
    fireEvent.keyDown(window, { key: '\\', ctrlKey: true })
    const presets = screen.getByLabelText('工作区布局')
    const choose = (value: string) => fireEvent.change(presets, { target: { value } })
    choose('writing')
    expect(screen.getByLabelText('剧情制作').closest('[hidden]')).not.toBeNull()
    expect(screen.getAllByDisplayValue('一段未保存的新对白')).toHaveLength(2)
    choose('stage')
    expect(screen.getByLabelText('剧情制作').closest('[hidden]')).toBeNull()
    expect(screen.getByLabelText('工程剧本').closest('[hidden]')).not.toBeNull()
    choose('debug')
    expect(screen.getByLabelText('运行和调试')).toBeTruthy()
    expect(screen.getByLabelText(/移除断点 story.ks/)).toBeTruthy()
    expect(api.debugStart).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '还原工作台布局' }))
    expect(screen.getByDisplayValue('一段未保存的新对白')).toBeTruthy()
    expect(screen.getByLabelText('工程剧本').closest('[hidden]')).toBeNull()
    expect(screen.getByLabelText('剧情制作').closest('[hidden]')).toBeNull()
    choose('debug')
    expect(screen.getByLabelText(/移除断点 story.ks/)).toBeTruthy()
    expect(api.saveDocument).not.toHaveBeenCalled()
    expect(api.closeProject).not.toHaveBeenCalled()
  })

  it('keeps the new title and old draft when saving before a project switch fails', async () => {
    const api = bridge({
      chooseProjectFolder: async () => ok({ root: 'E:/作品', token: 'folder' }),
      createProject: vi.fn(async () => ok({ ...project, sessionId: 'two' })),
      saveDocument: async () => ({ ok: false, error: { code: 'READ_ONLY', message: '原稿只读' } }),
    })
    render(<StudioApp bridge={api} />)
    const editor = await open()
    fireEvent.change(editor, { target: { value: '旧稿待保存' } })
    fireEvent.click(screen.getByRole('button', { name: '新建工程' }))
    fireEvent.change(screen.getByLabelText('工程名称'), { target: { value: '新作 第一天' } })
    fireEvent.click(screen.getByRole('button', { name: '创建工程' }))
    fireEvent.click(await screen.findByRole('button', { name: '保存全部并继续' }))
    expect((await screen.findByText(/可再次点击创建工程并选择保留草稿/)).textContent).toContain('原稿只读')
    expect(api.createProject).not.toHaveBeenCalled()
    expect(screen.getByDisplayValue('新作 第一天')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '创建工程' }))
    fireEvent.click(await screen.findByRole('button', { name: '保留草稿' }))
    await waitFor(() => expect(api.createProject).toHaveBeenCalledOnce())
    expect(api.storeDraft).toHaveBeenCalledWith(project.sessionId, expect.objectContaining({ text: expect.stringContaining('旧稿待保存') }))
  })

  it('explains a broken manifest, keeps the old draft and reopens through the normal switch guard', async () => {
    const openProject = vi.fn<StudioBridge['openProject']>().mockResolvedValueOnce(ok(project))
      .mockResolvedValueOnce({ ok: false, error: { code: 'INVALID_MANIFEST', message: 'Expected JSON object.' } })
      .mockResolvedValueOnce(ok(null))
    const desktop = bridge({ openProject })
    render(<StudioApp bridge={desktop} />)
    const editor = await open() as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: '这份稿子不能消失' } })
    fireEvent.click(screen.getByRole('button', { name: '打开工程' }))
    fireEvent.click(screen.getByRole('button', { name: '保留草稿' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('caesura.project.json')
    expect(alert.textContent).toContain('工程清单')
    expect(alert.textContent).toContain('Expected JSON object.')
    expect(alert.textContent).not.toContain(project.root)
    fireEvent.click(screen.getByRole('button', { name: '重新选择工程' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(openProject).toHaveBeenCalledTimes(2)
    expect(desktop.saveDocument).not.toHaveBeenCalled()
    expect(editor.value).toBe('这份稿子不能消失')
  })

  it('offers another folder for an empty workspace and does not launch an empty preview', async () => {
    const openProject = vi.fn<StudioBridge['openProject']>()
      .mockResolvedValueOnce(ok({ ...project, entry: '', documents: [] }))
      .mockResolvedValueOnce(ok({ ...project, sessionId: 'valid' }))
    const previewStart = vi.fn()
    render(<StudioApp bridge={bridge({ openProject, previewStart, createDocument: vi.fn() })} />)
    fireEvent.click(screen.getByRole('button', { name: '打开工程' }))
    await screen.findByText('此工程内没有找到剧本。')
    expect((screen.getByRole('button', { name: '运行预览' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '新建剧本' }) as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: '重新选择工程' }))
    await screen.findByRole('textbox', { name: '剧本文本' })
    expect(previewStart).not.toHaveBeenCalled()
    expect((screen.getByRole('button', { name: '运行预览' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('retries a missing runtime once, keeping the script and blocking a dirty retry', async () => {
    let finish!: (result: StudioResult<{ running: boolean }>) => void
    const previewStart = vi.fn<NonNullable<StudioBridge['previewStart']>>()
      .mockResolvedValueOnce({ ok: false, error: { code: 'ENGINE_NOT_FOUND', message: 'Missing runtime' } })
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const desktop = bridge({ previewStart })
    render(<StudioApp bridge={desktop} />)
    const editor = await open() as HTMLTextAreaElement
    const before = editor.value
    fireEvent.click(screen.getByRole('button', { name: '运行预览' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('引擎')
    expect(alert.textContent).toContain('安装')
    const retry = screen.getByRole('button', { name: '重试预览' }) as HTMLButtonElement
    fireEvent.change(editor, { target: { value: '正在调整' } })
    expect(retry.disabled).toBe(true)
    fireEvent.change(editor, { target: { value: before } })
    act(() => { fireEvent.click(retry); fireEvent.click(retry) })
    expect(previewStart).toHaveBeenCalledTimes(2)
    await act(async () => finish(ok({ running: true })))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(editor.value).toBe(before)
    expect(desktop.saveDocument).not.toHaveBeenCalled()
  })

  it.each(['web', 'windows', 'native'] as const)('keeps the %s export target and asks for a writable location', async target => {
    const failed = { jobId: 'broken', phase: 'failed', target, output: 'E:/只读目录', log: '诊断记录', cancellable: false,
      error: target === 'windows' ? { code: 'OUTPUT_NOT_WRITABLE', message: '目标不可用' }
        : { code: 'EXPORT_FAILED', message: '[WinError 5] Access is denied' } } satisfies StudioExportJob
    const startExport = vi.fn<NonNullable<StudioBridge['startExport']>>()
      .mockResolvedValueOnce(ok(failed)).mockResolvedValueOnce(ok(null))
    const host = target === 'native' ? 'darwin' : 'win32'
    const desktop = bridge({ authorPlatform: host, startExport, exportStatus: vi.fn() })
    render(<StudioApp bridge={desktop} />)
    await open()
    const name = target === 'native' ? 'macOS' : target === 'windows' ? 'Windows' : 'Web'
    fireEvent.click(screen.getByRole('button', { name: '导出 ' + name + ' 游戏' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('E:/只读目录')
    expect(alert.textContent).toContain('写入')
    const retry = screen.getByRole('button', { name: '重新选择导出目录' })
    act(() => { fireEvent.click(retry); fireEvent.click(retry) })
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(startExport.mock.calls).toEqual([[project.sessionId, target], [project.sessionId, target]])
    expect(desktop.exportStatus).not.toHaveBeenCalled()
    expect(screen.queryByText('导出完成')).toBeNull()
  })

  it('can recover a rejected output folder before a job is created', async () => {
    const startExport = vi.fn<NonNullable<StudioBridge['startExport']>>()
      .mockResolvedValueOnce({ ok: false, error: { code: 'INVALID_OUTPUT', message: 'Invalid output' } })
      .mockResolvedValueOnce(ok(null))
    render(<StudioApp bridge={bridge({ startExport, exportStatus: vi.fn() })} />)
    await open()
    fireEvent.click(screen.getByRole('button', { name: '导出 Web 游戏' }))
    expect((await screen.findByRole('alert')).textContent).toContain('工程和 Studio 安装目录之外')
    fireEvent.click(screen.getByRole('button', { name: '重新选择导出目录' }))
    await waitFor(() => expect(startExport).toHaveBeenCalledTimes(2))
    expect(startExport).toHaveBeenLastCalledWith(project.sessionId, 'web')
  })

  it('does not refer to an absent log when export returns no diagnostics', async () => {
    const job = { jobId: 'empty', phase: 'failed', target: 'web', output: 'E:/output', log: '', cancellable: false,
      error: { code: 'EXPORT_FAILED', message: 'Process closed' } } satisfies StudioExportJob
    render(<StudioApp bridge={bridge({ startExport: async () => ok(job), exportStatus: vi.fn() })} />)
    await open()
    fireEvent.click(screen.getByRole('button', { name: '导出 Web 游戏' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).not.toContain('导出日志')
    expect(alert.textContent).toContain('错误详情')
    fireEvent.click(screen.getByRole('button', { name: '关闭提示' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('accepts F11 while a read-only stage reveal is awaiting its reply and ignores late errors after a step', async () => {
    let notify!: Parameters<NonNullable<StudioBridge['onDebugEvent']>>[0]
    let complete!: (reply: StudioResult<unknown>) => void
    const pending = new Promise<StudioResult<unknown>>(resolve => { complete = resolve })
    const start = vi.fn<NonNullable<StudioBridge['debugStart']>>(async (_id, runId) => ok({ runId }))
    const send = vi.fn<NonNullable<StudioBridge['debugCommand']>>(async (_id, _runId, input) => {
      if (input.command === 'stage' && input.action.action === 'reveal') return pending
      if (input.command === 'stack') return ok([])
      return ok(null)
    })
    render(<StudioApp bridge={bridge({ debugStart: start, debugCommand: send,
      onDebugEvent(listener) { notify = listener; return () => {} } })} />)
    await open()
    fireEvent.keyDown(window, { key: 'F5' })
    await waitFor(() => expect(start).toHaveBeenCalledOnce())
    const [sessionId, runId] = start.mock.calls[0]
    await act(async () => {
      notify({ sessionId, runId, seq: 1, kind: 'stopped', reason: 'breakpoint', pauseId: 8 })
      notify({ sessionId, runId, seq: 2, kind: 'frame', visual: {
        revision: 5, width: 1920, height: 1080, file: 'story.ks', waiting: false, reason: 'breakpoint',
        current: { key: 'current', cmd: 'call', line: 2 },
        nodes: [], edges: [], actors: [],
        cues: [{ key: 'c1', cmd: 'csp', line: 1, column: 1, current: false, breakpoint: false }],
      } })
    })
    fireEvent.click(screen.getByRole('button', { name: /\[csp\]/ }))
    expect(send).toHaveBeenCalledWith(sessionId, runId,
      { command: 'stage', action: { action: 'reveal', revision: 5, key: 'c1' } })
    fireEvent.keyDown(window, { key: 'F11' })
    expect(send).toHaveBeenCalledWith(sessionId, runId, { command: 'stepIn', pauseId: 8 })
    await act(async () => {
      notify({ sessionId, runId, seq: 3, kind: 'running' })
      complete({ ok: false, error: { code: 'STALE_FRAME', message: '过期定位' } })
      await pending
    })
    expect(screen.queryByText('过期定位')).toBeNull()
  })


  it('adds the initial command-line project to the recent list before closing it', async () => {
    let hasOpened = false
    const desktop = bridge({
      recentProjects: async () => ok(hasOpened ? [project] : []),
      initialProject: async () => { hasOpened = true; return ok(project) },
    })
    render(<StudioApp bridge={desktop} />)
    await screen.findByRole('textbox', { name: '剧本文本' })
    fireEvent.click(screen.getByRole('button', { name: '关闭工程' }))
    await screen.findByRole('button', { name: /初次创作/ })
  })

  it('records edits in the pane focused while an ordinary preview was being prepared', async () => {
    let release!: () => void
    const preparing = new Promise<void>(resolve => { release = resolve })
    const desktop = bridge({ previewStart: async () => { await preparing; return ok({ running: true }) } })
    render(<StudioApp bridge={desktop} />)
    await open()
    fireEvent.keyDown(window, { key: '\\', ctrlKey: true })
    fireEvent.click(screen.getByRole('button', { name: 'second.ks' }))
    await screen.findByRole('button', { name: 'second.ks', current: 'page' })
    fireEvent.click(screen.getByRole('button', { name: '运行预览' }))
    await screen.findByText('正在启动预览…')
    const left = screen.getAllByRole('textbox', { name: '剧本文本' })[0]
    act(() => left.focus())
    await act(async () => { release(); await preparing })
    await screen.findByText('预览已启动')
    fireEvent.change(left, { target: { value: '取消后修改' } })
    fireEvent.keyDown(window, { key: 's', ctrlKey: true })
    await waitFor(() => expect(desktop.saveDocument).toHaveBeenCalledWith(project.sessionId, 'story.ks', '\uFEFF取消后修改', 'original'))
  })


  it('offers Stop during preview preparation and does not show a cancelled build as a failure', async () => {
    let cancel!: (reply: StudioResult<{ running: boolean }>) => void
    const preparing = new Promise<StudioResult<{ running: boolean }>>(resolve => { cancel = resolve })
    const desktop = bridge({
      previewStart: vi.fn(() => preparing),
      previewStop: vi.fn(async () => {
        cancel({ ok: false, error: { code: 'CANCELLED', message: 'Preview was stopped.' } })
        return ok(null)
      }),
      previewStatus: vi.fn(async () => ok({ running: false })),
      debugStart: vi.fn(), debugCommand: vi.fn(), onDebugEvent: () => () => {},
    })
    render(<StudioApp bridge={desktop} />)
    await open()
    fireEvent.keyDown(window, { key: 'F5', ctrlKey: true })
    expect(screen.getByRole('button', { name: '停止预览' }).hasAttribute('disabled')).toBe(false)
    fireEvent.keyDown(window, { key: 'F5', shiftKey: true })
    await screen.findByText('预览已停止')
    expect(desktop.previewStop).toHaveBeenCalledWith(project.sessionId)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('button', { name: '运行预览' }).hasAttribute('disabled')).toBe(false)
  })


  it('routes navigation and saving to the focused split without forking a shared document', async () => {
    const desktop = bridge({ debugStart: vi.fn(), debugCommand: vi.fn(), onDebugEvent: () => () => {} })
    render(<StudioApp bridge={desktop} />)
    await open()
    fireEvent.keyDown(window, { key: '\\', ctrlKey: true })
    const editors = () => screen.getAllByRole('textbox', { name: '剧本文本' }) as HTMLTextAreaElement[]
    expect(editors()).toHaveLength(2)
    expect(document.querySelectorAll('.studio-editor-groups')).toHaveLength(1)
    fireEvent.change(editors()[1], { target: { value: '两边看到同一句' } })
    expect(editors().map(item => item.value)).toEqual(['两边看到同一句', '两边看到同一句'])
    fireEvent.click(screen.getByRole('button', { name: 'second.ks' }))
    await waitFor(() => expect(editors()[1].value).toContain('原句'))
    fireEvent.change(editors()[1], { target: { value: '支线剧本' } })
    expect(editors()[0].value).toBe('两边看到同一句')
    fireEvent.focus(editors()[0])
    fireEvent.keyDown(window, { key: 's', ctrlKey: true })
    await waitFor(() => expect(desktop.saveDocument).toHaveBeenCalledWith(project.sessionId, 'story.ks', '\uFEFF两边看到同一句', 'original'))
    await waitFor(() => expect(screen.getByRole('button', { name: '保存全部' }).hasAttribute('disabled')).toBe(false))
    fireEvent.keyDown(window, { key: '2', ctrlKey: true })
    fireEvent.keyDown(window, { key: '\\', ctrlKey: true })
    expect(editors()).toHaveLength(1)
    expect(editors()[0].value).toBe('支线剧本')
    expect(desktop.saveDocument).toHaveBeenCalledTimes(1)
  })


  it('retains separate Native and Web reports and opens diagnostics after the check dialog closes', async () => {
    const checkProject = vi.fn<NonNullable<StudioBridge['checkProject']>>(async (_owner, target) =>
      ok({ schema: 1, target, passed: false, diagnostics: [{ severity: 'error', code: 'ERROR',
        path: 'second.ks', message: '检查结果 ' + target, line: 3, column: 2 }] }))
    const desktop = bridge({ debugStart: vi.fn(), debugCommand: vi.fn(), onDebugEvent: () => () => {}, checkProject })
    render(<StudioApp bridge={desktop} />)
    await open()
    fireEvent.keyDown(window, { key: 'B', ctrlKey: true, shiftKey: true })
    await screen.findByText('检查结果 native')
    expect(checkProject).toHaveBeenCalledWith(project.sessionId, 'native')
    fireEvent.click(screen.getByRole('button', { name: '问题检查' }))
    await screen.findByLabelText('检查目标')
    fireEvent.change(screen.getByLabelText('检查目标'), { target: { value: 'web' } })
    await screen.findByText('检查结果 web', { selector: '.studio-problems p' })
    fireEvent.click(screen.getByRole('button', { name: '返回编辑器' }))
    expect(screen.getByText('检查结果 native')).toBeTruthy()
    expect(screen.getByText('检查结果 web')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('筛选问题来源'), { target: { value: 'web' } })
    expect(screen.queryByText('检查结果 native')).toBeNull()
    fireEvent.click(screen.getByText('检查结果 web'))
    await screen.findByRole('button', { name: 'second.ks', current: 'page' })
    fireEvent.click(screen.getAllByRole('button', { name: '输出' }).at(-1)!)
    await waitFor(() => expect(screen.getByRole('log').textContent).toContain('Web 游戏'))
  })


  it('preserves the hidden terminal, keeps its keystrokes local and never starts it on a shortcut', async () => {
    const desktop = bridge({ terminal: vi.fn(), onTerminalEvent: () => () => {},
      debugStart: vi.fn(), debugCommand: vi.fn(), onDebugEvent: () => () => {} })
    render(<StudioApp bridge={desktop} />)
    await open()
    fireEvent.keyDown(window, { key: '`', code: 'Backquote', ctrlKey: true })
    const button = screen.getByRole('button', { name: '新建终端' })
    fireEvent.keyDown(button, { key: 'F5' })
    fireEvent.keyDown(button, { key: 'p', ctrlKey: true })
    expect(screen.queryByRole('combobox', { name: '快速打开' })).toBeNull()
    expect(screen.getAllByRole('combobox')).toEqual([screen.getByLabelText('工作区布局')])
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(desktop.debugStart).not.toHaveBeenCalled()
    fireEvent.keyDown(button, { key: '`', code: 'Backquote', ctrlKey: true })
    expect(screen.queryByRole('button', { name: '新建终端' })).toBeNull()
    expect(button.isConnected).toBe(true)
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true })
    expect(screen.getByRole('button', { name: '新建终端' })).toBe(button)
    expect(desktop.terminal).not.toHaveBeenCalled()
  })


  it('runs KAG in Studio without an external editor, rejects retired events and stops on edits', async () => {
    let notify!: Parameters<NonNullable<StudioBridge['onDebugEvent']>>[0]
    const start = vi.fn<NonNullable<StudioBridge['debugStart']>>(async (_id, runId) => ok({ runId }))
    const command = vi.fn<NonNullable<StudioBridge['debugCommand']>>(async (_id, _runId, input) => {
      if (input.command === 'stack') return ok([{ name: '[ch] story.ks', id: 3, path: 'story.ks', line: 1, column: 1 }])
      if (input.command === 'scopes') return ok([{ name: 'f', variablesReference: 8 }])
      if (input.command === 'variables') return ok([{ name: 'score', value: '7', type: 'number', variablesReference: 0, evaluateName: 'f.score' }])
      return ok(null)
    })
    const desktop = bridge({ debugStart: start, debugCommand: command,
      onDebugEvent(callback) { notify = callback; return () => {} } })
    render(<StudioApp bridge={desktop} />)
    const source = await open()
    expect(desktop.openWorkbench).toBeUndefined()
    fireEvent.keyDown(window, { key: 'F9' })
    fireEvent.keyDown(window, { key: 'F5' })
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1))
    const [sessionId, runId, options] = start.mock.calls[0]
    expect(options.breakpoints).toEqual([expect.objectContaining({ path: 'story.ks', line: 1 })])
    act(() => {
      notify({ sessionId, runId: 'older', seq: 9, kind: 'output', text: '过期错误', error: true })
      notify({ sessionId, runId, seq: 1, kind: 'stopped', reason: 'breakpoint', pauseId: 3 })
    })
    expect(await screen.findByText('[ch] story.ks')).toBeTruthy()
    expect(screen.queryByText('过期错误')).toBeNull()
    fireEvent.keyDown(window, { key: 'F10' })
    await waitFor(() => expect(command).toHaveBeenCalledWith(sessionId, runId, { command: 'next', pauseId: 3 }))
    fireEvent.change(source, { target: { value: '编辑新剧本' } })
    await waitFor(() => expect(command).toHaveBeenCalledWith(sessionId, runId, { command: 'stop' }))
    expect(desktop.saveDocument).not.toHaveBeenCalled()
  })

  it('asks before saving an unsaved script for a debug build', async () => {
    const start = vi.fn()
    const desktop = bridge({ debugStart: start, debugCommand: vi.fn(), onDebugEvent: () => () => {} })
    render(<StudioApp bridge={desktop} />)
    const source = await open()
    fireEvent.change(source, { target: { value: '未确认的新台词' } })
    fireEvent.keyDown(window, { key: 'F5' })
    expect(await screen.findByText('保存并调试')).toBeTruthy()
    expect(start).not.toHaveBeenCalled()
    expect(desktop.saveDocument).not.toHaveBeenCalled()
  })

  it('opens the full workbench for the current saved project and reloads clean buffers on return', async () => {
    const launch = vi.fn(async () => ok({ launched: true as const }))
    const read = vi.fn<StudioBridge['readDocument']>()
      .mockResolvedValueOnce(ok({ path: 'story.ks', text: '原稿', revision: 'base' }))
      .mockResolvedValueOnce(ok({ path: 'story.ks', text: '在专业工作区写入', revision: 'advanced' }))
    const refresh = vi.fn(async () => ok({ ...project, documents: [...project.documents, 'added.ks'] }))
    const desktop = bridge({ openWorkbench: launch, readDocument: read, refreshProject: refresh })
    render(<StudioApp bridge={desktop} />)
    const editor = await open()
    fireEvent.click(screen.getByRole('button', { name: '专业工作区' }))
    await screen.findByText('专业工作区已启动')
    expect(launch).toHaveBeenCalledTimes(1)
    expect(launch).toHaveBeenCalledWith(project.sessionId)
    fireEvent(window, new Event('focus'))
    await waitFor(() => expect((editor as HTMLTextAreaElement).value).toBe('在专业工作区写入'))
    await screen.findByRole('button', { name: 'added.ks' })
    expect(refresh).toHaveBeenCalledWith(project.sessionId)
    expect(desktop.saveDocument).not.toHaveBeenCalled()
  })

  it('does not hand off a dirty document or overwrite typing that started during a focus refresh', async () => {
    const launch = vi.fn(async () => ok({ launched: true as const }))
    let finishRefresh!: (result: StudioResult<StudioDocument>) => void
    const read = vi.fn<StudioBridge['readDocument']>()
      .mockResolvedValueOnce(ok({ path: 'story.ks', text: '原稿', revision: 'base' }))
      .mockImplementationOnce(() => new Promise((resolve) => { finishRefresh = resolve }))
    const desktop = bridge({ openWorkbench: launch, readDocument: read })
    render(<StudioApp bridge={desktop} />)
    const editor = await open()
    fireEvent.change(editor, { target: { value: '未保存稿' } })
    const action = screen.getByRole('button', { name: '专业工作区' }) as HTMLButtonElement
    expect(action.disabled).toBe(true)
    fireEvent.click(action)
    expect(launch).not.toHaveBeenCalled()
    fireEvent.change(editor, { target: { value: '原稿' } })
    fireEvent.click(action)
    await screen.findByText('专业工作区已启动')
    fireEvent(window, new Event('focus'))
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
    fireEvent.change(editor, { target: { value: '返回时的修改' } })
    await act(async () => finishRefresh(ok({ path: 'story.ks', text: '外部磁盘修改', revision: 'advanced' })))
    expect((editor as HTMLTextAreaElement).value).toBe('返回时的修改')
    expect(desktop.saveDocument).not.toHaveBeenCalled()
  })

  it('opens a project script with fuzzy Quick Open using only the keyboard', async () => {
    const desktop = bridge()
    render(<StudioApp bridge={desktop} />)
    await open()
    fireEvent.keyDown(window, { key: 'p', ctrlKey: true })
    const query = screen.getByRole('combobox', { name: '快速打开' })
    expect(document.activeElement).toBe(query)
    fireEvent.change(query, { target: { value: 'scnd' } })
    expect(screen.getByRole('option', { name: 'second.ks' })).toBeTruthy()
    fireEvent.keyDown(query, { key: 'Enter' })
    await waitFor(() => expect(desktop.readDocument).toHaveBeenCalledWith(project.sessionId, 'second.ks'))
    expect(screen.queryByRole('combobox', { name: '快速打开' })).toBeNull()
  })

  it('opens engineering search by shortcut and finds draft text alongside unopened scripts', async () => {
    const desktop = bridge({ readDocument: vi.fn(async (_session, path) => ok({
      path, text: path === 'story.ks' ? '旧的台词' : '未打开的钥匙', revision: 'original',
    })) })
    render(<StudioApp bridge={desktop} />)
    const editor = await open()
    fireEvent.change(editor, { target: { value: '待保存的钥匙' } })
    fireEvent.keyDown(window, { key: 'F', ctrlKey: true, shiftKey: true })
    const query = screen.getByRole('searchbox', { name: '搜索文字' })
    expect(document.activeElement).toBe(query)
    fireEvent.change(query, { target: { value: '钥匙' } })
    const unopened = await screen.findByRole('button', { name: /second\.ks:1:5/ })
    expect(screen.getByRole('button', { name: /story\.ks:1:5/ })).toBeTruthy()
    fireEvent.click(unopened)
    await waitFor(() => expect((screen.getByRole('textbox', { name: '剧本文本' }) as HTMLTextAreaElement).value).toBe('未打开的钥匙'))
    expect(desktop.saveDocument).not.toHaveBeenCalled()
  })

  it('finds KAG scene labels from the current unsaved document', async () => {
    const sceneBoundaries = vi.fn<NonNullable<StudioBridge['sceneBoundaries']>>(async () => ok({
      scenes: [{ label: '*start', offset: 7 }, { label: '*新场景', offset: 18 }],
      labels: ['*start', '*新场景'], appendOffset: 18,
      graph: { scenes: [{ label: '*start', offset: 0 }, { label: '*新场景', offset: 7 }], links: [] },
    }))
    render(<StudioApp bridge={bridge({ sceneBoundaries })} />)
    const editor = await open()
    fireEvent.change(editor, { target: { value: '*start\n*新场景\n' } })
    fireEvent.keyDown(window, { key: 'O', ctrlKey: true, shiftKey: true })
    const query = screen.getByRole('combobox', { name: '转到场景' })
    fireEvent.change(query, { target: { value: '@场景' } })
    await screen.findByRole('option', { name: '*新场景' })
    expect(screen.queryByRole('option', { name: '*start' })).toBeNull()
    expect(sceneBoundaries).toHaveBeenCalledWith(project.sessionId, { path: 'story.ks', text: '*start\n*新场景\n' })
  })

  it('can relaunch Quick Open from its own command mode and leaves focus in the fresh field', async () => {
    render(<StudioApp bridge={bridge()} />)
    await open()
    fireEvent.keyDown(window, { key: 'p', ctrlKey: true })
    fireEvent.change(screen.getByRole('combobox', { name: '快速打开' }), { target: { value: '>快速打开剧本' } })
    fireEvent.keyDown(screen.getByRole('combobox', { name: '命令面板' }), { key: 'Enter' })
    const reopened = screen.getByRole('combobox', { name: '快速打开' }) as HTMLInputElement
    expect(reopened.value).toBe('')
    expect(document.activeElement).toBe(reopened)
  })

  it('runs Save All through the command palette and honors the workspace save contract', async () => {
    const desktop = bridge()
    render(<StudioApp bridge={desktop} />)
    const editor = await open()
    fireEvent.change(editor, { target: { value: '从命令面板保存' } })
    fireEvent.keyDown(window, { key: 'P', ctrlKey: true, shiftKey: true })
    const query = screen.getByRole('combobox', { name: '命令面板' })
    fireEvent.change(query, { target: { value: '>保存全部' } })
    fireEvent.keyDown(query, { key: 'Enter' })
    await waitFor(() => expect(desktop.saveDocument).toHaveBeenCalledWith(
      project.sessionId, 'story.ks', '\uFEFF从命令面板保存', 'original',
    ))
  })

  it('persists the explorer width and only hides the panel, retaining unsaved script text', async () => {
    const desktop = bridge()
    const view = render(<StudioApp bridge={desktop} />)
    const editor = await open()
    const divider = screen.getByRole('separator', { name: '调整左侧栏宽度' })
    const width = Number(divider.getAttribute('aria-valuenow'))
    fireEvent.keyDown(divider, { key: 'ArrowRight' })
    expect(Number(divider.getAttribute('aria-valuenow'))).toBeGreaterThan(width)
    fireEvent.change(editor, { target: { value: '待保存' } })
    fireEvent.click(screen.getByRole('button', { name: '隐藏左侧栏' }))
    expect(screen.queryByRole('complementary', { name: '工程剧本' })).toBeNull()
    expect((editor as HTMLTextAreaElement).value).toBe('待保存')
    view.unmount()
    render(<StudioApp bridge={desktop} />)
    await open()
    expect(screen.queryByRole('complementary', { name: '工程剧本' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '显示左侧栏' }))
    expect(Number(screen.getByRole('separator', { name: '调整左侧栏宽度' }).getAttribute('aria-valuenow'))).toBeGreaterThan(width)
  })
})

describe('桌面工程编辑', () => {
  it('saves a new line by shortcut, preserving the source BOM and line endings', async () => {
    const desktop = bridge()
    render(<StudioApp bridge={desktop} />)
    const editor = await open()
    fireEvent.change(editor, { target: { value: '修改后的台词 🎮\n; 下一行\n' } })
    fireEvent.keyDown(window, { key: 's', ctrlKey: true })

    await waitFor(() => expect(desktop.saveDocument).toHaveBeenCalledWith(
      project.sessionId, 'story.ks', '\uFEFF修改后的台词 🎮\r\n; 下一行\r\n', 'original',
    ))
    await screen.findByText('已保存')
    expect(desktop.storeDraft).toHaveBeenCalled()
  })

  it('reports read errors and retries instead of opening a blank model', async () => {
    const readDocument = vi.fn<StudioBridge['readDocument']>()
      .mockResolvedValueOnce({ ok: false, error: { code: 'READ_FAILED', message: '磁盘暂不可用' } })
      .mockResolvedValueOnce(ok({ path: 'story.ks', text: '', revision: 'empty' }))
    render(<StudioApp bridge={bridge({ readDocument })} />)
    fireEvent.click(screen.getByRole('button', { name: '打开工程' }))

    await screen.findByText(/磁盘暂不可用/)
    expect(screen.queryByRole('textbox', { name: '剧本文本' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重试读取' }))
    expect((await screen.findByRole('textbox', { name: '剧本文本' }) as HTMLTextAreaElement).value).toBe('')
  })

  it('keeps typing during save dirty and uses the newly confirmed revision on the next save', async () => {
    let finish!: (result: StudioResult<StudioDocument>) => void
    const saveDocument = vi.fn<StudioBridge['saveDocument']>()
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
      .mockImplementation(async (_session, path, text) => ok({ path, text, revision: 'second' }))
    render(<StudioApp bridge={bridge({ saveDocument })} />)
    const editor = await open()
    fireEvent.change(editor, { target: { value: '第一版' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    fireEvent.change(editor, { target: { value: '第二版' } })
    finish(ok({ path: 'story.ks', text: '\uFEFF第一版', revision: 'first' }))

    await waitFor(() => expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(saveDocument).toHaveBeenNthCalledWith(2, project.sessionId, 'story.ks', '\uFEFF第二版', 'first')
    await screen.findByText('已保存')
  })

  it('offers a recovered draft and asks before switching away from unsaved changes', async () => {
    const desktop = bridge({
      loadDraft: vi.fn(async () => ok({ path: 'story.ks', text: '未保存的草稿', baseRevision: 'original' })),
    })
    render(<StudioApp bridge={desktop} />)
    const editor = await open()
    fireEvent.click(screen.getByRole('button', { name: '恢复草稿' }))
    expect((editor as HTMLTextAreaElement).value).toBe('未保存的草稿')
    fireEvent.click(screen.getByRole('button', { name: '打开工程' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(desktop.openProject).toHaveBeenCalledTimes(1)
    expect((editor as HTMLTextAreaElement).value).toBe('未保存的草稿')
  })

  it('copies the saved project while retaining an unsaved draft in the original session', async () => {
    const copied = { ...project, sessionId: 'copy-session', root: 'E:/交接副本', name: '交接副本' }
    const duplicateProject = vi.fn(async () => ok(copied))
    const desktop = bridge({ duplicateProject })
    render(<StudioApp bridge={desktop} />)
    const editor = await open()
    fireEvent.change(editor, { target: { value: '留在原稿的草稿' } })
    fireEvent.click(screen.getByRole('button', { name: '复制工程' }))
    expect(duplicateProject).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '保留草稿' }))
    await screen.findByText('交接副本')
    expect(duplicateProject).toHaveBeenCalledWith(project.sessionId)
    expect(desktop.storeDraft).toHaveBeenCalledWith(project.sessionId, {
      path: 'story.ks', text: '\uFEFF留在原稿的草稿', baseRevision: 'original',
    })
    expect(desktop.saveDocument).not.toHaveBeenCalled()
  })

  it('shows both versions on conflict and saves against the displayed disk revision only after choosing', async () => {
    const readDocument = vi.fn<StudioBridge['readDocument']>()
      .mockResolvedValueOnce(ok({ path: 'story.ks', text: '原始行', revision: 'r1' }))
      .mockResolvedValueOnce(ok({ path: 'story.ks', text: '外部更新', revision: 'r2' }))
    const saveDocument = vi.fn<StudioBridge['saveDocument']>()
      .mockResolvedValueOnce({ ok: false, error: { code: 'REVISION_CONFLICT', message: '磁盘版本已经变化' } })
      .mockResolvedValueOnce(ok({ path: 'story.ks', text: '本地更新', revision: 'r3' }))
    render(<StudioApp bridge={bridge({ readDocument, saveDocument })} />)
    const editor = await open()
    fireEvent.change(editor, { target: { value: '本地更新' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await screen.findByText('外部更新')
    expect(screen.getByText('本地更新', { selector: 'pre' })).toBeTruthy()
    expect(saveDocument).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '保留我的内容' }))
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await screen.findByText('已保存')
    expect(saveDocument).toHaveBeenNthCalledWith(2, project.sessionId, 'story.ks', '本地更新', 'r2')
  })

  it('can set a conflict aside, compare a newer disk revision and save a separate exact copy', async () => {
    const original = '\uFEFF原文\r\n'
    const readDocument = vi.fn<StudioBridge['readDocument']>()
      .mockResolvedValueOnce(ok({ path: 'story.ks', text: original, revision: 'r1' }))
      .mockResolvedValueOnce(ok({ path: 'story.ks', text: '外部第一版', revision: 'r2' }))
      .mockResolvedValueOnce(ok({ path: 'story.ks', text: '外部第二版', revision: 'r3' }))
    const saveDocument = vi.fn<StudioBridge['saveDocument']>().mockResolvedValueOnce({
      ok: false, error: { code: 'REVISION_CONFLICT', message: 'changed externally' },
    })
    const createDocument = vi.fn<NonNullable<StudioBridge['createDocument']>>()
      .mockResolvedValueOnce({ ok: false, error: { code: 'DOCUMENT_EXISTS', message: 'collision' } })
      .mockImplementationOnce(async (_id, path, text) => ok({ path, text, revision: 'copy' }))
    const desktop = bridge({ readDocument, saveDocument, createDocument })
    render(<StudioApp bridge={desktop} />)
    const editor = await open() as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: '等车 🌧\n' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await screen.findByText('外部第一版')
    fireEvent.click(screen.getByRole('button', { name: '取消比较' }))
    expect(screen.queryByText('外部第一版')).toBeNull()
    expect(editor.value).toBe('等车 🌧\n')
    expect(desktop.clearDraft).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '继续比较' }))
    fireEvent.click(screen.getByRole('button', { name: '重读磁盘' }))
    await screen.findByText('外部第二版')
    fireEvent.click(screen.getByRole('button', { name: '另存副本' }))
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(createDocument).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '另存副本' }))
    fireEvent.click(screen.getByRole('button', { name: '保存副本' }))
    await screen.findByText(/未覆盖任何内容/)
    fireEvent.change(screen.getByLabelText('副本文件名'), { target: { value: '月台 备份' } })
    fireEvent.click(screen.getByRole('button', { name: '保存副本' }))
    await screen.findByText(/副本已保存/)
    expect(createDocument).toHaveBeenLastCalledWith(project.sessionId, '月台 备份.Ksn', '\uFEFF等车 🌧\r\n', true)
    expect(desktop.clearDraft).not.toHaveBeenCalled()
    expect(screen.getByText('外部第二版')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '载入磁盘版本' }))
    expect(editor.value).toBe('外部第二版')
    expect(saveDocument).toHaveBeenCalledTimes(1)
  })

  it('saves the original pending draft as a sibling without replacing either conflicting version', async () => {
    const path = 'assets/script/夜班.lua'
    const backup = '\uFEFF-- 本地 🌃\r\nreturn 0\n'
    const createDocument = vi.fn<NonNullable<StudioBridge['createDocument']>>()
      .mockImplementation(async (_id, path, text) => ok({ path, text, revision: 'copy' }))
    const desktop = bridge({
      openProject: async () => ok({ ...project, entry: path, documents: [path] }),
      loadDraft: async () => ok({ path, text: backup, baseRevision: 'before' }),
      createDocument,
    })
    render(<StudioApp bridge={desktop} />)
    await open()
    fireEvent.click(screen.getByRole('button', { name: '另存副本' }))
    fireEvent.change(screen.getByLabelText('副本文件名'), { target: { value: '../越界' } })
    fireEvent.click(screen.getByRole('button', { name: '保存副本' }))
    expect(createDocument).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('副本文件名'), { target: { value: '夜班-本地.lua' } })
    fireEvent.click(screen.getByRole('button', { name: '保存副本' }))
    await screen.findByText(/副本已保存/)
    expect(createDocument).toHaveBeenCalledWith(project.sessionId, 'assets/script/夜班-本地.lua', backup, true)
    expect(desktop.saveDocument).not.toHaveBeenCalled()
    expect(desktop.clearDraft).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '恢复草稿' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '丢弃草稿' })).toBeTruthy()
  })

  it('keeps an unreadable chapter draft out of the editor and retries both reads before offering recovery', async () => {
    const path = 'second.ks'
    const draft = { path, text: '\uFEFF未发布的第二章 🌧\r\n', baseRevision: 'before' }
    const unavailable = { ok: false as const, error: { code: 'PROFILE_READ_FAILED', message: '草稿暂时无法读取' } }
    const loadDraft = vi.fn<StudioBridge['loadDraft']>()
      .mockResolvedValueOnce(ok(null))
      .mockResolvedValueOnce(unavailable)
      .mockResolvedValueOnce(unavailable)
      .mockResolvedValueOnce(ok(draft))
    let disk = '原第二章'
    const desktop = bridge({ loadDraft, readDocument: async (_session, file) =>
      ok({ path: file, text: file === path ? disk : '第一章', revision: disk }) })
    render(<StudioApp bridge={desktop} />)
    const editor = await open() as HTMLTextAreaElement
    fireEvent.click(screen.getByRole('button', { name: path }))
    await screen.findByText(/草稿暂时无法读取/)
    expect(editor.value).toBe('第一章')
    expect(screen.queryByRole('button', { name: '重试草稿同步' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重试读取' }))
    await screen.findByText(/草稿暂时无法读取/)
    expect(editor.value).toBe('第一章')
    disk = '其他窗口已更新第二章'
    fireEvent.click(screen.getByRole('button', { name: '重试读取' }))
    await screen.findByRole('button', { name: '恢复草稿' })
    expect(loadDraft).toHaveBeenLastCalledWith(project.sessionId, path)
    expect(loadDraft).toHaveBeenCalledTimes(4)
    expect(screen.getByText(disk, { selector: 'pre' })).toBeTruthy()
    expect(screen.getByText(/未发布的第二章/, { selector: 'pre' })).toBeTruthy()
    expect(desktop.storeDraft).not.toHaveBeenCalled()
    expect(desktop.clearDraft).not.toHaveBeenCalled()
    expect(desktop.saveDocument).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '恢复草稿' }))
    await waitFor(() => expect(desktop.storeDraft).toHaveBeenCalledWith(project.sessionId, { ...draft, baseRevision: disk }))
  })

  it('does not create an editable entry on a rejected draft read, even when a disk copy exists', async () => {
    const loadDraft = vi.fn<StudioBridge['loadDraft']>().mockRejectedValueOnce(new Error('读取被中断'))
      .mockResolvedValueOnce(ok(null))
    const desktop = bridge({ loadDraft })
    render(<StudioApp bridge={desktop} />)
    fireEvent.click(screen.getByRole('button', { name: '打开工程' }))
    const retry = await screen.findByRole('button', { name: '重试读取' })
    expect(screen.queryByRole('textbox', { name: '剧本文本' })).toBeNull()
    expect(desktop.clearDraft).not.toHaveBeenCalled()
    expect(desktop.storeDraft).not.toHaveBeenCalled()
    fireEvent.click(retry)
    await screen.findByRole('textbox', { name: '剧本文本' })
    expect(loadDraft).toHaveBeenCalledTimes(2)
    expect(desktop.readDocument).toHaveBeenCalledTimes(2)
  })

  it('actually retries a failed refresh of an open file and never discards edits made before retry', async () => {
    const readDocument = vi.fn<StudioBridge['readDocument']>()
      .mockResolvedValueOnce(ok({ path: 'story.ks', text: '可见原文', revision: 'base' }))
      .mockResolvedValueOnce({ ok: false, error: { code: 'READ_FAILED', message: '读取中断' } })
      .mockResolvedValueOnce(ok({ path: 'story.ks', text: '磁盘新稿', revision: 'other' }))
    const desktop = bridge({ readDocument, debugStart: vi.fn() })
    render(<StudioApp bridge={desktop} />)
    const editor = await open() as HTMLTextAreaElement
    fireEvent(window, new Event('focus'))
    await screen.findByText(/读取中断/)
    expect(editor.value).toBe('可见原文')
    fireEvent.change(editor, { target: { value: '继续写作' } })
    fireEvent.click(screen.getByRole('button', { name: '重试读取' }))
    await waitFor(() => expect(readDocument).toHaveBeenCalledTimes(3))
    await screen.findByText('磁盘新稿')
    expect(editor.value).toBe('继续写作')
    expect(desktop.saveDocument).not.toHaveBeenCalled()
  })

  it('keeps both versions available after a failed comparison read and ignores a late response after switching', async () => {
    let resolve!: (value: StudioResult<StudioDocument>) => void
    const readDocument = vi.fn<StudioBridge['readDocument']>()
      .mockResolvedValueOnce(ok({ path: 'story.ks', text: '第一份磁盘', revision: 'base' }))
      .mockResolvedValueOnce({ ok: false, error: { code: 'READ_FAILED', message: '无法重读' } })
      .mockImplementationOnce(() => new Promise(done => { resolve = done }))
      .mockResolvedValueOnce(ok({ path: 'story.ks', text: '新工程', revision: 'new' }))
    const openProject = vi.fn<StudioBridge['openProject']>().mockResolvedValueOnce(ok(project))
      .mockResolvedValueOnce(ok({ ...project, sessionId: 'session-2' }))
    const desktop = bridge({ readDocument, openProject, loadDraft: vi.fn<StudioBridge['loadDraft']>()
      .mockResolvedValueOnce(ok({ path: 'story.ks', text: '旧草稿', baseRevision: 'prior' })).mockResolvedValue(ok(null)) })
    render(<StudioApp bridge={desktop} />)
    await open()
    fireEvent.click(screen.getByRole('button', { name: '重读磁盘' }))
    await screen.findByText(/无法重读/)
    expect(screen.getByText('旧草稿')).toBeTruthy()
    expect(screen.getByText('第一份磁盘', { selector: 'pre' })).toBeTruthy()
    expect(screen.getByDisplayValue('第一份磁盘')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重试读取' }))
    fireEvent.click(screen.getByRole('button', { name: '打开工程' }))
    await screen.findByDisplayValue('新工程')
    await act(async () => resolve(ok({ path: 'story.ks', text: '迟到的旧工程', revision: 'delayed' })))
    expect(screen.getByDisplayValue('新工程')).toBeTruthy()
    expect(screen.queryByText('迟到的旧工程')).toBeNull()
    expect(desktop.clearDraft).not.toHaveBeenCalled()
  })

  it('reveals a conflicting background tab on save all and explains a withdrawn disk change', async () => {
    let revision = 'r1'
    const saveDocument = vi.fn<StudioBridge['saveDocument']>()
      .mockResolvedValueOnce({ ok: false, error: { code: 'REVISION_CONFLICT', message: 'changed' } })
      .mockImplementation(async (_s, path, text) => ok({ path, text, revision: 'written' }))
    const desktop = bridge({ saveDocument, readDocument: async (_id, path) =>
      ok({ path, text: revision === 'r1' ? '原稿' : '磁盘修改', revision }) })
    render(<StudioApp bridge={desktop} />)
    const editor = await open() as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: '第一份本地' } })
    fireEvent.click(screen.getByRole('button', { name: 'second.ks' }))
    await waitFor(() => expect(editor.value).toBe('原稿'))
    fireEvent.change(editor, { target: { value: '第二份本地' } })
    revision = 'r2'
    fireEvent.click(screen.getByRole('button', { name: '保存全部' }))
    await screen.findByText('磁盘修改', { selector: 'pre' })
    expect(editor.value).toBe('第一份本地')
    expect(saveDocument).toHaveBeenCalledOnce()
    revision = 'r1'
    fireEvent.click(screen.getByRole('button', { name: '重读磁盘' }))
    await screen.findByText(/磁盘内容已恢复.*仍未保存/)
    expect(editor.value).toBe('第一份本地')
    fireEvent.click(screen.getByRole('button', { name: '保存全部' }))
    await waitFor(() => expect(saveDocument).toHaveBeenCalledTimes(3))
    expect(saveDocument).toHaveBeenLastCalledWith(project.sessionId, 'second.ks', '第二份本地', 'r1')
  })

  it('offers a safe copy even when the first conflicting version cannot be read', async () => {
    const readDocument = vi.fn<StudioBridge['readDocument']>()
      .mockResolvedValueOnce(ok({ path: 'story.ks', text: '原文', revision: 'r1' }))
      .mockResolvedValueOnce({ ok: false, error: { code: 'INVALID_UTF8', message: 'UTF-8 损坏' } })
    const createDocument = vi.fn<NonNullable<StudioBridge['createDocument']>>()
      .mockImplementation(async (_id, path, text) => ok({ path, text, revision: 'copy' }))
    const desktop = bridge({ readDocument, createDocument, saveDocument: async () =>
      ({ ok: false, error: { code: 'REVISION_CONFLICT', message: 'changed' } }) })
    render(<StudioApp bridge={desktop} />)
    const editor = await open() as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: '要保住的台词' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await screen.findByText(/UTF-8 损坏/)
    expect(screen.queryByRole('button', { name: '载入磁盘版本' })).toBeNull()
    expect(screen.queryByText('磁盘内容')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '另存副本' }))
    fireEvent.click(screen.getByRole('button', { name: '保存副本' }))
    await screen.findByText(/副本已保存/)
    expect(createDocument.mock.calls[0].slice(0, 3)).toEqual([project.sessionId, 'story_副本.Ksn', '要保住的台词'])
    expect(editor.value).toBe('要保住的台词')
    expect(desktop.clearDraft).not.toHaveBeenCalled()
  })

  it('ignores save-all failure after moving to another project with the same tab name', async () => {
    let finish!: (reply: StudioResult<StudioDocument>) => void
    const readDocument = vi.fn<StudioBridge['readDocument']>()
      .mockResolvedValueOnce(ok({ path: 'story.ks', text: '原稿', revision: 'r1' }))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      .mockResolvedValueOnce(ok({ path: 'story.ks', text: '新工程的剧本', revision: 'r1' }))
    const openProject = vi.fn<StudioBridge['openProject']>().mockResolvedValueOnce(ok(project))
      .mockResolvedValueOnce(ok({ ...project, sessionId: 'session-2' }))
    render(<StudioApp bridge={bridge({ openProject, readDocument, saveDocument: async () =>
      ({ ok: false, error: { code: 'REVISION_CONFLICT', message: 'conflict' } }) })} />)
    const editor = await open()
    fireEvent.change(editor, { target: { value: '原稿修改' } })
    fireEvent.click(screen.getByRole('button', { name: '保存全部' }))
    await waitFor(() => expect(readDocument).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByRole('button', { name: '打开工程' }))
    fireEvent.click(screen.getByRole('button', { name: '保留草稿' }))
    await screen.findByDisplayValue('新工程的剧本')
    await act(async () => finish(ok({ path: 'story.ks', text: '旧工程的冲突', revision: 'r3' })))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByDisplayValue('新工程的剧本')).toBeTruthy()
  })

  it('blocks playback on an externally broken manifest and refreshes in place after repair', async () => {
    const refreshProject = vi.fn<NonNullable<StudioBridge['refreshProject']>>()
      .mockResolvedValueOnce({ ok: false, error: { code: 'INVALID_ENTRY', message: 'invalid entry' } })
      .mockResolvedValueOnce(ok({ ...project, entry: 'second.ks' }))
    const desktop = bridge({ refreshProject, debugStart: vi.fn(), previewStart: vi.fn(), startExport: vi.fn(), exportStatus: vi.fn() })
    render(<StudioApp bridge={desktop} />)
    await open()
    fireEvent(window, new Event('focus'))
    await screen.findByRole('alert')
    const preview = screen.getByRole('button', { name: '运行预览' }) as HTMLButtonElement
    expect(preview.disabled).toBe(true)
    expect((screen.getByRole('button', { name: '导出 Web 游戏' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '重新检查工程' }))
    await waitFor(() => expect(preview.disabled).toBe(false))
    expect(refreshProject).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(desktop.openProject).toHaveBeenCalledOnce()
  })

  it('leaves native close pending until the latest draft is persisted', async () => {
    let close!: () => void
    let releaseFirstWrite!: (result: StudioResult<unknown>) => void
    const storeDraft = vi.fn<StudioBridge['storeDraft']>()
      .mockImplementationOnce(() => new Promise((resolve) => { releaseFirstWrite = resolve }))
      .mockResolvedValue(ok(null))
    const confirmWindowClose = vi.fn(async () => ok(null))
    const desktop = bridge({
      storeDraft,
      confirmWindowClose,
      onCloseRequested: (handler) => {
        close = handler
        return () => {}
      },
    })
    render(<StudioApp bridge={desktop} />)
    const editor = await open()
    fireEvent.change(editor, { target: { value: '第一份草稿' } })
    await waitFor(() => expect(storeDraft).toHaveBeenCalledTimes(1))
    fireEvent.change(editor, { target: { value: '最后一份草稿' } })
    act(close)
    fireEvent.click(screen.getByRole('button', { name: '保留草稿' }))
    expect(confirmWindowClose).not.toHaveBeenCalled()
    releaseFirstWrite(ok(null))
    await waitFor(() => expect(confirmWindowClose).toHaveBeenCalledOnce())
    expect(storeDraft).toHaveBeenLastCalledWith(project.sessionId, {
      path: 'story.ks', text: '\uFEFF最后一份草稿', baseRevision: 'original',
    })
  })

  it('opens new projects and exports only from a saved project', async () => {
    const createProject = vi.fn(async () => ok(project))
    const exportWindows = vi.fn(async () => ok({ output: 'E:/测试导出/作品.zip', log: '验证完成' }))
    const previewStart = vi.fn(async () => ok({ running: true }))
    const exportWeb = vi.fn(async () => ok({ output: 'E:/测试导出/Web.zip', log: '验证完成' }))
    render(<StudioApp bridge={bridge({ createProject, exportWindows, exportWeb, previewStart })} />)
    fireEvent.click(screen.getByRole('button', { name: '新建工程' }))
    fireEvent.change(screen.getByLabelText('选择模板'), { target: { value: 'showcase' } })
    fireEvent.click(screen.getByRole('button', { name: '选择工程位置' }))
    const editor = await screen.findByRole('textbox', { name: '剧本文本' })
    expect(createProject).toHaveBeenCalledWith('showcase')

    fireEvent.change(editor, { target: { value: '保存后导出' } })
    const exportButton = screen.getByRole('button', { name: '导出 Windows 游戏' }) as HTMLButtonElement
    expect(exportButton.disabled).toBe(true)
    // Compact layouts display the glyph alone. Both the hover hint and
    // accessible name must still identify the exact platform and action.
    expect(exportButton.title).toContain('导出 Windows 游戏')
    expect(exportButton.title).toContain('先保存')
    expect(exportButton.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
    expect(screen.getByRole('button',{name:'运行预览'}).getAttribute('aria-label')).toBe('运行预览')
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await screen.findByText('已保存')
    fireEvent.click(screen.getByRole('button', { name: '运行预览' }))
    await screen.findByText('预览已启动')
    expect(previewStart).toHaveBeenCalledWith(project.sessionId)
    expect(exportButton.title).toBe('导出 Windows 游戏')
    fireEvent.click(exportButton)
    await screen.findByText(/游戏包已导出到 E:/)
    expect(exportWindows).toHaveBeenCalledWith(project.sessionId)
    fireEvent.click(screen.getByRole('button', { name: '导出 Web 游戏' }))
    await screen.findByText(/Web\.zip/)
    expect(exportWeb).toHaveBeenCalledWith(project.sessionId)
  })

  it('shows a saved project’s actual frame and runtime position', async () => {
    const previewFrame = vi.fn<NonNullable<StudioBridge['previewFrame']>>().mockResolvedValue(ok({
      frameId: 'native-frame-12', scene: 'assets/script/story.ks', tokenIndex: 12,
      width: 1280, height: 720, png: 'iVBORw0KGgo=',
    }))
    render(<StudioApp bridge={bridge({ previewFrame })} />)
    const editor = await open()
    const view = screen.getByRole('button', { name: '查看引擎画面' }) as HTMLButtonElement
    fireEvent.change(editor, { target: { value: '保存后采集' } })
    expect(view.disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await screen.findByText('已保存')
    fireEvent.click(view)
    const image = await screen.findByRole('img', { name: '引擎当前画面' })
    expect(image.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=')
    expect(screen.getByText('运行位置 12')).toBeTruthy()
    expect(previewFrame).toHaveBeenCalledWith(project.sessionId)
  })

  it('can cancel a dirty tab close and later reopen the kept draft', async () => {
    let draft: StudioDraft | null = null
    const desktop = bridge({
      loadDraft: vi.fn(async () => ok(draft)),
      storeDraft: vi.fn(async (_session, value) => { draft = value; return ok(null) }),
    })
    render(<StudioApp bridge={desktop} />)
    const editor = await open()
    fireEvent.change(editor, { target: { value: '有待保留' } })
    const close = screen.getByRole('button', { name: '关闭 story.ks' })
    fireEvent.click(close)
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect((editor as HTMLTextAreaElement).value).toBe('有待保留')

    fireEvent.click(close)
    fireEvent.click(screen.getByRole('button', { name: '保留草稿' }))
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '剧本文本' })).toBeNull())
    expect(desktop.saveDocument).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'story.ks' }))
    fireEvent.click(await screen.findByRole('button', { name: '恢复草稿' }))
    expect((screen.getByRole('textbox', { name: '剧本文本' }) as HTMLTextAreaElement).value).toBe('有待保留')
  })

  it('waits for an earlier save and saves later edits against its new revision before closing the tab', async () => {
    let finish!: (result: StudioResult<StudioDocument>) => void
    const saveDocument = vi.fn<StudioBridge['saveDocument']>()
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
      .mockImplementation(async (_session, path, text) => ok({ path, text, revision: 'second' }))
    render(<StudioApp bridge={bridge({ saveDocument })} />)
    const editor = await open()
    fireEvent.change(editor, { target: { value: '先保存' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    fireEvent.change(editor, { target: { value: '最后保存' } })
    fireEvent.click(screen.getByRole('button', { name: '关闭 story.ks' }))
    const confirm = screen.getByRole('button', { name: '保存并关闭标签' }) as HTMLButtonElement
    expect(confirm.disabled).toBe(true)
    expect(saveDocument).toHaveBeenCalledTimes(1)
    finish(ok({ path: 'story.ks', text: '\uFEFF先保存', revision: 'first' }))
    await waitFor(() => expect(confirm.disabled).toBe(false))
    fireEvent.click(confirm)
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '剧本文本' })).toBeNull())
    expect(saveDocument).toHaveBeenLastCalledWith(project.sessionId, 'story.ks', '\uFEFF最后保存', 'first')
  })

  it('shows target-specific diagnostics and opens a referenced script', async () => {
    const checkProject = vi.fn<NonNullable<StudioBridge['checkProject']>>().mockImplementation(async (_session, target) =>
      ok(target === 'native' ? {
        schema: 1, target, passed: false,
        diagnostics: [
          { severity: 'error', code: 'JUMP_NOT_FOUND', message: '找不到分支目标', path: 'second.ks', line: 3, column: 1 },
          { severity: 'warning', code: 'MANIFEST', message: '未指定作品标题', path: 'caesura.project.json' },
        ],
      } : { schema: 1, target, passed: true, diagnostics: [] }))
    render(<StudioApp bridge={bridge({ checkProject })} />)
    await open()
    fireEvent.click(screen.getByRole('button', { name: '问题检查' }))
    await screen.findByText('找不到分支目标')
    expect(screen.getByText('未指定作品标题')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('检查目标'), { target: { value: 'web' } })
    await screen.findByText('检查通过，未发现问题。')
    expect(checkProject).toHaveBeenLastCalledWith(project.sessionId, 'web')
    fireEvent.change(screen.getByLabelText('检查目标'), { target: { value: 'native' } })
    fireEvent.click(await screen.findByRole('button', { name: 'second.ks:3:1' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByRole('button', { name: 'second.ks', current: 'page' })).toBeTruthy()
  })

  it('polls an owned export, displays its log, and waits for confirmed cancellation', async () => {
    const initial = {
      jobId: 'job-1', target: 'web', phase: 'building', cancellable: true, output: 'E:/output', log: '打包日志',
    } satisfies StudioExportJob
    let cancellationRequested = false
    const startExport = vi.fn<NonNullable<StudioBridge['startExport']>>().mockResolvedValue(ok(initial))
    const exportStatus = vi.fn<NonNullable<StudioBridge['exportStatus']>>().mockImplementation(async () =>
      ok(cancellationRequested ? { ...initial, phase: 'cancelled', cancellable: false }
        : { ...initial, phase: 'verifying', log: '验证发布包' }))
    const cancelExport = vi.fn<NonNullable<StudioBridge['cancelExport']>>().mockImplementation(async () => {
      cancellationRequested = true
      return ok({ ...initial, phase: 'cancelling', cancellable: false })
    })
    render(<StudioApp bridge={bridge({ startExport, exportStatus, cancelExport })} />)
    await open()
    fireEvent.click(screen.getByRole('button', { name: '导出 Web 游戏' }))
    expect(startExport).toHaveBeenCalledWith(project.sessionId, 'web')
    await screen.findByText('正在验证产物…')
    expect(screen.getByText('验证发布包')).toBeTruthy()
    expect((screen.getByRole('button', { name: '打开工程' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '取消导出' }))
    await screen.findByText('导出已取消')
    expect(cancelExport).toHaveBeenCalledWith(project.sessionId, 'job-1')
    expect((screen.getByRole('button', { name: '打开工程' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('retains the job through a transient polling failure and ignores observations preceding cancel', async () => {
    const initial = {
      jobId: 'owned-job', target: 'windows', phase: 'building', cancellable: true, output: 'E:/output', log: '',
    } satisfies StudioExportJob
    let replyToEarlierPoll!: (reply: StudioResult<StudioExportJob>) => void
    const exportStatus = vi.fn<NonNullable<StudioBridge['exportStatus']>>()
      .mockResolvedValueOnce({ ok: false, error: { code: 'TEMPORARY', message: 'IPC 暂不可用' } })
      .mockImplementationOnce(() => new Promise((resolve) => { replyToEarlierPoll = resolve }))
    const startExport = vi.fn(async () => ok(initial))
    const cancelExport = vi.fn<NonNullable<StudioBridge['cancelExport']>>().mockResolvedValue(ok({
      ...initial, phase: 'cancelled', cancellable: false,
    }))
    render(<StudioApp bridge={bridge({ startExport, exportStatus, cancelExport })} />)
    await open()
    fireEvent.click(screen.getByRole('button', { name: '导出 Windows 游戏' }))
    await screen.findByText(/暂时无法获取导出进度/)
    expect((screen.getByRole('button', { name: '打开工程' }) as HTMLButtonElement).disabled).toBe(true)
    await waitFor(() => expect(exportStatus).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByRole('button', { name: '取消导出' }))
    await screen.findByText('导出已取消')
    await act(async () => replyToEarlierPoll(ok({ ...initial, phase: 'verifying' })))
    expect(screen.queryByText('正在验证产物…')).toBeNull()
    expect(screen.getByText('导出已取消')).toBeTruthy()
    expect(exportStatus).toHaveBeenNthCalledWith(2, project.sessionId, 'owned-job')
  })

  it('reveals only an owned successful export result', async () => {
    const showExport = vi.fn(async () => ok(null))
    const job = {
      jobId: 'published', target: 'windows', phase: 'succeeded', cancellable: false,
      output: 'E:/output', log: '', artifacts: [{ name: 'game.zip', sha256: 'abcdef', size: 123 }],
    } satisfies StudioExportJob
    const startExport = vi.fn(async () => ok(job))
    const exportStatus = vi.fn(async () => ok(job))
    render(<StudioApp bridge={bridge({ showExport, startExport, exportStatus })} />)
    await open()
    expect(screen.queryByRole('button', { name: '显示输出文件' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '导出 Windows 游戏' }))
    fireEvent.click(await screen.findByRole('button', { name: '显示输出文件' }))
    expect(showExport).toHaveBeenCalledWith(project.sessionId, 'published')
    expect(screen.getByText(/game\.zip/)).toBeTruthy()
    expect(exportStatus).not.toHaveBeenCalled()
  })

  it('reviews an offline CSV against the current locale and applies only its approved revision', async () => {
    const existing = {
      schema: 1, language: 'en', targetPath: 'assets/lang/en.lua', revision: 'current', passed: true, applied: false,
      entries: [
        { key: 'talk:one', scene: 'story.ks', source: '你好', translation: 'Hello before', status: 'translated' },
        { key: 'talk:two', scene: 'story.ks', source: '晚安', translation: '', status: 'missing' },
      ], issues: [],
    } satisfies StudioTranslationReport
    const reviewed = {
      ...existing, revision: 'reviewed-r1', entries: [
        { ...existing.entries[0], previous: 'Snapshot before', translation: 'Hello after' },
        { ...existing.entries[1], translation: 'Good night', status: 'translated' as const },
      ],
    }
    const localizeLint = vi.fn(async () => ok(existing))
    const localizeExport = vi.fn(async () => ok({ output: 'E:/translation/en.csv' }))
    const localizePreview = vi.fn(async () => ok(reviewed))
    const localizeApply = vi.fn(async () => ok({ ...reviewed, applied: true }))
    render(<StudioApp bridge={bridge({ localizeLint, localizeExport, localizePreview, localizeApply })} />)
    await open()
    fireEvent.click(screen.getByRole('button', { name: '翻译' }))
    await screen.findByText('缺译 1 条')
    expect(localizeLint).toHaveBeenCalledWith(project.sessionId, 'en')
    fireEvent.click(screen.getByRole('button', { name: '导出翻译 CSV' }))
    await screen.findByText(/E:\/translation\/en.csv/)
    fireEvent.click(screen.getByRole('button', { name: '选择 CSV 预览' }))
    await screen.findByText('Hello after')
    expect(screen.getByText('Snapshot before')).toBeTruthy()
    expect(screen.queryByText('Hello before')).toBeNull()
    expect(localizeApply).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '应用已审阅翻译' }))
    await screen.findByText(/已更新 assets\/lang\/en.lua/)
    expect(localizeApply).toHaveBeenCalledWith(project.sessionId, 'en', 'reviewed-r1')
  })

  it('blocks invalid CSV proposals and requires a fresh preview after a revision conflict', async () => {
    const base = {
      schema: 1, language: 'en', targetPath: 'assets/lang/en.lua', revision: 'original',
      passed: true, applied: false, entries: [], issues: [],
    } satisfies StudioTranslationReport
    const localizePreview = vi.fn<NonNullable<StudioBridge['localizePreview']>>()
      .mockResolvedValueOnce(ok({ ...base, passed: false, revision: 'invalid',
        issues: [{ severity: 'error', code: 'CSV_SCHEMA', message: 'CSV 表头不正确' }],
      }))
      .mockResolvedValueOnce(ok({ ...base, revision: 'current-review' }))
    const localizeApply = vi.fn<NonNullable<StudioBridge['localizeApply']>>()
      .mockResolvedValue({ ok: false, error: { code: 'STALE_PREVIEW', message: '译文基准已改变' } })
    render(<StudioApp bridge={bridge({
      localizeLint: vi.fn(async () => ok(base)), localizeExport: vi.fn(async () => ok(null)),
      localizePreview, localizeApply,
    })} />)
    await open()
    fireEvent.click(screen.getByRole('button', { name: '翻译' }))
    const selectCsv = screen.getByRole('button', { name: '选择 CSV 预览' }) as HTMLButtonElement
    await waitFor(() => expect(selectCsv.disabled).toBe(false))
    fireEvent.click(selectCsv)
    await screen.findByText('CSV 表头不正确')
    expect((screen.getByRole('button', { name: '应用已审阅翻译' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(selectCsv)
    const apply = screen.getByRole('button', { name: '应用已审阅翻译' }) as HTMLButtonElement
    await waitFor(() => expect(apply.disabled).toBe(false))
    fireEvent.click(apply)
    await screen.findByText('译文基准已改变')
    expect((screen.getByRole('button', { name: '应用已审阅翻译' }) as HTMLButtonElement).disabled).toBe(true)
    expect(localizeApply).toHaveBeenCalledOnce()
  })

  it('validates custom locale codes and does not accept an unconfirmed write', async () => {
    const report = (language: string): StudioTranslationReport => ({
      schema: 1, language, targetPath: 'assets/lang/' + language + '.lua', revision: 'review',
      passed: true, applied: false, entries: [], issues: [],
    })
    const localizeLint = vi.fn<NonNullable<StudioBridge['localizeLint']>>().mockImplementation(async (_session, language) => ok(report(language)))
    render(<StudioApp bridge={bridge({
      localizeLint, localizePreview: vi.fn(async (_session, language) => ok(report(language))),
      localizeApply: vi.fn(async (_session, language) => ok(report(language))),
    })} />)
    await open()
    fireEvent.click(screen.getByRole('button', { name: '翻译' }))
    await screen.findByText('assets/lang/en.lua')
    const input = screen.getByLabelText('目标语种')
    fireEvent.change(input, { target: { value: 'con' } })
    fireEvent.click(screen.getByRole('button', { name: '检查语种' }))
    await screen.findByText(/请输入有效的语种代码/)
    expect(localizeLint).toHaveBeenCalledTimes(1)
    fireEvent.change(input, { target: { value: 'fr-CA' } })
    fireEvent.click(screen.getByRole('button', { name: '检查语种' }))
    await screen.findByText('assets/lang/fr-CA.lua')
    expect(localizeLint).toHaveBeenLastCalledWith(project.sessionId, 'fr-CA')
    fireEvent.click(screen.getByRole('button', { name: '选择 CSV 预览' }))
    const apply = screen.getByRole('button', { name: '应用已审阅翻译' }) as HTMLButtonElement
    await waitFor(() => expect(apply.disabled).toBe(false))
    fireEvent.click(apply)
    await screen.findByText('翻译工具未确认写入，请重新检查。')
    expect((screen.getByRole('button', { name: '应用已审阅翻译' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('previews asset reference edits, applies reviewed rename and reloads rewritten open sources', async () => {
    const oldPath = 'assets/bg/旧背景.png'
    const newPath = 'assets/bg/新背景.png'
    let renamed = false
    const original = '*start\n[bg storage="' + oldPath + '"]\n[end]'
    const staleDraft = { path: 'story.ks', text: original, baseRevision: 'source-r1' }
    const reference = {
      path: 'story.ks', line: 2, column: 1, command: 'bg', kind: 'retained' as const, before: oldPath,
    }
    const current = {
      schema: 1, oldPath, newPath: null, revision: 'inspection', passed: true,
      applied: false, retainsOriginal: false, references: [reference],
      unproven: [{ path: 'second.ks', line: 3, command: 'bg', reason: '动态素材路径' }], issues: [],
    } satisfies StudioAssetReferenceReport
    const review = {
      ...current, newPath, revision: 'rename-r1', retainsOriginal: true,
      references: [{ ...reference, kind: 'rewrite' as const, after: newPath }],
    }
    const assetReferences = vi.fn<NonNullable<StudioBridge['assetReferences']>>()
      .mockImplementation(async (_session, _path, leaf) => ok(leaf ? review : current))
    const assetRename = vi.fn<NonNullable<StudioBridge['assetRename']>>().mockImplementation(async () => {
      renamed = true
      return ok({ ...review, applied: true })
    })
    const desktop = bridge({
      sceneBoundaries: vi.fn(async () => ok({ labels: ['*start'], scenes: [{ label: '*start', offset: 0 }], appendOffset: 0 })),
      listAssets: vi.fn(async () => ok({ assets: [
        { kind: 'bg' as const, path: renamed ? newPath : oldPath, name: renamed ? '新背景.png' : '旧背景.png' },
      ] })),
      readDocument: vi.fn(async (_session, path) => ok({
        path, text: '*start\n[bg storage="' + (renamed ? newPath : oldPath) + '"]\n[end]',
        revision: renamed ? 'reloaded-r2' : 'source-r1',
      })),
      loadDraft: vi.fn(async (_session, path) => ok(path === staleDraft.path ? staleDraft : null)),
      assetReferences, assetRename,
    })
    render(<StudioApp bridge={desktop} />)
    await open()
    fireEvent.change(screen.getByLabelText('动作'), { target: { value: 'bg' } })
    await screen.findByRole('option', { name: '旧背景.png' })
    fireEvent.change(screen.getByLabelText('选择素材'), { target: { value: oldPath } })
    fireEvent.click(screen.getByRole('button', { name: '素材引用' }))
    await screen.findByText('动态素材路径')
    expect(assetReferences).toHaveBeenCalledWith(project.sessionId, oldPath)
    fireEvent.change(screen.getByLabelText('新文件名'), { target: { value: '新背景.png' } })
    fireEvent.click(screen.getByRole('button', { name: '预览重命名' }))
    await screen.findByText('将保留旧素材路径，以免影响待核实的引用。')
    expect(assetRename).not.toHaveBeenCalled()
    expect(assetReferences).toHaveBeenLastCalledWith(project.sessionId, oldPath, '新背景.png')
    fireEvent.click(screen.getByRole('button', { name: '应用已审阅重命名' }))
    await screen.findByText('已重命名为 ' + newPath)
    expect(assetRename).toHaveBeenCalledWith(project.sessionId, oldPath, '新背景.png', 'rename-r1')
    expect(desktop.clearDraft).toHaveBeenCalledWith(project.sessionId, 'story.ks', original)
    expect(desktop.readDocument).toHaveBeenCalledTimes(2)
    expect((screen.getByRole('textbox', { name: '剧本文本' }) as HTMLTextAreaElement).value).toContain(newPath)
    await screen.findByRole('option', { name: '新背景.png' })
  })
})
