import { useState } from 'react'
import {
  Activity,
  Check,
  ChevronRight,
  CircleCheck,
  CircleX,
  Clock,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  List,
  NotebookPen,
  RefreshCw,
  Tag,
} from 'lucide-react'
import {
  check,
  dateText,
  names,
  passed,
  repo,
  runTitle,
  type Data,
  type Entry,
  type PickItem,
  type Run,
} from './model'

const commitLabels: Record<string, string> = {
  'feat(tools): add a live Studio iteration progress console': '新增 Studio 实时迭代控制台',
  'docs(status): track the Studio iteration console': '同步迭代控制台的版本记录',
  'docs(studio): plan production authoring milestones from the 1.2.1 baseline': '更新 Studio 产品化迭代计划',
  'docs(status): synchronize 1.2.1 validation sources': '同步 v1.2.1 验证记录',
  'fix(macos): use one CPack staging root for Finder and the disk image': '修复 macOS 磁盘映像打包目录',
  'ci(macos): add an isolated one-job Finder package diagnostic': '新增 macOS 单项打包验证',
}
function describe(e: Entry) {
  const f = e.before,
    a = e.after
  return [
    e.source === 'cli' ? '命令行' : '控制台',
    f.status !== a.status ? names[f.status] + ' → ' + names[a.status] : names[a.status],
    f.percent !== a.percent ? a.percent + '%' : '',
    a.note || a.next || (a.owner ? '负责人 ' + a.owner : ''),
  ]
    .filter(Boolean)
    .join(' · ')
}
function feed(data: Data) {
  const commits = data.git.commits.map((c) => {
    const pr = c.title.match(/^Merge pull request #(\d+)/)
    return {
      at: c.at,
      type: 'git',
      icon: pr ? GitBranch : GitCommitHorizontal,
      label: pr ? '合并 PR #' + pr[1] : commitLabels[c.title] || c.title,
      detail:
        '提交 ' + c.sha.slice(0, 8) + ' · ' + (pr ? c.title.split('/').slice(1).join('/') || 'Git' : c.title),
      href: pr
        ? repo + '/pull/' + pr[1]
        : data.remote.runs.some((r) => r.sha === c.sha)
          ? repo + '/commit/' + c.sha
          : undefined,
      id: '',
    }
  })
  const release = data.remote.release
  const tag = release
    ? [
        {
          at: release.at,
          type: 'release',
          icon: Tag,
          label: '发布 ' + release.name,
          detail:
            'GitHub Release · 正式版' +
            (data.offline || data.remote.missing?.includes('release') ? ' · 缓存' : ''),
          href: release.url,
          id: '',
        },
      ]
    : []
  const runs = data.remote.runs.map((r) => ({
    at: r.at,
    type: 'ci',
    icon: r.status === 'success' ? CircleCheck : r.status === 'failure' ? CircleX : Clock,
    label: runTitle(r) + (r.status === 'success' ? '通过' : ' · ' + check(r.status)),
    detail: [r.branch, r.jobs.length ? passed(r) + ' / ' + r.jobs.length : '', r.sha.slice(0, 8)]
      .filter(Boolean)
      .join(' · '),
    href: r.url,
    id: '',
  }))
  const local = data.activity.map((e) => ({
    at: e.at,
    type: 'edit',
    icon: NotebookPen,
    label: e.id + ' ' + (data.items.find((t) => t.id === e.id)?.title || '变更记录'),
    detail: describe(e),
    href: '',
    id: e.id,
  }))
  return [...local, ...commits, ...runs, ...tag].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
}

export function Stream({ data, pick, compact = false }: { data: Data; pick: PickItem; compact?: boolean }) {
  const [kind, filter] = useState('all')
  const rows = feed(data).filter((row) => kind === 'all' || row.type === kind)
  return (
    <section className={'panel stream ' + (compact ? 'stream-small' : '')}>
      <div className="caption">
        <h2>
          <List size={20} />
          开发动态
        </h2>
        {compact ? (
          <a href="#activity">
            全部记录
            <ChevronRight />
          </a>
        ) : (
          <select aria-label="动态类别" value={kind} onChange={(e) => filter(e.target.value)}>
            <option value="all">全部记录</option>
            <option value="edit">进度变更</option>
            <option value="git">Git 提交</option>
            <option value="ci">GitHub Actions</option>
            <option value="release">发布记录</option>
          </select>
        )}
      </div>
      <div className="events">
        {rows.slice(0, compact ? 5 : 140).map((r, i) => {
          const Icon = r.icon
          const inner = (
            <>
              <span
                className={
                  'event-icon ' + r.type + (Icon === CircleX ? ' failed' : Icon === Clock ? ' running' : '')
                }
              >
                <Icon />
              </span>
              <span className="event-word">
                <strong>{r.label}</strong>
                <small>{r.detail}</small>
              </span>
              <time title={dateText(r.at, true)}>{dateText(r.at)}</time>
            </>
          )
          const key = r.at + i
          return r.id ? (
            <button title={r.detail} key={key} className="event" onClick={() => pick(r.id)}>
              {inner}
            </button>
          ) : r.href ? (
            <a title={r.detail} key={key} className="event" href={r.href} target="_blank" rel="noreferrer">
              {inner}
            </a>
          ) : (
            <div title={r.detail} key={key} className="event">
              {inner}
            </div>
          )
        })}
        {rows.length === 0 && <div className="empty">暂无记录</div>}
      </div>
    </section>
  )
}

function Jobs({ run }: { run: Run }) {
  return (
    <div className="jobs">
      {run.jobs.map((j, i) => (
        <a key={i} href={j.url} target="_blank" rel="noreferrer">
          {j.status === 'success' ? (
            <Check size={16} className="green" />
          ) : j.status === 'failure' ? (
            <CircleX size={16} className="red" />
          ) : (
            <Clock size={16} />
          )}
          <span>{j.name.split(' / ').at(-1)}</span>
          <small>{check(j.status)}</small>
        </a>
      ))}
    </div>
  )
}

export function ActivityPage({ data, pick, refresh }: { data: Data; pick: PickItem; refresh: () => void }) {
  const r = data.remote.runs[0]
  const git = data.git
  return (
    <>
      <div className="heading">
        <h1>Git 与 CI</h1>
        <button className="primary" onClick={refresh} disabled={data.refreshing}>
          <RefreshCw size={16} className={data.refreshing ? 'spin' : ''} />
          {data.refreshing ? '刷新中' : '刷新数据'}
        </button>
      </div>
      <div className="activitypage">
        <div className="stack">
          <section className="panel source">
            <div className="caption">
              <h2>
                <GitBranch />
                本地工作区
              </h2>
            </div>
            <p>
              {git.branch || '未读取'}　<code>{git.head.slice(0, 8)}</code>
            </p>
            <small>显示当前工作树的提交。在线检查按 GitHub 实际运行的分支与提交单独展示。</small>
            {git.error && <p className="red">{git.error}</p>}
          </section>
          <section className="panel source" id="checks">
            <div className="caption">
              <h2>
                <Activity />
                GitHub Actions
              </h2>
              {r && (
                <a href={r.url} target="_blank" rel="noreferrer">
                  查看运行
                  <ExternalLink />
                </a>
              )}
            </div>
            {r ? (
              <>
                <h3>
                  {runTitle(r)} · {check(r.status)}
                </h3>
                <p className="muted">
                  {r.branch} · {r.sha.slice(0, 8)} · {dateText(r.at, true)}
                </p>
                <Jobs run={r} />
              </>
            ) : (
              <p>{data.refreshing ? '正在读取 GitHub' : '暂无在线检查记录'}</p>
            )}
            <small>
              {data.offline ? '离线运行' : '上次完整同步 ' + dateText(data.remote.checkedAt, true)}。GitHub
              默认在连接或手动刷新时读取，联网失败会标记缓存。
            </small>
          </section>
        </div>
        <Stream data={data} pick={pick} />
      </div>
    </>
  )
}
