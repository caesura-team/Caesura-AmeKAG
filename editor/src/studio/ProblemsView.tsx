import { useEffect, useState } from 'react'
import { request, type StudioBridge, type StudioCheckReport, type StudioCheckTarget, type StudioWorkspace } from './bridge'

const severityLabel = { error: '错误', warning: '警告', info: '提示' }

export function ProblemsView({ bridge, project, onClose, onNavigate }: {
  bridge: StudioBridge
  project: StudioWorkspace
  onClose: () => void
  onNavigate: (path: string, line: number, column?: number) => void
}) {
  const [target, setTarget] = useState<StudioCheckTarget>('native')
  const [generation, setGeneration] = useState(0)
  const [result, setResult] = useState<{ report: StudioCheckReport } | { error: string }>()

  useEffect(() => {
    const check = bridge.checkProject
    if (!check) return
    let superseded = false
    void request(() => check(project.sessionId, target)).then((reply) => {
      if (!superseded) setResult(reply.ok ? { report: reply.value } : { error: reply.error.message })
    })
    return () => { superseded = true }
  }, [bridge, project.sessionId, target, generation])

  const report = result && 'report' in result ? result.report : undefined
  return (
    <div className="studio-dialog-backdrop">
      <section className="studio-dialog studio-problems" role="dialog" aria-modal="true" aria-labelledby="studio-problems-title"
        onKeyDown={(event) => { if (event.key === 'Escape') onClose() }}>
        <header>
          <h2 id="studio-problems-title">问题检查</h2>
          <div className="studio-dialog-actions">
            <label>检查目标
              <select value={target} onChange={(event) => {
                setResult(undefined)
                setTarget(event.target.value as StudioCheckTarget)
              }}>
                <option value="native">本机游戏</option>
                <option value="web">Web 游戏</option>
              </select>
            </label>
            <button type="button" disabled={!result} onClick={() => {
              setResult(undefined)
              setGeneration((value) => value + 1)
            }}>重新检查</button>
            <button type="button" autoFocus onClick={onClose}>返回编辑器</button>
          </div>
        </header>
        {!result && <p role="status">正在检查已保存的工程…</p>}
        {result && 'error' in result && <p className="studio-error" role="alert">{result.error}</p>}
        {report && (
          <>
            <p role="status">{report.diagnostics.length
              ? `${report.passed ? '检查通过' : '检查未通过'} · ${report.diagnostics.length} 条诊断`
              : report.passed ? '检查通过，未发现问题。' : '检查未通过，诊断工具未返回问题详情。'}</p>
            <ul>
              {report.diagnostics.map((item, index) => {
                const { path, line, column } = item
                const location = path ? path + (line ? ':' + line + ':' + (column ?? 1) : '') : undefined
                const openable = path && line && project.documents.includes(path)
                return (
                  <li key={item.code + ':' + index} data-severity={item.severity}>
                    <div>
                      <strong>{severityLabel[item.severity]}</strong>
                      <code>{item.code}</code>
                    </div>
                    <p>{item.message}</p>
                    {openable ? <button type="button" onClick={() => onNavigate(path, line, column)}>{location}</button>
                      : location && <small>{location}</small>}
                  </li>
                )
              })}
            </ul>
          </>
        )}
      </section>
    </div>
  )
}
