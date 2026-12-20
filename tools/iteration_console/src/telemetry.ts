export type Phase = 'running' | 'quiet' | 'completed' | 'aborted'
export type Category = 'agent' | 'terminal' | 'write' | 'verify' | 'lifecycle'
export interface Agent {
  id: string
  name: string
  turn: string
  since: number
  last: number
  state: Phase
}
export interface FileDelta {
  path: string
  action: 'add' | 'update' | 'move' | 'delete'
  added: number | null
  removed: number | null
}
export interface Execution {
  id: string
  agent: string
  turn: string
  at: number
  ms: number | null
  state: 'ok' | 'failed' | 'aborted'
  code: number | null
  kind: Category
  title: string
  cwd: string
  files: FileDelta[]
}
interface Tokens {
  id: string
  agent: string
  turn: string
  at: number
  input: number
  output: number
  cached: number
}
export interface MonitorData {
  agents: Agent[]
  events: Execution[]
  tokens: Tokens[]
  error: string
  limited: boolean
}
export interface Workspace {
  files: Pick<FileDelta, 'path' | 'action'>[]
  limited: boolean
  error: string
}

export const categories = {
  terminal: '终端',
  write: '写入',
  verify: '验证',
  agent: '协作',
  lifecycle: '轮次',
}
export const phases = { running: '运行中', completed: '已结束', aborted: '已中断', quiet: '无新信号' }
export const changes = { add: '新增', update: '修改', move: '移动', delete: '删除' }
export const ranges = [
  [15, '近 15 分钟'],
  [60, '近 1 小时'],
  [360, '近 6 小时'],
  [1440, '近 24 小时'],
] as const
export const clock = (at: number, short = false) =>
  new Date(at).toLocaleTimeString('zh-CN', {
    timeZone: 'Asia/Hong_Kong',
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    ...(short ? {} : { second: '2-digit' }),
  })
export const elapsed = (ms: number) => {
  const sec = Math.max(0, Math.floor(ms / 1000))
  if (sec < 60) return sec + ' 秒'
  if (sec < 3600) return Math.floor(sec / 60) + ' 分 ' + (sec % 60) + ' 秒'
  return Math.floor(sec / 3600) + ' 小时 ' + Math.floor((sec % 3600) / 60) + ' 分'
}
export const compact = (v: number) =>
  v >= 1e9
    ? +(v / 1e9).toFixed(2) + ' B'
    : v >= 1e6
      ? +(v / 1e6).toFixed(1) + ' M'
      : v >= 1e3
        ? +(v / 1000).toFixed(1) + ' K'
        : String(v)
export const cost = (v: number | null) =>
  v === null
    ? '—'
    : v < 10
      ? v + 'ms'
      : v >= 60000
        ? Math.floor(v / 60000) + 'm ' + Math.floor((v % 60000) / 1000) + 's'
        : (v / 1000).toFixed(2) + 's'
export const isTool = (e: Execution) => e.kind !== 'agent' && e.kind !== 'lifecycle'
export const failed = (e: Execution) => e.state === 'failed'
export const color = (e: Execution) => (e.state !== 'ok' ? 'failed' : e.kind)
export const latest = (xs: Execution[]) => xs.find(isTool) || xs[0]
export function tokenStats(tokens: Tokens[]) {
  let input = 0,
    output = 0,
    cached = 0
  for (const t of tokens) {
    input += t.input
    output += t.output
    cached += t.cached
  }
  return {
    input,
    output,
    total: input + output,
    ratio: input ? Math.min(100, Math.round((100 * cached) / input)) : null,
  }
}
export function windowData(m: MonitorData, start: number) {
  const events = m.events.filter((e) => e.at >= start)
  const tokens = m.tokens.filter((t) => t.at >= start)
  const agents = m.agents.filter((a) => a.last >= start || a.state === 'running')
  const tools = events.filter(isTool),
    errors = tools.filter(failed)
  const files = new Map<string, { change: FileDelta; event: Execution; count: number }>()
  for (const e of events) {
    if (e.state !== 'ok') continue
    for (const change of e.files) {
      const found = files.get(change.path)
      if (found) found.count++
      else files.set(change.path, { change, event: e, count: 1 })
    }
  }
  return { agents, events, tools, errors, files, tokens, usage: tokenStats(tokens), start }
}
export type WindowData = ReturnType<typeof windowData>
