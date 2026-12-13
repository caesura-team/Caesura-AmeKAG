import { useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode, type RefObject } from 'react'
import type { DebugVisual, StageAction, StageActor, StageChanges, StageProps } from './stageTypes'
import { StageGraph, StageTimeline } from './stageTracks'
import './stage.css'

const reasons = new Map([
  ['entry', '入口'], ['step', '单步'], ['breakpoint', '断点'], ['pause', '暂停'],
  ['data breakpoint', '数据断点'], ['exception', '指令异常'],
])

interface PanelProps {
  visual: DebugVisual
  locked: boolean
  send: StageProps['onAction']
}

type Location = Pick<StageActor, 'x' | 'y'>
type Gesture = Location & { pointerId: number; moved: boolean }
const clamped = (n: number, size: number) => Math.min(size - 1, Math.max(0, Math.round(n)))

function ActorPin({ actor, chosen, focus, image, visual, send, locked }: PanelProps & {
  actor: StageActor
  chosen: boolean
  focus: () => void
  image: RefObject<HTMLImageElement>
}) {
  const editable = actor.editable && !locked && visual.reason !== 'exception'
  const start = useRef<Gesture>()
  const suppress = useRef(false)
  const [offset, setOffset] = useState<Location>()
  const { x, y } = offset ?? actor

  function destination(event: PointerEvent) {
    const drag = start.current
    if (!drag || drag.pointerId !== event.pointerId || !editable || !image.current) return
    const rect = image.current.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    if (!drag.moved && Math.hypot(dx, dy) < 3) return
    drag.moved = true
    return {
      x: clamped(actor.x + dx * visual.width / rect.width, visual.width),
      y: clamped(actor.y + dy * visual.height / rect.height, visual.height),
    }
  }

  function cancel(event: PointerEvent) {
    if (start.current?.pointerId !== event.pointerId) return
    start.current = undefined
    setOffset(undefined)
  }
  const description = actor.name + ' · 图层 ' + actor.layer
  return (
    <button type="button" className="stage-pin" data-actor={actor.key}
      aria-label={(editable ? '移动 ' : '定位 ') + description}
      title={description + (editable ? ' · 拖动调整位置，方向键微调，按住 Shift 移动 10 像素' : '')}
      aria-pressed={chosen} data-dragging={!!offset}
      data-right={x / visual.width > 0.72} data-bottom={y / visual.height > 0.8}
      data-editable={editable}
      style={{ left: (x / visual.width * 100) + '%', top: (y / visual.height * 100) + '%' }}
      onPointerDown={event => {
        if (event.button !== 0 || start.current) return
        suppress.current = false
        if (!editable) return
        event.currentTarget.setPointerCapture(event.pointerId)
        start.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, moved: false }
      }}
      onPointerMove={event => {
        const next = destination(event)
        if (next) setOffset(next)
      }}
      onPointerUp={event => {
        const next = destination(event)
        cancel(event)
        if (next) {
          suppress.current = true
          send({ action: 'adjust', revision: visual.revision, key: actor.key, changes: next })
        }
      }}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onClick={() => {
        if (!suppress.current) focus()
        suppress.current = false
      }}
      onKeyDown={event => {
        suppress.current = false
        if (!editable || event.altKey || event.metaKey || event.ctrlKey || event.repeat) return
        const dx = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft')
        const dy = Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp')
        if (!dx && !dy) return
        event.preventDefault()
        const step = event.shiftKey ? 10 : 1
        send({ action: 'adjust', revision: visual.revision, key: actor.key, changes: {
          x: clamped(x + dx * step, visual.width), y: clamped(y + dy * step, visual.height),
        } })
      }}>
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor">
        <path d="M6 0v12M0 6h12M4 2l2-2 2 2M4 10l2 2 2-2M2 4L0 6l2 2M10 4l2 2-2 2" />
      </svg>
      <span>{offset ? x + ' , ' + y : actor.name}</span>
    </button>
  )
}

