import type { StudioFrame, StudioSceneOutline } from './bridge'
import { planSourceEdits, type PositionedEdit } from './positionedEdits'
import { fitStage, placementIssue, inStage, translated, type StageItem, type Target } from './stage/geometry'

export interface FrameSource {
  path: string
  revision: string
  text: string
}

export interface FrameMarker extends StageItem {
  tokenIndex: number
  xSpan: Omit<PositionedEdit, 'text'>
  ySpan: Omit<PositionedEdit, 'text'>
  zSpan?: Omit<PositionedEdit, 'text'>
}

type Property = NonNullable<StudioSceneOutline['properties']>[number]
type Anchor = NonNullable<StudioFrame['anchors']>[number]

function literal(field: Property['x'], value: number) {
  if (!field || field.value !== value || !Number.isFinite(value)) return
  const { start, end, expected } = field
  const quoted = /^(['"]).*\1$/.test(expected)
  const raw = quoted ? expected.slice(1, -1) : expected
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(raw) || Number(raw) !== value) return
  return { start: start + Number(quoted), end: end - Number(quoted), expected: raw }
}

function describe(anchor: Anchor, property: Property | undefined, source: FrameSource): StageItem {
  return { ...anchor, key:String(anchor.tokenIndex), name:anchor.name ?? property?.name ?? '立绘',
    layer:anchor.layer ?? String(anchor.tokenIndex), visible:anchor.visible ?? true,
    opacity:anchor.opacity ?? 255, source:source.path }
}

export function frameItems(frame: StudioFrame, source: FrameSource, outline: StudioSceneOutline): StageItem[] {
  if (frame.source !== source.path || frame.revision !== source.revision ||
      !frame.logicalWidth || !frame.logicalHeight) return []
  const properties = new Map<number, Property | undefined>()
  for (const item of outline.properties ?? []) {
    if (item.tokenIndex !== undefined) properties.set(item.tokenIndex, properties.has(item.tokenIndex) ? undefined : item)
  }
  const size = {width:frame.logicalWidth, height:frame.logicalHeight}
  const anchors = frame.anchors ?? []
  const seen = new Set<number>()
  const repeated = new Set<number>()
  for (const {tokenIndex} of anchors) {
    if (seen.has(tokenIndex)) repeated.add(tokenIndex)
    seen.add(tokenIndex)
  }
  return anchors.map((anchor, index) => {
    const property = properties.get(anchor.tokenIndex)
    const item = describe(anchor, property, source)
    const xSpan = literal(property?.x, item.x), ySpan = literal(property?.y, item.y)
    if (repeated.has(anchor.tokenIndex)) {
      return { ...item, key:item.key + '-' + index, blocked:'同一指令对应多个图层' }
    }
    if (!property || property.placementBlocked || property.name !== item.name || !xSpan || !ySpan ||
        (property.layer !== undefined && anchor.layer !== undefined && property.layer !== anchor.layer)) {
      return { ...item, blocked: item.blocked || '来源未确认，坐标可能来自表达式或其他指令' }
    }
    const blocked = placementIssue(size, item)
    if (blocked) return { ...item, blocked }
    return { ...item, tokenIndex: anchor.tokenIndex, xSpan, ySpan, zSpan:literal(property.z, item.z) }
  }).sort((left, right) => left.z - right.z)
}

export function isMarker(item: StageItem): item is FrameMarker {
  return !item.blocked && 'xSpan' in item && 'ySpan' in item
}

export function frameMarkers(frame: StudioFrame, source: FrameSource, outline: StudioSceneOutline): FrameMarker[] {
  return frameItems(frame, source, outline).filter(isMarker)
}

function changedAxes(marker: FrameMarker, { x, y }: Target): PositionedEdit[] {
  const edits = []
  if (x !== marker.x) edits.push({ ...marker.xSpan, text: String(x) })
  if (y !== marker.y) edits.push({ ...marker.ySpan, text: String(y) })
  return edits
}

export function markerEdits(marker: FrameMarker, frame: StudioFrame, rect: { width: number; height: number },
  dx: number, dy: number): PositionedEdit[] {
  const size = {width:frame.logicalWidth ?? 0, height:frame.logicalHeight ?? 0}
  const fit = fitStage(size, rect)
  if (!fit) return []
  const [target] = translated(size, [marker], dx / fit.scale, dy / fit.scale)
  return target ? changedAxes(marker, target) : []
}

export function frameEdits(frame: StudioFrame, source: FrameSource, outline: StudioSceneOutline,
  targets: readonly Target[]): PositionedEdit[] {
  const available = new Map(frameMarkers(frame, source, outline).map(marker => [marker.key, marker]))
  const size = {width:frame.logicalWidth ?? 0, height:frame.logicalHeight ?? 0}
  const edits = targets.flatMap(target => {
    const marker = available.get(target.key)
    if (!marker || !inStage(size, target)) throw new Error('立绘或来源已更改，请重新采集画面。')
    available.delete(target.key)
    return changedAxes(marker, target)
  }).sort((a, b) => a.start - b.start)
  planSourceEdits(source.text, edits)
  return edits
}
