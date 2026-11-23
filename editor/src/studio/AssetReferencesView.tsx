import { useEffect, useRef, useState } from 'react'
import { request, type StudioAsset, type StudioAssetReferenceReport, type StudioBridge, type StudioResult } from './bridge'

type ApplyRename = (asset: string, leaf: string, revision: string) => Promise<StudioResult<StudioAssetReferenceReport>>
type Action = 'lookup' | 'preview' | 'apply'

const progress = { lookup: '正在查找已保存剧本中的引用…', preview: '正在检查重命名…', apply: '正在应用重命名…' }

const referenceReasons: Record<string, string> = {
  author_lua_may_reference_asset: 'Lua 脚本可能引用此素材。',
  embedded_lua_or_expression: '嵌入的 Lua 或表达式可能引用此素材。',
  invalid_scene_encoding: '剧本编码无法解析。',
  invalid_scene_syntax: '剧本存在语法问题，暂时无法分析引用。',
  unresolved_media_command: '该素材指令的引用需要手动核实。',
}

export function AssetReferencesView({
  bridge, sessionId, asset, documents, disabled, onClose, onNavigate, renameAsset, onApplied,
}: {
  bridge: StudioBridge
  sessionId: string
  asset: StudioAsset
  documents: readonly string[]
  disabled: boolean
  onClose: () => void
  onNavigate?: (path: string, line: number, column?: number) => void
  renameAsset?: ApplyRename
  onApplied: (path: string) => void
}) {
  const [name, setName] = useState(asset.name)
  const [action, setAction] = useState<Action | null>('lookup')
  const [inspection, setInspection] = useState<StudioAssetReferenceReport>()
  const [review, setReview] = useState<{ name: string; report: StudioAssetReferenceReport }>()
  const [done, setDone] = useState<StudioAssetReferenceReport>()
  const [error, setError] = useState<string>()
  const active = useRef<Action | null>('lookup')
  const sequence = useRef(0)

  useEffect(() => {
    const lookup = bridge.assetReferences
    if (!lookup) return
    const epoch = ++sequence.current
    active.current = 'lookup'
    setAction('lookup')
    void request(() => lookup(sessionId, asset.path)).then((result) => {
      if (sequence.current !== epoch) return
      active.current = null
      setAction(null)
      if (result.ok) setInspection(result.value)
      else setError(result.error.message)
    })
    return () => { ++sequence.current }
  }, [bridge, sessionId, asset.path])

  async function run(next: Action, work: () => Promise<StudioResult<StudioAssetReferenceReport>>,
    accept: (report: StudioAssetReferenceReport) => void) {
    if (active.current) return
    const epoch = ++sequence.current
    active.current = next
    setAction(next)
    setError(undefined)
    const result = await request(work)
    if (sequence.current !== epoch) return
    active.current = null
    setAction(null)
    if (!result.ok) setError(result.error.message)
    else if (result.value.oldPath !== asset.path) setError('素材报告与当前选择不符。')
    else accept(result.value)
  }

  function previewRename() {
    const lookup = bridge.assetReferences
    if (!lookup || disabled || active.current) return
    const leaf = name.trim()
    if (!leaf || leaf === '.' || leaf === '..' || /[\\/]/.test(leaf)) {
      setError('请输入同一目录内的新文件名。')
      return
    }
    setReview(undefined)
    void run('preview', () => lookup(sessionId, asset.path, leaf), (report) => setReview({ name: leaf, report }))
  }

  function applyRename() {
    if (!renameAsset || disabled || active.current || !review?.report.passed || review.report.applied || !review.report.revision
      || !review.report.newPath || review.name !== name.trim()) return
    const approved = review
    setReview(undefined)
    void run('apply', () => renameAsset(asset.path, approved.name, approved.report.revision), (report) => {
      if (!report.applied || !report.passed || !report.newPath || report.newPath !== approved.report.newPath) {
        setReview({ ...approved, report: { ...report, passed: false } })
        setError('工具未确认重命名，请重新预览。')
        return
      }
      setDone(report)
      onApplied(report.newPath)
    })
  }

  const report = done ?? review?.report ?? inspection
  const close = () => { if (active.current !== 'apply') onClose() }

  function location(path: string, line?: number, column = 1) {
    const text = line ? `${path}:${line}:${column}` : path
    return onNavigate && line && documents.includes(path) && action !== 'apply'
      ? <button type="button" onClick={() => { close(); onNavigate(path, line, column) }}>{text}</button>
      : <small>{text}</small>
  }

  return (
    <div className="studio-dialog-backdrop">
      <section className="studio-dialog studio-references" role="dialog" aria-modal="true" aria-labelledby="studio-references-title"
        onKeyDown={(event) => { if (event.key === 'Escape') close() }}>
        <header>
          <h2 id="studio-references-title">素材引用</h2>
          <button type="button" autoFocus disabled={action === 'apply'} onClick={close}>返回剧情制作</button>
        </header>
        <p><code>{asset.path}</code></p>
        {renameAsset && !done && (
          <form className="studio-reference-toolbar" onSubmit={(event) => { event.preventDefault(); previewRename() }}>
            <label>新文件名 <input value={name} disabled={!!action} onChange={(event) => {
              setName(event.target.value)
              setReview(undefined)
            }} /></label>
            <button type="submit" disabled={disabled || !!action || name.trim() === asset.name}>预览重命名</button>
            <button className="studio-primary" type="button"
              disabled={disabled || !!action || !review?.report.passed || !review.report.revision || !review.report.newPath}
              onClick={applyRename}>应用已审阅重命名</button>
          </form>
        )}
        {action && <p role="status">{progress[action]}</p>}
        {error && <p role="alert" className="studio-error">{error}</p>}
        {done && <p role="status">已重命名为 {done.newPath}</p>}
        {report && (
          <>
            <p>{report.references.length} 条静态引用 · {report.unproven.length} 条待核实</p>
            {report.retainsOriginal && (
              <p className="studio-warning">{report.applied ? '已保留旧素材路径，以免影响待核实的引用。' : '将保留旧素材路径，以免影响待核实的引用。'}</p>
            )}
            {!!report.issues.length && (
              <ul aria-label="重命名问题">
                {report.issues.map((issue, index) => (
                  <li key={issue.code + ':' + index} className={issue.severity === 'error' ? 'studio-error' : 'studio-warning'}>
                    {issue.message} <code>{issue.code}</code>
                  </li>
                ))}
              </ul>
            )}
            {!!report.references.length && (
              <ul aria-label="静态引用">
                {report.references.map((reference, index) => (
                  <li key={reference.path + ':' + reference.line + ':' + index}>
                    {location(reference.path, reference.line, reference.column)} <code>[{reference.command}]</code>
                    {reference.kind === 'rewrite' && reference.after
                      ? <p><code>{reference.before}</code> → <code>{reference.after}</code></p>
                      : reference.before && <p><code>{reference.before}</code></p>}
                  </li>
                ))}
              </ul>
            )}
            {!!report.unproven.length && (
              <ul aria-label="待核实引用">
                {report.unproven.map((reference, index) => (
                  <li key={reference.path + ':' + index}>
                    {location(reference.path, reference.line)} {reference.command && <code>[{reference.command}]</code>}
                    <p title={reference.reason}>{referenceReasons[reference.reason] ?? reference.reason}</p>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>
    </div>
  )
}
