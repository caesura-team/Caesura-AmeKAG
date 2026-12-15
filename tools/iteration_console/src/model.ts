export type Scope = 'S' | 'G' | 'all'
export type Role = 'A' | 'B' | 'Q'
export type Status =
  | 'todo'
  | 'doing'
  | 'review'
  | 'waiting'
  | 'blocked'
  | 'deferred'
  | 'done'
  | 'pending'
  | 'pass'
  | 'fail'
  | 'testing'
export interface Details {
  status: Status
  percent: number
  owner: string
  reviewer: string
  note: string
  next: string
  evidence: string
}
export interface Item extends Details {
  id: string
  group?: string
  kind: 'task' | 'test' | 'gate'
  title: string
  description: string
  accept: string
  reference?: string
  role?: Role
  priority?: string
  effort?: string
  deps: string[]
  unmet: string[]
  ready: boolean
  stale: boolean
  updatedAt: string
  version: number
  basis: number
  head: string
}
export type Group = {
  id: string
  title: string
  fullTitle: string
  goal: string
  entry: string
  gate: string
  period: string
  milestone: string
  days?: string[][]
}
export type Entry = {
  id: string
  seq: number
  at: string
  source: string
  before: Details
  after: Details & { head?: string }
}
export type Run = {
  id: number
  name: string
  branch: string
  sha: string
  at: string
  status: string
  url: string
  jobs: { name: string; status: string; url: string }[]
}
export interface Data {
  items: Item[]
  groups: Group[]
  git: { branch: string; head: string; error: string; commits: { sha: string; title: string; at: string }[] }
  remote: {
    checkedAt: string
    runs: Run[]
    release: { name: string; at: string; url: string } | null
    error: string
    missing?: string[]
  }
  activity: Entry[]
  refreshing: boolean
  offline: boolean
  key: string
  planHash: string
  revision: number
  serial: number
  planError: string
  asOf: string
}
export type PickItem = (id: string) => void
export type Save = (
  id: string,
  fields: Partial<Details>,
  version: number,
  planHash: string,
  basis: number,
) => Promise<void>
export const roles = { A: '编辑器', B: '引擎与工具', Q: '测试与验收' }
export const names: Record<Status | 'ready' | 'stale', string> = {
  ready: '可开工',
  todo: '未开始',
  doing: '进行中',
  review: '待复核',
  waiting: '待外部验证',
  blocked: '阻塞',
  deferred: '已延期',
  done: '已完成',
  pending: '待验证',
  pass: '已通过',
  fail: '未通过',
  testing: '验证中',
  stale: '需复核',
}
export const status = (t: Item) => (t.stale ? 'stale' : t.ready ? 'ready' : t.status)
export const tasksOf = (data: Data, scope: Scope) =>
  data.items.filter((i) => i.kind === 'task' && (scope === 'all' || i.id.startsWith(scope)))
export function summary(rows: Item[]) {
  const count = (s: string) => rows.filter((i) => status(i) === s).length
  const done = count('done'),
    total = rows.length
  return {
    total,
    done,
    rate: total ? +((done * 100) / total).toFixed(1) : 0,
    progress: total ? Math.floor(rows.reduce((n, t) => n + (t.stale ? 0 : t.percent), 0) / total) : 0,
    ready: count('ready'),
    doing: count('doing'),
    review: count('review') + count('stale'),
    blocked: count('blocked') + count('waiting'),
  }
}
export const checkNames: Record<string, string> = {
  success: '通过',
  failure: '失败',
  in_progress: '运行中',
  queued: '排队中',
  waiting: '等待中',
  pending: '准备中',
  cancelled: '已取消',
  timed_out: '超时',
  skipped: '已跳过',
  action_required: '待处理',
  neutral: '中立',
  stale: '已过期',
}
export const check = (s: string) => checkNames[s] || s || '未知'
export const passed = (r: Run) => r.jobs.filter((j) => j.status === 'success').length
export const runTitle = (r: Run) =>
  r.name === 'Release input dry-run'
    ? '发布验收'
    : r.name === 'CI'
      ? '集成检查'
      : r.name === 'macOS Finder package check'
        ? 'macOS 安装验证'
        : r.name
export const dateText = (iso: string, full = false) => {
  if (!iso) return '未同步'
  const t = new Date(iso)
  if (isNaN(+t)) return '时间未知'
  const f = (o: Intl.DateTimeFormatOptions) =>
    t.toLocaleString('zh-CN', { timeZone: 'Asia/Hong_Kong', hour12: false, ...o })
  if (full)
    return f({
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
  const hk = (d: Date) => d.toLocaleDateString('zh-CN', { timeZone: 'Asia/Hong_Kong' })
  return hk(t) === hk(new Date())
    ? f({ hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : f({ month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}
export const repo = 'https://github.com/caesura-team/Caesura-AmeKAG'
export function exportRows(items: Item[], data: Data) {
  const rows = [
    [
      '编号',
      '里程碑',
      '标题',
      '分工',
      '负责人',
      '复核人',
      '状态',
      '进度',
      '优先级',
      '预算',
      '前置',
      '未完成依赖',
      '交付内容',
      '验收条件',
      '参考',
      '进展与阻塞',
      '下一步',
      '证据',
      '更新时间',
      '修订号',
      '登记时 Git HEAD',
    ],
    ...items.map((i) => [
      i.id,
      data.groups.find((g) => g.id === i.group)?.milestone,
      i.title,
      i.role && roles[i.role],
      i.owner,
      i.reviewer,
      names[status(i)],
      i.stale ? '需复核' : i.percent + '%',
      i.priority,
      i.effort,
      i.deps.join('、'),
      i.unmet.join('、'),
      i.description,
      i.accept,
      i.reference,
      i.note,
      i.next,
      i.evidence,
      i.updatedAt,
      i.version,
      i.head,
    ]),
  ]
  const quote = (v: unknown) => {
    const txt = String(v ?? '')
    return '"' + (/^[\s]*[=+@-]/.test(txt) ? "'" : '') + txt.replaceAll('"', '""') + '"'
  }
  const blob = new Blob(['\uFEFF' + rows.map((r) => r.map(quote).join(',')).join('\r\n')], {
    type: 'text/csv;charset=utf-8',
  })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = 'Caesura-进度-' + new Date().toISOString().slice(0, 10) + '.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}
