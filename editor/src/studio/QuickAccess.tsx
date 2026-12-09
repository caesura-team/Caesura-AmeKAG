import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { request, type StudioBridge, type StudioSceneOutline } from './bridge'

export type QuickMode = 'files' | 'commands' | 'line' | 'symbols'

export interface StudioCommand {
  id: string
  label: string
  group: string
  shortcut?: string
  disabled?: boolean
  run: () => void
}

interface Choice {
  id: string
  label: string
  detail?: string
  shortcut?: string
  run: () => void
}

interface QuickAccessProps {
  mode: QuickMode
  commands: readonly StudioCommand[]
  paths: readonly string[]
  recent: readonly string[]
  activePath?: string
  symbolContext?: { sessionId: string; path: string; text: string }
  sceneBoundaries?: StudioBridge['sceneBoundaries']
  onSymbol: (path: string, text: string, offset: number) => void
  onOpen: (path: string, line?: number, column?: number) => void
  onClose: (restoreFocus: boolean) => void
}

const labels = { files: '快速打开', commands: '命令面板', line: '转到行', symbols: '转到场景' }
const placeholders = { files: '输入剧本名或路径…', commands: '输入操作名称…', line: '输入行号，例如 :42:8', symbols: '输入场景标签…' }
const limit = 14

function normalized(value: string) {
  return value.normalize('NFKC').toLowerCase()
}

function score(text: string, term: string) {
  const haystack = normalized(text)
  const index = haystack.indexOf(term)
  if (index === 0) return haystack === term ? 120 : 95
  if (index > 0) return 75 - Math.min(index, 25)

  let cursor = 0
  let gaps = 0
  for (const character of term) {
    const next = haystack.indexOf(character, cursor)
    if (next < 0) return -1
    gaps += next - cursor
    cursor = next + character.length
  }
  return 40 - Math.min(gaps, 34)
}

function coordinates(line?: string, column?: string) {
  const row = line ? Number(line) : undefined
  const col = column ? Number(column) : undefined
  if ((row !== undefined && (!Number.isSafeInteger(row) || row < 1)) ||
      (col !== undefined && (!Number.isSafeInteger(col) || col < 1))) return null
  return { line: row, column: col }
}

function choices(query: string, mode: QuickMode, props: QuickAccessProps, outline?: StudioSceneOutline): Choice[] {
  if (mode === 'symbols') {
    const context = props.symbolContext
    if (!context || !outline) return []
    const term = normalized(query.replace(/^@\s*/, ''))
    // The graph indexes label starts. The composer outline indexes insertion points.
    return (outline.graph?.scenes ?? []).flatMap(({ label, offset }) => label
      ? [{ label, offset, rank: term ? score(label, term) : 0 }] : [])
      .filter((item) => item.rank >= 0).sort((a, b) => b.rank - a.rank).slice(0, limit)
      .map(({ label, offset }) => ({ label, id: `${offset}:${label}`,
        run: () => props.onSymbol(context.path, context.text, offset) }))
  }

  if (mode === 'line') {
    const match = /^:?(\d+)(?::(\d+))?$/.exec(query)
    const position = match && coordinates(match[1], match[2])
    const path = props.activePath
    if (!position?.line || !path) return []
    return [{ id: path, label: `转到第 ${position.line} 行`, detail: path,
      run: () => props.onOpen(path, position.line, position.column) }]
  }

  if (mode === 'commands') {
    const term = normalized(query.replace(/^>\s*/, ''))
    return props.commands.filter((item) => !item.disabled)
      .map((item) => ({ item, rank: term ? Math.max(score(item.label, term), score(item.group, term)) : 0 }))
      .filter(({ rank }) => rank >= 0).sort((a, b) => b.rank - a.rank).slice(0, limit)
      .map(({ item }) => ({ ...item, detail: item.group }))
  }

  const match = /^(.*?):(\d+)(?::(\d+))?$/.exec(query)
  const position = coordinates(match?.[2], match?.[3])
  if (!position) return []
  const term = normalized(match?.[1] ?? query).replaceAll('\\', '/')
  const paths = [...new Set([...props.recent, ...props.paths])]
  return paths.map((path) => {
    const slash = path.lastIndexOf('/')
    const name = path.slice(slash + 1)
    const rank = term ? Math.max(score(name, term), score(path, term)) : 0
    return { path, name, group: slash < 0 ? undefined : path.slice(0, slash), rank }
  }).filter(({ rank }) => rank >= 0).sort((a, b) => b.rank - a.rank).slice(0, limit)
    .map(({ path, name, group }) => ({ id: path, label: name, detail: group,
      run: () => props.onOpen(path, position.line, position.column) }))
}

