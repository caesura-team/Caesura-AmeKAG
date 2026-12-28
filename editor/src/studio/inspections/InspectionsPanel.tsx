import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { request, type StudioBridge, type StudioWorkspace } from '../bridge'
import type { InspectionCommand, InspectionReport, InspectionRule } from './types'
import './inspections.css'

const example = JSON.stringify({
  schema: 1, id: 'story.draft', name: '检查待补对白', api: { min: 1, max: 1 },
  capabilities: ['document.text.read'], extensions: ['.Ksn', '.ks'],
  check: { kind: 'literal', value: '待补' }, severity: 'warning', message: '请补写此句对白。',
}, null, 2)

const reasons: Record<NonNullable<InspectionRule['reason']>, string> = {
  CAPABILITY: '规则请求了不允许的能力。请移除后重新导入修正的规则。',
  INCOMPATIBLE: '规则需要其他版本的检查 API，请使用兼容版本。',
  UNSUPPORTED_RULE: '检查表达式或字段不受支持。请参考内置示例修正。',
  TIMEOUT: '运行超时，已停用。可在核对后手动恢复。',
  CRASHED: '进程异常退出，已停用。请检查工具安装后再恢复。',
  INVALID_REPLY: '检查结果无效，已停用。请核对规则后再恢复。',
}
const labels = { info: '提示', warning: '警告', error: '错误' }
type Draft = { path: string; text: string }
interface Props {
  bridge: StudioBridge
  project: StudioWorkspace
  document?: Draft | null
  onClose: () => void
  onReveal: (path: string, line: number, column: number) => void
}

export function InspectionsPanel(props: Props) {
  // The selected project owns local preferences, diagnostics and in-flight checks.
  return <ProjectChecks key={props.project.sessionId} {...props}/>
}