function Picture({ visual, send, locked, png, chosen, select, ready, onLoad, failed }: PanelProps & {
  png?: string
  chosen?: StageActor
  select: (actor: StageActor) => void
  ready: boolean
  failed: boolean
  onLoad: (ok: boolean) => void
}) {
  const image = useRef<HTMLImageElement>(null)
  const [sent, setSent] = useState<number>()
  const usable = ready && !locked && visual.waiting && !visual.running && sent !== visual.revision
  function input(x: number, y: number) {
    if (!usable || !Number.isInteger(x) || !Number.isInteger(y) ||
        x < 0 || x >= visual.width || y < 0 || y >= visual.height) return
    setSent(visual.revision)
    send({ action: 'input', revision: visual.revision, x, y })
  }
  const showPins = ready && !visual.waiting && !visual.running && !locked
  return (
    <div className="stage-viewport">
      <div className="studio-stage-frame">
        <button type="button" className="stage-screen" aria-label="调试画面" aria-disabled={!usable}
          tabIndex={visual.waiting ? 0 : -1}
          onClick={event => {
            const rect = image.current?.getBoundingClientRect()
            if (!rect?.width || !rect.height) return
            input(Math.floor((event.clientX - rect.left) * visual.width / rect.width),
              Math.floor((event.clientY - rect.top) * visual.height / rect.height))
          }}
          onKeyDown={event => {
            if (![' ', 'Enter'].includes(event.key)) return
            event.preventDefault()
            if (!event.repeat && !event.nativeEvent.isComposing && !event.ctrlKey && !event.altKey && !event.metaKey) {
              input(Math.floor(visual.width / 2), Math.floor(visual.height / 2))
            }
          }}>
          {png && !failed && <img ref={image} key={visual.revision} alt="原生调试画面" draggable={false}
            src={'data:image/png;base64,' + png} onLoad={() => onLoad(true)} onError={() => onLoad(false)} />}
          {(!png || failed) && <span>{failed ? '无法显示引擎画面' : '正在获取画面…'}</span>}
        </button>
        {showPins && visual.actors.map(actor =>
          actor.visible && actor.x >= 0 && actor.x < visual.width && actor.y >= 0 && actor.y < visual.height &&
          <ActorPin key={actor.key + ':' + visual.revision} actor={actor} image={image}
            visual={visual} chosen={chosen === actor} focus={() => select(actor)} locked={locked} send={send} />)}
      </div>
    </div>
  )
}

const fields = [
  ['x', 'X', -16384, 16384],
  ['y', 'Y', -16384, 16384],
  ['z', 'Z', -999, 999],
  ['opacity', '不透明度', 0, 255],
] as const

function Properties({ actor, changes, editable }: {
  actor: StageActor
  changes: (fields: StageChanges) => void
  editable: boolean
}) {
  const [error, setError] = useState('')
  return (
    <>
      <div className="stage-fields">
        {fields.map(([name, title, min, max]) => (
          <label key={name}>
            {title}
            <input type="number" name={name} min={min} max={max} step={1} required disabled={!editable}
              defaultValue={actor[name]} onInput={() => setError('')}
              onBlur={event => {
                const field = event.currentTarget
                const value = field.valueAsNumber
                field.value = String(actor[name])
                if (!editable) return
                if (!Number.isInteger(value) || value < min || value > max) {
                  setError(title + ' 请输入 ' + min + ' 至 ' + max + ' 的整数。')
                } else if (value !== actor[name]) {
                  setError('')
                  changes({ [name]: value })
                }
              }}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return
                if (event.key === 'Escape') {
                  event.currentTarget.value = String(actor[name])
                  setError('')
                  event.stopPropagation()
                }
                if (event.key === 'Enter') {
                  event.preventDefault()
                  event.currentTarget.blur()
                }
              }} />
          </label>
        ))}
        <button type="button" disabled={!editable} onClick={() => changes({ visible: !actor.visible })}
          aria-label={actor.visible ? '隐藏立绘' : '显示立绘'}>
          {actor.visible ? '隐藏' : '显示'}
        </button>
      </div>
      {error && <p className="stage-error" role="alert">{error}</p>}
    </>
  )
}

function StageSection({ name, detail, children }: { name: string; detail?: string; children: ReactNode }) {
  const [expanded, setExpanded] = useState(true)
  return (
    <section className="stage-section" aria-label={name}>
      <h3>
        <button type="button" className="stage-section-heading" aria-expanded={expanded}
          aria-label={name} onClick={() => setExpanded(!expanded)}>
          <svg width="12" height="12" viewBox="0 0 12 12" stroke="currentColor" fill="none" aria-hidden="true">
            <path d={expanded ? 'M2 4l4 4 4-4' : 'M4 2l4 4-4 4'} />
          </svg>
          {name}<span title={detail}>{detail}</span>
        </button>
      </h3>
      {expanded && children}
    </section>
  )
}

