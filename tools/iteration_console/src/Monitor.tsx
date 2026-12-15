import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  ArrowUpRight,
  ChartNoAxesColumn,
  CircleCheck,
  CircleX,
  Cpu,
  FileCode2,
  FileText,
  GitBranch,
  Layers3,
  Pause,
  Play,
  Search,
  ShieldCheck,
  SquareTerminal,
  Terminal,
  TriangleAlert,
  Wrench,
  X,
} from 'lucide-react'
import type { Data } from './model'
import {
  categories,
  changes,
  clock,
  color,
  compact,
  cost,
  elapsed,
  failed,
  isTool,
  latest,
  phases,
  ranges,
  tokenStats,
  windowData,
  type Agent,
  type Execution,
  type WindowData,
} from './telemetry'

const symbols = {
  terminal: Terminal,
  write: FileText,
  verify: ShieldCheck,
  agent: GitBranch,
  lifecycle: Activity,
}
type Pick = (e: Execution) => void
const stateName = (a: Agent, connected: boolean) =>
  !connected && a.state === 'running' ? '连接中断' : phases[a.state]
const label = (s: string) => ranges.find((x) => x[0] === Number(s))?.[1]

function Stats({
  v,
  minutes,
  connected,
  go,
}: {
  v: WindowData
  minutes: number
  connected: boolean
  go: (filter: string) => void
}) {
  const active = v.agents.filter((a) => a.state === 'running').length
  const ended = v.agents.filter((a) => a.state === 'completed').length
  const added = [...v.files.values()].filter((f) => f.change.action === 'add').length
  const n = v.tools.length,
    err = v.errors.length
  const u = v.usage
  return (
    <section className="ai-stats" aria-label="执行指标">
      <button
        onClick={() => go('turns')}
        title="按 Agent 和轮次汇总调用、补丁与最近的验证。超过 3 分钟无新事件的未结束线程列为无新信号。"
      >
        <Cpu />
        <span>活跃 Agent</span>
        <b>
          {connected ? active : '—'} <em>/ {v.agents.length}</em>
        </b>
        <small>{connected ? active + ' 个运行中，' + ended + ' 个已结束' : '等待重新连接'}</small>
      </button>
      <button
        onClick={() => go('tools')}
        title="终端、文件补丁、验证与工具调用各计一次，排除轮次与协作通知。"
      >
        <Wrench />
        <span>工具调用</span>
        <b>
          {n} <em>次</em>
        </b>
        <small>{label(String(minutes))} · 已返回</small>
      </button>
      <a
        href="#files"
        title="仅统计有成功补丁事件的项目文件，同一路径去重。终端脚本写入可在文件变更页对照 Git。"
      >
        <FileText />
        <span>修改文件</span>
        <b>
          {v.files.size} <em>个</em>
        </b>
        <small>补丁去重 · 新增 {added}</small>
      </a>
      <button
        onClick={() => go('failed')}
        title="工具调用失败次数含预期失败和已重试的调用，与尚未修复的问题数分开统计。"
      >
        <TriangleAlert />
        <span>调用失败</span>
        <b>
          {err} <em>次</em>
        </b>
        <small>{n ? '失败率 ' + ((100 * err) / n).toFixed(1) + '%' : '暂无调用'} · 含重试</small>
      </button>
      <button
        onClick={() => go('usage')}
        title={
          '含缓存输入，单位为模型处理的 Token。输入 ' +
          u.input.toLocaleString() +
          '，输出 ' +
          u.output.toLocaleString()
        }
      >
        <Layers3 />
        <span>Token 用量</span>
        <b>{v.tokens.length ? compact(u.total) : '—'}</b>
        <small>
          {v.tokens.length ? '输入 ' + compact(u.input) + ' / 输出 ' + compact(u.output) : '暂无用量记录'}
        </small>
      </button>
    </section>
  )
}

