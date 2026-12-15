import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { useStudioWorkspace } from './workspace'
import './editorGroups.css'

export type EditorGroup = 1 | 2
type Workspace = ReturnType<typeof useStudioWorkspace>
type Split = { session: string; selected: EditorGroup; peer: string }
const constrain = (percent: number) => Math.max(25, Math.min(75, Math.round(percent)))
const storageKey = 'caesura.studio.split.ratio'

// The global tab strip owns the documents. A split only remembers which one
// remains in view when the focused editor navigates to another tab.
export function useEditorGroups(workspace: Workspace) {
  const { state, active, openDocument } = workspace
  const [split, setSplit] = useState<Split>()
  const session = state.project?.sessionId
  const blocked = !!(state.composing || state.switchRequest || state.reading || (state.busy && state.projectOperation !== 'preview'))
  const peer = split && session === split.session && active
    ? state.files.find(item => item.saved.path === split.peer) : undefined
  const selected = peer && split ? split.selected : 1
  useEffect(() => { if (split && !peer) setSplit(undefined) }, [peer, split])

  function select(group: EditorGroup) {
    if (!session || !peer || !active || selected === group || blocked) return
    setSplit({ session, peer: active.saved.path, selected: group })
    void openDocument(peer.saved.path)
  }
  return {
    selected,
    blocked,
    enabled: !!peer,
    files: [selected === 1 ? active : peer, selected === 1 ? peer : active],
    select,
    toggle() {
      if (peer) setSplit(undefined)
      else if (session && active) setSplit({ session, selected: 2, peer: active.saved.path })
    },
    reset: () => setSplit(undefined),
  }
}

export function EditorGroups({ groups, render, focus, dirty }: {
  groups: ReturnType<typeof useEditorGroups>
  render: (group: EditorGroup, file: Workspace['active']) => ReactNode
  focus: (group: EditorGroup) => void
  dirty: Workspace['dirty']
}) {
  const host = useRef<HTMLDivElement>(null)
  const pendingFocus = useRef<EditorGroup>()
  useEffect(() => {
    if (groups.blocked) return
    const pane = pendingFocus.current
    pendingFocus.current = undefined
    if (pane && host.current?.querySelector('[data-group="' + pane + '"]')?.contains(document.activeElement)) groups.select(pane)
  }, [groups])
  const [stacked, setStacked] = useState(false)
  const [ratio, setRatio] = useState(() => {
    try { return constrain(Number(localStorage.getItem(storageKey)) || 50) } catch { return 50 }
  })
  useEffect(() => {
    if (!groups.enabled || !host.current) return
    const root = host.current
    const measure = () => setStacked(root.clientWidth < 606)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    return () => observer.disconnect()
  }, [groups.enabled])
  function resize(value: number) {
    const percent = constrain(value)
    setRatio(percent)
    try { localStorage.setItem(storageKey, String(percent)) } catch { /* per-session setting */ }
  }
  function pane(group: EditorGroup) {
    const file = groups.files[group - 1]
    return <div className="studio-editor-group" data-group={group} data-current={group === groups.selected}
      onFocusCapture={() => {
        pendingFocus.current = groups.blocked ? group : undefined
        groups.select(group)
      }}>
      {groups.enabled && file && <button className="studio-group-title" type="button"
        title={file.saved.path} aria-label={'聚焦编辑器组 ' + group + ' ' + file.saved.path}
        onClick={() => focus(group)}>
        <span>{group}</span><code>{file.saved.path}</code>{dirty(file) && <i aria-label="本组有修改">●</i>}
      </button>}
      <div className="studio-editor">{render(group, file)}</div>
    </div>
  }
  return <div ref={host} className="studio-editor-groups" data-split={groups.enabled}
    data-stacked={stacked} style={{ '--studio-split': ratio + '%' } as CSSProperties}>
    {pane(1)}
    {groups.enabled && <>
      <div className="studio-group-divider" role="separator" tabIndex={0} aria-label="调整分栏比例"
        aria-orientation={stacked ? 'horizontal' : 'vertical'} aria-valuemin={25} aria-valuemax={75} aria-valuenow={ratio}
        onDoubleClick={() => resize(50)}
        onPointerDown={event => { if (!event.button) event.currentTarget.setPointerCapture(event.pointerId) }}
        onPointerMove={event => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId) || !host.current) return
          const box = host.current.getBoundingClientRect()
          const span = stacked ? box.height : box.width
          if (span) resize((stacked ? event.clientY - box.top : event.clientX - box.left) * 100 / span)
        }}
        onKeyDown={event => {
          const keys: Record<string, number> = { Home: 25, End: 75, ArrowLeft: ratio - 5,
            ArrowRight: ratio + 5, ArrowUp: ratio - 5, ArrowDown: ratio + 5 }
          if (!Object.hasOwn(keys, event.key)) return
          event.preventDefault()
          resize(keys[event.key])
        }} />
      {pane(2)}
    </>}
  </div>
}
