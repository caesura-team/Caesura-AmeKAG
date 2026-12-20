import { useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type RefObject } from 'react'
import { arranged, fitStage, groupIssue, inStage, translated, type Layout, type Point, type StageItem, type StageSize, type Target } from './geometry'
import './placement.css'

interface Options {
  sample: string
  size: StageSize
  items: readonly StageItem[]
  primary?: string
  disabled: boolean
  readOnly?: boolean
  focus: (key:string) => void
  move: (targets:Target[]) => void
}

export function usePlacement(options: Options) {
  const {sample, size, items, primary, disabled, focus, move} = options
  const [grid, setGrid] = useState(false)
  const [multiple, setMultiple] = useState(false)
  const [selection, setSelection] = useState<{sample:string; primary?:string; keys:string[]}>()
  const keys = selection?.sample === sample && selection.primary === primary ? selection.keys : primary ? [primary] : []
  const byKey = new Map(items.map(item => [item.key, item]))
  const group = keys.flatMap(key => byKey.get(key) ?? [])
  const issue = group.length !== keys.length ? '图层已变化，请重新选择。' : groupIssue(size, group)
  function choose(item: StageItem, event: MouseEvent) {
    if (disabled) return
    if (!options.readOnly && (multiple || event.shiftKey || event.ctrlKey || event.metaKey)) {
      const next = keys.includes(item.key) ? keys.filter(key => key !== item.key) : [...keys, item.key]
      if (next.length > 1) setSelection({ sample, primary, keys:next })
      if (next.length === 1) {
        setSelection(undefined)
        focus(next[0])
      }
    } else {
      setSelection(undefined)
      focus(item.key)
    }
  }
  function submit(targets: Target[]) {
    if (disabled || options.readOnly || !targets.length) return
    const actors = targets.flatMap(target => byKey.get(target.key) ?? [])
    if (actors.length !== targets.length || groupIssue(size, actors)) return
    if (targets.some(({x, y}, index) => actors[index].x !== x || actors[index].y !== y)) move(targets)
  }
  return { ...options, group, keys, issue, choose, submit, grid, setGrid, multiple, setMultiple }
}

type Tools = ReturnType<typeof usePlacement>
const layouts: [Layout, string, string][] = [
  ['horizontal', '水平对齐', '以首选立绘的 Y 坐标为准'],
  ['vertical', '垂直对齐', '以首选立绘的 X 坐标为准'],
  ['space-x', '横向等距', '固定最左和最右的锚点'],
  ['space-y', '纵向等距', '固定最上和最下的锚点'],
]

export function PlacementTools({ tools }: {tools: Tools}) {
  const {group, issue, grid, multiple, disabled} = tools
  return (
    <div className="stage-placement-tools">
      {!tools.readOnly && <div className="stage-placement-bar" role="group" aria-label="立绘排列">
        <button type="button" aria-pressed={multiple} disabled={disabled} title="也可按住 Shift 点击立绘或图层"
          onClick={() => tools.setMultiple(!multiple)}>多选</button>
        <button type="button" aria-pressed={grid} disabled={disabled} title="显示 64 像素网格"
          onClick={() => tools.setGrid(!grid)}>网格</button>
        {group.length > 1 && <>
          <span>已选 {group.length}</span>
          {layouts.map(([action, title, hint]) => (
            <button type="button" key={action} title={hint}
              disabled={disabled || !!issue || (action.startsWith('space-') && group.length < 3)}
              onClick={() => tools.submit(arranged(group, action))}>{title}</button>
          ))}
        </>}
      </div>}
      <div className="stage-actors" role="group" aria-label="选择图层">
        {tools.items.map(item => (
          <button type="button" data-layer={item.layer} key={item.key} aria-pressed={tools.keys.includes(item.key)}
            aria-label={'检查 ' + item.name + ' · 图层 ' + item.layer} disabled={disabled}
            onClick={event => tools.choose(item, event)} title={item.blocked || item.source}>
            <span>{item.name}</span><code>{item.layer}</code>
          </button>
        ))}
      </div>
      {!tools.readOnly && issue && <p className="stage-error" role="alert">{issue}</p>}
      {!tools.readOnly && <small>按矩形选取，透明或重叠处可从图层列表选择。</small>}
    </div>
  )
}

interface Gesture {
  point: Point
  rect: DOMRect
  pointer: number
  item: StageItem
  group: StageItem[]
  moved: boolean
}

const percent = (value: number, size: number) => (value / size * 100) + '%'

