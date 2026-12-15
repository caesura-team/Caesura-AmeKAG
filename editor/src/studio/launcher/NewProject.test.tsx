// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StudioApp } from '../StudioApp'
import type { StudioBridge, StudioCreation, StudioResult, StudioWorkspace } from '../bridge'

vi.mock('@monaco-editor/react', () => ({
  default: ({ value }: { value: string }) => <textarea aria-label="剧本文本" value={value} readOnly />,
}))
vi.mock('../../ide/kagLanguage', () => ({ registerKagLanguage: vi.fn() }))
afterEach(() => { cleanup(); localStorage.clear() })

const ok = <T,>(value: T): StudioResult<T> => ({ ok: true, value })
const folder = { token: 'host-issued', root: 'E:\\编剧' }
const project: StudioWorkspace = { projectId: 'project', sessionId: 'new',
  name: '回声月台', root: folder.root + '\\回声月台', documents: ['story.ks'], entry: 'story.ks' }
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const edit = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
const wizard = () => screen.getByRole('dialog', { name: '新建工程' })

function start(overrides: Partial<StudioBridge> = {}) {
  const api: StudioBridge = {
    openProject: vi.fn(), reopenProject: vi.fn(), closeProject: vi.fn(), recentProjects: async () => ok([]),
    chooseProjectFolder: vi.fn(async () => ok(folder)), forgetProjectFolder: vi.fn(async () => ok(null)),
    createProject: vi.fn(async () => ok(project)), previewStart: vi.fn(async () => ok({ running: true })),
    readDocument: async () => ok({ path: project.entry, text: '已创建', revision: 'new' }),
    loadDraft: async () => ok(null), clearDraft: vi.fn(), storeDraft: vi.fn(), saveDocument: vi.fn(), ...overrides,
  }
  render(<StudioApp bridge={api} />)
  click('新建工程')
  return api
}

it('shows the entered first line and both branches, uses the chosen folder token and opens a runnable project', async () => {
  const api = start()
  const dialog = within(wizard())
  edit('工程名称', '月末 🚂')
  edit('首句台词', '她说：“上车吧。”')
  edit('选项一', '登车')
  edit('选项二', '等她')
  expect(dialog.getByText('她说：“上车吧。”')).toBeTruthy()
  expect(dialog.getByText('等她')).toBeTruthy()
  click('选择文件夹')
  await dialog.findByText(/编剧/)
  click('创建工程')
  await screen.findByDisplayValue('已创建')
  expect(screen.queryByRole('dialog')).toBeNull()
  const [template, data] = vi.mocked(api.createProject!).mock.calls[0]
  expect(template).toBe('basic')
  expect(data).toMatchObject({ name: '月末 🚂', token: folder.token })
  expect(data).not.toHaveProperty('root')
  expect(data!.story).toContain('text="她说：“上车吧。”"')
  expect(data!.story).toContain('text="登车"')
  expect(data!.story).toContain('text="等她"')
  click('运行预览')
  await screen.findByText('预览已启动')
})

it('rejects blank, ambiguous and nonportable input before asking the host to create anything', async () => {
  const api = start()
  for (const [label, bad] of [['工程名称', '../稿件'], ['工程名称', 'CON.txt'], ['工程名称', '版'.repeat(41)],
    ['首句台词', '　 '], ['首句台词', '${f.unknown}'], ['选项一', '保留车票'], ['选项二', '  ']]) {
    const before = (screen.getByLabelText(label) as HTMLInputElement).value
    edit(label, bad)
    click('创建工程')
    expect(within(wizard()).getByRole('alert').textContent).toBeTruthy()
    edit(label, before)
  }
  expect(api.chooseProjectFolder).not.toHaveBeenCalled()
  expect(api.createProject).not.toHaveBeenCalled()
  click('取消')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('does not create on picker cancellation or IME confirmation and retains text after a collision', async () => {
  const picker = vi.fn<NonNullable<StudioBridge['chooseProjectFolder']>>()
    .mockResolvedValueOnce(ok(null)).mockResolvedValue(ok(folder))
  const create = vi.fn<NonNullable<StudioBridge['createProject']>>()
    .mockResolvedValueOnce({ ok: false, error: { code: 'PROJECT_EXISTS', message: '同名文件夹已存在' } })
    .mockResolvedValueOnce(ok(project))
  start({ chooseProjectFolder: picker, createProject: create })
  const line = screen.getByLabelText('首句台词')
  fireEvent.compositionStart(line)
  fireEvent.submit(wizard().querySelector('form')!)
  expect(picker).not.toHaveBeenCalled()
  fireEvent.compositionEnd(line)
  edit('首句台词', '下车前叫醒我')
  await act(async () => click('创建工程'))
  expect(create).not.toHaveBeenCalled()
  expect(wizard()).toBeTruthy()
  click('创建工程')
  await waitFor(() => expect(within(wizard()).getByRole('alert').textContent).toContain('同名'))
  expect(screen.getByDisplayValue('下车前叫醒我')).toBeTruthy()
  edit('工程名称', '夏天')
  click('创建工程')
  await screen.findByDisplayValue('已创建')
  expect(picker).toHaveBeenCalledTimes(2)
  expect(create).toHaveBeenCalledTimes(2)
})

it('keeps non-interactive reference templates intact and never commits an unchosen location', async () => {
  const api = start()
  edit('选择模板', 'showcase')
  expect(screen.queryByLabelText('首句台词')).toBeNull()
  click('创建工程')
  await screen.findByDisplayValue('已创建')
  expect(api.createProject).toHaveBeenCalledWith('showcase', { name: '回声月台', token: folder.token } satisfies StudioCreation)
})

it('releases the selected directory on Escape and discards late picker results', async () => {
  let finish!: (value: StudioResult<typeof folder>) => void
  const api = start({ chooseProjectFolder: () => new Promise(resolve => { finish = resolve }) })
  click('选择文件夹')
  fireEvent.keyDown(wizard(), { key: 'Escape' })
  await act(async () => finish(ok(folder)))
  expect(api.createProject).not.toHaveBeenCalled()
  expect(api.forgetProjectFolder).toHaveBeenCalledWith(folder.token)
  expect(screen.queryByRole('dialog')).toBeNull()
})
