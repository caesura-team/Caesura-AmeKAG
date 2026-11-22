// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StudioApp } from './StudioApp'
import type { StudioBridge, StudioDocument, StudioDraft, StudioResult } from './bridge'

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
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await screen.findByText('已保存')
    fireEvent.click(screen.getByRole('button', { name: '运行预览' }))
    await screen.findByText('预览已启动')
    expect(previewStart).toHaveBeenCalledWith(project.sessionId)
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
})
