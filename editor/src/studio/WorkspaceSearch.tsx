import { useEffect, useRef, useState } from 'react'
import { request, type StudioBridge, type StudioWorkspace } from './bridge'
import { displaySource } from './sourceText'

const READ_BATCH_SIZE = 4
const RESULT_LIMIT = 200
const ERROR_LIMIT = 5
const QUERY_LIMIT = 256
const PREVIEW_CONTEXT = 48
const DEBOUNCE_MS = 180

interface Props {
  bridge: StudioBridge
  project: StudioWorkspace
  buffers: ReadonlyMap<string, string>
  disabled: boolean
  onNavigate: (path: string, line: number, column: number) => void
}

interface Match {
  line: number
  column: number
  before: string
  text: string
  after: string
}

interface Results {
  groups: { path: string; matches: Match[] }[]
  errors: { path: string; message: string }[]
  count: number
  failed: number
  read: number
  limited: boolean
}

interface SearchInputs {
  project: StudioWorkspace
  buffers: ReadonlyMap<string, string>
  query: string
  exactCase: boolean
  submission: number
}

function searchText(source: string, pattern: RegExp, remaining: number) {
  const matches: Match[] = []
  let line = 1
  let lineStart = 0
  let lineEnd = source.indexOf('\n')
  pattern.lastIndex = 0
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    if (matches.length === remaining) return { matches, limited: true }
    const start = match.index
    const end = start + match[0].length
    while (lineEnd !== -1 && lineEnd < start) {
      lineStart = lineEnd + 1
      lineEnd = source.indexOf('\n', lineStart)
      ++line
    }
    const last = lineEnd === -1 ? source.length : lineEnd
    let left = Math.max(lineStart, start - PREVIEW_CONTEXT)
    let right = Math.min(last, end + PREVIEW_CONTEXT)
    // Cutting context through a surrogate pair would show a broken glyph.
    if (left > lineStart && (source.charCodeAt(left) & 0xfc00) === 0xdc00) --left
    if (right < last && (source.charCodeAt(right) & 0xfc00) === 0xdc00) ++right
    matches.push({
      line, column: start - lineStart + 1,
      before: (left > lineStart ? '…' : '') + source.slice(left, start),
      text: match[0],
      after: source.slice(end, right) + (right < last ? '…' : ''),
    })
  }
  return { matches, limited: false }
}

async function searchProject(
  bridge: StudioBridge,
  { project, buffers, query, exactCase }: SearchInputs,
  cancelled: () => boolean,
): Promise<Results | undefined> {
  const paths = Array.from(new Set(project.documents.filter((path) => /\.(ks|lua)$/i.test(path))))
  // The escaped query is always literal. Unicode case folding here keeps
  // indices in the original UTF-16 source, even around multi-unit glyphs.
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(escaped, exactCase ? 'gu' : 'giu')
  const results: Results = { groups: [], errors: [], count: 0, failed: 0, read: 0, limited: false }

  for (let start = 0; start < paths.length; start += READ_BATCH_SIZE) {
    if (cancelled()) return undefined
    const observed = await Promise.all(paths.slice(start, start + READ_BATCH_SIZE).map(async (path) => {
      const buffer = buffers.get(path)
      if (buffer !== undefined) return { path, text: buffer }
      const saved = await request(() => bridge.readDocument(project.sessionId, path))
      return saved.ok ? { path, text: displaySource(saved.value.text) } : { path, error: saved.error.message }
    }))

    if (cancelled()) return undefined
    for (const file of observed) {
      if (file.text === undefined) {
        ++results.failed
        if (results.errors.length < ERROR_LIMIT) results.errors.push({ path: file.path, message: file.error.slice(0, 240) })
        continue
      }
      ++results.read
      const { matches, limited } = searchText(file.text, pattern, RESULT_LIMIT - results.count)
      if (matches.length) results.groups.push({ path: file.path, matches })
      results.count += matches.length
      if (limited) return { ...results, limited: true }
    }
    // Give an all-buffer search a chance to observe new input between batches.
    if (start + READ_BATCH_SIZE < paths.length) await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
  }
  return results
}