function Timeline({
  v,
  end,
  selected,
  choose,
  connected,
  pick,
}: {
  v: WindowData
  end: number
  selected: string
  choose: (id: string) => void
  connected: boolean
  pick: Pick
}) {
  const delta = end - v.start
  const ticks = Array.from({ length: 13 }, (_, i) => v.start + (delta * i) / 12)
  return (
    <section className="ai-panel ai-timeline">
      <div className="ai-caption">
        <h2>
          <ChartNoAxesColumn />
          Agent 活动时间线
        </h2>
        <div className="ai-legend">
          {['terminal', 'write', 'verify', 'failed'].map((k, i) => (
            <span key={k} className={'tone-' + k}>
              <i />
              {['终端', '写入', '验证', '异常'][i]}
            </span>
          ))}
        </div>
      </div>
      <div className="ai-tracks">
        {v.agents.map((agent) => {
          const events = v.events.filter((e) => e.agent === agent.id && isTool(e))
          return (
            <div className="ai-lane" key={agent.id}>
              <button
                className="ai-who"
                aria-pressed={selected === agent.id}
                onClick={() => choose(agent.id)}
                title={'查看详情 · ' + agent.name + ' · ' + agent.id}
              >
                <i className={'led ' + (connected ? agent.state : '')} />
                <strong>{agent.name}</strong>
                <small>{stateName(agent, connected)}</small>
              </button>
              <div className="ai-plot">
                {events
                  .slice()
                  .reverse()
                  .map((e) => {
                    const left = (100 * Math.max(0, e.at - (e.ms || 0) - v.start)) / delta
                    const width = Math.min(100 - left, (100 * (e.ms || 0)) / delta)
                    return (
                      <button
                        key={e.id}
                        className={'ai-tick tone-' + color(e)}
                        style={{ left: left + '%', width: width + '%' }}
                        title={
                          clock(e.at) +
                          ' · ' +
                          e.title +
                          ' · ' +
                          cost(e.ms) +
                          (failed(e) ? ' · 调用失败' : '')
                        }
                        onClick={() => pick(e)}
                        aria-label={agent.name + ' ' + clock(e.at) + ' ' + e.title}
                      />
                    )
                  })}
              </div>
            </div>
          )
        })}
      </div>
      {v.agents.length > 0 && (
        <div className="ai-timeaxis">
          <div>
            {ticks.map((n, i) => (
              <span key={i} style={{ left: (i * 100) / 12 + '%' }}>
                {clock(n, true)}
              </span>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}
function Inspector({
  who,
  all,
  now,
  connected,
  inspect,
}: {
  who: Agent
  all: Data['monitor']
  now: number
  connected: boolean
  inspect: () => void
}) {
  const events = all.events.filter((e) => e.agent === who.id && e.turn === who.turn)
  const calls = events.filter(isTool)
  const last = latest(events)
  const dir = events.find((e) => e.cwd)?.cwd
  const u = tokenStats(all.tokens.filter((t) => t.agent === who.id && t.turn === who.turn))
  const active = who.state === 'running' && connected
  const state = stateName(who, connected)
  const dur = elapsed((active ? now : who.last) - who.since)
  return (
    <section className="ai-panel inspector">
      <div className="ai-caption">
        <h2>Agent 详情</h2>
        <span className={'ai-state ' + (active ? 'running' : '')}>
          <i />
          {state}
        </span>
      </div>
      <div className="ai-profile">
        <div>
          <Cpu />
        </div>
        <strong title={who.id}>{who.name}</strong>
        <small>
          {active ? '本轮运行 ' : who.state === 'quiet' ? '已观察 ' : '最近一轮 '}
          {dur}
        </small>
      </div>
      <dl>
        <dt>最近动作</dt>
        <dd title={last?.title}>{last?.title || '等待工具事件'}</dd>
        <dt>工作目录</dt>
        <dd title={dir}>{dir === '.' ? '仓库根目录' : dir || '未记录'}</dd>
        <dt>本轮调用</dt>
        <dd>
          {calls.length} 次
          {calls.some(failed) && <span className="ai-emph"> · {calls.filter(failed).length} 次失败</span>}
        </dd>
        <dt>最近事件</dt>
        <dd title={new Date(who.last).toLocaleString('zh-CN')}>{elapsed(now - who.last)}前</dd>
        <dt>输入 / 输出</dt>
        <dd>{u.total ? compact(u.input) + ' / ' + compact(u.output) : '未记录'}</dd>
        <dt>缓存命中</dt>
        <dd className="ai-cache">
          <span>
            <i style={{ width: (u.ratio ?? 0) + '%' }} />
          </span>
          {u.ratio === null ? '—' : u.ratio + '%'}
        </dd>
      </dl>
      <button onClick={inspect} className="ai-link">
        查看执行日志 <ArrowUpRight />
      </button>
    </section>
  )
}
function KindFilter({ value, set }: { value: string; set: (v: string) => void }) {
  return (
    <select value={value} onChange={(e) => set(e.target.value)} aria-label="筛选事件">
      <option value="all">全部事件</option>
      <option value="tools">工具调用</option>
      {Object.entries(categories).map(([key, title]) => (
        <option key={key} value={key}>
          {title}
        </option>
      ))}
      <option value="failed">调用失败</option>
    </select>
  )
}
function matches(e: Execution, kind: string) {
  return kind === 'all' || (kind === 'failed' ? failed(e) : kind === 'tools' ? isTool(e) : kind === e.kind)
}
function EventRows({ events, agents, pick }: { events: Execution[]; agents: Agent[]; pick: Pick }) {
  const byId = new Map(agents.map((a) => [a.id, a.name]))
  return (
    <div className="ai-list">
      {events.map((e) => {
        const Icon = symbols[e.kind]
        const State = e.state === 'ok' ? CircleCheck : CircleX
        return (
          <button key={e.id} className={'ai-row tone-' + color(e)} onClick={() => pick(e)} title={e.title}>
            <time>{clock(e.at)}</time>
            <span>
              <Icon />
              {categories[e.kind]}
            </span>
            <strong>{e.title}</strong>
            <span className="ai-author">{byId.get(e.agent)}</span>
            <span className="ai-duration">{cost(e.ms)}</span>
            <State
              className={e.state === 'ok' ? 'positive' : 'negative'}
              aria-label={e.state === 'ok' ? '已记录' : e.state === 'failed' ? '失败' : '已中断'}
            />
          </button>
        )
      })}
      {!events.length && <p className="empty">当前筛选范围内没有事件</p>}
    </div>
  )
}
function EventDetails({
  event: e,
  who,
  close,
  inspect,
}: {
  event: Execution
  who?: Agent
  close: () => void
  inspect: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current!
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog
      className="ai-detail"
      ref={ref}
      aria-label="执行详情"
      onCancel={close}
      onClick={(event) => {
        if (event.target === ref.current) close()
      }}
    >
      <article>
        <div className="ai-caption">
          <h2>执行详情</h2>
          <button className="icon" aria-label="关闭详情" onClick={close}>
            <X />
          </button>
        </div>
        <h3>{e.title}</h3>
        <dl>
          <dt>Agent</dt>
          <dd>{who?.name || e.agent}</dd>
          <dt>执行轮次</dt>
          <dd>
            <code>{e.turn}</code>
          </dd>
          <dt>事件类型</dt>
          <dd>{categories[e.kind]}</dd>
          <dt>事件时间</dt>
          <dd>{new Date(e.at).toLocaleString('zh-CN', { timeZone: 'Asia/Hong_Kong', hour12: false })}</dd>
          <dt>耗时</dt>
          <dd>{cost(e.ms)}</dd>
          <dt>状态</dt>
          <dd className={e.state === 'ok' ? 'positive' : 'negative'}>
            {e.state === 'ok' ? '已记录' : failed(e) ? '调用失败' : '已中断'}
            {e.code !== null ? ' · 退出码 ' + e.code : ''}
          </dd>
          {e.cwd && (
            <>
              <dt>执行目录</dt>
              <dd>{e.cwd}</dd>
            </>
          )}
        </dl>
        {e.files.map((f) => (
          <p key={f.path}>
            <b>{changes[f.action]}</b>　<code>{f.path}</code>　
            {f.added !== null ? '+' + f.added + ' / −' + f.removed : ''}
          </p>
        ))}
        <p className="muted">
          {failed(e)
            ? '此处记录单次失败，后续运行可能已经修复。可按 Agent 查看重试记录。'
            : '仅展示可核对的执行元数据。命令参数、终端原文和对话内容不在此显示。'}
        </p>
        <button className="ai-link" onClick={inspect}>
          查看此 Agent 的执行日志 <ArrowUpRight />
        </button>
      </article>
    </dialog>
  )
}

function TurnList({ v }: { v: WindowData }) {
  const keys = new Set([...v.events, ...v.tokens].map((e) => e.agent + ':' + e.turn))
  return (
    <div className="ai-turns">
      {Array.from(keys).map((key) => {
        const [id, turn] = key.split(':')
        const a = v.agents.find((a) => a.id === id)
        const events = v.events.filter((e) => e.agent === id && e.turn === turn)
        const tool = events.filter(isTool)
        const check = events.find((e) => e.kind === 'verify')
        const patchCount = new Set(
          events.filter((e) => e.state === 'ok').flatMap((e) => e.files.map((f) => f.path)),
        ).size
        const tokens = v.tokens.filter((e) => e.agent === id && e.turn === turn)
        const use = tokenStats(tokens)
        const time = events[0]?.at || tokens[0].at
        return (
          <a key={key} href={'#logs?id=' + id + '&turn=' + turn}>
            <span>
              <strong>{a?.name}</strong>
              <small>
                {clock(time)} · {turn}
              </small>
            </span>
            <span>
              {tool.length} 次调用
              <small>
                {tool.filter(failed).length} 次失败 · {patchCount} 个补丁文件
              </small>
            </span>
            <span>
              {use.total ? compact(use.total) : '—'}
              <small>Token</small>
            </span>
            <span className={check ? (failed(check) ? 'negative' : 'positive') : ''}>
              {check ? check.title : '未见验证记录'}
              <small>最近验证调用{check ? (failed(check) ? ' · 失败' : ' · 正常返回') : ''}</small>
            </span>
            <ArrowUpRight />
          </a>
        )
      })}
      {!keys.size && <p className="empty">当前没有执行轮次</p>}
    </div>
  )
}
function Logs({
  v,
  who,
  kind,
  pick,
  turn,
}: {
  v: WindowData
  who: string
  kind: string
  pick: Pick
  turn: string
}) {
  const [id, setId] = useState(who)
  const [type, setType] = useState(kind || 'all')
  const [q, search] = useState('')
  const [limit, more] = useState(80)
  const usage = type === 'usage'
  const rows = v.events.filter(
    (e) =>
      (!id || e.agent === id) &&
      (!turn || e.turn === turn) &&
      matches(e, type) &&
      [e.title, e.cwd, e.turn, ...e.files.map((f) => f.path)]
        .join(' ')
        .toLowerCase()
        .includes(q.trim().toLowerCase()),
  )
  if (kind === 'turns')
    return (
      <section className="ai-panel ai-log">
        <div className="ai-caption">
          <h2>执行轮次</h2>
          <a href="#logs">全部事件</a>
        </div>
        <TurnList v={v} />
      </section>
    )
  return (
    <section className="ai-panel ai-log">
      <div className="ai-log-controls">
        {turn && (
          <a href="#logs?type=turns" className="link">
            ‹ 轮次 {turn}
          </a>
        )}
        {!turn && (
          <a href="#logs?type=turns" className="link">
            执行轮次
          </a>
        )}
        <select disabled={!!turn} aria-label="选择 Agent" value={id} onChange={(e) => setId(e.target.value)}>
          <option value="">所有 Agent</option>
          {id && !v.agents.some((a) => a.id === id) && <option value={id}>当前时段无记录</option>}
          {v.agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name} · {a.id.slice(-5)}
            </option>
          ))}
        </select>
        <KindFilter value={usage ? 'all' : type} set={setType} />
        <button
          className={'soft ' + (usage ? 'positive' : '')}
          onClick={() => setType(usage ? 'all' : 'usage')}
        >
          {usage ? '返回日志' : 'Token 统计'}
        </button>
        {!usage && (
          <>
            <label className="search">
              <Search size={16} />
              <input
                type="search"
                aria-label="搜索执行记录"
                placeholder="搜索动作、文件、目录或轮次"
                value={q}
                onChange={(e) => search(e.target.value)}
              />
            </label>
            <small>{rows.length} 条</small>
          </>
        )}
      </div>
      {usage ? (
        <div className="ai-usage">
          {v.agents
            .filter((a) => !id || a.id === id)
            .map((a) => {
              const u = tokenStats(v.tokens.filter((t) => t.agent === a.id && (!turn || t.turn === turn)))
              return (
                <section key={a.id}>
                  <strong>{a.name}</strong>
                  <span>输入 {u.input.toLocaleString()}</span>
                  <span>输出 {u.output.toLocaleString()}</span>
                  <span>缓存 {u.ratio === null ? '—' : u.ratio + '%'}</span>
                </section>
              )
            })}
          <p>统计所选时间内可见的用量事件。输入包含缓存部分，实际费用以服务账单为准。</p>
        </div>
      ) : (
        <>
          <EventRows events={rows.slice(0, limit)} agents={v.agents} pick={pick} />
          {rows.length > limit && (
            <button onClick={() => more(limit + 80)} className="ai-link">
              再显示 80 条
            </button>
          )}
        </>
      )}
    </section>
  )
}
function Files({ v, workspace, pick }: { v: WindowData; workspace: Data['workspace']; pick: Pick }) {
  const [q, search] = useState('')
  const test = (path: string) => path.toLowerCase().includes(q.toLowerCase().trim())
  const rows = [...v.files.values()].filter((f) => test(f.change.path))
  const git = workspace.files.filter((f) => test(f.path))
  return (
    <>
      <section className="ai-panel ai-files">
        <div className="ai-caption">
          <h2>
            <FileCode2 />
            Agent 文件补丁 · {rows.length}
          </h2>
          <label className="search">
            <Search size={16} />
            <input
              aria-label="搜索文件"
              type="search"
              placeholder="搜索文件路径"
              value={q}
              onChange={(e) => search(e.target.value)}
            />
          </label>
        </div>
        <p>按路径汇总成功的文件补丁。作者和增减行数来自最近一次补丁。</p>
        {rows.map(({ change: f, event: e, count }) => (
          <button key={f.path} onClick={() => pick(e)}>
            <b>{changes[f.action]}</b>
            <code>{f.path}</code>
            <small>{v.agents.find((a) => a.id === e.agent)?.name}</small>
            <span>{count} 次</span>
            <span>
              {f.added === null ? (
                '—'
              ) : (
                <>
                  <i>+{f.added}</i>　<em>−{f.removed}</em>
                </>
              )}
            </span>
            <time>{clock(e.at)}</time>
          </button>
        ))}
        {!rows.length && <div className="empty">所选范围内没有匹配的补丁</div>}
      </section>
      <section className="ai-panel ai-files">
        <div className="ai-caption">
          <h2>
            <GitBranch />
            Git 工作区 · {git.length}
            {workspace.limited ? '+' : ''}
          </h2>
        </div>
        <p>当前工作树未提交的变化，包含终端脚本写入。Git 不提供 Agent 归属，此处不做推断。</p>
        {git.map((f) => (
          <div className="ai-unassigned" key={f.path}>
            <b>{changes[f.action]}</b>
            <code>{f.path}</code>
          </div>
        ))}
        {(!git.length || workspace.error) && (
          <div className="empty">{workspace.error || '没有匹配的未提交变化'}</div>
        )}
      </section>
    </>
  )
}

export function Monitor({
  data,
  page,
  params,
  connected,
}: {
  data: Data
  page: string
  params: URLSearchParams
  connected: boolean
}) {
  const [now, tick] = useState(Date.now)
  const [minutes, range] = useState(60)
  const [frozen, freeze] = useState<{ at: number; data: Data } | null>(null)
  const [selected, choose] = useState('')
  const [event, pick] = useState<Execution | null>(null)
  const [kind, set] = useState('all')
  useEffect(() => {
    const h = window.setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(h)
  }, [])
  useEffect(() => {
    pick(null)
  }, [page])
  const live = frozen?.data || data
  const end = frozen?.at || now
  const m = live.monitor
  const v = useMemo(() => windowData(m, end - minutes * 60000), [m, end, minutes])
  const who = v.agents.find((a) => a.id === selected) || v.agents[0]
  const logs = (id = '', type = 'all') => {
    pick(null)
    location.hash = 'logs?' + new URLSearchParams({ id, type })
  }
  const logAgent = params.get('id') || ''
  const logType = params.get('type') || 'all'
  const overview = page === 'overview'
  return (
    <div className="ai-monitor">
      <div className="ai-heading">
        <h1>{overview ? 'AI 开发监控' : page === 'logs' ? '执行日志' : '文件变更'}</h1>
        <a className="ai-branch" href="#activity">
          <GitBranch />
          {live.git.branch || '本地工作区'}
        </a>
        <div className="ai-controls">
          <select aria-label="时间范围" value={minutes} onChange={(e) => range(Number(e.target.value))}>
            {ranges.map(([n, name]) => (
              <option key={n} value={n}>
                {name}
              </option>
            ))}
          </select>
          <button
            className="soft"
            aria-pressed={!!frozen}
            onClick={() => freeze(frozen ? null : { at: now, data })}
          >
            {frozen ? <Play /> : <Pause />}
            {frozen ? '恢复实时' : '暂停滚动'}
          </button>
        </div>
      </div>
      {frozen && (
        <div className="warning">
          画面暂停于 {clock(end)}，后台仍在采集。
          <button className="link" onClick={() => freeze(null)}>
            回到实时
          </button>
        </div>
      )}
      {m.error && (
        <div role="status" className="ai-message">
          {m.error}
        </div>
      )}
      {!m.error && !v.agents.length && (
        <div className="ai-message">
          当前时段没有本项目的 Codex 执行事件。
          {minutes !== 1440 && (
            <button className="link" onClick={() => range(1440)}>
              查看近 24 小时
            </button>
          )}
        </div>
      )}
      {overview && (!m.error || v.agents.length > 0) && (
        <>
          <Stats v={v} minutes={minutes} connected={connected} go={(type) => logs('', type)} />
          {v.agents.length > 0 && (
            <Timeline
              v={v}
              end={end}
              connected={connected}
              selected={who?.id || ''}
              choose={choose}
              pick={pick}
            />
          )}
          <div className="ai-main">
            <section className="ai-panel ai-feed">
              <div className="ai-caption">
                <h2>
                  <SquareTerminal />
                  实时事件流
                </h2>
                <KindFilter value={kind} set={set} />
              </div>
              <EventRows
                events={v.events.filter((e) => matches(e, kind)).slice(0, 8)}
                agents={v.agents}
                pick={pick}
              />
            </section>
            {who && (
              <Inspector who={who} all={m} now={end} connected={connected} inspect={() => logs(who.id)} />
            )}
          </div>
        </>
      )}
      {page === 'logs' && (
        <Logs
          key={params.toString()}
          v={v}
          who={logAgent}
          kind={logType}
          turn={params.get('turn') || ''}
          pick={pick}
        />
      )}
      {page === 'files' && <Files v={v} workspace={live.workspace} pick={pick} />}
      <footer className="ai-note">
        本机 Codex · 仅本仓库　{m.limited ? '统计基于可读取的近期记录，历史可能不完整。' : ''}{' '}
        工具返回后计入。三分钟无新事件的执行会标为无新信号。
      </footer>
      {event && (
        <EventDetails
          event={event}
          who={m.agents.find((a) => a.id === event.agent)}
          close={() => pick(null)}
          inspect={() => logs(event.agent)}
        />
      )}
    </div>
  )
}