function ProjectChecks({ bridge, project, document: active, onClose, onReveal }: Props) {
  const [report, setReport] = useState<InspectionReport>()
  const [checked, setChecked] = useState<Draft>()
  const [busy, setBusy] = useState<InspectionCommand['action']>()
  const [message, setMessage] = useState('')
  const [editing, setEditing] = useState(false)
  const [json, setJson] = useState(example)
  const sequence = useRef(0)
  const running = useRef(false)
  const closeButton = useRef<HTMLButtonElement>(null)
  const { sessionId } = project
  const invoke = bridge.inspections

  const send = useCallback(async (command: InspectionCommand) => {
    if (!invoke) {
      setMessage('当前 Studio 不支持只读检查，请检查安装版本。')
      return
    }
    const version = ++sequence.current
    running.current = command.action === 'run'
    setBusy(command.action)
    setMessage('')
    const response = await request(() => invoke(sessionId, command))
    if (version !== sequence.current) return
    setBusy(undefined)
    running.current = false
    if (!response.ok) {
      setMessage(response.error.message)
      return
    }
    if (response.value.protocol !== 'Caesura.Studio.Inspections/1' || response.value.sessionId !== sessionId) {
      setMessage('检查结果来自其他工程或版本，已忽略。')
      return
    }
    if (command.action === 'add') {
      setEditing(false)
      setJson(example)
    }
    setChecked(command.action === 'run' ? { path: command.path, text: command.text } : undefined)
    setReport(response.value)
  }, [invoke, sessionId])

  useEffect(() => {
    const trigger = globalThis.document.activeElement
    closeButton.current?.focus()
    void send({ action: 'status' })
    return () => {
      sequence.current++
      if (running.current && invoke) void request(() => invoke(sessionId, { action: 'cancel' }))
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus()
    }
  }, [invoke, send, sessionId])

  const stale = !!checked && (checked.path !== active?.path || checked.text !== active?.text)
  const results = !stale && report?.document && report.document.path === active?.path ? report : undefined
  const hasFault = report?.rules.some(row => row.reason)
  const possible = !!active && !!report?.enabled && report.rules.some(
    rule => rule.enabled && rule.extensions.some(ext => active.path.toLowerCase().endsWith(ext.toLowerCase())))

  function keyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape') {
      event.stopPropagation()
      if (editing) setEditing(false)
      else onClose()
    }
    if (event.key !== 'Tab') return
    const focusable = event.currentTarget.querySelectorAll<HTMLElement>(
      'button:not(:disabled), textarea:not(:disabled), input:not(:disabled)')
    const start = focusable.item(0), end = focusable.item(focusable.length - 1)
    if ((event.shiftKey && event.target === start) || (!event.shiftKey && event.target === end)) {
      event.preventDefault()
      const next = event.shiftKey ? end : start
      next?.focus()
    }
  }

  async function loadFile(file?: File) {
    if (!file) return
    const stamp = ++sequence.current
    try {
      if (!file.name.toLowerCase().endsWith('.json') || file.size > 16 * 1024) throw new Error()
      const value = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      if (stamp !== sequence.current) return
      setJson(value)
      setMessage('')
    } catch {
      if (stamp === sequence.current) setMessage('请选择不超过 16 KiB 的 UTF-8 JSON 规则。')
    }
  }

  return <div className="studio-dialog-backdrop">
    <section className="studio-dialog studio-inspections" role="dialog" aria-modal="true"
      aria-labelledby="inspection-heading" onKeyDown={keyDown}>
      <header>
        <div>
          <h2 id="inspection-heading">只读检查</h2>
          <small>{project.name} · 诊断 API 1</small>
        </div>
        <button type="button" ref={closeButton} onClick={onClose}>返回文稿</button>
      </header>
      {message && <p role="alert" className="inspection-alert">{message}</p>}
      <div className="inspection-actions">
        <strong>{active?.path || '尚未打开文稿'}</strong>
        <button type="button" disabled={!report || (!!busy && busy !== 'run')}
          onClick={() => void send({ action: 'setAll', enabled: !report?.enabled })}>
          {report?.enabled === false ? '恢复检查' : '全部停用'}
        </button>
        <button type="button" className="inspection-run" disabled={!!busy || !possible}
          onClick={() => active && void send({ action: 'run', path: active.path, text: active.text })}>
          {busy === 'run' ? '检查中…' : '检查当前稿'}
        </button>
      </div>
      <div className="inspection-columns">
        <div className="inspection-rules">
          <div className="inspection-heading">
            <h3>本工程规则</h3>
            <button type="button" disabled={!report || !!busy} onClick={() => setEditing(!editing)}>
              {editing ? '收起' : '导入规则'}
            </button>
          </div>
          {editing && <form onSubmit={event => { event.preventDefault(); void send({ action: 'add', json }) }}>
            <p>参考示例直接编辑，或从本机选择 JSON 文件。只支持固定文字、行长和行尾空白。</p>
            <input aria-label="选择 JSON 规则文件" type="file" accept=".json,application/json"
              disabled={!!busy} onChange={event => {
                void loadFile(event.target.files?.[0])
                event.target.value = ''
              }}/>
            <textarea aria-label="规则 JSON" rows={10} spellCheck={false} disabled={!!busy} value={json}
              onChange={event => { sequence.current++; setJson(event.target.value) }}/>
            <button type="submit" disabled={!!busy || !json.trim()}>添加到本工程</button>
          </form>}
          <ul>
            {report?.rules.map(rule => <li key={rule.id}>
              <div className="inspection-rule">
                <label>
                  <input type="checkbox" checked={rule.enabled} disabled={!!busy || rule.blocked || !report.enabled}
                    onChange={() => void send({ action: 'enable', id: rule.id, enabled: !rule.enabled })}/>
                  <span>{rule.name}</span>
                </label>
                {!rule.builtIn && <button type="button" aria-label={'移除 ' + rule.name} disabled={!!busy}
                  onClick={() => void send({ action: 'remove', id: rule.id })}>移除</button>}
              </div>
              <small>{[rule.builtIn ? '内置' : rule.id, ...rule.extensions].join(' · ')}</small>
              {rule.reason && <p className="inspection-alert">{reasons[rule.reason]}</p>}
            </li>)}
          </ul>
        </div>
        <div className="inspection-results" aria-live="polite">
          <h3>检查结果</h3>
          {busy === 'run' ? <p>正在检查当前文稿…</p>
            : report?.enabled === false ? <p>本工程已停用全部规则。恢复后会保留各条规则原来的开关。</p>
            : stale ? <p>文稿已变化，请重新检查后定位。</p>
            : !active ? <p>请先打开一份 KAG 或 Lua 文稿。</p>
            : !possible ? <p>当前文稿没有可用规则。</p>
            : !results ? <p>检查包括尚未保存的内容，不会改写文件。</p>
            : <>
              <p>{'已完成 ' + results.checked + ' 条规则，找到 ' + results.diagnostics.length + ' 项。'}</p>
              {results.truncated && <p className="inspection-alert">已达到检查上限，结果可能不完整。</p>}
              {hasFault && <p className="inspection-alert">部分规则已停用，请查看左侧说明。</p>}
              <ol>
                {results.diagnostics.map((item, index) => <li key={index}>
                  <button type="button" disabled={!!busy} onClick={() => onReveal(item.path, item.line, item.column)}>
                    <small>{labels[item.severity]} · 第 {item.line} 行，第 {item.column} 列</small>
                    <span>{item.message}</span>
                    <small>{item.code}</small>
                  </button>
                </li>)}
              </ol>
            </>}
        </div>
      </div>
      <footer>检查仅在本机运行，只向规则提供当前文稿的文本。每次最多显示 200 项。</footer>
    </section>
  </div>
}
