import { useEffect, useMemo, useRef, useState } from 'react'
import { request, type StudioBridge, type StudioResult, type StudioTranslationReport, type StudioWorkspace } from './bridge'
import { DialogueTools } from './localization/DialogueTools'
import type { Propose } from './navigation/proposal'
import type { StoryIndex } from './navigation/useStoryIndex'

type Detail = StudioTranslationReport['entries'][number] & {
  context?:string; review?:boolean; migration?:boolean
}
type LocalizedReport = Omit<StudioTranslationReport,'entries'> & {
  entries:Detail[]
  terms?:{source:string;translation:string}[]
}

type Operation = 'lint' | 'export' | 'preview' | 'apply'
const progress: Record<Operation, string> = {
  lint: '正在检查译文…',
  export: '正在导出翻译 CSV…',
  preview: '正在预览 CSV 修改…',
  apply: '正在应用译文…',
}
const statuses = { translated: '已翻译', missing: '缺译', unproven: '待运行验证' }
const PAGE_SIZE = 50

function validLocale(value: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(value) && !/^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])$/i.test(value)
}

export function TranslationView({ bridge, sessionId, onClose, project, index, onPropose, onNavigate }: {
  bridge: StudioBridge
  sessionId: string
  onClose: () => void
  project?:StudioWorkspace
  index?:StoryIndex
  onPropose?:Propose
  onNavigate?:(path:string,source:string,start:number) => void
}) {
  const [dialogue,setDialogue] = useState(false)
  const [language, setLanguage] = useState('en')
  const [inputLanguage, setInputLanguage] = useState('en')
  const [generation, setGeneration] = useState(0)
  const [operation, setOperation] = useState<Operation | null>('lint')
  const [current, setCurrent] = useState<StudioTranslationReport>()
  const [review, setReview] = useState<StudioTranslationReport>()
  const [missingOnly, setMissingOnly] = useState(false)
  const [changedOnly, setChangedOnly] = useState(true)
  const [page, setPage] = useState(0)
  const [issueLimit, setIssueLimit] = useState(40)
  const [message, setMessage] = useState<string>()
  const [error, setError] = useState<string>()
  const lifetime = useRef(0)
  const running = useRef<Operation | null>('lint')

  useEffect(() => {
    const lint = bridge.localizeLint
    if (!lint) return
    const epoch = ++lifetime.current
    running.current = 'lint'
    setOperation('lint')
    void request(() => lint(sessionId, language)).then((result) => {
      if (epoch !== lifetime.current) return
      if (result.ok && result.value.language === language) setCurrent(result.value)
      else setError(result.ok ? '翻译报告的语种与请求不符。' : result.error.message)
      running.current = null
      setOperation(null)
    })
    return () => { if (lifetime.current === epoch) ++lifetime.current }
  }, [bridge, sessionId, language, generation])

  useEffect(() => () => { ++lifetime.current }, [])

  async function run<T>(name: Operation, work: () => Promise<StudioResult<T>>, accept: (value: T) => void) {
    if (running.current) return
    const epoch = ++lifetime.current
    running.current = name
    setOperation(name)
    setError(undefined)
    setMessage(undefined)
    const result = await request(work)
    if (epoch !== lifetime.current) return
    running.current = null
    setOperation(null)
    if (result.ok) accept(result.value)
    else setError(result.error.message)
  }

  function inspectLocale() {
    if (running.current) return
    const value = inputLanguage.trim()
    if (!validLocale(value)) {
      setError('请输入有效的语种代码，例如 en、ja 或 fr-CA。')
      return
    }
    running.current = 'lint'
    setOperation('lint')
    setError(undefined)
    setMessage(undefined)
    setCurrent(undefined)
    setReview(undefined)
    setMissingOnly(false)
    setChangedOnly(true)
    setPage(0)
    setIssueLimit(40)
    setLanguage(value)
    setGeneration((count) => count + 1)
  }

  function importReview() {
    const preview = bridge.localizePreview
    if (!preview || running.current) return
    setReview(undefined)
    void run('preview', () => preview(sessionId, language), (result) => {
      if (!result) return
      if (result.language !== language) {
        setError('CSV 预览的语种与请求不符。')
        return
      }
      setReview(result)
      setMissingOnly(false)
      setChangedOnly(true)
      setPage(0)
    })
  }

  function applyReview() {
    const apply = bridge.localizeApply
    if (!apply || !review?.passed || review.applied || !review.revision || review.language !== language || running.current) return
    const revision = review.revision
    // Any failed apply needs another review. The approved source/CSV
    // snapshot may have changed while this panel was open.
    setReview(undefined)
    void run('apply', () => apply(sessionId, language, revision), (result) => {
      if (result.language !== language || !result.passed || !result.applied) {
        if (result.language === language) setReview({ ...result, passed: false })
        setError('翻译工具未确认写入，请重新检查。')
        return
      }
      setCurrent(result)
      setPage(0)
      setMessage('已更新 ' + result.targetPath)
    })
  }

  const existing = useMemo(() => new Map(current?.entries.map((entry) => [entry.key, entry.translation])), [current])
  const report:LocalizedReport|undefined = review ?? current
  const all = report?.entries ?? []
  const missing = all.filter((entry) => entry.status === 'missing').length
  const unproven = all.filter((entry) => entry.status === 'unproven').length
  const visible = all.filter((entry) => (!missingOnly || entry.status !== 'translated')
    && (!review || !changedOnly || entry.migration || entry.review || (entry.previous ?? existing.get(entry.key) ?? '') !== entry.translation))
  const pageCount = Math.max(1, Math.ceil(visible.length / PAGE_SIZE))
  const disabled = !!operation || inputLanguage.trim() !== language
  const close = () => { if (running.current !== 'apply') onClose() }

  return (
    <div className="studio-dialog-backdrop">
      <section className="studio-dialog studio-translation" role="dialog" aria-modal="true" aria-labelledby="studio-translation-title"
        onKeyDown={(event) => { if (event.key === 'Escape') close() }}>
        <header>
          <h2 id="studio-translation-title">翻译工作台</h2>
          <button type="button" autoFocus disabled={operation === 'apply'} onClick={close}>返回编辑器</button>
        </header>
        <form className="studio-translation-toolbar" onSubmit={(event) => { event.preventDefault(); inspectLocale() }}>
          <label>目标语种 <input value={inputLanguage} list="studio-common-locales" maxLength={32}
            disabled={!!operation} onChange={(event) => setInputLanguage(event.target.value)} /></label>
          <datalist id="studio-common-locales">
            <option value="en">English</option><option value="ja">日本語</option><option value="zh">中文</option>
          </datalist>
          <button type="submit" disabled={!!operation}>检查语种</button>
          {project?.sessionId === sessionId && index?.supported && onPropose && onNavigate &&
            <button type="button" aria-expanded={dialogue} disabled={disabled} onClick={() => setDialogue(!dialogue)}>
              台词标识与配音</button>}
          {bridge.localizeExport && <button type="button" disabled={disabled} onClick={() => {
            void run('export', () => bridge.localizeExport!(sessionId, language), (value) => {
              if (value) setMessage('CSV 已导出到 ' + value.output)
            })
          }}>导出翻译 CSV</button>}
          {bridge.localizePreview && <button type="button" disabled={disabled} onClick={importReview}>选择 CSV 预览</button>}
          {bridge.localizeApply && <button type="button" className="studio-primary"
            disabled={disabled || !review?.passed || review.applied || !review.revision} onClick={applyReview}>应用已审阅翻译</button>}
        </form>

        {dialogue && !disabled && index && onPropose && onNavigate && (index.view ?
          <DialogueTools key={index.view.generation + ':' + language} bridge={bridge} index={index} view={index.view}
            session={sessionId} language={language} propose={onPropose} navigate={onNavigate} /> :
          <p role="status">{index.error ?? '正在读取台词标识…'}</p>)}
        {operation && <p role="status">{progress[operation]}</p>}
        {message && <p role="status">{message}</p>}
        {error && <p role="alert" className="studio-error">{error}</p>}
        {report && (
          <>
            <details>
              <summary>术语表与迁移 · {report.terms?.length ?? 0} 个术语</summary>
              <p>在导出的 CSV 末尾加入术语行，Key 填写唯一的 @term:名称，Scene 填写 {language}，
                Source 与 Translation 分别填写原词和统一译法。Language 栏存在时应与目标语种一致。</p>
              <p>原文变化或旧译文有歧义时，请核对标识、角色与场景，逐条填写译文并将 Review 设为 confirmed。</p>
              {report.terms?.map(term => <p key={term.source}>{term.source} · {term.translation}</p>)}
            </details>
            <div className="studio-translation-toolbar">
              <code>{report.targetPath}</code>
              <span>缺译 {missing} 条</span>
              {!!unproven && <span>待运行验证 {unproven} 条</span>}
              {review && <span>{review.passed ? '请检查待应用译文' : 'CSV 存在问题，无法应用'}</span>}
              <label><input type="checkbox" checked={missingOnly}
                onChange={(event) => { setMissingOnly(event.target.checked); setPage(0) }} /> 仅显示缺译和待验证</label>
              {review && (
                <label><input type="checkbox" checked={changedOnly}
                  onChange={(event) => { setChangedOnly(event.target.checked); setPage(0) }} /> 仅显示待变更</label>
              )}
            </div>
            {report.issues.length > 0 && (
              <ul className="studio-translation-issues" aria-label="译文问题">
                {report.issues.slice(0,issueLimit).map((issue, index) => (
                  <li key={issue.code + ':' + index} className={issue.severity === 'error' ? 'studio-error' : 'studio-warning'}>
                    {issue.scene && <span>{issue.scene} · </span>}{issue.message} <code>{issue.code}</code>
                  </li>
                ))}
                {report.issues.length > issueLimit && <li>
                  <button type="button" onClick={() => setIssueLimit(value => value + 40)}>
                    显示更多问题 · 还有 {report.issues.length - issueLimit} 项
                  </button>
                </li>}
              </ul>
            )}
            {visible.length === 0 ? <p>没有符合条件的译文条目。</p> : (
              <div className="studio-translation-table">
                <table>
                  <thead><tr>
                    <th scope="col">位置</th><th scope="col">原文</th>
                    {review && <th scope="col">当前译文</th>}
                    <th scope="col">{review ? '待应用译文' : '译文'}</th><th scope="col">状态</th>
                  </tr></thead>
                  <tbody>
                    {visible.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((entry) => {
                      const previous = entry.previous ?? existing.get(entry.key) ?? ''
                      return (
                        <tr key={entry.key} data-changed={review ? previous !== entry.translation : undefined}>
                          <td title={entry.key}>{entry.scene}
                            {entry.context && <small>{entry.context}</small>}
                            {entry.key.startsWith('@line:') && <small>{entry.key.slice(6)}</small>}
                          </td>
                          <td>{entry.source}</td>
                          {review && <td>{previous || '—'}</td>}
                          <td>{entry.translation || '—'}
                            {!review && entry.review && entry.previous && <small>原译文 · {entry.previous}</small>}
                          </td>
                          <td>{entry.review ? '需复核' : entry.migration ? '可迁移' : statuses[entry.status]}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {pageCount > 1 && (
              <div className="studio-translation-toolbar">
                <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>上一页</button>
                <span>{page + 1} / {pageCount}</span>
                <button type="button" disabled={page + 1 >= pageCount} onClick={() => setPage(page + 1)}>下一页</button>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  )
}
