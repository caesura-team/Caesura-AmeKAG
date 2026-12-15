import { useState } from 'react'
import { ChevronRight, CircleCheck, CircleX, Download, Edit3, Play, Search, Timer, Clock } from 'lucide-react'
import {
  check,
  exportRows,
  names,
  passed,
  roles,
  status,
  summary,
  tasksOf,
  type Data,
  type Group,
  type Item,
  type PickItem,
  type Scope,
} from './model'
import { Stream } from './Activity'

interface Props {
  data: Data
  pick: PickItem
}
type Filters = { group?: string; status?: string; scope?: Scope }
type Filter = (v: Filters) => void
export function progressColor(t: Item) {
  return t.stale ? 'stale' : t.status
}
export function Status({ item }: { item: Item }) {
  const s = status(item)
  return (
    <span className={'state ' + s}>
      <i />
      {names[s]}
    </span>
  )
}

function Meter({ amount, kind = 'doing' }: { amount: number; kind?: string }) {
  return (
    <span className={'meter ' + kind}>
      <span style={{ width: amount + '%' }} />
    </span>
  )
}

function Metrics({ data, rows, group, go }: { data: Data; rows: Item[]; group: Group; go: Filter }) {
  const stats = summary(rows)
  const run = data.remote.runs[0]
  const ci = run?.status
  const Icon = ci === 'success' ? CircleCheck : ['failure', 'timed_out'].includes(ci) ? CircleX : Clock
  const cached = data.offline || data.remote.missing?.includes('runs')
  const missingJobs = data.remote.missing?.includes('jobs')
  return (
    <div className="panel metrics">
      <button onClick={() => go({ status: 'done' })} title="仅统计已完成且依赖有效的任务">
        <span>
          <small>任务完成率</small>
          <b>{stats.rate}%</b>
          <small>
            已完成 {stats.done} / {stats.total}
          </small>
        </span>
        <svg className="circle" viewBox="0 0 64 64" aria-hidden="true">
          <circle cx="32" cy="32" r="28" fill="none" stroke="var(--track)" strokeWidth="6" />
          <circle
            cx="32"
            cy="32"
            r="28"
            fill="none"
            pathLength="100"
            strokeDasharray={stats.rate + ' 100'}
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth="6"
            transform="rotate(-90 32 32)"
          />
        </svg>
      </button>
      <button onClick={() => go({ status: 'ready' })} title="前置已经满足且未开始的任务">
        <span>
          <small>可开工</small>
          <b>{stats.ready}</b>
          <small>当前轮次 {group.id}</small>
        </span>
        <span className="symbol blue">
          <Play />
        </span>
      </button>
      <button onClick={() => go({ status: 'doing' })}>
        <span>
          <small>进行中</small>
          <b>{stats.doing}</b>
          <small>
            待复核 {stats.review}
            {stats.blocked ? '  ·  受阻 ' + stats.blocked : ''}
          </small>
        </span>
        <span className="symbol orange">
          <Timer />
        </span>
      </button>
      <a href="#activity" title="查看最近一次 GitHub 工作流，与任务完成率分别计算">
        <span>
          <small>最新 CI{cached && run ? ' · 缓存' : ''}</small>
          <b>{run?.jobs.length ? passed(run) + ' / ' + run.jobs.length : '—'}</b>
          <small>
            {run
              ? run.branch +
                ' · ' +
                (missingJobs
                  ? '明细缺失'
                  : ci === 'success' && run.jobs.length && passed(run) === run.jobs.length
                    ? '全部通过'
                    : check(ci))
              : data.refreshing
                ? '正在同步'
                : '暂无数据'}
          </small>
        </span>
        <span className={'symbol ' + (ci === 'success' ? 'green' : Icon === CircleX ? 'red' : 'orange')}>
          <Icon />
        </span>
      </a>
    </div>
  )
}

