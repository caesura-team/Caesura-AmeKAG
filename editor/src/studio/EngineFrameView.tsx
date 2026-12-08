import { useEffect, useRef, useState } from 'react'
import { request, type StudioBridge, type StudioFrame } from './bridge'
import { frameMarkers, markerEdits, type FrameMarker, type FrameSource } from './frameEdits'
import type { PositionedEdit } from './positionedEdits'

export function EngineFrameView({ bridge, sessionId, source, onChangeSource, onClose }: {
  bridge: StudioBridge
  sessionId: string
  source?: FrameSource
  onChangeSource?: (source: FrameSource, edits: PositionedEdit[]) => void
  onClose: () => void
}) {
  const [version, setVersion] = useState(0)
  const [loading, setLoading] = useState(true)
  const [frame, setFrame] = useState<StudioFrame>()
  const [error, setError] = useState<string>()
  const [stopAt, setStopAt] = useState('')
  const [markers, setMarkers] = useState<{ frameId: string; items: FrameMarker[] }>()
  const image = useRef<HTMLImageElement>(null)
  const drag = useRef<{ x: number; y: number }>()
  const [offset, setOffset] = useState<{ index: number; dx: number; dy: number }>()
  const path = source?.path
  const text = source?.text
  const revision = source?.revision

  useEffect(() => {
    const capture = bridge.previewFrame
    if (!capture) return
    let superseded = false
    void request(() => capture(sessionId)).then((result) => {
      if (superseded) return
      setLoading(false)
      if (result.ok) {
        setFrame(result.value)
        setError(undefined)
      } else {
        setFrame(undefined)
        setError(result.error.message)
      }
    })
    return () => { superseded = true }
  }, [bridge, sessionId, version])

  useEffect(() => {
    const inspect = bridge.sceneBoundaries
    if (!frame?.anchors?.length || !inspect || !path || text === undefined || !revision ||
        frame.source !== path || frame.revision !== revision) return
    let superseded = false
    void request(() => inspect(sessionId, { path, text })).then(result => {
      if (!superseded && result.ok) {
        setMarkers({ frameId: frame.frameId, items: frameMarkers(frame, { path, text, revision }, result.value) })
      }
    })
    return () => { superseded = true }
  }, [bridge, frame, sessionId, path, text, revision])

  const editable = onChangeSource && frame && source && frame.source === source.path &&
    frame.revision === source.revision && markers?.frameId === frame.frameId ? markers.items : []

  function apply(marker: FrameMarker, dx: number, dy: number) {
    if (!frame || !source || !image.current || !editable.includes(marker)) return
    try {
      const edits = markerEdits(marker, frame, image.current.getBoundingClientRect(), dx, dy)
      if (edits.length) onChangeSource?.(source, edits)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '调整位置失败。')
    }
  }

  async function replay(input: { x: number; y: number } | { stopAt: number }) {
    if (!frame || !bridge.previewFrame || loading) return
    setLoading(true)
    const result = await request(() => bridge.previewFrame!(sessionId, { frameId: frame.frameId, ...input }))
    setLoading(false)
    if (result.ok) {
      setFrame(result.value)
      setError(undefined)
    } else setError(result.error.message)
  }

  async function advance(clientX: number, clientY: number) {
    if (!frame?.logicalWidth || !frame.logicalHeight || frame.pausedAt || !image.current || loading) return
    const rect = image.current.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    const x = Math.floor((clientX - rect.left) * frame.logicalWidth / rect.width)
    const y = Math.floor((clientY - rect.top) * frame.logicalHeight / rect.height)
    await replay({ x, y })
  }

  return (
    <div className="studio-dialog-backdrop">
      <section className="studio-dialog studio-frame" role="dialog" aria-modal="true" aria-labelledby="studio-frame-title"
        onKeyDown={(event) => { if (event.key === 'Escape') onClose() }}>
        <header>
          <h2 id="studio-frame-title">引擎画面</h2>
          <div className="studio-dialog-actions">
            <button type="button" disabled={loading} onClick={() => { setLoading(true); setVersion((value) => value + 1) }}>从头预览</button>
            <button type="button" autoFocus onClick={onClose}>返回编辑器</button>
          </div>
        </header>
        {frame?.logicalWidth && <form className="studio-frame-breakpoint" onSubmit={event => {
          event.preventDefault()
          const requested = Number(stopAt)
          if (Number.isInteger(requested) && requested > 0 && requested <= 65535) void replay({ stopAt: requested })
        }}>
          <label>断点指令序号 <input type="number" min={1} max={65535} required value={stopAt}
            onChange={event => setStopAt(event.target.value)} /></label>
          <button type="submit" disabled={loading || !stopAt}>重放到断点</button>
        </form>}
        {loading ? <p role="status">正在采集引擎画面…</p> : error ? <p role="alert" className="studio-error">{error}</p> : frame && (
          <figure>
            <div className="studio-frame-stage">
              <img ref={image} src={'data:image/png;base64,' + frame.png} width={frame.width} height={frame.height}
                alt="引擎当前画面" onClick={event => void advance(event.clientX, event.clientY)} />
              {editable.map(marker => {
                const moving = offset?.index === marker.tokenIndex ? offset : undefined
                return <button key={marker.tokenIndex} type="button" className="studio-frame-anchor"
                  aria-label={`移动 ${marker.name}`}
                  style={{ left: `${marker.x / frame.logicalWidth! * 100}%`,
                    top: `${marker.y / frame.logicalHeight! * 100}%`,
                    transform: `translate(${moving?.dx ?? 0}px, ${moving?.dy ?? 0}px)` }}
                  onPointerDown={event => {
                    if (event.button !== 0) return
                    event.currentTarget.setPointerCapture(event.pointerId)
                    drag.current = { x: event.clientX, y: event.clientY }
                  }}
                  onPointerMove={event => {
                    if (drag.current) setOffset({ index: marker.tokenIndex, dx: event.clientX - drag.current.x, dy: event.clientY - drag.current.y })
                  }}
                  onPointerUp={event => {
                    const start = drag.current
                    drag.current = undefined
                    setOffset(undefined)
                    if (start) apply(marker, event.clientX - start.x, event.clientY - start.y)
                  }}
                  onLostPointerCapture={() => { drag.current = undefined; setOffset(undefined) }}
                >{marker.name}</button>
              })}
            </div>
            <figcaption title={frame.frameId}>
              <span>{frame.scene || '入口场景'}</span>
              <span>运行位置 {frame.tokenIndex}</span>
              {!!frame.pausedAt && <span>已暂停在指令 {frame.pausedAt}</span>}
              {!!frame.requestedStop && !frame.pausedAt && <span>当前路线未到达指令 {frame.requestedStop}</span>}
              <span>{frame.width} × {frame.height}</span>
            </figcaption>
          </figure>
        )}
      </section>
    </div>
  )
}
