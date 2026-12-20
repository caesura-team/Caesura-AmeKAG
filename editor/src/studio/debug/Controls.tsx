import type { StudioCommand } from '../QuickAccess'
import { planSourceEdits } from '../positionedEdits'
import { pointKey, type Move } from './types'
import type { Debugger } from './useKagDebugger'

const paths = {
  run: 'M6 3.5 19 12 6 20.5Z',
  continue: 'M3 4v16M8 4l12 8-12 8Z',
  pause: 'M7 4v16M17 4v16',
  stop: 'M5 5h14v14H5z',
  restart: 'M3 10a9 9 0 1 1 2 8M3 3v7h7',
  stepIn: 'M12 2v13m-5-5 5 5 5-5M11 20h2',
  stepOut: 'M12 15V2m-5 5 5-5 5 5M11 20h2',
  next: 'M3 13a9 9 0 0 1 18 0M16 9l5 5 2-6M11 20h2',
  stepBack: 'M21 13a9 9 0 0 0-18 0M8 9l-5 5-2-6M11 20h2',
  reverseContinue: 'M21 4v16M16 4 4 12l12 8Z',
  files: 'M8 3h9l4 4v11H8zM16 3v5h5M4 7v14h13',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  debug: 'M4 3l13 8-4 2M4 3v17l5-3M13 16h8v3a4 4 0 0 1-8 0Zm1 0v-1a3 3 0 0 1 6 0v1M11 18h2m8 0h2m-12 4 3-1m6 0 3 1',
  output: 'M3 4h18v16H3zM7 9l3 3-3 3m6 0h4',
  close: 'M5 5l14 14M19 5 5 19',
  split: 'M3 4h18v16H3zM12 4v16',
  sidebarLeft: 'M3 4h18v16H3zM9 4v16M6 8v8',
  sidebarRight: 'M3 4h18v16H3zM15 4v16M18 8v8',
  git: 'M6 7v10m0-10a2.5 2.5 0 1 0 0-5 2.5 2.5 0 1 0 0 5Zm0 10a2.5 2.5 0 1 0 0 5 2.5 2.5 0 1 0 0-5Zm12-6a2.5 2.5 0 1 0 0-5 2.5 2.5 0 1 0 0 5Zm0 0c0 7-9 0-12 6',
}