export function Stage({ visual, png, busy, onAction }: StageProps) {
  const [layer, setLayer] = useState<string>()
  const [frame, setFrame] = useState<{ revision: number; png?: string; ready: boolean }>()
  const selected = visual?.actors.find(a => a.key === visual.selected)
  const cue = visual?.cues.find(c => c.key === visual.selected) ?? visual?.cues.find(c => c.current)
  const requestedLayer = selected?.layer ?? cue?.layer
  useLayoutEffect(() => {
    if (requestedLayer !== undefined) setLayer(requestedLayer)
  }, [requestedLayer, visual?.revision])
  if (!visual) {
    return <div className="studio-stage stage-placeholder" role="status">正在同步调试画面…</div>
  }
  const shown = frame?.revision === visual.revision && frame.png === png
  const ready = shown && frame.ready
  const chosen = visual.actors.find(a => a.layer === layer) ?? visual.actors.at(-1)
  const paused = !visual.running && !visual.waiting && visual.reason !== 'exception'
  const editable = !!chosen?.editable && paused && ready && !busy
  const stateLabel = visual.running ? '运行中' : visual.waiting ? '等待输入' : reasons.get(visual.reason ?? '') ?? '暂停'
  const source = visual.file ? visual.file + (visual.current.line ? ' · L' + visual.current.line +
    (visual.current.column && visual.current.column > 1 ? ':' + visual.current.column : '') : '') : '未映射剧本'
  const origin = chosen?.line && chosen.source ? chosen.source + ' · L' + chosen.line : undefined
  const size = chosen?.w && chosen.h ? chosen.w + ' × ' + chosen.h : ''
  const move = chosen?.placementCommand === 'csl'
  const changed = chosen?.changed?.filter(field => !move || field !== 'z')
  const blocked = !origin || chosen?.placementBlocked
  const canApply = editable && !blocked && (!changed || changed.length !== 0)
  const hint = blocked ? '没有可安全写入的来源指令' :
    changed?.length === 0 ? '尚无可写入的位置调整' : '预览并写入 ' + origin
  const mode = !editable ? '只读' : move ? 'Z 仅预览' : blocked ? '仅预览' : '可调整'
  function send(action: StageAction) {
    if (!busy) onAction(action)
  }
  function select(actor: StageActor) {
    setLayer(actor.layer)
    if (actor.line) send({ action: 'reveal', key: actor.key, revision: visual!.revision })
  }
  return (
    <section className="studio-stage" data-revision={visual.revision} data-line={visual.current.line}
      aria-label="调试舞台" aria-busy={busy}>
      <header className="stage-heading">
        <span data-mode={visual.running ? 'running' : visual.waiting ? 'waiting' : visual.reason}>{stateLabel}</span>
        <button type="button" aria-label="定位执行位置" title={source}
          disabled={busy || !visual.current.line} onClick={() => send({ action: 'reveal', key: visual.current.key, revision: visual.revision })}>
          {source}
        </button>
        <code title={visual.current.cmd}>[{visual.current.cmd}]</code>
      </header>
      <Picture chosen={chosen} visual={visual} png={png} select={select} locked={busy} send={send}
        ready={ready} failed={shown && !frame.ready} onLoad={ok => setFrame({ revision: visual.revision, png, ready: ok })} />
      <div className="stage-caption">
        <span>{visual.waiting ? '点击画面选择 · 空格或回车继续' :
          editable ? '拖动定位点或输入数值调整立绘' : visual.running ? '运行时采样' : '使用调试工具栏继续执行'}</span>
        <span>{visual.width} × {visual.height}</span>
      </div>
      <StageSection name="剧情节点" detail={visual.current.label ?? '入口'}>
        <StageGraph visual={visual} locked={busy} send={send} />
      </StageSection>
      <StageSection name="演出时间轴" detail={cue?.detail || (cue ? '[' + cue.cmd + ']' : undefined)}>
        <StageTimeline visual={visual} locked={busy} send={send} />
      </StageSection>
      <StageSection name="立绘属性" detail={[size, mode].filter(Boolean).join(' · ')}>
        {chosen ? (
          <div className="stage-inspector">
            <div className="stage-actors">
              {visual.actors.map(actor => (
                <button type="button" data-layer={actor.layer} key={actor.key} aria-pressed={actor === chosen}
                  aria-label={'检查 ' + actor.name + ' · 图层 ' + actor.layer} disabled={busy}
                  onClick={() => select(actor)} title={actor.file}>
                  <span>{actor.name}</span><code>{actor.layer}</code>
                </button>
              ))}
            </div>
            <Properties key={visual.revision + ':' + chosen.key} actor={chosen} editable={editable}
              changes={changes => send({ action: 'adjust', key: chosen.key, revision: visual.revision, changes })} />
            <div className="stage-origin">
              <button type="button" className="stage-locate" disabled={busy || !chosen.line}
                title={origin ? origin + ' · ' + chosen.file : chosen.file} aria-label="定位立绘来源" onClick={() => select(chosen)}>
                {chosen.line && <code>L{chosen.line}</code>}<span>{chosen.file || chosen.name}</span>
              </button>
              <button type="button" className="studio-stage-apply" disabled={!canApply}
                title={hint}
                onClick={() => send({ action: 'apply', key: chosen.key, revision: visual.revision })}>写回剧本</button>
            </div>
          </div>
        ) : <p className="stage-empty">当前画面没有立绘</p>}
      </StageSection>
    </section>
  )
}
