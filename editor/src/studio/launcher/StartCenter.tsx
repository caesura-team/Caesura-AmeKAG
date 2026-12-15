import { useEffect, useRef, useState } from 'react'
import { request, type StudioBridge, type StudioRecentProject } from '../bridge'
import type { useStudioWorkspace } from '../workspace'
import type { StudioCommand } from '../QuickAccess'
import { Glyph } from './Symbol'
import { hostLabel, type ToolState } from './ToolCheck'
import './launcher.css'

interface Props {
  workspace: ReturnType<typeof useStudioWorkspace>
  bridge: StudioBridge
  tools: ToolState
  command: (id: string) => StudioCommand | undefined
  showChecks: () => void
}

export function StartHeader({ bridge, commands, help }: {
  bridge: StudioBridge; commands: () => void; help: () => void
}) {
  return <header className="start-header">
    <div><Glyph name="brand" size={29} /><h1>Caesura Studio</h1></div>
    <nav aria-label="启动中心">
      <button type="button" aria-label="命令面板" onClick={commands}><Glyph name="command" />命令面板
        <span aria-hidden="true"><kbd>{bridge.authorPlatform === 'darwin' ? '⌘' : 'Ctrl'}</kbd><kbd>Shift</kbd><kbd>P</kbd></span>
      </button>
      {bridge.openGuide && <button type="button" onClick={help}><Glyph name="book" />帮助</button>}
    </nav>
  </header>
}

function ProjectRow({ item, workspace, bridge, tools, setError }: Omit<Props, 'command' | 'showChecks'> & {
  item: StudioRecentProject; setError: (text: string) => void
}) {
  const [menu, setMenu] = useState(false)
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
      <Glyph name="folder" size={34} />
      <span><strong>{name}</strong><span dir="auto">{root}</span></span>
    </button>
    {canLocate && <button type="button" className="start-locate" disabled={blocked} onClick={() => invoke('relocate')}>
      <Glyph name="warning" />重新定位</button>}
    {!missing && (bridge.revealRecent || bridge.duplicateRecent) && <>
      <button type="button" ref={toggle} disabled={busy} className="start-more" aria-haspopup="menu" aria-expanded={menu}
        aria-label={'更多操作 · ' + root} onClick={() => setMenu(value => !value)}>
        <Glyph name="more" size={23} />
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

export function StartCenter({ workspace, bridge, tools, command, showChecks }: Props) {
  const [filter, setFilter] = useState('')
  const [error, setError] = useState('')
  const normalize = (text: string) => text.normalize('NFKC').toLowerCase()
  const query = normalize(filter.trim())
  const recent = workspace.state.recent
  const filtered = recent.filter(item => normalize(item.name + ' ' + item.root).includes(query))
  const create = command('new')
  const open = command('open')!
  const { report, failed, checking } = tools
  const issue = report?.checks.workspace[0]
  const attention = report && (['workspace', 'native', 'web', 'debug', 'terminal'] as const).some(key =>
    report.checks[key].some(item => item.code !== 'NOT_BUNDLED'))
  return <div className="start-scroll">
    <section className="studio-welcome" aria-labelledby="start-title">
      <section className="start-scene">
        <h2 id="start-title">开始创作</h2>
        <div>
          {create && <button type="button" className="studio-primary" disabled={create.disabled} onClick={create.run}>
            <Glyph name="create" />新建工程</button>}
          <button type="button" disabled={open.disabled} onClick={open.run}><Glyph name="folder" />打开工程</button>
        </div>
      </section>
      <div className="start-columns">
        <section className="start-recents">
          <div className="start-head">
            <h2>最近工程</h2>
            <label><Glyph name="search" size={20} />
              <input type="search" aria-label="搜索工程" placeholder="搜索工程" value={filter}
                onChange={event => setFilter(event.target.value)} onKeyDown={event => {
                  if (event.nativeEvent.isComposing) return
                  if (event.key === 'Escape') setFilter('')
                  if (event.key === 'Enter' && filtered.length === 1 && !filtered[0].missing && !open.disabled) {
                    workspace.askProjectAction(filtered[0])
                  }
                }} />
            </label>
          </div>
          {error && <p role="alert" className="studio-error">{error}</p>}
          {filtered.length > 0 ? <ul>{filtered.map(item => <ProjectRow key={item.projectId} item={item}
            workspace={workspace} bridge={bridge} tools={tools} setError={setError} />)}</ul>
            : <div className="start-empty">
              <Glyph name={query ? 'search' : 'folder'} size={34} />
              <div><strong>{query ? '未找到匹配的工程' : '尚未打开过工程'}</strong>
                <p>{query ? '试试工程名或所在文件夹。' : '新建短篇，或打开已有工程的根目录。'}</p></div>
              {query && <button type="button" onClick={() => setFilter('')}>清除搜索</button>}
            </div>}
        </section>
        <section className="start-system" aria-labelledby="system-title">
          <div className="start-head"><h2 id="system-title">本机环境</h2></div>
          {report ? <dl>
            <div><dt><Glyph name={issue?.component === 'studio' ? 'warning' : 'check'} />Studio</dt><dd>{report.studioVersion}</dd></div>
            <div><dt><Glyph name={issue || !report.engineVersion ? 'warning' : 'check'} />引擎</dt><dd>{report.engineVersion ?? '未知'}</dd></div>
            <div><dt><Glyph name={report.platform === 'unsupported' ? 'warning' : 'check'} />平台</dt><dd>{hostLabel(report)}</dd></div>
          </dl> : <p role="status">{checking ? '正在检查本机工具…' : failed ? '无法完成体检' : '开发模式'}</p>}
          {bridge.toolReport && <button type="button" className="start-inspect" onClick={showChecks} aria-label="工具体检">
            <Glyph name="tool" size={24} />工具体检
            {attention && <span>需修复</span>}<Glyph name="right" size={18} />
          </button>}
        </section>
      </div>
    </section>
  </div>
}
