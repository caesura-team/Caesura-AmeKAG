import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { request, type StudioBridge, type StudioFrame, type StudioSceneOutline } from './bridge'
import { frameEdits, frameItems, isMarker, type FrameSource } from './frameEdits'
import { planSourceEdits, type PositionedEdit } from './positionedEdits'
import { displaySource } from './sourceText'
import { stagePoint, type Point } from './stage/geometry'
import { PlacementOverlay, PlacementTools, usePlacement } from './stage/Placement'

interface Props {
  bridge: StudioBridge
  sessionId: string
  source?: FrameSource
  onChangeSource?: (source: FrameSource, edits: PositionedEdit[]) => void
  onPropose?: (title:string, changes:readonly {path:string; source:string; edits:readonly PositionedEdit[]}[]) => void
  onClose: () => void
}

type Replay = Point | { stopAt:number }
type Snapshot = { frame:StudioFrame; source:FrameSource; outline:StudioSceneOutline }

function CapturedFrame({bridge, sessionId, frame, source, onChangeSource, onPropose, replay}: Props & {
  frame: StudioFrame
  replay: (input:Replay) => void
}) {
  const image = useRef<HTMLImageElement>(null)
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [ready, setReady] = useState(false)
  const [play, setPlay] = useState(false)
  const [key, setKey] = useState<string>()
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(false)
  const generation = useRef(0)
  const applying = useRef(false)
  const path = source?.path, text = source?.text, revision = source?.revision
  const size = {width:frame.logicalWidth ?? 0, height:frame.logicalHeight ?? 0}

  useLayoutEffect(() => {
    const inspect = bridge.sceneBoundaries
    setChecking(false)
    applying.current = false
    setSnapshot(undefined)
    if (!frame.anchors?.length || !inspect || !path || text === undefined || !revision ||
        frame.source !== path || frame.revision !== revision) return
    const id = ++generation.current
    void request(() => inspect(sessionId, { path, text })).then(result => {
      if (id !== generation.current) return
      if (!result.ok) setError(result.error.message)
      else setSnapshot({ frame, source:{path, text, revision}, outline:result.value })
    })
    return () => { ++generation.current }
  }, [bridge, frame, sessionId, path, text, revision])

  const captured = snapshot?.frame === frame && snapshot.source.path === path &&
    snapshot.source.text === text && snapshot.source.revision === revision ? snapshot : undefined
  const items = captured ? frameItems(frame, captured.source, captured.outline) : []
  const chosen = items.find(item => item.key === key) ?? items.at(-1)
  const tools = usePlacement({
    size, items, primary:chosen?.key, sample:frame.frameId, focus:setKey,
    disabled:!ready || play || checking || !(onChangeSource || onPropose),
    move:targets => {
      if (!captured) return
      void submit(() => frameEdits(frame, captured.source, captured.outline, targets))
    },
  })

  async function submit(prepare:() => PositionedEdit[]) {
    if (tools.disabled || applying.current || !captured) return
    const id = generation.current
    const expected = captured.source
    try {
      const edits = prepare()
      if (!edits.length) return
      planSourceEdits(expected.text, edits)
      applying.current = true
      setChecking(true)
      setError('')
      const read = await request(() => bridge.readDocument(sessionId, expected.path))
      if (id !== generation.current) return
      if (!read.ok || read.value.path !== expected.path || read.value.revision !== expected.revision ||
          displaySource(read.value.text) !== expected.text) throw new Error('剧本已更改，请重新采集画面。')
      if (onPropose) onPropose('调整立绘位置', [{path:expected.path, source:expected.text, edits}])
      else onChangeSource?.(expected, edits)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '调整位置失败。')
    } finally {
      if (id === generation.current) {
        applying.current = false
        setChecking(false)
      }
    }
  }

  function advance(clientX:number, clientY:number) {
    const rect = image.current?.getBoundingClientRect()
    if (!ready || !rect || frame.pausedAt || applying.current) return
    const point = stagePoint(size, rect, clientX, clientY)
    if (point) replay(point)
  }

  return <figure>
    <div className="studio-frame-stage">
      <img ref={image} src={'data:image/png;base64,' + frame.png} width={frame.width} height={frame.height}
        alt="引擎当前画面" draggable={false} onLoad={() => setReady(true)}
        onError={() => { setReady(false); setError('无法显示引擎画面。') }}
        onClick={event => advance(event.clientX, event.clientY)} />
      {!!items.length && ready && !play && !checking && <PlacementOverlay tools={tools} image={image} preview />}
    </div>
    <figcaption title={frame.frameId}>
      <span>{frame.scene || '入口场景'}</span>
      <span>运行位置 {frame.tokenIndex}</span>
      {!!frame.pausedAt && <span>已暂停在指令 {frame.pausedAt}</span>}
      {!!frame.requestedStop && !frame.pausedAt && <span>当前路线未到达指令 {frame.requestedStop}</span>}
      <span>{frame.width} × {frame.height}</span>
      {!!items.length && !frame.pausedAt && <label>
        <input type="checkbox" checked={play} disabled={checking} onChange={event => setPlay(event.target.checked)} />
        隐藏标记，点击画面继续
      </label>}
    </figcaption>
    {!!frame.anchors?.length && (!source || frame.source !== path || frame.revision !== revision) &&
      <p role="status">请切换到已保存的 {frame.source}，重新采集后调整立绘。</p>}
    {chosen && !play && <>
      <PlacementTools tools={tools} />
      {isMarker(chosen) && tools.keys.length === 1 && (
        <div className="frame-properties" aria-label="立绘属性">
          <strong>{chosen.name}</strong>
          {(['x','y','z'] as const).map(axis => {
            const span = axis === 'x' ? chosen.xSpan : axis === 'y' ? chosen.ySpan : chosen.zSpan
            const min = axis === 'z' ? -1024 : 0
            const max = axis === 'z' ? 1024 : (axis === 'x' ? size.width : size.height) - 1
            return <label key={chosen.key + axis}>{axis.toUpperCase()}
              <input type="number" name={axis} min={min} max={max} required step={1} defaultValue={chosen[axis]}
                disabled={tools.disabled || !span} title={span ? undefined : '剧本没有对应的数字字面量'}
                onBlur={event => {
                  const value = event.currentTarget.valueAsNumber
                  event.currentTarget.value = String(chosen[axis])
                  if (!span || value === chosen[axis]) return
                  if (!Number.isInteger(value) || value < min || value > max) {
                    setError('请输入 ' + min + ' 至 ' + max + ' 的整数。')
                  } else void submit(() => [{...span, text:String(value)}])
                }}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing) return
                  if (event.key === 'Escape') {
                    event.stopPropagation()
                    event.currentTarget.value = String(chosen[axis])
                    setError('')
                  }
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    event.currentTarget.blur()
                  }
                }} />
            </label>
          })}
          <span>来源指令 {chosen.tokenIndex}</span>
        </div>
      )}
    </>}
    {checking && <p role="status">正在核对剧本修订…</p>}
    {error && <p role="alert" className="studio-error">{error}</p>}
  </figure>
}

