import type { StudioFrame, StudioSceneOutline } from './bridge'
import type { PositionedEdit } from './positionedEdits'

export interface FrameSource {
  path: string
  revision: string
  text: string
}

export interface FrameMarker {
  tokenIndex: number
  x: number
  y: number
  z: number
  name: string
  xSpan: Omit<PositionedEdit, 'text'>
  ySpan: Omit<PositionedEdit, 'text'>
}

export function frameMarkers(frame: StudioFrame, source: FrameSource, outline: StudioSceneOutline): FrameMarker[] {
  if (frame.source !== source.path || frame.revision !== source.revision ||
      !frame.logicalWidth || !frame.logicalHeight) return []
  return (frame.anchors ?? []).flatMap(anchor => {
    const property = outline.properties?.find(item => item.tokenIndex === anchor.tokenIndex)
    if (!property?.x || !property.y || property.x.value !== anchor.x || property.y.value !== anchor.y ||
        anchor.x < 0 || anchor.x > frame.logicalWidth! || anchor.y < 0 || anchor.y > frame.logicalHeight!) return []
    const { value: _x, ...xSpan } = property.x
    const { value: _y, ...ySpan } = property.y
    return [{ ...anchor, name: property.name, xSpan, ySpan }]
  }).sort((left, right) => left.z - right.z)
}

export function markerEdits(marker: FrameMarker, frame: StudioFrame, rect: { width: number; height: number },
  dx: number, dy: number): PositionedEdit[] {
  if (!frame.logicalWidth || !frame.logicalHeight || !rect.width || !rect.height) return []
  const x = Math.round(Math.max(0, Math.min(frame.logicalWidth, marker.x + dx * frame.logicalWidth / rect.width)))
  const y = Math.round(Math.max(0, Math.min(frame.logicalHeight, marker.y + dy * frame.logicalHeight / rect.height)))
  const edits = []
  if (x !== marker.x) edits.push({ ...marker.xSpan, text: String(x) })
  if (y !== marker.y) edits.push({ ...marker.ySpan, text: String(y) })
  return edits
}
