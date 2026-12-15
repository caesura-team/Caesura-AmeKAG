import { useEffect, useState, type ReactNode } from 'react'
import { pointKey, type Evaluation, type Scope, type Variable } from './types'
import type { Debugger } from './useKagDebugger'
import { TraceHistory } from './TraceHistory'

function Section({ name, count, children }: { name: string; count?: number; children: ReactNode }) {
  const [open, setOpen] = useState(true)
  return <section className="kag-group" aria-label={name}>
    <button type="button" className="kag-group-header" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span>{open ? '⌄' : '›'}</span>{name}{count !== undefined && <small>{count}</small>}
    </button>
    {open && <div className="kag-group-body">{children}</div>}
  </section>
}

function VariableList({ debug, reference, depth }: { debug: Debugger; reference: number; depth: number }) {
  const [rows, setRows] = useState<Variable[]>()
  const [error, setError] = useState('')
  const { pauseId, change } = debug.view
  useEffect(() => {
    if (!pauseId) return
    let current = true
    setError('')
    void debug.send<Variable[]>({ command: 'variables', pauseId, variablesReference: reference })
      .then(items => { if (current) setRows(items) })
      .catch((e: Error) => { if (current) setError(e.message) })
    return () => { current = false }
    // The reference is valid only for the current pause.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reference, pauseId, change])
  if (error) return <p className="kag-hint">{error}</p>
  if (!rows) return <p className="kag-hint">读取中…</p>
  if (!rows.length) return <p className="kag-hint">暂无变量</p>
  return <div className="kag-children">
    {rows.map(item => <ValueRow key={item.name} debug={debug} item={item} parent={reference} depth={depth} />)}
  </div>
}

function ValueRow({ debug, item, parent, depth = 0, remove }: {
  debug: Debugger; item: Variable; parent?: number; depth?: number; remove?: () => void
}) {
  const [opened, open] = useState(false)
  const [editing, edit] = useState(false)
  const { pauseId, frameId, reason, data, pending } = debug.view
  const { name, value, evaluateName, variablesReference } = item
  const expandable = variablesReference > 0
  const mutable = !expandable && pauseId && frameId && reason !== 'exception' && evaluateName &&
    ['number', 'string', 'boolean'].includes(item.type)
  const watchable = evaluateName && !expandable && /^(?:f|tf|sf)(\.|\[)/.test(evaluateName)
  const watching = !!evaluateName && data.includes(evaluateName)

  function setValue(next: string) {
    if (!pauseId || !frameId || !evaluateName) return
    edit(false)
    if (next === value) return
    void debug.perform(() => parent ? debug.send({ command: 'setVariable', pauseId, variablesReference: parent, name, value: next }) :
      debug.send({ command: 'setExpression', pauseId, frameId, expression: evaluateName, value: next }))
  }
  return <>
    <div className="kag-row kag-variable" data-expression={evaluateName} data-type={item.type}>
      {editing ? <form className="kag-inline" onSubmit={e => {
        e.preventDefault()
        setValue(String(new FormData(e.currentTarget).get('value')))
      }}>
        <input autoFocus name="value" defaultValue={value} aria-label={'新值 ' + name} maxLength={512}
          title="填写数字、true、false 或带引号的字符串"
          onFocus={e => e.currentTarget.select()}
          onKeyDown={e => { if (e.key === 'Escape') edit(false) }} />
        <button type="submit" disabled={pending}>确定</button>
        <button type="button" onClick={() => edit(false)}>取消</button>
      </form> : <>
        <button type="button" className="kag-binding" onClick={() => {
          if (expandable) open(!opened)
          else if (mutable) edit(true)
        }} title={name + ' = ' + value} aria-expanded={expandable ? opened : undefined}>
          <code>{expandable && (opened ? '⌄ ' : '› ')}{name}</code>
          <span>{value}</span>
        </button>
        {watchable && <button type="button" className="kag-row-action" aria-pressed={watching}
          title={watching ? '取消数据断点' : '值改变时中断'} disabled={pending || !pauseId}
          aria-label={(watching ? '取消数据断点 ' : '值改变时中断 ') + evaluateName}
          onClick={() => debug.dataBreakpoint(evaluateName!)}>◆</button>}
        {remove && <button type="button" className="kag-row-action" aria-label={'移除监视 ' + name} onClick={remove}>×</button>}
      </>}
    </div>
    {expandable && opened && depth < 8 && <VariableList debug={debug} reference={variablesReference} depth={depth + 1} />}
  </>
}

function ScopeRow({ debug, scope }: { debug: Debugger; scope: Scope }) {
  const [open, setOpen] = useState(scope.name === 'f' || scope.name === 'lf')
  const titles: Record<string, string> = { f: '游戏变量', sf: '系统变量', tf: '临时变量', lf: '局部变量', mp: '宏参数' }
  return <div>
    <button className="kag-scope" type="button" onClick={() => setOpen(!open)} aria-expanded={open}>
      <span>{open ? '⌄' : '›'}</span><code>{scope.name}</code>{titles[scope.name]}
    </button>
    {open && <VariableList debug={debug} reference={scope.variablesReference} depth={0} />}
  </div>
}

function Variables({ debug }: { debug: Debugger }) {
  const { pauseId, frameId } = debug.view
  const [scopes, setScopes] = useState<Scope[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    if (!pauseId || !frameId) return
    let current = true
    void debug.send<Scope[]>({ command: 'scopes', pauseId, frameId })
      .then(value => { if (current) setScopes(value) })
      .catch((e: Error) => { if (current) setError(e.message) })
    return () => { current = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frameId, pauseId])
  return scopes ? scopes.map(scope => <ScopeRow key={scope.name} debug={debug} scope={scope} />)
    : <p className="kag-hint">{error || '等待调试暂停…'}</p>
}

function Watch({ debug, name }: { debug: Debugger; name: string }) {
  const { frameId, change } = debug.view
  const [result, setResult] = useState<Evaluation>()
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    if (!frameId) { setResult(undefined); setError(''); return }
    void debug.evaluate(name).then(value => {
      if (current) { setResult(value); setError('') }
    }).catch((e: Error) => {
      if (current) { setError(e.message); setResult(undefined) }
    })
    return () => { current = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, frameId, change])
  const path = /^(?:lf|mp|sf|tf|f)(?:\.[\p{L}_][\p{L}\p{N}_]*|\[\d+\])+$/u.test(name)
  return <ValueRow debug={debug} item={{ name, value: result?.result ?? (error || '—'),
    type: result?.type ?? 'unknown', evaluateName: path && result ? name : undefined,
    variablesReference: result?.variablesReference ?? 0 }}
    remove={() => debug.configure({ watches: debug.settings.watches.filter(item => item !== name) })} />
}

export function DebugSidebar({ debug, canStart }: { debug: Debugger; canStart: boolean }) {
  const { view, settings } = debug
  const [watch, setWatch] = useState('')
  const stopped = view.phase === 'paused'
  const locked = view.pending || view.phase === 'starting' || view.phase === 'stopping'
  return <aside className="kag-sidebar" aria-label="运行和调试">
    <header className="kag-heading"><h2>运行和调试</h2><span data-phase={view.phase}>{debug.status}</span></header>
    {!debug.started && (
      <div className="kag-start">
        <button type="button" className="studio-primary" disabled={!canStart} onClick={() => void debug.start()}>调试工程入口 <kbd>F5</kbd></button>
        <label className="debug-check"><input type="checkbox" checked={settings.stopOnEntry}
          onChange={e => debug.configure({ stopOnEntry: e.target.checked })} />入口处暂停</label>
        <label className="debug-check"><input type="checkbox" checked={settings.record}
          onChange={e => debug.configure({record:e.target.checked})}/>记录调试路线</label>
        {settings.record && <div className="kag-recording">
          <label>随机种子 <input type="number" aria-label="随机种子" value={settings.seed}
            min={1} max={2147483646} onChange={e => debug.configure({
              seed:Math.max(1,Math.min(2147483646,Math.trunc(Number(e.target.value)||1)))})}/></label>
          <label className="debug-check"><input type="checkbox" checked={settings.profile}
            onChange={e => debug.configure({profile:e.target.checked})}/>性能采样</label>
          <button type="button" className="kag-replay" disabled={!canStart} title="选择已导出的 JSON，使用录制时的种子运行至原停点"
            onClick={()=>void debug.start(false,false,true)}>
            <svg width="16" height="16" aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6">
              <path d="M3 3v5h5M3.4 8a7 7 0 1 1 .3 5"/><path d="M9 7v6l4-3z"/>
            </svg>回放调试路线
          </button>
        </div>}
        <p className="kag-hint">点击行号左侧或按 F9 设置断点。按住 Shift 点击可设置条件或日志。</p>
      </div>
    )}
    <TraceHistory debug={debug}/>
    {view.description && <p className="kag-description" data-exception={view.reason === 'exception'}>{view.description}</p>}
    <Section name="调用堆栈" count={view.frames.length}>
      {view.frames.length ? view.frames.map(frame =>
        <button key={frame.id} type="button" className="kag-row kag-stack" aria-current={view.frameId === frame.id}
          title={frame.path || frame.name} onClick={() => debug.chooseFrame(frame)}>
          <code>{frame.name}</code>
          {frame.line > 0 && <small>{frame.line}:{frame.column}</small>}
        </button>) : <p className="kag-hint">{view.phase === 'waiting' ? '点击舞台画面继续，或暂停检查。' : '暂停后查看执行位置'}</p>}
    </Section>
    <Section name="监视" count={settings.watches.length}>
      {settings.watches.map(name => <Watch key={name + ':' + view.frameId} name={name} debug={debug} />)}
      <form className="kag-inline" onSubmit={e => {
        e.preventDefault()
        const value = watch.trim()
        if (value && !settings.watches.includes(value)) debug.configure({ watches: [...settings.watches, value] })
        setWatch('')
      }}>
        <input aria-label="监视表达式" placeholder="f.score + 1" autoComplete="off" value={watch} maxLength={512}
          onChange={e => setWatch(e.target.value)} />
        <button type="submit" disabled={!watch.trim() || settings.watches.length >= 64} aria-label="添加监视">＋</button>
      </form>
    </Section>
    {debug.started && <Section name="变量">
      <Variables key={view.frameId} debug={debug} />
    </Section>}
    <Section name="断点" count={settings.points.length + view.data.length}>
      <label className="debug-check"><input type="checkbox" disabled={locked} checked={settings.breakOnError}
        onChange={e => debug.exceptions(e.target.checked)} />KAG 指令异常</label>
      {view.data.map(name => <div key={name} className="kag-row"><span className="kag-point-symbol">◆</span>
        <code>{name}</code><button className="kag-row-action" type="button" disabled={!stopped || locked}
          aria-label={'移除数据断点 ' + name} onClick={() => debug.dataBreakpoint(name)}>×</button></div>)}
      {settings.points.map(point => {
        const hint = [point.message, point.condition, point.hitCondition && '第 ' + point.hitCondition + ' 次', point.logMessage]
          .filter(Boolean).join(' · ')
        const name = point.path + ':' + point.line + (point.column > 1 ? ':' + point.column : '')
        return <div key={pointKey(point)} className="kag-row kag-breakpoint" data-verified={point.verified}>
          <input type="checkbox" checked={point.enabled} disabled={locked} aria-label={'启用 ' + name}
            onChange={e => debug.updatePoint(point, { ...point, enabled: e.target.checked })} />
          <button type="button" className="kag-breakpoint-name" title={name + ' ' + hint} onClick={() => void debug.navigate(point)}>
            <code>{name}</code>{hint && <small>{hint}</small>}
          </button>
          <button className="kag-row-action" type="button" disabled={locked} title="编辑断点" aria-label={'编辑断点 ' + name}
            onClick={() => debug.setEditingPoint(point)}>…</button>
          <button className="kag-row-action" type="button" disabled={locked} aria-label={'移除断点 ' + name}
            onClick={() => debug.updatePoint(point)}>×</button>
        </div>
      })}
      {!settings.points.length && <p className="kag-hint">尚未设置源码断点</p>}
    </Section>
  </aside>
}
