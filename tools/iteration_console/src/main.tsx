import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { RefreshCw, Moon, Sun, CircleCheck } from 'lucide-react'
import { useBoard } from './useBoard'
import { Overview, Tasks, Acceptance } from './Work'
import { Drawer } from './Drawer'
import { ActivityPage } from './Activity'
import { type Scope, dateText } from './model'
import './style.css'

const pages = {
  overview: '进度总览',
  tasks: '任务清单',
  roadmap: '迭代排期',
  acceptance: '验收中心',
  activity: '开发动态',
}
type Page = keyof typeof pages
function App() {
  const state = useBoard()
  const { data, online, error } = state
  const [route, setRoute] = useState(location.hash)
  const [selected, pick] = useState('')
  const [group, select] = useState('')
  const [scope, scopeTo] = useState<Scope>('S')
  const [dark, theme] = useState(() => localStorage.getItem('caesura-theme') === 'dark')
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
    localStorage.setItem('caesura-theme', dark ? 'dark' : 'light')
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
  const issue = error || data?.planError || data?.git.error
  const remote = data?.remote
  const syncLabel = issue
    ? '读取异常'
    : !online
      ? '重新连接'
      : data?.refreshing
        ? '同步中'
        : remote?.error || data?.offline
          ? '本地同步'
          : '实时同步'
  return (
    <>
      <header>
        <div className="frame top">
          <a href="#overview" className="brand">
            <img width="32" height="32" alt="" src="/favicon.svg" />
            Caesura Studio
          </a>
          <nav>
            {(Object.keys(pages) as Page[]).map((p) => (
              <a key={p} aria-current={page === p ? 'page' : undefined} href={'#' + p}>
                {pages[p]}
              </a>
            ))}
          </nav>
          <div className="utilities">
            <button
              className={'sync ' + (issue || !online ? 'bad' : '')}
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
                <b>数据同步</b>
                <p>进度来自本机记录。浏览器和命令行更新会同步到打开的页面。完成率只统计已确认完成的任务。</p>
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
        {remote?.error && (
          <p className="warning">
            {remote.error}。
            {remote.checkedAt ? '上次完整同步 · ' + dateText(remote.checkedAt, true) : '可继续使用本地记录。'}
          </p>
        )}
        {!data && <p className="empty">{error ? '等待本机服务恢复' : '正在载入迭代计划…'}</p>}
        {props && data && (
          <>
            {(page === 'overview' || page === 'roadmap') && (
              <Overview
                {...props}
                full={page === 'roadmap'}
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
            {page === 'activity' && <ActivityPage data={data} pick={pick} refresh={state.refresh} />}
            {item && (
              <Drawer
                key={item.id}
                data={data}
                item={item}
                save={state.save}
                pick={pick}
                close={() => pick('')}
                saved={() => {
                  notify(item.id + ' 已保存')
                  pick('')
                }}
              />
            )}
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
