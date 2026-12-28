import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { request, type StudioBridge, type StudioWorkspace } from './bridge'
import { displaySource } from './sourceText'
import { MAX_REPLACE_FILES, MAX_REPLACEMENT_LENGTH, prepareReplacements,
  type ReplacementFile, type SearchGroup, type SearchHit } from './searchReplace'
import './searchReplace.css'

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
  onReplace?: (changes: readonly ReplacementFile[]) => Promise<void>
  replaceDisabled?: boolean
  replaceFocus?: number
}

interface Results {
  groups: SearchGroup[]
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
  const matches: SearchHit[] = []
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
      offset: start, line, column: start - lineStart + 1,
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
  const paths = Array.from(new Set(project.documents.filter((path) => /\.(ksn?|lua)$/i.test(path))))
  // The escaped query is always literal. Unicode case folding here keeps
  // indices in the original UTF-16 source, even around multi-unit glyphs.
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(escaped, exactCase ? 'gu' : 'giu')
  const results: Results = { groups: [], errors: [], count: 0, failed: 0, read: 0, limited: false }

  for (let start = 0; start < paths.length; start += READ_BATCH_SIZE) {
    if (cancelled()) return undefined
    const observed = await Promise.all(paths.slice(start, start + READ_BATCH_SIZE).map(async (path) => {
      const buffer = buffers.get(path)
      if (buffer !== undefined) return { path, text: buffer, revision: undefined }
      const saved = await request(() => bridge.readDocument(project.sessionId, path))
      if (!saved.ok) return { path, error: saved.error.message }
      if (saved.value.path !== path || !saved.value.revision) return { path, error: '无法确认文件版本。' }
      return { path, text: displaySource(saved.value.text), revision: saved.value.revision }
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
      if (matches.length) results.groups.push({ path: file.path, revision: file.revision, matches })
      results.count += matches.length
      if (limited) return { ...results, limited: true }
    }
    // Give an all-buffer search a chance to observe new input between batches.
    if (start + READ_BATCH_SIZE < paths.length) await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
  }
  return results
}

export function WorkspaceSearch({ bridge, project, buffers, disabled, onNavigate,
  onReplace, replaceDisabled = false, replaceFocus = 0 }: Props) {
  const [query, setQuery] = useState('')
  const [exactCase, setExactCase] = useState(false)
  const [submission, setSubmission] = useState(0)
  const [outcome, setOutcome] = useState<(SearchInputs & { results?: Results; failed?: boolean })>()
  const lastSubmission = useRef(0)
  const queued = useRef<() => Promise<void>>()
  const inFlight = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const resultList = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [replacement, setReplacement] = useState('')
  const [review, setReview] = useState<Results>()
  const replaceInput = useRef<HTMLTextAreaElement>(null)
  const previewButton = useRef<HTMLButtonElement>(null)
  const previousFocus = useRef(0)
  const blocked = disabled || replaceDisabled

  useEffect(() => {
    setExpanded(false)
    setReview(undefined)
    setReplacement('')
  }, [project.sessionId])

  useEffect(() => {
    if (!onReplace || blocked || !replaceFocus || replaceFocus === previousFocus.current) return
    if (!expanded) { setExpanded(true); return }
    previousFocus.current = replaceFocus
    // The parent also focuses the search box when opening the navigator.
    queueMicrotask(() => (query ? replaceInput.current : input.current)?.focus())
  }, [replaceFocus, expanded, onReplace, blocked, query])

  useEffect(() => {
    if (blocked || !onReplace || !expanded) setReview(undefined)
  }, [blocked, onReplace, expanded])

  useEffect(() => {
    const immediate = lastSubmission.current !== submission
    lastSubmission.current = submission
    setOutcome(undefined)
    setReview(undefined)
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
        <div className="studio-replace-options">
          <label>
            <input type="checkbox" checked={exactCase} disabled={disabled}
              onChange={(event) => setExactCase(event.target.checked)} /> 区分大小写
          </label>
          {onReplace && <button type="button" aria-expanded={expanded} disabled={blocked}
            title={blocked ? '请在调试和文件操作结束后替换。' : undefined}
            onClick={() => setExpanded(!expanded)}>替换</button>}
        </div>
        {onReplace && expanded && <>
          <textarea ref={replaceInput} aria-label="替换为" rows={2} placeholder="替换为，留空即删除"
            value={replacement} maxLength={MAX_REPLACEMENT_LENGTH} disabled={blocked}
            onChange={event => { setReview(undefined); setReplacement(event.target.value) }} />
          <button ref={previewButton} type="button" disabled={blocked || !results?.count}
            onClick={() => setReview(results)}>预览替换</button>
        </>}
      </form>
      {!disabled && query && !current && (
        <p role="status" className="studio-search-status">{query.length > QUERY_LIMIT
          ? `请输入不超过 ${QUERY_LIMIT} 个字符的搜索文字。` : '正在搜索工程…'}</p>
      )}
      {onReplace && expanded && !blocked && review && review === results && <ReplacePreview
        bridge={bridge} project={project} buffers={buffers} results={review} replacement={replacement}
        onReplace={onReplace} close={() => { setReview(undefined); previewButton.current?.focus() }} />}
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

function Selection({ label, count, total, disabled, onChange }: {
  label: string; count: number; total: number; disabled: boolean; onChange: (checked: boolean) => void
}) {
  return <input type="checkbox" aria-label={label} checked={count === total && total > 0}
    ref={node => { if (node) node.indeterminate = count > 0 && count < total }}
    disabled={disabled || !total} onChange={event => onChange(event.target.checked)} />
}

function ReplacePreview({ bridge, project, buffers, results, replacement, onReplace, close }: {
  bridge: StudioBridge
  project: StudioWorkspace
  buffers: ReadonlyMap<string, string>
  results: Results
  replacement: string
  onReplace: NonNullable<Props['onReplace']>
  close: () => void
}) {
  const complete = !results.limited && !results.failed
  const groups = results.groups.map(group => ({ ...group, matches: group.matches.filter(hit => hit.text !== replacement) }))
    .filter(group => group.matches.length)
  const hits = groups.flatMap(group => group.matches)
  const [selected, setSelected] = useState(() =>
    new Set<SearchHit>(complete && groups.length <= MAX_REPLACE_FILES ? hits : []))
  const [error, setError] = useState('')
  const [phase, setPhase] = useState<'checking' | 'applying'>()
  const mounted = useRef(false)
  const pending = useRef(false)
  const chosen = groups.map(group => ({ ...group, matches: group.matches.filter(item => selected.has(item)) }))
    .filter(group => group.matches.length)

  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  function choose(items: SearchHit[], checked: boolean) {
    setSelected(previous => {
      const next = new Set(previous)
      for (const item of items) {
        if (checked) next.add(item)
        else next.delete(item)
      }
      return next
    })
    setError('')
  }

  async function apply() {
    if (pending.current || !chosen.length || chosen.length > MAX_REPLACE_FILES) return
    pending.current = true
    setError('')
    setPhase('checking')
    try {
      const changes = await prepareReplacements(bridge, project.sessionId, buffers, chosen, replacement, () => mounted.current)
      if (!mounted.current || !changes.length) return
      setPhase('applying')
      await onReplace(changes)
      if (mounted.current) close()
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : '无法应用替换，请重新搜索。')
    } finally {
      pending.current = false
      if (mounted.current) setPhase(undefined)
    }
  }

  return (
    <div className="studio-dialog-backdrop">
      <section className="studio-dialog studio-replace-dialog" role="dialog" aria-modal="true"
        aria-labelledby="studio-replace-title" onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape' && phase !== 'applying') { event.preventDefault(); close() }
          if (event.key !== 'Tab') return
          const controls = event.currentTarget.querySelectorAll<HTMLElement>('button:enabled, input:enabled')
          if (!controls.length) { event.preventDefault(); return }
          const first = controls[0], last = controls[controls.length - 1]
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
          if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
        }}>
        <header>
          <h2 id="studio-replace-title">预览替换</h2>
          <p>只修改编辑器内的未保存内容，可撤销，不会写入磁盘。确认后请另行保存。</p>
          {!complete && <p className="studio-replace-notice">搜索结果不完整。请缩小范围，或手动选择下方已显示的匹配项。</p>}
          {groups.length > MAX_REPLACE_FILES && <p className="studio-replace-notice">每次最多选择 {MAX_REPLACE_FILES} 个文件。</p>}
          {!hits.length && <p>新旧文字相同，无需替换。</p>}
          {hits.length > 0 && hits.length < results.count && <p>已略过 {results.count - hits.length} 处相同文字。</p>}
          <div className="studio-replace-summary">
            <label><Selection label="全选匹配" count={selected.size} total={hits.length}
              disabled={!!phase || !complete || groups.length > MAX_REPLACE_FILES}
              onChange={checked => choose(hits, checked)} /> 全选匹配</label>
            <span role="status">已选 {chosen.length} 个文件，将{replacement ? '替换' : '删除'} {selected.size} 处</span>
          </div>
        </header>
        <div className="studio-replace-list">
          {groups.map(({ path, matches }) => (
            <section key={path}>
              <h3><label>
                <Selection label={'选择文件 ' + path} count={matches.filter(hit => selected.has(hit)).length}
                  total={matches.length} disabled={!!phase} onChange={checked => choose(matches, checked)} />
                <bdi>{path}</bdi><small>{matches.length} 处{complete ? '' : '（已显示）'}</small>
              </label></h3>
              {matches.map(hit => (
                <label className="studio-replace-row" key={hit.offset} data-selected={selected.has(hit)}>
                  <input type="checkbox" checked={selected.has(hit)} disabled={!!phase}
                    aria-label={`选择匹配 ${path}:${hit.line}:${hit.column}`}
                    onChange={event => choose([hit], event.target.checked)} />
                  <span>{hit.line}:{hit.column}</span>
                  <code>{hit.before}<del>{hit.text}</del>{replacement && <ins>{replacement}</ins>}{hit.after}</code>
                </label>
              ))}
            </section>
          ))}
        </div>
        {error && <p role="alert" className="studio-replace-notice">{error}</p>}
        <footer>
          {phase && <span role="status">{phase === 'checking' ? '正在核对文件版本…' : '正在应用替换…'}</span>}
          <button type="button" autoFocus disabled={phase === 'applying'} onClick={close}>取消</button>
          <button type="button" className="studio-primary" disabled={!!phase || !chosen.length || chosen.length > MAX_REPLACE_FILES}
            onClick={() => void apply()}>应用到编辑器</button>
        </footer>
      </section>
    </div>
  )
}
