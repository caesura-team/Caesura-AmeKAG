import { useCallback, useEffect, useRef, useState } from 'react'
import { isKagFile } from '../lib/kagFiles'
import type { EngineClient } from '../lib/rpc'
import { useEditor } from '../store'

interface Props {
  client: EngineClient
}

const VALID_NAME = /^[A-Za-z0-9_-]+$/

/**
 * Project names must survive the backend sanitizer ([A-Za-z0-9_-] only --
 * no separators, spaces or path escapes). Shared by New and Import flows;
 * exported pure so tests cover it directly.
 */
export function isValidProjectName(name: string): boolean {
  return VALID_NAME.test(name)
}

/**
 * Project metadata languages (must match the backend's closed set in
 * POST /api/project/meta). Labels are bilingual so non-English users can
 * find their language at a glance.
 */
const LANGUAGES: { id: string; label: string }[] = [
  { id: 'zh', label: '中文 (zh)' },
  { id: 'en', label: 'English (en)' },
  { id: 'ja', label: '日本語 (ja)' },
]

/**
 * Resolve the story document path for a project directory. Projects are
 * created from templates that carry a story.Ksn (preferred) or entry.lua.
 */
export function storyPathFor(projectPath: string, entry = 'story.Ksn'): string {
  if (!/\.(?:ksn|lua)$/i.test(entry) || /[\\:\u0000-\u001f]/.test(entry) ||
    entry.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Invalid project entry')
  return projectPath.replace(/\/+$/, '') + '/' + entry
}

export function ProjectManagerView({ client }: Props) {
  const templates = useEditor((s) => s.templates)
  const projects = useEditor((s) => s.projects)
  const recentProjects = useEditor((s) => s.recentProjects)
  const loadProjects = useEditor((s) => s.loadProjects)
  const loadTemplates = useEditor((s) => s.loadTemplates)
  const addRecentProject = useEditor((s) => s.addRecentProject)
  const openDoc = useEditor((s) => s.openDoc)

  const [name, setName] = useState('')
  const [template, setTemplate] = useState('basic')
  const [importSrc, setImportSrc] = useState('')
  const [importName, setImportName] = useState('')
  const [error, setError] = useState('')
  const [msg, setMsg] = useState('')
  // Project Settings (§6.3): the selected project plus its editable
  // metadata draft. Loaded from GET /api/project/meta on selection.
  const [settingsProject, setSettingsProject] = useState<{
    path: string
    name: string
  } | null>(null)
  const [metaLanguage, setMetaLanguage] = useState('zh')
  const [metaDescription, setMetaDescription] = useState('')
  const [metaLoading, setMetaLoading] = useState(false)

  const refresh = useCallback(() => {
    void loadProjects()
    void loadTemplates()
  }, [loadProjects, loadTemplates])

  useEffect(() => {
    refresh()
  }, [refresh])

  const opening = useRef(false)
  const openProject = async (p: { path: string; name: string }) => {
    if (opening.current) return
    opening.current = true
    setError('')
    setMsg('')
    try {
      // Recents store a location only. Check the current entry and legacy
      // flag before opening any file, even when the list has not yet loaded.
      const listed = await client.projectList()
      const location = p.path.replace(/\\/g, '/').replace(/\/+$/, '')
      const current = listed.find(item => item.name === p.name && item.path === 'projects/' + p.name &&
        (location === item.path || location.endsWith('/' + item.path)))
      if (!current) throw new Error('The project is no longer available at this location.')
      let { name, path: root, entry } = current
      if (current.legacyKs) {
        // Allow existing, listed Unicode folders without widening the New/Import form.
        if (!name || name.trim() !== name || /[\\/:\u0000-\u001f]/.test(name) || name === '.' || name === '..') {
          throw new Error('Invalid legacy project name')
        }
        name += '-Ksn'
        const reply = await client.projectImport(root, name)
        if (!reply.ok) throw new Error(reply.error ?? 'Unable to convert the project')
        root = 'projects/' + name
        entry = reply.entry
        setMsg('Converted to ' + name + '. The original project is unchanged.')
        void loadProjects()
      }
      const opened = await client.projectEntry(root)
      if (!opened.ok || !opened.entry || typeof opened.text !== 'string') throw new Error('Unable to open the entry script')
      if (entry && entry !== opened.entry) throw new Error('The project entry changed. Please open the project again.')
      const story = storyPathFor(root, opened.entry)
      addRecentProject(root, name)
      openDoc({
        path: story,
        name: story.split('/').pop() ?? story,
        language: isKagFile(story) ? 'kag' : 'lua',
        content: opened.text,
        dirty: false,
      })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      opening.current = false
    }
  }

  const handleCreate = async () => {
    setError('')
    setMsg('')
    const trimmed = name.trim()
    if (!trimmed) {
      setError('Enter a project name')
      return
    }
    if (!isValidProjectName(trimmed)) {
      setError('Name may only contain letters, digits, _ or -')
      return
    }
    try {
      const reply = await client.projectCreate(template, trimmed)
      if (!reply.ok) {
        setError(reply.error ?? 'Create failed')
        return
      }
      setMsg(`Created ${trimmed}`)
      setName('')
      void loadProjects()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const handleDuplicate = async (p: { path: string; name: string }) => {
    setError('')
    setMsg('')
    const copyName = p.name + '_copy'
    try {
      const reply = await client.projectDuplicate(p.path, copyName)
      if (!reply.ok) {
        setError(reply.error ?? 'Duplicate failed')
        return
      }
      setMsg(`Duplicated as ${copyName}`)
      void loadProjects()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const handleImport = async () => {
    setError('')
    setMsg('')
    const src = importSrc.trim()
    const trimmed = importName.trim()
    if (!src) {
      setError('Enter a source folder path')
      return
    }
    if (!trimmed) {
      setError('Enter a project name')
      return
    }
    if (!isValidProjectName(trimmed)) {
      setError('Name may only contain letters, digits, _ or -')
      return
    }
    try {
      const reply = await client.projectImport(src, trimmed)
      if (!reply.ok) {
        setError(reply.error ?? 'Import failed')
        return
      }
      addRecentProject('projects/' + trimmed, trimmed)
      setMsg(`Imported ${trimmed}`)
      setImportSrc('')
      setImportName('')
      void loadProjects()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  /** Select a project for the Settings pane and load its metadata. */
  const openSettings = async (p: { path: string; name: string }) => {
    setError('')
    setMsg('')
    setSettingsProject(p)
    setMetaLoading(true)
    try {
      const reply = await client.projectMeta(p.path)
      const m = reply.meta
      if (m) {
        setMetaLanguage(m.language || 'zh')
        setMetaDescription(m.description || '')
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setMetaLoading(false)
    }
  }

  /** Persist the Settings draft via POST /api/project/meta, then refresh. */
  const handleSaveSettings = async () => {
    if (!settingsProject) return
    setError('')
    setMsg('')
    try {
      const reply = await client.projectSaveMeta(settingsProject.path, {
        language: metaLanguage,
        description: metaDescription,
      })
      if (!reply.ok) {
        setError(reply.error ?? 'Save failed')
        return
      }
      setMsg(`Saved settings for ${settingsProject.name}`)
      void loadProjects()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div className="sidebar-pane">
      <div className="panel-title">
        Projects
        <span className="spacer" />
        <button onClick={refresh}>↻</button>
      </div>

      {/* New project */}
      <section className="explorer-section">
        <div className="explorer-section-title">NEW PROJECT</div>
        <input
          className="explorer-filter"
          placeholder="Project name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void handleCreate()
          }}
        />
        <select
          className="explorer-filter"
          value={template}
          onChange={(e) => setTemplate(e.target.value)}
          aria-label="Template"
        >
          {templates.length > 0 ? (
            templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))
          ) : (
            <option value="basic">basic</option>
          )}
        </select>
        <button className="primary" onClick={() => void handleCreate()}>
          Create Project
        </button>
      </section>

      {/* Import existing project from disk */}
      <section className="explorer-section">
        <div className="explorer-section-title">IMPORT PROJECT</div>
        <input
          className="explorer-filter"
          placeholder="Source folder path"
          value={importSrc}
          onChange={(e) => setImportSrc(e.target.value)}
          aria-label="Source folder path"
        />
        <input
          className="explorer-filter"
          placeholder="Import as name"
          value={importName}
          onChange={(e) => setImportName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void handleImport()
          }}
          aria-label="Import as name"
        />
        <button className="primary" onClick={() => void handleImport()}>
          Import Project
        </button>
      </section>

      {/* Templates */}
      <section className="explorer-section">
        <div className="explorer-section-title">TEMPLATES ({templates.length})</div>
        {templates.length === 0 && (
          <div className="explorer-empty">No templates — engine offline</div>
        )}
        {templates.map((t) => (
          <div key={t.id} className="explorer-item" title={t.description || t.name}>
            <span className="explorer-file-icon">📦</span>
            <span className="explorer-item-name">{t.name}</span>
            <button
              onClick={() => {
                setName('')
                setTemplate(t.id)
              }}
              title={`Use ${t.name} for a new project`}
            >
              Use
            </button>
          </div>
        ))}
      </section>

      {/* Existing projects */}
      <section className="explorer-section">
        <div className="explorer-section-title">PROJECTS ({projects.length})</div>
        {projects.length === 0 && (
          <div className="explorer-empty">No projects yet</div>
        )}
        {projects.map((p) => (
          <div key={p.path} className="explorer-item" title={p.path}>
            <span className="explorer-file-icon">🗂</span>
            <span className="explorer-item-name">{p.name}</span>
            <button onClick={() => void openProject(p)}>Open</button>
            <button onClick={() => void handleDuplicate(p)}>Duplicate</button>
            <button
              onClick={() => void openSettings(p)}
              title={`Edit metadata for ${p.name}`}
            >
              Settings
            </button>
          </div>
        ))}
      </section>

      {/* Project settings — visible once a project is selected */}
      {settingsProject && (
        <section className="explorer-section">
          <div className="explorer-section-title">PROJECT SETTINGS</div>
          <div className="explorer-item" title={settingsProject.path}>
            <span className="explorer-file-icon">🗂</span>
            <span className="explorer-item-name">{settingsProject.name}</span>
          </div>
          <select
            className="explorer-filter"
            value={metaLanguage}
            onChange={(e) => setMetaLanguage(e.target.value)}
            aria-label="Project language"
            disabled={metaLoading}
          >
            {LANGUAGES.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
          <textarea
            className="explorer-filter"
            rows={3}
            placeholder="Project description"
            value={metaDescription}
            onChange={(e) => setMetaDescription(e.target.value)}
            aria-label="Project description"
            disabled={metaLoading}
          />
          <button
            className="primary"
            onClick={() => void handleSaveSettings()}
            disabled={metaLoading}
          >
            Save Settings
          </button>
        </section>
      )}

      {/* Recent projects */}
      <section className="explorer-section">
        <div className="explorer-section-title">RECENT</div>
        {recentProjects.length === 0 && (
          <div className="explorer-empty">No recent projects</div>
        )}
        {recentProjects.map((p) => (
          <div key={p.path} className="explorer-item" title={p.path}>
            <span className="explorer-file-icon">🕘</span>
            <span className="explorer-item-name">{p.name}</span>
            <button onClick={() => void openProject(p)}>Open</button>
          </div>
        ))}
      </section>

      {error && <div className="panel-error">{error}</div>}
      {msg && <div className="panel-msg">{msg}</div>}
    </div>
  )
}