export function QuickAccess(props: QuickAccessProps) {
  const prefixes: Record<QuickMode, string> = { files: '', commands: '>', line: ':', symbols: '@' }
  const [query, setQuery] = useState(prefixes[props.mode])
  const [selected, setSelected] = useState(0)
  const [symbols, setSymbols] = useState<{ path: string; text: string; sessionId: string;
    outline?: StudioSceneOutline; error?: string }>()
  const input = useRef<HTMLInputElement>(null)
  const value = query.trim()
  const mode = value.startsWith('>') ? 'commands' : value.startsWith(':') ? 'line' : value.startsWith('@') ? 'symbols' : 'files'
  const { path, text, sessionId } = props.symbolContext ?? {}
  const { sceneBoundaries } = props
  const currentSymbols = symbols?.path === path && symbols?.text === text && symbols?.sessionId === sessionId ? symbols : undefined
  const items = choices(value, mode, props, currentSymbols?.outline)
  const active = Math.min(selected, items.length - 1)

  useEffect(() => { input.current?.focus() }, [])
  useEffect(() => {
    if (mode !== 'symbols' || !sceneBoundaries || !path || text === undefined || !sessionId) return
    let cancelled = false
    void request(() => sceneBoundaries(sessionId, { path, text })).then((result) => {
      if (!cancelled) setSymbols({ path, text, sessionId,
        ...(result.ok ? { outline: result.value } : { error: result.error.message }) })
    })
    return () => { cancelled = true }
  }, [mode, path, text, sessionId, sceneBoundaries])
  useEffect(() => {
    if (active >= 0) document.getElementById(`studio-quick-option-${active}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [active, query])

  function pick(index: number) {
    const item = items[index]
    if (!item) return
    props.onClose(mode === 'commands')
    item.run()
  }

  function onKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      props.onClose(true)
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (items.length) setSelected((active + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      pick(active)
    } else if (event.key === 'Tab') {
      event.preventDefault()
    }
  }

  return (
    <div className="studio-quick-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget) props.onClose(true)
    }}>
      <section className="studio-quick" role="dialog" aria-label={labels[mode]} aria-modal="true">
        <div className="studio-quick-field">
          <input ref={input} role="combobox" aria-label={labels[mode]} aria-autocomplete="list"
            aria-controls="studio-quick-results" aria-expanded={true}
            aria-activedescendant={active < 0 ? undefined : `studio-quick-option-${active}`}
            value={query} placeholder={placeholders[mode]} spellCheck={false} onKeyDown={onKey}
            onChange={(event) => { setQuery(event.target.value); setSelected(0) }} />
          <kbd>Esc</kbd>
        </div>
        <ul className="studio-quick-results" id="studio-quick-results" role="listbox" aria-label={labels[mode]}>
          {items.map((item, index) => (
            <li key={item.id} id={`studio-quick-option-${index}`} role="option" aria-selected={index === active}
              onMouseMove={() => setSelected(index)} onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(index)}>
              <strong>{item.label}</strong>
              {item.detail && <span>{item.detail}</span>}
              {item.shortcut && <kbd>{item.shortcut}</kbd>}
            </li>
          ))}
        </ul>
        {!items.length && <p className="studio-quick-empty" role="status">{mode === 'line'
          ? '输入有效的行号。'
          : mode === 'symbols' && !currentSymbols?.outline
            ? currentSymbols?.error ?? (path ? '正在读取场景标签…' : '请先打开 KAG 剧本。')
            : '没有匹配项。'}</p>}
      </section>
    </div>
  )
}