export function WorkspaceSearch({ bridge, project, buffers, disabled, onNavigate }: Props) {
  const [query, setQuery] = useState('')
  const [exactCase, setExactCase] = useState(false)
  const [submission, setSubmission] = useState(0)
  const [outcome, setOutcome] = useState<(SearchInputs & { results?: Results; failed?: boolean })>()
  const lastSubmission = useRef(0)
  const queued = useRef<() => Promise<void>>()
  const inFlight = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const resultList = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const immediate = lastSubmission.current !== submission
    lastSubmission.current = submission
    setOutcome(undefined)
    if (disabled || !query || query.length > QUERY_LIMIT) return

    let cancelled = false
    const inputs = { project, buffers, query, exactCase, submission }
    async function runSearch() {
      try {
        const results = await searchProject(bridge, inputs, () => cancelled)
        if (!cancelled && results) setOutcome({ ...inputs, results })
      } catch {
        if (!cancelled) setOutcome({ ...inputs, failed: true })
      }
    }

    function runLatest() {
      if (inFlight.current || !queued.current) return
      const task = queued.current
      queued.current = undefined
      inFlight.current = true
      // The bridge cannot cancel a read already on its way. Wait for that
      // batch, then start only the newest queued query.
      void task().finally(() => {
        inFlight.current = false
        runLatest()
      })
    }

    const timer = window.setTimeout(() => {
      queued.current = runSearch
      runLatest()
    }, immediate ? 0 : DEBOUNCE_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      if (queued.current === runSearch) queued.current = undefined
    }
  }, [bridge, project, buffers, disabled, query, exactCase, submission])

  const current = !disabled && outcome?.project === project && outcome.buffers === buffers && outcome.query === query
    && outcome.exactCase === exactCase && outcome.submission === submission ? outcome : undefined
  const results = current?.results
  const matches = results?.groups ?? []

  function buttons() {
    return Array.from(resultList.current?.querySelectorAll<HTMLButtonElement>('.studio-search-result:enabled') ?? [])
  }

  return (
    <section className="studio-search" aria-label="工程搜索">
      <form role="search" className="studio-search-form" onSubmit={(event) => {
        event.preventDefault()
        if (query && !disabled) setSubmission((previous) => previous + 1)
      }}>
        <div className="studio-search-controls">
          <input ref={input} className="studio-search-input" aria-label="搜索文字" placeholder="搜索剧本和 Lua"
            type="search" value={query} maxLength={QUERY_LIMIT} disabled={disabled}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
              const target = buttons().at(event.key === 'ArrowDown' ? 0 : -1)
              if (target) { event.preventDefault(); target.focus() }
            }} />
          <button type="submit" disabled={disabled || !query}>搜索</button>
        </div>
        <label>
          <input type="checkbox" checked={exactCase} disabled={disabled}
            onChange={(event) => setExactCase(event.target.checked)} /> 区分大小写
        </label>
      </form>
      {!disabled && query && !current && (
        <p role="status" className="studio-search-status">{query.length > QUERY_LIMIT
          ? `请输入不超过 ${QUERY_LIMIT} 个字符的搜索文字。` : '正在搜索工程…'}</p>
      )}
      {current?.failed && <p role="alert" className="studio-search-errors">无法完成搜索，请重试。</p>}
      {results && (
        <>
          <p role="status" className="studio-search-status">
            {results.limited ? `已显示前 ${RESULT_LIMIT} 条匹配，请缩小搜索范围。` :
              results.count ? `${results.count} 条匹配，位于 ${matches.length} 个文件。` :
              results.read || !results.failed ? '未找到匹配。' : '未能搜索工程文件。'}
          </p>
          {results.failed > 0 && (
            <details className="studio-search-errors">
              <summary>{results.failed} 个文件未能读取</summary>
              <ul>{results.errors.map(({ path, message }) => <li key={path}>{path} · {message}</li>)}</ul>
              {results.failed > results.errors.length && <p>还有 {results.failed - results.errors.length} 个读取错误。</p>}
            </details>
          )}
          {matches.length > 0 && (
            <div role="region" aria-label="搜索结果" className="studio-search-results" ref={resultList}>
              {matches.map(({ path, matches: entries }) => (
                <section className="studio-search-group" key={path}>
                  <h3 className="studio-search-path" title={path}>{path}</h3>
                  <ul>
                    {entries.map(({ line, column, before, text, after }) => (
                      <li key={line + ':' + column}>
                        <button type="button" className="studio-search-result"
                          aria-label={`${path}:${line}:${column} ${before}${text}${after}`}
                          onClick={() => onNavigate(path, line, column)}
                          onKeyDown={(event) => {
                            const { key } = event
                            if (key === 'Escape') { event.preventDefault(); input.current?.focus(); return }
                            if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End') return
                            event.preventDefault()
                            const all = buttons()
                            const index = all.indexOf(event.currentTarget)
                            const next = key === 'Home' ? 0 : key === 'End' ? all.length - 1 :
                              Math.min(all.length - 1, Math.max(0, index + (key === 'ArrowDown' ? 1 : -1)))
                            all[next]?.focus()
                          }}>
                          <span className="studio-search-location">{line}:{column}</span>
                          <span className="studio-search-preview">{before}<mark className="studio-search-match">{text}</mark>{after}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  )
}