export function EngineFrameView(props: Props) {
  const {bridge, sessionId, onClose} = props
  const [input, setInput] = useState<{ replay?: Replay & { frameId:string } }>({})
  const [frame, setFrame] = useState<StudioFrame>()
  const [error, setError] = useState('')
  const [stopAt, setStopAt] = useState('')

  useEffect(() => {
    const capture = bridge.previewFrame
    if (!capture) return
    let superseded = false
    void request(() => input.replay ? capture(sessionId, input.replay) : capture(sessionId)).then(result => {
      if (superseded) return
      if (result.ok) setFrame(result.value)
      else setError(result.error.message)
    })
    return () => { superseded = true }
  }, [bridge, sessionId, input])

  function capture(replay?: Replay) {
    setError('')
    setFrame(undefined)
    setInput(replay && frame ? {replay:{ ...replay, frameId:frame.frameId }} : {})
  }

  return (
    <div className="studio-dialog-backdrop">
      <section className="studio-dialog studio-frame" role="dialog" aria-modal="true" aria-labelledby="studio-frame-title"
        onKeyDown={event => { if (event.key === 'Escape') onClose() }}>
        <header>
          <h2 id="studio-frame-title">引擎画面</h2>
          <div className="studio-dialog-actions">
            <button type="button" disabled={!frame && !error} onClick={() => capture()}>从头预览</button>
            <button type="button" autoFocus onClick={onClose}>返回编辑器</button>
          </div>
        </header>
        {!!frame?.logicalWidth && <form className="studio-frame-breakpoint" onSubmit={event => {
          event.preventDefault()
          const requested = Number(stopAt)
          if (Number.isInteger(requested) && requested > 0 && requested <= 65535) capture({stopAt:requested})
        }}>
          <label>断点指令序号 <input type="number" min={1} max={65535} required value={stopAt}
            onChange={event => setStopAt(event.target.value)} /></label>
          <button type="submit" disabled={!stopAt}>重放到断点</button>
        </form>}
        {error ? <p role="alert" className="studio-error">{error}</p> : frame
          ? <CapturedFrame {...props} key={frame.frameId} frame={frame} replay={capture} />
          : <p role="status">正在采集引擎画面…</p>}
      </section>
    </div>
  )
}