const categories = ['基础与稳定', '功能与创作', '场景与数据', '交付与收尾']
function Gantt({ data, active, onSelect }: { data: Data; active: string; onSelect: PickItem }) {
  const gs = data.groups.filter((g) => g.id.startsWith('S'))
  return (
    <div className="ganttbox">
      <div className="gantt-scroll">
        <div className="gantt">
          <div
            className="g-head"
            style={{ gridTemplateColumns: 'var(--label) repeat(' + gs.length + ',1fr)' }}
          >
            <span>轮次 / 主题</span>
            {gs.map((g) => (
              <span key={g.id} title={g.period}>
                <span className="long-week">{g.period.slice(1)}</span>
                <span className="short-week">{g.period.slice(1).replace('–', '\n')}</span>
              </span>
            ))}
          </div>
          {gs.map((g, i) => {
            const cat = i < 2 ? 0 : i < 6 ? 1 : i < 8 ? 2 : 3
            const n = summary(data.items.filter((t) => t.group === g.id))
            return (
              <button
                key={g.id}
                className={'g-row cat' + cat}
                aria-pressed={active === g.id}
                style={{ gridTemplateColumns: 'var(--label) repeat(' + gs.length + ',1fr)' }}
                onClick={() => onSelect(g.id)}
                title={
                  g.period +
                  ' · ' +
                  g.fullTitle +
                  ' · 完成 ' +
                  n.done +
                  '/' +
                  n.total +
                  ' · 平均进度 ' +
                  n.progress +
                  '%'
                }
              >
                <span>
                  <b>{g.id}</b>
                  {g.title}
                </span>
                {gs.map((x) => (
                  <span key={x.id}>
                    {x.id === g.id && (
                      <i className="slot">
                        <i style={{ width: n.progress + '%' }} />
                        {n.progress > 0 && <em>{n.progress}%</em>}
                      </i>
                    )}
                  </span>
                ))}
              </button>
            )
          })}
        </div>
      </div>
      <div className="legend">
        {categories.map((n, i) => (
          <span key={n} className={'cat' + i}>
            <i />
            {n} ({[2, 4, 2, 2][i]})
          </span>
        ))}
      </div>
    </div>
  )
}

function Road({
  data,
  active,
  onSelect,
  future = false,
  full = false,
}: {
  data: Data
  active: string
  onSelect: PickItem
  future?: boolean
  full?: boolean
}) {
  return (
    <section className="panel roadmap">
      <div className="caption">
        <h2>{future ? '后续里程碑' : '迭代路线'}</h2>
        {full ? (
          <small>深色填充表示任务平均进度</small>
        ) : (
          <a href={'#roadmap/' + active}>
            查看排期
            <ChevronRight />
          </a>
        )}
      </div>
      {!future ? (
        <Gantt data={data} active={active} onSelect={onSelect} />
      ) : (
        <div className="future">
          {data.groups
            .filter((g) => g.id.startsWith('G'))
            .map((g) => {
              const stats = summary(data.items.filter((t) => t.group === g.id))
              return (
                <button key={g.id} onClick={() => onSelect(g.id)} aria-pressed={active === g.id}>
                  <b>{g.milestone}</b>
                  <span>{g.title}</span>
                  <small>{g.period}</small>
                  <Meter amount={stats.progress} />
                  <small>
                    {stats.done} / {stats.total}
                  </small>
                </button>
              )
            })}
        </div>
      )}
    </section>
  )
}

function RoleSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <select value={value} aria-label="负责角色" onChange={(e) => onChange(e.target.value)}>
      <option value="">负责角色　全部</option>
      {Object.entries(roles).map(([k, n]) => (
        <option key={k} value={k}>
          {k}　{n}
        </option>
      ))}
    </select>
  )
}
function Table({ rows, pick, compact = false }: { rows: Item[]; pick: PickItem; compact?: boolean }) {
  return (
    <div className="tasktable">
      <div className="trow thead">
        <span>任务</span>
        <span>优先级</span>
        <span>负责角色</span>
        <span>状态</span>
        <span>进度</span>
        <i />
      </div>
      {rows.map((t) => (
        <button key={t.id} className={'trow ' + (compact ? 'compact' : '')} onClick={() => pick(t.id)}>
          <span className="tasktitle">
            <code>{t.id}</code>
            <span>
              {t.title}
              {(!compact || t.version > 0) && (
                <small>
                  {t.owner || '未指定负责人'} · {t.effort}
                  {t.unmet.length ? ' · 前置 ' + t.unmet.join('、') : ''}
                  {t.note ? ' · ' + t.note : t.next ? ' · 下一步 ' + t.next : ''}
                </small>
              )}
            </span>
          </span>
          <span className={t.priority}>{t.priority}</span>
          <span className="rolecell">
            <span className={'role ' + t.role}>
              {t.role}　{t.role && roles[t.role]}
            </span>
          </span>
          <Status item={t} />
          <span className="value">
            {t.stale ? '—' : t.percent + '%'}
            <Meter amount={t.stale ? 0 : t.percent} kind={progressColor(t)} />
          </span>
          <ChevronRight size={16} />
        </button>
      ))}
      {!rows.length && <p className="empty">当前筛选条件下没有任务</p>}
    </div>
  )
}
function GroupTable({ data, g, pick, go }: { data: Data; g: Group; pick: PickItem; go: Filter }) {
  const [role, set] = useState('')
  const rows = data.items.filter((t) => t.group === g.id)
  return (
    <section className="panel group-table">
      <div className="caption">
        <h2>
          <b>{g.id}</b>
          {g.title}
          <small>
            {rows.length} 项任务
            {rows.some((t) => t.percent > 0) ? ' · 平均 ' + summary(rows).progress + '%' : ''}
          </small>
        </h2>
        <div className="inline">
          <RoleSelect value={role} onChange={set} />
          <button className="link" onClick={() => go({ scope: 'all' })}>
            查看全部任务
            <ChevronRight />
          </button>
        </div>
      </div>
      <Table pick={pick} rows={rows.filter((t) => !role || t.role === role)} compact />
    </section>
  )
}

