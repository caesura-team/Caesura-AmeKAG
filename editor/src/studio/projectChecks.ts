import { useEffect, useRef, useState } from 'react'
import { request, type StudioBridge, type StudioCheckReport, type StudioCheckTarget } from './bridge'
import type { useStudioWorkspace } from './workspace'
import type { ConsoleItem } from './debug/types'

type Workspace = ReturnType<typeof useStudioWorkspace>
type Run = { pending: true } | { pending: false; error: string } | { pending: false; report: StudioCheckReport }
type Reports = Partial<Record<StudioCheckTarget, Run>>

export const checkLabels = { native: '本机游戏', web: 'Web 游戏' }
export const targets = ['native', 'web'] as const

/** Retain the last saved-project result separately from live buffer diagnostics. */
export function useProjectChecks(bridge: StudioBridge, workspace: Workspace, log: (row: ConsoleItem) => void) {
  const [reports, change] = useState<Reports>({})
  const owners = useRef<Partial<Record<StudioCheckTarget, symbol>>>({})
  const sessionId = workspace.state.project?.sessionId
  useEffect(() => {
    change({})
    return () => { owners.current = {} }
  }, [sessionId])

  async function run(target: StudioCheckTarget) {
    const check = bridge.checkProject
    const { files, project, busy, switchRequest } = workspace.live.current
    if (!check || !sessionId || sessionId !== project?.sessionId || owners.current[target]) return
    if (busy || switchRequest || files.some(file => file.saving || workspace.dirty(file) || file.conflict || file.draft)) return
    const ticket = owners.current[target] = Symbol(target)
    const label = checkLabels[target]
    change(previous => ({ ...previous, [target]: { pending: true } }))
    log({ type: 'task', text: '正在检查已保存的工程 · ' + label })
    const reply = await request(() => check(sessionId, target))
    if (owners.current[target] !== ticket || workspace.live.current.project?.sessionId !== sessionId) return
    delete owners.current[target]
    if (!reply.ok || reply.value.target !== target) {
      const error = reply.ok ? '收到其他目标的检查结果，请重新检查。' : reply.error.message
      change(previous => ({ ...previous, [target]: { pending: false, error } }))
      log({ type: 'error', text: label + ' · ' + error })
      return
    }
    const report = reply.value
    change(previous => ({ ...previous, [target]: { pending: false, report } }))
    for (const issue of report.diagnostics.slice(0, 40)) {
      log({ type: issue.severity === 'error' ? 'error' : 'message', text: label + ' · ' + issue.code + ' · ' + issue.message,
        location: issue.path && project.documents.includes(issue.path)
          ? { path: issue.path, line: issue.line ?? 1, column: issue.column ?? 1 } : undefined })
    }
    log({ type: report.passed ? 'task' : 'error', text: label + (report.passed ? '检查通过' : '检查未通过') +
      ' · ' + report.diagnostics.length + ' 条诊断' + (report.diagnostics.length > 40 ? '，完整结果请查看问题面板。' : '') })
  }

  const issues = targets.flatMap(origin => {
    const entry = reports[origin]
    return entry && 'report' in entry ? entry.report.diagnostics.map(issue => ({ ...issue, origin })) : []
  })
  return { reports, issues, run }
}

export type ProjectChecks = ReturnType<typeof useProjectChecks>
