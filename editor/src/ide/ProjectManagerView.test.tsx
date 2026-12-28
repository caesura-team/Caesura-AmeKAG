// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { ProjectManagerView, storyPathFor, isValidProjectName } from './ProjectManagerView'
import { useEditor } from '../store'
import type { EngineClient, ProjectTemplate } from '../lib/rpc'

const TEMPLATES: ProjectTemplate[] = [
  { id: 'basic', name: 'basic', description: 'Minimal', dir: 'basic' },
  { id: 'showcase', name: 'showcase', description: 'Showcase', dir: 'showcase' },
]

/** Default metadata payload used by the projectMeta mock. */
const DEMO_META = {
  name: 'demo',
  template: '',
  version: '1.0',
  language: 'zh',
  description: '',
  created: '2026-01-01T00:00:00Z',
  modified: '2026-01-01T00:00:00Z',
}

function makeClient(over: Partial<EngineClient> = {}): EngineClient {
  return {
    projectCreate: vi.fn(async () => ({ ok: true, path: 'projects/demo' })),
    projectDuplicate: vi.fn(async () => ({ ok: true, path: 'projects/demo_copy' })),
    projectImport: vi.fn(async () => ({ ok: true, path: 'projects/imported' })),
    projectList: vi.fn(async () => []),
    projectEntry: vi.fn(async () => ({ ok:true, entry:'story.Ksn', text:'*start\n[end]\n' })),
    projectTemplates: vi.fn(async () => []),
    projectMeta: vi.fn(async () => ({
      ok: true,
      inferred: true,
      meta: { ...DEMO_META },
    })),
    projectSaveMeta: vi.fn(async () => ({ ok: true, meta: { ...DEMO_META } })),
    inspect: vi.fn(async () => ''),
    ...over,
  } as unknown as EngineClient
}

beforeEach(() => {
  cleanup()
  useEditor.setState({
    client: null,
    projects: [],
    templates: [],
    recentProjects: [],
    docs: [],
    activePath: null,
    sideView: 'explorer',
    engineConnected: false,
    engineScene: '',
    engineToken: 0,
    enginePaused: false,
    revealRequest: null,
  })
})

describe('storyPathFor (pure)', () => {
  it('appends story.Ksn to the project directory', () => {
    expect(storyPathFor('projects/demo')).toBe('projects/demo/story.Ksn')
    expect(storyPathFor('projects/demo/')).toBe('projects/demo/story.Ksn')
    for (const path of ['../other.Ksn', 'a/../other.Ksn', '/absolute.Ksn', 'a\\b.Ksn', 'story.Ksn.bak']) {
      expect(() => storyPathFor('projects/demo', path)).toThrow('Invalid project entry')
    }
  })
})

describe('isValidProjectName (pure)', () => {
  it('accepts letters, digits, _ and -', () => {
    expect(isValidProjectName('demo')).toBe(true)
    expect(isValidProjectName('my_game-2')).toBe(true)
  })
  it('rejects spaces, separators and empty strings', () => {
    expect(isValidProjectName('bad name')).toBe(false)
    expect(isValidProjectName('a/b')).toBe(false)
    expect(isValidProjectName('../escape')).toBe(false)
    expect(isValidProjectName('')).toBe(false)
  })
})

