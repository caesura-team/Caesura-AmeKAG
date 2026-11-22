import { useEffect, useState } from 'react'
import { request, type StudioBridge, type StudioFrame } from './bridge'

export function EngineFrameView({ bridge, sessionId, onClose }: {
  bridge: StudioBridge
  sessionId: string
  onClose: () => void
}) {
  const [version, setVersion] = useState(0)
  const [loading, setLoading] = useState(true)
  const [frame, setFrame] = useState<StudioFrame>()
  const [error, setError] = useState<string>()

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

  return (
    <div className="studio-dialog-backdrop">
      <section className="studio-dialog studio-frame" role="dialog" aria-modal="true" aria-labelledby="studio-frame-title"
        onKeyDown={(event) => { if (event.key === 'Escape') onClose() }}>
        <header>
          <h2 id="studio-frame-title">引擎画面</h2>
          <div className="studio-dialog-actions">
            <button type="button" disabled={loading} onClick={() => { setLoading(true); setVersion((value) => value + 1) }}>重新采集</button>
            <button type="button" autoFocus onClick={onClose}>返回编辑器</button>
          </div>
        </header>
        {loading ? <p role="status">正在采集引擎画面…</p> : error ? <p role="alert" className="studio-error">{error}</p> : frame && (
          <figure>
            <img src={'data:image/png;base64,' + frame.png} width={frame.width} height={frame.height} alt="引擎当前画面" />
            <figcaption title={frame.frameId}>
              <span>{frame.scene || '入口场景'}</span>
              <span>运行位置 {frame.tokenIndex}</span>
              <span>{frame.width} × {frame.height}</span>
            </figcaption>
          </figure>
        )}
      </section>
    </div>
  )
}
