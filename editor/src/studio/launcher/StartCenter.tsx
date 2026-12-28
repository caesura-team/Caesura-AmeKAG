import { useEffect, useId, useRef, useState } from 'react'
import { request, type StudioBridge, type StudioRecentProject } from '../bridge'
import type { useStudioWorkspace } from '../workspace'
import type { StudioCommand } from '../QuickAccess'
import { Glyph } from './Symbol'
import type { ToolState } from './ToolCheck'
import './launcher.css'

interface Props {
  workspace: ReturnType<typeof useStudioWorkspace>
  bridge: StudioBridge
  tools: ToolState
  command: (id: string) => StudioCommand | undefined
  showChecks: () => void
  commands: () => void
}

function ProjectRow({ item, workspace, bridge, tools, setError }: Omit<Props, 'command' | 'showChecks' | 'commands'> & {
  item: StudioRecentProject; setError: (text: string) => void
}) {
  const [menu, setMenu] = useState(false)
  const description = useId()
  const row = useRef<HTMLLIElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const busy = workspace.state.busy
  const blocked = busy || !tools.available('workspace')
  const { projectId, name, root, missing } = item
  useEffect(() => {
    if (!menu) return
    function outside(event: Event) {
      if (event.target instanceof Node && !row.current?.contains(event.target)) setMenu(false)
    }
    window.addEventListener('pointerdown', outside)
    window.addEventListener('focusin', outside)
    row.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:enabled')?.focus()
    return () => {
      window.removeEventListener('pointerdown', outside)
      window.removeEventListener('focusin', outside)
    }
  }, [menu])
  function invoke(action: 'open' | 'duplicate' | 'relocate' | 'reveal') {
    setMenu(false)
    setError('')
    if (action === 'reveal') {
      void request(() => bridge.revealRecent!(projectId)).then(result => {
        if (!result.ok) setError('无法打开所在目录，请确认工程位置。')
      })
    } else if (action === 'open') workspace.askProjectAction(item)
    else workspace.askProjectAction({ ...item, recentAction: action })
  }
  const canLocate = missing && bridge.relocateRecent
  return <li ref={row} className="start-row" onKeyDown={event => {
    if (!menu) return
    if (event.key === 'Escape') { setMenu(false); toggle.current?.focus() }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const choices = Array.from(row.current!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:enabled'))
      const index = choices.indexOf(document.activeElement as HTMLButtonElement)
      choices[(index + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length]?.focus()
    }
  }}>
    <button type="button" className="start-project" title={root} disabled={blocked || !!missing} onClick={() => invoke('open')}>
      <Glyph name="folder" size={26} />
      <span id={description}><strong>{name}</strong><span dir="auto">{root}</span></span>
    </button>
    {canLocate && <button type="button" className="start-locate" aria-describedby={description} title={root}
      disabled={blocked} onClick={() => invoke('relocate')}>
      <Glyph name="warning" />重新定位</button>}
    {!missing && (bridge.revealRecent || bridge.duplicateRecent) && <>
      <button type="button" ref={toggle} disabled={busy} className="start-more" aria-haspopup="menu" aria-expanded={menu}
        aria-label={'更多操作 · ' + root} onClick={() => setMenu(value => !value)}>
        <Glyph name="more" size={19} />
      </button>
      {menu && <div role="menu" aria-label={name + ' 的工程操作'} className="start-menu">
        {bridge.revealRecent && <button role="menuitem" type="button" onClick={() => invoke('reveal')}>
          <Glyph name="folder" size={18} />打开所在目录</button>}
        {bridge.duplicateRecent && <button role="menuitem" type="button" disabled={blocked || !tools.available('native')}
          onClick={() => invoke('duplicate')}><Glyph name="copy" size={18} />创建副本</button>}
      </div>}
    </>}
  </li>
}

export function StartCenter({ workspace, bridge, tools, command, showChecks, commands }: Props) {
  const [filter, setFilter] = useState('')
  const [error, setError] = useState('')
  const normalize = (text: string) => text.normalize('NFKC').toLowerCase()
  const query = normalize(filter.trim())
  const recent = workspace.state.recent
  const filtered = recent.filter(item => normalize(item.name + ' ' + item.root).includes(query))
  const create = command('new')
  const open = command('open')!
  const importScript = command('import-script')
  const { report, failed, checking } = tools
  const attention = report && (['workspace', 'native', 'web', 'debug', 'terminal'] as const).some(key =>
    report.checks[key].some(item => item.code !== 'NOT_BUNDLED'))
  const modifier = bridge.authorPlatform === 'darwin' ? '⌘' : 'Ctrl+'
  return <div className="start-scroll">
    <section className="studio-welcome" aria-labelledby="start-title">
      <div className="start-home">
        <div className="start-identity">
          <img className="start-mark" src="./studio-icon.png" alt="" width={94} height={94} />
          <h1 id="start-title">Caesura Studio</h1>
          <div className="start-system" role="status">
            {report ? <dl>
              <div><dt>版本</dt><dd>{report.studioVersion}</dd></div>
              <div><dt>引擎</dt><dd>{report.engineVersion ?? '未知'}</dd></div>
            </dl> : <span>{checking ? '正在检查本机工具…' : failed ? '无法完成体检' : '开发模式'}</span>}
          </div>
          <div className="start-actions">
            {create && <button type="button" className="studio-primary" disabled={create.disabled}
              title={modifier + 'N'} onClick={create.run}><Glyph name="plus" size={19} />新建工程</button>}
            <button type="button" disabled={open.disabled} title={modifier + 'O'} onClick={open.run}>
              <Glyph name="folder" size={20} />打开工程</button>
            {importScript && <button type="button" disabled={importScript.disabled}
              title="单个剧本将另存为 .Ksn 工程。含多章或素材时，请选择“打开工程”。" onClick={importScript.run}>
              <Glyph name="download" size={19} />{importScript.label}</button>}
          </div>
        </div>
        <nav className="start-utilities" aria-label="启动中心">
          {bridge.toolReport && <button type="button" className="start-inspect" onClick={showChecks} aria-label="工具体检"
            title={attention || failed ? '工具体检 · 需要处理' : '工具体检'}>
            <Glyph name={attention || failed ? 'warning' : 'health'} size={17} />工具体检
          </button>}
          <button type="button" title={modifier + 'Shift+P'} onClick={commands}>
            <Glyph name="shortcut" size={17} />命令面板
          </button>
          {bridge.openGuide && <button type="button" onClick={() => void workspace.openGuide()}>
            <Glyph name="help" size={17} />帮助
          </button>}
        </nav>
      </div>
      <section className="start-recents" aria-labelledby="recent-title">
        <div className="start-head">
          <h2 id="recent-title">最近工程</h2>
          {(recent.length > 0 || filter) && <label><Glyph name="search" size={16} />
            <input type="search" aria-label="搜索工程" placeholder="搜索工程" value={filter}
              onChange={event => setFilter(event.target.value)} onKeyDown={event => {
                if (event.nativeEvent.isComposing) return
                if (event.key === 'Escape') setFilter('')
                if (event.key === 'Enter' && filtered.length === 1 && !filtered[0].missing && !open.disabled) {
                  workspace.askProjectAction(filtered[0])
                }
              }} />
          </label>}
        </div>
        {error && <p role="alert" className="studio-error">{error}</p>}
        {filtered.length > 0 ? <ul>{filtered.map(item => <ProjectRow key={item.projectId} item={item}
          workspace={workspace} bridge={bridge} tools={tools} setError={setError} />)}</ul>
          : <div className="start-empty">
            <Glyph name={query ? 'search' : 'folder'} size={37} />
            <span>{query ? '未找到匹配的工程' : '尚未打开过工程'}</span>
            {query && <button type="button" onClick={() => setFilter('')}>清除搜索</button>}
          </div>}
      </section>
    </section>
  </div>
}