describe('ProjectManagerView (component)', () => {
  it('opens the converted entry when a recent project still has legacy .ks chapters', async () => {
    const client = makeClient({
      projectList: vi.fn(async () => [{ name: 'novel', path: 'projects/novel', template: '', legacyKs: true }]),
      projectImport: vi.fn(async () => ({ ok:true, path:'projects/novel-Ksn', entry:'assets/script/序章.Ksn' })),
      projectEntry: vi.fn(async () => ({ ok:true, entry:'assets/script/序章.Ksn', text:'[ch text="正文。"]' })),
    })
    useEditor.setState({ recentProjects: [{path:'D:\\demo\\projects\\novel',name:'novel',openedAt:1}] })
    render(<ProjectManagerView client={client} />)
    fireEvent.click(screen.getAllByRole('button', {name:'Open'})[0])
    await waitFor(() => expect(useEditor.getState().activePath).toBe('projects/novel-Ksn/assets/script/序章.Ksn'))
    expect(client.projectImport).toHaveBeenCalledWith('projects/novel', 'novel-Ksn')
    expect(client.projectEntry).toHaveBeenCalledWith('projects/novel-Ksn')
    expect(client.inspect).not.toHaveBeenCalled()
    expect(useEditor.getState().docs[0].content).toBe('[ch text="正文。"]')
  })

  it('opens a listed legacy folder containing Unicode and spaces', async () => {
    const client = makeClient({
      projectList: vi.fn(async () => [{ name: '第 七章', path: 'projects/第 七章', template: '', legacyKs: true }]),
      projectImport: vi.fn(async () => ({ ok:true, path:'projects/第 七章-Ksn', entry:'assets/script/序章.Ksn' })),
      projectEntry: vi.fn(async () => ({ ok:true, entry:'assets/script/序章.Ksn', text:'[ch text="正文。"]' })),
    })
    useEditor.setState({ recentProjects: [{path:'D:\\demo\\projects\\第 七章',name:'第 七章',openedAt:1}] })
    render(<ProjectManagerView client={client} />)
    fireEvent.click(screen.getAllByRole('button', {name:'Open'})[0])
    await waitFor(() => expect(useEditor.getState().activePath).toBe('projects/第 七章-Ksn/assets/script/序章.Ksn'))
    expect(client.projectImport).toHaveBeenCalledWith('projects/第 七章', '第 七章-Ksn')
    expect(client.projectEntry).toHaveBeenCalledWith('projects/第 七章-Ksn')
    expect(client.inspect).not.toHaveBeenCalled()
    expect(useEditor.getState().docs[0].content).toBe('[ch text="正文。"]')
  })

  it('does not open an empty document or switch to another entry after checking the project', async () => {
    const client = makeClient({
      projectList: vi.fn(async () => [{name:'novel',path:'projects/novel',template:'',entry:'story.Ksn'}]),
      projectEntry: vi.fn(async () => ({ok:true,entry:'changed.Ksn',text:'different'})),
    })
    useEditor.setState({ recentProjects: [{path:'projects/novel', name:'novel', openedAt:1}] })
    render(<ProjectManagerView client={client} />)
    fireEvent.click(screen.getAllByRole('button', {name:'Open'})[0])
    await screen.findByText(/project entry changed/i)
    expect(client.inspect).not.toHaveBeenCalled()
    expect(useEditor.getState().docs).toEqual([])
    expect(useEditor.getState().activePath).toBeNull()
  })

  it('keeps the original and reports a failed import instead of opening the old project', async () => {
    const client = makeClient({
      projectList: vi.fn(async () => [{name:'demo',path:'projects/demo',template:'',legacyKs:true}]),
      projectImport: vi.fn(async () => ({ok:false,error:'Occupied destination'})),
    })
    useEditor.setState({recentProjects:[{path:'projects/demo',name:'demo',openedAt:1}]})
    render(<ProjectManagerView client={client} />)
    fireEvent.click(screen.getAllByRole('button', {name:'Open'})[0])
    await screen.findByText(/Occupied destination/)
    expect(client.projectEntry).not.toHaveBeenCalled()
    expect(client.inspect).not.toHaveBeenCalled()
    expect(useEditor.getState().docs).toHaveLength(0)
  })
  it('renders the template list from the store', () => {
    useEditor.setState({ templates: TEMPLATES })
    render(<ProjectManagerView client={makeClient()} />)
    // "basic"/"showcase" appear both in the template dropdown and the list.
    expect(screen.getAllByText('basic').length).toBeGreaterThan(0)
    expect(screen.getAllByText('showcase').length).toBeGreaterThan(0)
  })

  it('renders existing projects with Open/Duplicate controls', () => {
    useEditor.setState({
      projects: [
        { path: 'projects/demo', name: 'demo', template: 'basic', modified: '1' },
      ],
    })
    render(<ProjectManagerView client={makeClient()} />)
    expect(screen.getByText('demo')).toBeTruthy()
    expect(screen.getAllByRole('button').some((b) => b.textContent === 'Open')).toBe(true)
    expect(screen.getAllByRole('button').some((b) => b.textContent === 'Duplicate')).toBe(true)
  })

  it('renders recent projects and opens them on click', async () => {
    const client = makeClient({
      projectList: vi.fn(async () => [{path:'projects/recent',name:'recent',template:'basic',entry:'story.Ksn'}]),
    })
    useEditor.setState({ recentProjects: [{ path: 'projects/recent', name: 'recent', openedAt: 1 }] })
    render(<ProjectManagerView client={client} />)
    const openButtons = screen.getAllByRole('button').filter((b) => b.textContent === 'Open')
    expect(openButtons.length).toBeGreaterThan(0)
    fireEvent.click(openButtons[0])
    await waitFor(() => expect(client.projectEntry).toHaveBeenCalledWith('projects/recent'))
    // Recent open → the project is recorded into recent history and a doc is opened.
    expect(useEditor.getState().recentProjects[0].path).toBe('projects/recent')
    expect(useEditor.getState().docs.some((d) => d.path === 'projects/recent/story.Ksn')).toBe(true)
  })

  it('create with an invalid name shows a validation error and does not call RPC', () => {
    const client = makeClient()
    render(<ProjectManagerView client={client} />)
    const input = screen.getByPlaceholderText('Project name')
    fireEvent.change(input, { target: { value: 'bad name!' } })
    fireEvent.click(screen.getAllByRole('button').find((b) => b.textContent === 'Create Project')!)
    expect(screen.getByText(/may only contain/i)).toBeTruthy()
    expect(client.projectCreate).not.toHaveBeenCalled()
  })

  it('import flow calls projectImport with srcPath/name and confirms', async () => {
    const client = makeClient({
      projectImport: vi.fn(async () => ({ ok: true, path: 'projects\\imported' })),
    })
    render(<ProjectManagerView client={client} />)
    fireEvent.change(screen.getByPlaceholderText('Source folder path'), {
      target: { value: '/tmp/mygame' },
    })
    fireEvent.change(screen.getByPlaceholderText('Import as name'), {
      target: { value: 'imported' },
    })
    fireEvent.click(
      screen.getAllByRole('button').find((b) => b.textContent === 'Import Project')!,
    )
    // handleImport awaits the RPC before showing feedback — flush microtasks.
    await new Promise((r) => setTimeout(r, 0))
    expect(client.projectImport).toHaveBeenCalledWith('/tmp/mygame', 'imported')
    expect(screen.getByText(/Imported imported/i)).toBeTruthy()
    // Imported project lands in recent history with normalized separators.
    expect(useEditor.getState().recentProjects[0].path).toBe('projects/imported')
  })

  it('import with an invalid name shows a validation error and does not call RPC', () => {
    const client = makeClient()
    render(<ProjectManagerView client={client} />)
    fireEvent.change(screen.getByPlaceholderText('Source folder path'), {
      target: { value: '/tmp/mygame' },
    })
    fireEvent.change(screen.getByPlaceholderText('Import as name'), {
      target: { value: 'bad name!' },
    })
    fireEvent.click(
      screen.getAllByRole('button').find((b) => b.textContent === 'Import Project')!,
    )
    expect(screen.getByText(/may only contain/i)).toBeTruthy()
    expect(client.projectImport).not.toHaveBeenCalled()
  })

  // -- Project Settings (§6.3): load / edit / save metadata -------------

  it('settings: clicking Settings loads project meta into the form', async () => {
    const client = makeClient({
      projectMeta: vi.fn(async () => ({
        ok: true,
        inferred: false,
        meta: {
          ...DEMO_META,
          language: 'ja',
          description: 'hello world',
        },
      })),
    })
    useEditor.setState({
      projects: [{ path: 'projects/demo', name: 'demo', template: 'basic' }],
    })
    render(<ProjectManagerView client={client} />)
    fireEvent.click(
      screen.getAllByRole('button').find((b) => b.textContent === 'Settings')!,
    )
    await new Promise((r) => setTimeout(r, 0))
    expect(client.projectMeta).toHaveBeenCalledWith('projects/demo')
    const langSelect = screen.getByLabelText('Project language') as HTMLSelectElement
    expect(langSelect.value).toBe('ja')
    const desc = screen.getByLabelText('Project description') as HTMLTextAreaElement
    expect(desc.value).toBe('hello world')
    expect(screen.getByText('PROJECT SETTINGS')).toBeTruthy()
  })

  it('settings: Save posts language/description and confirms', async () => {
    const client = makeClient()
    useEditor.setState({
      projects: [{ path: 'projects/demo', name: 'demo', template: 'basic' }],
    })
    render(<ProjectManagerView client={client} />)
    fireEvent.click(
      screen.getAllByRole('button').find((b) => b.textContent === 'Settings')!,
    )
    await new Promise((r) => setTimeout(r, 0))
    fireEvent.change(screen.getByLabelText('Project description'), {
      target: { value: 'A tiny story' },
    })
    fireEvent.change(screen.getByLabelText('Project language'), {
      target: { value: 'en' },
    })
    fireEvent.click(
      screen.getAllByRole('button').find((b) => b.textContent === 'Save Settings')!,
    )
    await new Promise((r) => setTimeout(r, 0))
    expect(client.projectSaveMeta).toHaveBeenCalledWith('projects/demo', {
      language: 'en',
      description: 'A tiny story',
    })
    expect(screen.getByText(/Saved settings for demo/i)).toBeTruthy()
  })

  it('settings: failed save surfaces the backend error', async () => {
    const client = makeClient({
      projectSaveMeta: vi.fn(async () => ({
        ok: false,
        error: 'disk full',
      })),
    })
    useEditor.setState({
      projects: [{ path: 'projects/demo', name: 'demo', template: 'basic' }],
    })
    render(<ProjectManagerView client={client} />)
    fireEvent.click(
      screen.getAllByRole('button').find((b) => b.textContent === 'Settings')!,
    )
    await new Promise((r) => setTimeout(r, 0))
    fireEvent.click(
      screen.getAllByRole('button').find((b) => b.textContent === 'Save Settings')!,
    )
    await new Promise((r) => setTimeout(r, 0))
    expect(screen.getByText(/disk full/i)).toBeTruthy()
  })
})
