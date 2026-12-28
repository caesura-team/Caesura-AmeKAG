import { useCallback, useEffect, useRef, useState } from 'react'
import { request, type StudioBridge, type ToolGroup, type ToolIssue, type ToolReport } from '../bridge'
import { Glyph } from './Symbol'

const labels: Record<ToolGroup, [string, string]> = {
  workspace: ['打开工程与写作', '引擎与运行库可用，可打开和保存本地剧本。'],
  native: ['本机预览与导出', '模板、Python、Lua 与本机导出脚本已通过检查。'],
  web: ['Web 导出', 'Node.js 与离线播放器已通过检查。'],
  debug: ['源码调试', '调试器与随包语言服务已通过检查。'],
  terminal: ['本地终端', '终端组件已通过检查。启动 Shell 前仍需确认。'],
  git: ['Git 版本管理', '已找到本机 Git。请在独立 Git 仓库中使用版本管理。'],
}
const groups = Object.keys(labels) as ToolGroup[]
const components: Record<ToolIssue['component'], string> = {
  manifest: '工具清单', studio: 'Studio', engine: '引擎', runtime: '运行库', lua: 'Lua', python: 'Python',
  node: 'Node.js', scripts: '脚本', templates: '工程模板', web: 'Web 播放器', debug: '调试组件', terminal: '终端组件', git: 'Git',
}
const reasons: Record<ToolIssue['code'], string> = {
  MISSING: '未找到', CHANGED: '未通过校验', INVALID: '内容不完整', ARCHITECTURE: '架构不匹配',
  VERSION: '版本不兼容', PROTOCOL: '协议不兼容', PLATFORM: '平台不匹配', UNREADABLE: '无法读取', NOT_BUNDLED: '未随包提供',
}
const platforms = { 'windows-x64': 'Windows x64', 'linux-x64': 'Linux x64', 'macos-arm64': 'macOS arm64', unsupported: '不支持的平台' }
export function hostLabel(report: ToolReport) {
  return platforms[report.platform]
}

export function useToolCheck(bridge: StudioBridge) {
  const [report, setReport] = useState<ToolReport>()
  const [failed, setFailed] = useState(false)
  const [checking, setChecking] = useState(!!bridge.toolReport)
  const owner = useRef(0)
  const inspect = useCallback(async (refresh = false) => {
    const id = ++owner.current
    if (!bridge.toolReport) { setChecking(false); return }
    setChecking(true)
    const result = await request(() => bridge.toolReport!(refresh))
    if (owner.current !== id) return
    setReport(result.ok ? result.value : undefined)
    setFailed(!result.ok)
    setChecking(false)
  }, [bridge])
  useEffect(() => {
    void inspect()
    return () => { ++owner.current }
  }, [inspect])
  const available = (group: ToolGroup) => !bridge.toolReport ||
    !!report && !checking && !failed && !report.checks[group].length
  return { report, failed, checking, available, inspect }
}

export type ToolState = ReturnType<typeof useToolCheck>

function fix(issues: ToolIssue[], key: ToolGroup) {
  if (key === 'git') return '可以正常写作。如需版本管理，请安装 Git 并重新检查。'
  if (issues.some(issue => issue.code === 'ARCHITECTURE' || issue.code === 'PLATFORM')) {
    return '请选择适合当前系统与处理器的 Studio 安装包。'
  }
  if (issues.some(issue => issue.code === 'UNREADABLE')) return '请检查安装目录的读取权限后重试。'
  return '请重新安装完整的 Studio 作者包。'
}

export function useToolDialog() {
  const windowRef = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = windowRef.current!
    const prior = document.activeElement
    if (dialog.showModal) dialog.showModal()
    else dialog.setAttribute('open', '')
    return () => {
      dialog.close?.()
      if (prior instanceof HTMLElement && prior.isConnected) prior.focus()
    }
  }, [])
  return windowRef
}

export function ToolDialog({ tools, bridge, close, connect }: {
  tools: ToolState; bridge: StudioBridge; close: () => void; connect?: () => void
}) {
  const { report, checking, failed, inspect } = tools
  const windowRef = useToolDialog()
  const [expanded, setExpanded] = useState<ToolGroup>()
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  useEffect(() => {
    setExpanded(report && (groups.find(key => key !== 'git' && report.checks[key].length > 0) ??
      groups.find(key => report.checks[key].length > 0)))
  }, [report])
  async function save() {
    if (saving || !bridge.exportDiagnostics) return
    setSaving(true)
    setMessage('')
    const result = await request(bridge.exportDiagnostics)
    setSaving(false)
    setMessage(result.ok ? result.value ? '诊断已导出' : '' : '导出失败。请选择可写目录中的新文件名。')
  }
  return <dialog ref={windowRef} role="dialog" aria-modal="true" aria-labelledby="studio-check-title"
    className="studio-check-dialog" onCancel={event => { event.preventDefault(); close() }}
    onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); close() } }}>
    <div className="studio-check-head">
      <Glyph name="tool" size={34} />
      <div>
        <h2 id="studio-check-title">工具体检</h2>
        {report && <p>Studio {report.studioVersion}　/　引擎 {report.engineVersion ?? '未知'}　/　{hostLabel(report)}</p>}
      </div>
      <button type="button" onClick={close} aria-label="关闭工具体检"><Glyph name="close" /></button>
    </div>
    <div className="studio-check-rows" aria-busy={checking}>
      {checking && <p role="status">正在检查本机工具…</p>}
      {!checking && failed && <p role="alert">无法完成体检。请检查安装目录后重试。</p>}
      {!checking && report && groups.map(key => {
        const issues = report.checks[key]
        const bad = issues.length > 0
        const open = expanded === key
        const optional = key === 'git' || issues.some(item => item.code === 'NOT_BUNDLED')
        return <section key={key} data-level={bad ? optional ? 'optional' : 'error' : 'ok'}>
          <button type="button" aria-expanded={open} aria-controls={'check-' + key} onClick={() => setExpanded(open ? undefined : key)}>
            <Glyph name={bad ? optional ? 'unknown' : 'warning' : 'check'} size={24} />
            <strong>{labels[key][0]}</strong>
            <span>{bad ? optional ? '未安装' : '需修复' : '可用'}</span>
            <Glyph name="down" size={17} />
          </button>
          <div id={'check-' + key} hidden={!open}>
            {bad && issues.map(item => <div key={item.component + item.code}>{components[item.component]} {reasons[item.code]}</div>)}
            <div>{bad ? fix(issues, key) : labels[key][1]}</div>
          </div>
        </section>
      })}
    </div>
    <footer>
      <span role="status">{message || '诊断不含工程内容或本机路径'}</span>
      {connect && <button type="button" disabled={saving || checking} onClick={connect} aria-label="连接 AI 助手 · MCP">
        <Glyph name="command" size={18} />连接 AI 助手</button>}
      {bridge.exportDiagnostics && <button type="button" disabled={saving || checking || !report} onClick={() => void save()}>
        <Glyph name="download" size={18} />{saving ? '导出中…' : '导出诊断'}</button>}
      <button className="studio-primary" type="button" disabled={saving || checking} onClick={() => {
        setMessage('')
        void inspect(true)
      }}><Glyph name="refresh" size={18} />重新检查</button>
    </footer>
  </dialog>
}
