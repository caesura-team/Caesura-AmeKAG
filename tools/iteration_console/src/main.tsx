import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { RefreshCw, Moon, Sun, CircleCheck } from 'lucide-react'
import { useBoard } from './useBoard'
import { Overview, Tasks, Acceptance } from './Work'
import { Drawer } from './Drawer'
import { Monitor } from './Monitor'
import { ActivityPage } from './Activity'
import { type Scope, dateText } from './model'
import './style.css'
import './monitor.css'

const pages = {
  overview: '实时监控',
  logs: '执行日志',
  files: '文件变更',
  activity: 'Git 与 CI',
  roadmap: '迭代路线',
  tasks: '任务清单',
  acceptance: '验收中心',
}
type Page = keyof typeof pages
function App() {
  const state = useBoard()
  const { data, online, error } = state
  const [route, setRoute] = useState(location.hash)
  const [selected, pick] = useState('')
  const [group, select] = useState('')
  const [scope, scopeTo] = useState<Scope>('S')
  const [dark, theme] = useState(() => localStorage.getItem('caesura-monitor-theme') !== 'light')
  const [toast, notify] = useState('')
  const [sync, showSync] = useState(false)
  const [auto, toggle] = useState(() => localStorage.getItem('caesura-auto') === 'yes')
  const [sub, params] = route.slice(1).split('?')
  const [path, code] = sub.split('/')
  const page: Page = Object.hasOwn(pages, path) ? (path as Page) : 'overview'
  const filtered = new URLSearchParams(params)
  const initialScope = filtered.get('scope')
  function setScope(v: Scope) {
    scopeTo(v)
    if (v !== 'all') select(v === 'S' ? 'S01' : 'G14')
  }
  useEffect(() => {
    const navigate = () => {
      setRoute(location.hash)
      window.scrollTo(0, 0)
      showSync(false)
    }
    window.addEventListener('hashchange', navigate)
    return () => window.removeEventListener('hashchange', navigate)
  }, [])
  useEffect(() => {
    if (code && page === 'roadmap') {
      scopeTo((prev) => (prev === 'all' ? 'all' : code.startsWith('G') ? 'G' : 'S'))
      select(code)
    }
  }, [page, code])
  useEffect(() => {
    document.documentElement.dataset.mode = dark ? 'dark' : 'light'
    localStorage.setItem('caesura-monitor-theme', dark ? 'dark' : 'light')
  }, [dark])
  useEffect(() => {
    if (!toast) return
    const h = setTimeout(() => notify(''), 3000)
    return () => clearTimeout(h)
  }, [toast])
  useEffect(() => {
    localStorage.setItem('caesura-auto', auto ? 'yes' : 'no')
    if (!auto || !data || data.offline) return
    const handle = setInterval(() => {
      if (!document.hidden) void state.refresh()
    }, 120000)
    return () => clearInterval(handle)
  }, [auto, data?.key])
  const all = data?.items || []
  const current =
    data?.groups.find((g) => g.id === group) ||
    data?.groups.find(
      (g) =>
        g.id ===
        all.find(
          (t) => t.kind === 'task' && (scope === 'all' || t.id.startsWith(scope)) && t.status === 'doing',
        )?.group,
    ) ||
    data?.groups.find(
      (g) =>
        g.id ===
        all.find(
          (t) =>
            t.kind === 'task' &&
            (scope === 'all' || t.id.startsWith(scope)) &&
            (t.stale || t.status !== 'done'),
        )?.group,
    ) ||
    data?.groups[0]
  const item = all.find((t) => t.id === selected)
  const activeScope: Scope = initialScope === 'S' || initialScope === 'G' ? initialScope : 'all'
  const props = data && current ? { data, pick, g: current, select, scope, setScope } : null
  const monitoring = ['overview', 'logs', 'files'].includes(page)
  const issue = error || (monitoring ? '' : data?.planError || data?.git.error)
  const remote = data?.remote
  const syncLabel = issue || data?.monitor.error ? '读取异常' : !online ? '重新连接' : '实时连接'
  return (
    <>
      <header>
        <div className="frame top">
          <a href="#overview" className="brand">
            <img width="32" height="32" alt="" src="/favicon.svg" />
            Caesura
          </a>
          <nav>
            {(['overview', 'logs', 'files', 'activity', 'roadmap'] as Page[]).map((p) => (
              <a
                key={p}
                aria-current={
                  page === p || (p === 'roadmap' && ['tasks', 'acceptance'].includes(page))
                    ? 'page'
                    : undefined
                }
                href={'#' + p}
              >
                {pages[p]}
              </a>
            ))}
          </nav>
          <div className="utilities">
            <button
              className={'sync ' + (issue || data?.monitor.error || !online ? 'bad' : '')}
              onClick={() => showSync(!sync)}
              aria-expanded={sync}
            >
              <i />
              {syncLabel}
            </button>
            <span />
            <button
              aria-label="刷新数据"
              title="刷新数据"
              className="icon"
              disabled={data?.refreshing}
              onClick={() => {
                void state.refresh()
                notify(data?.offline ? '已重新读取本地数据' : '已请求刷新，十秒内的重复请求会合并')
              }}
            >
              <RefreshCw className={data?.refreshing ? 'spin' : ''} />
            </button>
            <span />
            <button
              aria-label={dark ? '浅色模式' : '深色模式'}
              title={dark ? '浅色模式' : '深色模式'}
              className="icon"
              onClick={() => theme(!dark)}
            >
              {dark ? <Sun /> : <Moon />}
            </button>
          </div>
          {sync && (
            <>
              <button className="mask" aria-label="关闭同步信息" onClick={() => showSync(false)} />
              <div className="popover">
                <b>AI 监控数据源</b>
                <p>
                  本机 Codex · 已接入 {data?.monitor.agents.length ?? 0}{' '}
                  条项目会话。按秒读取新增执行事件，约每三秒发现新 Agent。连接状态仅指本机监控服务。
                </p>
                <p>
                  不显示对话、推理、原始命令和终端输出。时间线按事件时间标记，短事件放大显示，精确耗时可点开查看。
                </p>
                <p>
                  Git　{data?.git.branch} · {data?.git.head.slice(0, 8)}
                  <br />
                  GitHub　{remote?.checkedAt ? dateText(remote.checkedAt, true) : '未同步'}
                </p>
                <p>默认在打开控制台和手动刷新时读取 GitHub。关闭页面后停止自动刷新。</p>
                {!data?.offline && (
                  <label>
                    <input type="checkbox" checked={auto} onChange={(e) => toggle(e.target.checked)} />
                    页面可见时每两分钟同步 GitHub
                  </label>
                )}
                <button className="link" onClick={() => showSync(false)}>
                  关闭
                </button>
              </div>
            </>
          )}
        </div>
      </header>
      <main className="frame">
        {issue && (
          <div role="alert" className="warning">
            {issue}{' '}
            <button className="link" onClick={() => void state.read()}>
              重读
            </button>
          </div>
        )}
        {page === 'activity' && remote?.error && (
          <p className="warning">
            {remote.error}。
            {remote.checkedAt ? '上次完整同步 · ' + dateText(remote.checkedAt, true) : '可继续使用本地记录。'}
          </p>
        )}
        {!data && <p className="empty">{error ? '等待本机服务恢复' : '正在连接 AI 开发监控…'}</p>}
        {data && monitoring && (
          <Monitor data={data} page={page} params={filtered} connected={online && !error} />
        )}
        {data && page === 'activity' && <ActivityPage data={data} pick={pick} refresh={state.refresh} />}
        {props && data && !monitoring && (
          <>
            {page === 'roadmap' && (
              <Overview
                {...props}
                go={(v) => {
                  location.hash =
                    'tasks?' +
                    new URLSearchParams({
                      scope: v.scope || scope,
                      status: v.status || '',
                      group: v.group || '',
                    })
                }}
              />
            )}
            {page === 'tasks' && (
              <Tasks
                key={route}
                data={data}
                pick={pick}
                initial={{
                  scope: activeScope,
                  status: filtered.get('status') || '',
                  group: filtered.get('group') || '',
                }}
              />
            )}
            {page === 'acceptance' && <Acceptance data={data} pick={pick} />}
            {item && <Drawer key={item.id} data={data} item={item} pick={pick} close={() => pick('')} />}
          </>
        )}
        {toast && (
          <div className="toast" role="status">
            <CircleCheck size={17} />
            {toast}
          </div>
        )}
      </main>
    </>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
