import { useEffect, useRef, useState } from 'react'
import { mcpClients, request, type McpClient, type StudioBridge, type StudioWorkspace } from '../bridge'
import { Glyph } from './Symbol'
import { useToolDialog } from './ToolCheck'

type Props = { bridge: StudioBridge; project: StudioWorkspace; close: () => void }

export function McpDialog({ bridge, project, close }: Props) {
  const dialog = useToolDialog()
  const [client, setClient] = useState<McpClient>('codex')
  const [edit, setEdit] = useState(false)
  const blocked = !!project.recovery?.blocked
  const writable = edit && !blocked
  return <dialog ref={dialog} className="studio-check-dialog studio-mcp" role="dialog" aria-modal="true"
    aria-labelledby="mcp-title" onCancel={event => { event.preventDefault(); close() }}
    onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); close() } }}>
    <div className="studio-check-head">
      <Glyph name="command" size={30} />
      <div><h2 id="mcp-title">连接 AI 助手 · MCP</h2><p title={project.root}>{project.name}</p></div>
      <button type="button" onClick={close} aria-label="关闭 MCP 配置"><Glyph name="close" /></button>
    </div>
    <div className="studio-mcp-options">
      <label>客户端<select aria-label="客户端" value={client} onChange={event => {
        setEdit(false)
        setClient(event.target.value as McpClient)
      }}>
        {Object.entries(mcpClients).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      <label>访问权限<select aria-label="访问权限" disabled={blocked} value={writable ? 'write' : 'read'}
        onChange={event => setEdit(event.target.value === 'write')}>
        <option value="read">只读（默认）</option>
        <option value="write">允许编辑 .Ksn</option>
      </select></label>
    </div>
    <p className="studio-mcp-access" data-write={writable}>
      {blocked ? '工程正在恢复，目前只提供只读配置。' : writable
        ? '允许助手在当前工程中新建和修改 .Ksn 文件。助手看不到未保存的更改。'
        : '助手可读取当前工程已保存的剧本和素材清单，不能改写文件。'}
    </p>
    <McpText key={client + ':' + writable} bridge={bridge} sessionId={project.sessionId}
      client={client} writable={writable} />
  </dialog>
}

// Remount on every client or permission change. Never show or copy a
// previous configuration while its replacement is still being requested.
function McpText({ bridge, sessionId, client, writable }: {
  bridge: StudioBridge; sessionId: string; client: McpClient; writable: boolean
}) {
  const snippet = useRef<HTMLTextAreaElement>(null)
  const [attempt, setAttempt] = useState(0)
  const [text, setText] = useState<string | null>()
  const [message, setMessage] = useState('')
  useEffect(() => {
    let current = true
    void request(() => bridge.mcpConfig!(sessionId, client, writable)).then(result => {
      if (current) setText(result.ok && result.value ? result.value : null)
    })
    return () => { current = false }
  }, [bridge, sessionId, client, writable, attempt])

  async function copy() {
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      setMessage('配置已复制')
    } catch {
      snippet.current?.focus()
      snippet.current?.select()
      setMessage('已选中配置，按 ' + (bridge.authorPlatform === 'darwin' ? '⌘C' : 'Ctrl+C') + ' 复制')
    }
  }

  if (text === null) return <footer>
    <span role="alert">未能生成配置。请检查随附工具和工程位置。</span>
    <button type="button" onClick={() => { setText(undefined); setAttempt(value => value + 1) }}>重试</button>
  </footer>

  return <>
    <div className="studio-mcp-format">{client === 'codex' ? 'TOML' : 'JSON'} · 复制后合并到客户端的 MCP 设置</div>
    <textarea ref={snippet} aria-label="MCP 配置" readOnly spellCheck={false} aria-busy={!text}
      placeholder="正在生成配置…" value={text ?? ''} />
    <footer>
      <span role="status">{message || '配置含本机路径。Studio 不会修改客户端设置。'}</span>
      <button type="button" className="studio-primary" disabled={!text} onClick={() => void copy()}>
        <Glyph name="copy" size={18} />复制配置</button>
    </footer>
  </>
}