export function Icon({ name, size = 17 }: { name: keyof typeof paths; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth={name === 'pause' ? 3 : 1.8} strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>
}

const moves = [
  ['next', '单步跳过', 'F10'], ['stepIn', '单步进入', 'F11'], ['stepOut', '单步跳出', 'Shift+F11'],
  ['stepBack', '后退一步', 'Alt+F10'], ['reverseContinue', '反向继续', 'Alt+F5'],
] as const

export function debugCommands(debug: Debugger, disabled: boolean, point: (edit: boolean, inline?: boolean) => void,
  canPoint: boolean): StudioCommand[] {
  if (!debug.supported) return []
  const { view } = debug
  const paused = view.phase === 'paused'
  const pending = view.pending || view.phase === 'starting' || view.phase === 'stopping'
  const group = '调试'
  const list: StudioCommand[] = [
    { id: 'debug', label: debug.started ? '继续' : '启动调试', shortcut: 'F5', group,
      disabled: debug.started ? !paused || pending : disabled,
      run: () => debug.started ? void debug.move('continue') : void debug.start() },
    { id: 'entry', label: '从入口暂停', group, disabled: debug.started || disabled, run: () => void debug.start(true) },
    { id: 'point', label: '切换断点', shortcut: 'F9', group, disabled: !canPoint || pending, run: () => point(false) },
    { id: 'condition', label: '编辑条件断点或日志点', shortcut: 'Shift+F9', group, disabled: !canPoint || pending, run: () => point(true) },
    { id: 'inline-point', label: '切换光标处的内联断点', shortcut: 'Alt+F9', group, disabled: !canPoint || pending, run: () => point(false, true) },
    { id: 'inline-condition', label: '编辑光标处的内联断点', shortcut: 'Alt+Shift+F9', group, disabled: !canPoint || pending, run: () => point(true, true) },
  ]
  if (!debug.started) return list
  list.push({ id: 'pause', label: '暂停', group, disabled: paused || pending, shortcut: 'F6', run: () => void debug.move('pause') },
    ...moves.map(([id, label, shortcut]) => ({ id, label, shortcut, group, disabled: !paused || pending ||
      (view.reason === 'exception' && !['stepBack', 'reverseContinue'].includes(id)), run: () => void debug.move(id) })),
    { id: 'restart', label: '重新调试', group, shortcut: 'Ctrl+Shift+F5', disabled: disabled || pending,
      run: async () => { if (await debug.stop()) await debug.start() } },
    { id: 'stop', label: '停止调试', group, shortcut: 'Shift+F5', disabled: view.phase === 'stopping', run: () => void debug.stop() })
  return list
}

export function DebugControls({ debug, commands }: { debug: Debugger; commands: StudioCommand[] }) {
  const { view } = debug
  const pause = view.phase === 'running' || view.phase === 'waiting'
  const control = (id: Move | 'pause' | 'stop' | 'restart' | 'debug') => {
    const command = commands.find(item => item.id === id)
    if (!command) return null
    return <button key={id} type="button" data-action={id} aria-label={command.label} disabled={command.disabled}
      title={command.label + (command.shortcut ? ' · ' + command.shortcut : '')} onClick={command.run}>
      <Icon name={id === 'debug' ? debug.started ? 'continue' : 'run' : id} />
      {(id === 'debug' || id === 'pause') && <span>{command.label}</span>}
    </button>
  }
  return (
    <div role="toolbar" aria-label="调试控制" className="studio-debug-controls" data-phase={view.phase}>
      {control(pause ? 'pause' : 'debug')}
      {debug.started && <>
        {moves.map(([id]) => control(id))}
        {control('restart')}{control('stop')}
        <span className="debug-state">{debug.status}</span>
      </>}
    </div>
  )
}

export function PointDialog({ debug }: { debug: Debugger }) {
  const target = debug.editingPoint!
  const existing = debug.settings.points.some(p => pointKey(p) === pointKey(target))
  const close = () => debug.setEditingPoint(undefined)
  return (
    <div className="studio-dialog-backdrop">
      <form className="studio-dialog debug-point-form" role="dialog" aria-modal="true" aria-label="编辑断点"
        onKeyDown={event => { if (event.key === 'Escape') close() }}
        onSubmit={event => {
          event.preventDefault()
          const form = new FormData(event.currentTarget)
          const field = (name: string) => String(form.get(name) ?? '').trim() || undefined
          debug.updatePoint(target, { ...target, enabled: form.has('enabled'), condition: field('condition'),
            hitCondition: field('hit'), logMessage: field('log') })
          close()
        }}>
        <h2>编辑断点</h2>
        <code>{target.path} · {target.line}:{target.column}</code>
        <label>表达式条件<input name="condition" autoFocus maxLength={512} defaultValue={target.condition} placeholder="f.score >= 3" /></label>
        <label>命中次数<input name="hit" maxLength={64} defaultValue={target.hitCondition} placeholder="3、>=5 或 %2" /></label>
        <label>日志消息<input name="log" maxLength={2048} defaultValue={target.logMessage} placeholder="当前分数 {f.score}" /></label>
        <p>填入日志消息后，命中时只记录输出。所有条件留空即为普通断点。</p>
        <label className="debug-check"><input name="enabled" type="checkbox" defaultChecked={target.enabled} />启用断点</label>
        <div className="studio-dialog-actions">
          {existing && <button type="button" onClick={() => { debug.updatePoint(target); close() }}>移除断点</button>}
          <button type="button" onClick={close}>取消</button>
          <button className="studio-primary" type="submit">应用断点</button>
        </div>
      </form>
    </div>
  )
}

export function DebugDialogs({ debug }: { debug: Debugger }) {
  const plan = debug.writeback
  const prompt = debug.savePrompt
  if (debug.editingPoint) return <PointDialog debug={debug} />
  if (!plan && !prompt) return null
  const cancel = () => { debug.setSavePrompt(undefined); debug.review(undefined) }
  const title = plan ? '写回立绘位置' : prompt?.replay ? '回放前保存修改' : '调试前保存修改'
  let diff
  if (plan) {
    const changes = planSourceEdits(plan.source, plan.edits)
    let next = plan.source
    for (const item of changes.reverse()) next = next.slice(0, item.rangeOffset) + item.text + next.slice(item.rangeOffset + item.rangeLength)
    const first = Math.max(0, plan.line - 1)
    const end = plan.source.slice(0, changes[0].rangeOffset).split('\n').length
    diff = <><code>{plan.path} · L{plan.line}</code>
      <pre className="debug-removed">{plan.source.split('\n').slice(first, end).join('\n')}</pre>
      <pre className="debug-inserted">{next.split('\n').slice(first, end).join('\n')}</pre></>
  }
  return (
    <div className="studio-dialog-backdrop">
      <section className="studio-dialog debug-review" role="dialog" aria-modal="true" aria-label={title}
        onKeyDown={event => { if (event.key === 'Escape') cancel() }}>
        <h2>{title}</h2>
        {diff}
        <p>{plan ? '将停止调试并写入编辑器。可一步撤销，按保存后才会更新磁盘文件。' : prompt?.replay ?
          '回放要求剧本与录制时一致。是否保存全部修改后选择路线文件？' :
          '调试器会读取已保存的工程文件。是否保存所有修改后启动？'}</p>
        <div className="studio-dialog-actions">
          <button type="button" autoFocus onClick={cancel}>取消</button>
          <button className="studio-primary" type="button" onClick={() => {
            if (plan) void debug.applyPlacement()
            else if (prompt) { debug.setSavePrompt(undefined); void debug.start(prompt.entry, true, prompt.replay) }
          }}>{plan ? '停止并写入编辑器' : prompt?.replay ? '保存并回放' : '保存并调试'}</button>
        </div>
      </section>
    </div>
  )
}
