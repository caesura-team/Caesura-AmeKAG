import { useEffect, useRef, useState } from 'react'
import type { StudioBridge, StudioDiagnostic, StudioWorkspace } from '../bridge'
import { checkLabels, targets, type ProjectChecks } from '../projectChecks'
import { TerminalPane } from '../terminal'
import type { Debugger, Panel } from './useKagDebugger'
import type { ConsoleItem, Variable } from './types'
import { Icon } from './Controls'

function Output({ rows, debug }: { rows: ConsoleItem[]; debug: Debugger }) {
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const scroller = end.current
    if (scroller) scroller.scrollTop = scroller.scrollHeight
  }, [rows])
  return <div className="kag-output" ref={end} role="log" aria-label="输出记录">
    {!rows.length && <span className="kag-hint">运行、检查或调试后可在这里查看输出。</span>}
    {rows.map(({ text, type, location }, index) =>
      <div key={index} data-type={type}>
        {type === 'input' && <span aria-hidden="true">› </span>}
        {location && <button type="button" onClick={() => void debug.navigate(location)}>{location.path}:{location.line}</button>}
        {text}
      </div>)}
  </div>
}

function ConsoleInput({ debug }: { debug: Debugger }) {
  const [query, setQuery] = useState('')
  const commands = useRef<string[]>([])
  const cursor = useRef(0)
  const available = !!debug.view.frameId && debug.view.phase === 'paused'
  return <form className="kag-console-input" onSubmit={async event => {
    event.preventDefault()
    const expression = query.trim()
    if (!available || !expression) return
    commands.current = [...commands.current.filter(item => item !== expression).slice(-49), expression]
    cursor.current = commands.current.length
    setQuery('')
    debug.append({ type: 'input', text: expression })
    try {
      const output = await debug.evaluate(expression)
      let text = output.result
      if (output.variablesReference) {
        const contents = await debug.send<Variable[]>({ command: 'variables',
          variablesReference: output.variablesReference, pauseId: debug.view.pauseId! })
        text += '  { ' + contents.slice(0, 32).map(item => item.name + ' = ' + item.value).join(', ') +
          (contents.length > 32 ? ', …' : '') + ' }'
      }
      debug.append({ type: 'result', text })
    } catch (error) { debug.append({ type: 'error', text: (error as Error).message }) }
  }}>
    <span aria-hidden="true">›</span>
    <input aria-label="调试表达式" disabled={!available} value={query} maxLength={512} spellCheck={false} autoComplete="off"
      placeholder={available ? '输入表达式，例如 f.score + 1，按 Enter 求值' : '暂停后可在当前调用帧求值'}
      onChange={event => setQuery(event.target.value)}
      onKeyDown={event => {
        if (!['ArrowUp', 'ArrowDown'].includes(event.key) || event.nativeEvent.isComposing) return
        event.preventDefault()
        cursor.current = Math.max(0, Math.min(commands.current.length, cursor.current + (event.key === 'ArrowUp' ? -1 : 1)))
        setQuery(commands.current[cursor.current] ?? '')
      }} />
  </form>
}