export function Overview({
  data,
  pick,
  scope,
  setScope,
  g,
  select,
  go,
  full,
}: Props & {
  scope: Scope
  setScope: (s: Scope) => void
  g: Group
  select: PickItem
  go: Filter
  full: boolean
}) {
  const [since, setSince] = useState(() => localStorage.getItem('caesura-start') || '')
  const rows = tasksOf(data, scope)
  const selected = data.items.filter((i) => i.group === g.id)
  const stats = summary(selected)
  const anchor =
    rows.find((i) => i.status === 'doing') ||
    rows.find((i) => i.ready) ||
    rows.find((i) => status(i) !== 'done')
  const current = data.groups.find((x) => x.id === anchor?.group) || g
  const future = g.id.startsWith('G')
  function day(index: number) {
    const start = new Date(since + 'T00:00:00Z')
    start.setUTCDate(start.getUTCDate() + index)
    return isNaN(+start) ? '' : start.toISOString().slice(0, 10)
  }
  return (
    <>
      <div className="heading">
        <h1>{full ? '迭代排期' : '迭代进度'}</h1>
        <select value={scope} onChange={(e) => setScope(e.target.value as Scope)} aria-label="统计范围">
          <option value="S">首阶段 · 20 周</option>
          <option value="G">后续 · 7 版</option>
          <option value="all">全部 · {tasksOf(data, 'all').length} 项</option>
        </select>
        <div className="tools">
          <small>更新于 {dateTextShort(data.asOf)}</small>
          <button
            className="primary"
            onClick={() =>
              pick(
                selected.find((t) => t.status === 'doing')?.id ||
                  selected.find((t) => t.ready)?.id ||
                  selected[0].id,
              )
            }
          >
            <Edit3 />
            更新进度
          </button>
        </div>
      </div>
      {!full && <Metrics data={data} rows={rows} group={current} go={go} />}
      <div className={'columns ' + (full ? 'full' : '')}>
        <Road data={data} active={g.id} onSelect={select} future={future} full={full} />
        {full ? (
          <section className="panel sprint">
            <div className="caption">
              <h2>
                {g.id}　{g.title}
              </h2>
              <span className="tag">{g.milestone}</span>
            </div>
            <h3>
              {g.period} · 已完成 {stats.done} / {stats.total} · 进度 {stats.progress}%
            </h3>
            <Meter amount={stats.progress} />
            <p>{g.goal}</p>
            <small>{g.gate}</small>
            <details>
              <summary>实施入口与约束</summary>
              <p>{g.entry}</p>
            </details>
            {!future && (
              <label>
                计划起始日{' '}
                <input
                  type="date"
                  value={since}
                  onChange={(e) => {
                    localStorage.setItem('caesura-start', e.target.value)
                    setSince(e.target.value)
                  }}
                />
                {since ? (
                  <small>
                    本轮 {day((+g.id.slice(1) - 1) * 14)} 至 {day(+g.id.slice(1) * 14 - 1)} · 本机推算
                  </small>
                ) : (
                  <small>按两周一轮推算，日期仅保存在此浏览器。</small>
                )}
              </label>
            )}
            <button
              className="link"
              onClick={() =>
                scope === 'all' ? select(future ? 'S01' : 'G14') : setScope(future ? 'S' : 'G')
              }
            >
              {future ? '返回首阶段' : '查看后续里程碑'}
              <ChevronRight />
            </button>
          </section>
        ) : (
          <Stream data={data} pick={pick} compact />
        )}
      </div>
      {!full && scope === 'all' && (
        <div className="scope-switch">
          <button className="link" onClick={() => select(future ? 'S01' : 'G14')}>
            {future ? '返回首阶段路线' : '查看后续七版路线'}
            <ChevronRight />
          </button>
        </div>
      )}
      <GroupTable data={data} g={g} key={g.id} pick={pick} go={go} />
      {full && g.days?.length && (
        <section className="panel week">
          <div className="caption">
            <h2>首周逐日安排</h2>
            <small>计划分工</small>
          </div>
          <table>
            <thead>
              <tr>
                <th>工作日</th>
                <th>A · 编辑器</th>
                <th>B · 引擎与工具</th>
                <th>Q · 测试与验收</th>
              </tr>
            </thead>
            <tbody>
              {g.days.map(([d, ...cells]) => (
                <tr key={d}>
                  <th>{d}</th>
                  {cells.map((v, i) => (
                    <td key={i}>{v}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  )
}
function dateTextShort(iso: string) {
  return new Date(iso).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Hong_Kong', hour12: false })
}

export function Tasks({ data, pick, initial }: Props & { initial: Filters }) {
  const [f, set] = useState({
    group: initial.group || '',
    status: initial.status || '',
    scope: initial.scope || 'all',
    role: '',
    priority: '',
    q: '',
  })
  const patch = (p: Partial<typeof f>) => set({ ...f, ...p })
  const rows = tasksOf(data, f.scope).filter(
    (t) =>
      (!f.role || f.role === t.role) &&
      (!f.group || t.group === f.group) &&
      (!f.status || status(t) === f.status) &&
      (!f.priority || t.priority === f.priority) &&
      [
        t.id,
        t.title,
        t.description,
        t.accept,
        t.owner,
        t.reviewer,
        t.next,
        t.note,
        t.evidence,
        t.head,
        ...t.deps,
      ]
        .join(' ')
        .toLowerCase()
        .includes(f.q.toLowerCase().trim()),
  )
  return (
    <>
      <div className="heading">
        <h1>任务清单</h1>
        <span className="muted">
          {rows.length} / {tasksOf(data, f.scope).length}
        </span>
        <div className="tools">
          <button className="soft" onClick={() => exportRows(rows, data)} disabled={!rows.length}>
            <Download />
            导出 CSV
          </button>
        </div>
      </div>
      <section className="panel list-panel">
        <div className="filters">
          <label className="search">
            <Search size={16} />
            <input
              type="search"
              aria-label="搜索任务"
              placeholder="搜索编号、任务、负责人或证据"
              value={f.q}
              onChange={(e) => patch({ q: e.target.value })}
            />
          </label>
          <select
            aria-label="阶段或轮次"
            value={f.group || f.scope}
            onChange={(e) => {
              const v = e.target.value
              patch(
                v.length === 3 && v !== 'all' ? { scope: 'all', group: v } : { scope: v as Scope, group: '' },
              )
            }}
          >
            <option value="all">全部阶段</option>
            <option value="S">首阶段</option>
            <option value="G">后续版本</option>
            {data.groups.map((x) => (
              <option key={x.id} value={x.id}>
                {x.id} · {x.title}
              </option>
            ))}
          </select>
          <RoleSelect value={f.role} onChange={(role) => patch({ role })} />
          <select
            aria-label="优先级"
            value={f.priority}
            onChange={(e) => patch({ priority: e.target.value })}
          >
            <option value="">全部优先级</option>
            {['P0', 'P1', 'P2'].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
          <select aria-label="任务状态" value={f.status} onChange={(e) => patch({ status: e.target.value })}>
            <option value="">全部状态</option>
            {Object.entries(names)
              .filter(([k]) => !['testing', 'pass', 'pending', 'fail'].includes(k))
              .map(([k, n]) => (
                <option key={k} value={k}>
                  {n}
                </option>
              ))}
          </select>
          <button
            className="link"
            onClick={() => set({ group: '', status: '', role: '', scope: 'all', q: '', priority: '' })}
          >
            重置
          </button>
        </div>
        <Table rows={rows} pick={pick} />
      </section>
    </>
  )
}

export function Acceptance({ data, pick }: Props) {
  const [kind, setKind] = useState('test')
  const rows = data.items.filter((i) => i.kind === kind)
  return (
    <>
      <div className="heading">
        <h1>验收中心</h1>
        <span className="muted">
          通过 {rows.filter((t) => status(t) === 'pass').length} / {rows.length}
        </span>
        <div className="tools">
          <button className="soft" onClick={() => exportRows(rows, data)}>
            <Download />
            导出 CSV
          </button>
        </div>
      </div>
      <section className="panel list-panel">
        <div className="filters">
          <div className="switch">
            <button aria-pressed={kind === 'test'} onClick={() => setKind('test')}>
              验收用例
            </button>
            <button aria-pressed={kind === 'gate'} onClick={() => setKind('gate')}>
              外部条件
            </button>
          </div>
          <small>
            {kind === 'test'
              ? '以实际输入与验收证据登记结果，CI 状态单独显示。'
              : '人员、设备、签名与素材授权分别记录。请勿填写密钥或私人信息。'}
          </small>
        </div>
        {rows.map((t) => (
          <button key={t.id} className="accept-row" onClick={() => pick(t.id)}>
            <code>{t.id}</code>
            <span>
              <strong>{t.title}</strong>
              <small>{t.description}</small>
            </span>
            <Status item={t} />
            <ChevronRight size={17} />
          </button>
        ))}
      </section>
    </>
  )
}