export function PlacementOverlay({ tools, image, preview = false }: {
  tools: Tools; image: RefObject<HTMLImageElement>; preview?: boolean
}) {
  const { items, size, choose, grid, sample, disabled } = tools
  const [area, setArea] = useState<ReturnType<typeof fitStage>>()
  const [previewTargets, show] = useState<Target[]>([])
  const drag = useRef<Gesture>()
  const suppressed = useRef<string>()
  const visible = items.filter(item => item.visible && item.opacity > 0 && inStage(size, item))

  useLayoutEffect(() => {
    const node = image.current
    if (!node) return
    const resize = () => setArea(fitStage(size, node.getBoundingClientRect()))
    resize()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(resize)
    observer.observe(node)
    return () => observer.disconnect()
  }, [image, size.width, size.height])

  function cancel() {
    const active = drag.current
    if (!active) return
    suppressed.current = active.item.key
    drag.current = undefined
    show([])
  }
  useLayoutEffect(() => {
    const stop = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || !drag.current) return
      event.preventDefault()
      event.stopPropagation()
      cancel()
    }
    window.addEventListener('keydown', stop, true)
    window.addEventListener('blur', cancel)
    return () => {
      drag.current = undefined
      window.removeEventListener('keydown', stop, true)
      window.removeEventListener('blur', cancel)
    }
  }, [sample])

  function movable(item: StageItem) {
    if (disabled || tools.readOnly || (tools.keys.length > 1 && !tools.keys.includes(item.key))) return
    const selection = tools.keys.includes(item.key) ? tools.group : [item]
    if (!groupIssue(size, selection)) return selection
  }
  function move(event: PointerEvent, finish = false) {
    const active = drag.current
    if (!active || active.pointer !== event.pointerId) return
    const rect = image.current?.getBoundingClientRect()
    if (!rect || rect.width !== active.rect.width || rect.height !== active.rect.height ||
        rect.left !== active.rect.left || rect.top !== active.rect.top) return cancel()
    const fit = fitStage(size, rect)
    if (!fit) return cancel()
    const dx = event.clientX - active.point.x, dy = event.clientY - active.point.y
    if (!active.moved && Math.hypot(dx, dy) < 3) {
      if (finish) drag.current = undefined
      return
    }
    active.moved = true
    const targets = translated(size, active.group, dx / fit.scale, dy / fit.scale)
    if (!finish) return show(targets)
    cancel()
    tools.submit(targets)
  }
  function nudge(event: KeyboardEvent, item: StageItem) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing || drag.current) return
    const dx = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft')
    const dy = Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp')
    if (!dx && !dy) return
    event.preventDefault()
    const group = movable(item)
    if (!group || event.repeat) return
    const step = event.shiftKey ? 10 : 1
    tools.submit(translated(size, group, dx * step, dy * step))
  }
  function events(item: StageItem) {
    function lost(event: PointerEvent) {
      if (event.pointerId === drag.current?.pointer) cancel()
    }
    return {
      onPointerDown(event:PointerEvent<HTMLButtonElement>) {
        if (event.button !== 0 || drag.current) return
        suppressed.current = undefined
        if (event.ctrlKey || event.metaKey || event.shiftKey) return
        const group = movable(item), rect = image.current?.getBoundingClientRect()
        if (!group || !rect) return
        event.currentTarget.setPointerCapture?.(event.pointerId)
        drag.current = { item, group, pointer:event.pointerId, point:{ x:event.clientX, y:event.clientY }, rect, moved:false }
      },
      onPointerMove:(event:PointerEvent) => move(event),
      onPointerUp:(event:PointerEvent) => move(event, true),
      onPointerCancel:lost, onLostPointerCapture:lost,
      onClick(event:MouseEvent) {
        if (suppressed.current !== item.key) choose(item, event)
        suppressed.current = undefined
      },
      onKeyDown(event:KeyboardEvent) { suppressed.current = undefined; nudge(event, item) },
    }
  }
  const offset = (item:StageItem) => previewTargets.find(target => target.key === item.key) ?? item
  const position = (item:Point) => ({left:percent(item.x, size.width), top:percent(item.y, size.height)})
  const guide = previewTargets.find(target => target.key === drag.current?.item.key)
  return (
    <div className="stage-placements" data-grid={grid}
      style={{left:area?.left ?? 0, top:area?.top ?? 0, width:area?.width ?? '100%', height:area?.height ?? '100%',
        backgroundSize:percent(64, size.width) + ' ' + percent(64, size.height)}}>
      {visible.map(item => item.w && item.h && !item.mirrored && item.w > 0 && item.h > 0 ? (
        <button type="button" tabIndex={-1} aria-hidden="true" key={'box' + item.key}
          className="placement-region" data-bounds={item.key} data-selected={tools.keys.includes(item.key)}
          style={{...position(offset(item)), width:percent(item.w, size.width), height:percent(item.h, size.height)}}
          {...events(item)} />
      ) : null)}
      {guide && <>
        <i data-stage-guide="x" style={{left:position(guide).left}} />
        <i data-stage-guide="y" style={{top:position(guide).top}} />
      </>}
      {visible.map((item, index) => {
        const point = offset(item)
        const moving = point !== item
        const editable = !!movable(item)
        const description = item.name + ' · 图层 ' + item.layer
        const compact = moving ? guide?.key !== item.key : area && visible.some((next, i) =>
          i > index && Math.abs(next.x - point.x) * area.scale < 72 && Math.abs(next.y - point.y) * area.scale < 24)
        return <button type="button" key={item.key} data-actor={item.key} data-dragging={moving}
          data-compact={!!compact} data-guide={guide?.key === item.key}
          className={preview ? 'studio-frame-anchor' : 'stage-pin'}
          aria-label={(editable ? '移动 ' : '定位 ') + description} aria-pressed={tools.keys.includes(item.key)}
          title={description + (editable ? ' · 拖动定位，方向键微调，Shift 移动 10 像素，Esc 取消' : '')}
          data-editable={editable} data-right={point.x / size.width > 0.72} data-bottom={point.y / size.height > 0.8}
          style={position(point)} {...events(item)}>
          <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor">
            <path d="M6 0v12M0 6h12M4 2l2-2 2 2M4 10l2 2 2-2M2 4L0 6l2 2M10 4l2 2-2 2" />
          </svg>
          <span>{moving ? point.x + ' , ' + point.y : item.name}</span>
        </button>
      })}
    </div>
  )
}