function ProblemList({ debug, issues, checks, project }: {
  debug: Debugger; issues: StudioDiagnostic[]; checks: ProjectChecks; project: StudioWorkspace
}) {
  const [filter, setFilter] = useState('all')
  const all = [...issues.map(issue => ({ ...issue, origin: 'live' as const })), ...checks.issues]
  const shown = all.filter(issue => filter === 'all' || issue.origin === filter)
  const sources = { live: '实时', ...checkLabels }
  return <div className="kag-problems">
    <div className="kag-problem-sources">
      <select value={filter} aria-label="筛选问题来源" onChange={event => setFilter(event.target.value)}>
        <option value="all">全部来源 · {all.length}</option>
        {Object.entries(sources).map(([id, title]) =>
          <option key={id} value={id}>{title} · {all.filter(issue => issue.origin === id).length}</option>)}
      </select>
      {targets.map(target => {
        const result = checks.reports[target]
        if (!result || (filter !== 'all' && filter !== target)) return null
        const summary = result.pending ? '正在检查…' : 'error' in result ? result.error :
          result.report.passed ? '通过' : '未通过'
        return <span key={target} role="status">上次检查 · {sources[target]} {summary}</span>
      })}
    </div>
    {shown.length === 0 && <p className="kag-hint">当前没有匹配的诊断。可用“问题检查”核验已保存的工程。</p>}
    {shown.map((issue, index) =>
      <button type="button" key={index} data-severity={issue.severity} title={issue.code + ' · ' + issue.message}
        disabled={!issue.path || !project.documents.includes(issue.path)} onClick={() => void debug.navigate(issue)}>
        <span>{issue.severity === 'error' ? '错误' : issue.severity === 'warning' ? '警告' : '提示'} · {sources[issue.origin]}</span>
        <span>{issue.message}</span><code>{issue.path ? issue.path + ':' + (issue.line ?? 1) : issue.code}</code>
      </button>)}
  </div>
}

export function WorkbenchPanel({ debug, issues, panel, setPanel, bridge, checks, project }: {
  debug: Debugger
  bridge: StudioBridge
  project: StudioWorkspace
  checks: ProjectChecks
  issues: StudioDiagnostic[]
  panel: Panel | null
  setPanel: (panel: Panel | null) => void
}) {
  const [height, setHeight] = useState(() => {
    try { return Math.min(480, Math.max(110, Number(localStorage.getItem('studio.panel.height')) || 188)) }
    catch { return 188 }
  })
  const drag = useRef<{ y: number; height: number }>()
  function resize(next: number) {
    const value = Math.max(110, Math.min(480, Math.round(next)))
    setHeight(value)
    try { localStorage.setItem('studio.panel.height', String(value)) } catch { /* Session only. */ }
  }
  const tabs: [Panel, string][] = [['problems', '问题'], ['output', '输出'], ['console', '调试控制台']]
  const hasTerminal = !!bridge.terminal && !!bridge.onTerminalEvent
  const count = checks.issues.length + issues.length
  if (hasTerminal) tabs.push(['terminal', '终端'])
  return <section className="studio-bottom" hidden={!panel} style={{ height }} aria-label="底部面板">
    <div className="studio-bottom-grip" role="separator" aria-label="调整底部面板高度" tabIndex={0}
      aria-orientation="horizontal" aria-valuenow={height} aria-valuemin={110} aria-valuemax={480}
      onPointerDown={e => {
        if (e.button !== 0) return
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { y: e.clientY, height }
      }}
      onPointerMove={e => {
        if (drag.current) resize(drag.current.height + drag.current.y - e.clientY)
      }}
      onLostPointerCapture={() => { drag.current = undefined }}
      onDoubleClick={() => resize(188)}
      onKeyDown={e => {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault()
          resize(height + (e.key === 'ArrowUp' ? 16 : -16))
        }
      }} />
    <header>
      {tabs.map(([id, title]) => <button key={id} type="button" onClick={() => setPanel(id)}
        aria-pressed={panel === id}>{title}{id === 'problems' && count > 0 && <span>{count}</span>}</button>)}
      <div className="studio-bottom-actions">
        {(panel === 'output' || panel === 'console') && <button type="button" onClick={debug.clearLogs}>清空</button>}
        <button type="button" title="收起面板" aria-label="收起面板" onClick={() => setPanel(null)}><Icon name="close" size={14} /></button>
      </div>
    </header>
    {panel === 'problems' && <ProblemList debug={debug} issues={issues} checks={checks} project={project} />}
    {(panel === 'console' || panel === 'output') && <>
      <Output rows={panel === 'output' ? debug.logs.filter(item => item.type !== 'input' && item.type !== 'result') : debug.logs} debug={debug} />
      {panel === 'console' && <ConsoleInput debug={debug} />}
    </>}
    {hasTerminal && <TerminalPane sessionId={project.sessionId} bridge={bridge} visible={panel === 'terminal'} />}
  </section>
}
