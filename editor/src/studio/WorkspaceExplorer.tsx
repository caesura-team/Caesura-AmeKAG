import { useEffect, useMemo, useState } from 'react'

interface Folder {
  path: string
  folders: Map<string, Folder>
  files: Map<string, string>
}

interface Props {
  documents: readonly string[]
  activePath: string | null
  busy: boolean
  onOpen: (path: string) => void
}

function makeFolder(path: string): Folder {
  return { path, folders: new Map(), files: new Map() }
}

function buildExplorer(documents: readonly string[]): Folder {
  const root = makeFolder('')
  for (const path of documents) {
    const parts = path.split('/')
    const name = parts.pop()!
    let parent = root
    for (const part of parts) {
      let child = parent.folders.get(part)
      if (!child) {
        child = makeFolder(parent.path ? parent.path + '/' + part : part)
        parent.folders.set(part, child)
      }
      parent = child
    }
    parent.files.set(name, path)
  }
  return root
}

function ancestors(path: string | null): string[] {
  const parts = path?.split('/').slice(0, -1) ?? []
  return parts.map((_, index) => parts.slice(0, index + 1).join('/'))
}

export function WorkspaceExplorer({ documents, activePath, busy, onOpen }: Props) {
  const root = useMemo(() => buildExplorer(documents), [documents])
  const [expanded, setExpanded] = useState(() => new Set(ancestors(activePath)))

  useEffect(() => {
    const parents = ancestors(activePath)
    setExpanded((current) => parents.every((path) => current.has(path))
      ? current : new Set([...current, ...parents]))
  }, [activePath])

  function toggle(path: string) {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  function renderFolder(folder: Folder) {
    return (
      <ul className="studio-tree-list">
        {Array.from(folder.folders.keys()).sort().map((name) => {
          const child = folder.folders.get(name)!
          const open = expanded.has(child.path)
          return (
            <li className="studio-tree-folder" key={'folder:' + name}>
              <button type="button" className="studio-tree-toggle" aria-expanded={open}
                aria-label={child.path} title={child.path} onClick={() => toggle(child.path)}>
                <span className="studio-tree-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
                <span className="studio-tree-label">{name}</span>
              </button>
              {open && renderFolder(child)}
            </li>
          )
        })}
        {Array.from(folder.files.keys()).sort().map((name) => {
          const path = folder.files.get(name)!
          return (
            <li className="studio-tree-file" key={'file:' + name}>
              <button type="button" className="studio-tree-open" title={path}
                aria-label={folder.path ? path : undefined}
                aria-current={path === activePath ? 'page' : undefined}
                disabled={busy} onClick={() => onOpen(path)}>{name}</button>
            </li>
          )
        })}
      </ul>
    )
  }

  return <div className="studio-explorer">{renderFolder(root)}</div>
}
