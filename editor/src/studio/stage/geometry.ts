export interface Point { x: number; y: number }
export interface StageSize { width: number; height: number }
export interface Target extends Point { key: string }
export interface StageItem extends Target {
  layer: string
  name: string
  z: number
  w?: number
  h?: number
  visible: boolean
  opacity: number
  source?: string
  blocked?: string
  mirrored?: boolean
}

export type Layout = 'horizontal' | 'vertical' | 'space-x' | 'space-y'

// Pointer events and DOMRect are already in CSS pixels. The physical PNG
// dimensions and devicePixelRatio must not enter the projection a second time.
export function fitStage(size: StageSize, box: StageSize) {
  if (![size.width, size.height, box.width, box.height].every(n => Number.isFinite(n) && n > 0)) return
  const scale = Math.min(box.width / size.width, box.height / size.height)
  // Clamp multiplication roundoff at a flush edge (for example, 1000/1920).
  const width = Math.min(box.width, size.width * scale), height = Math.min(box.height, size.height * scale)
  return { scale, width, height, left: (box.width - width) / 2, top: (box.height - height) / 2 }
}

export function stagePoint(size: StageSize, rect: StageSize & { left: number; top: number }, x: number, y: number) {
  const fit = fitStage(size, rect)
  if (!fit) return
  const cursor = { x: Math.floor((x - rect.left - fit.left) * size.width / fit.width),
    y: Math.floor((y - rect.top - fit.top) * size.height / fit.height) }
  return inStage(size, cursor) ? cursor : undefined
}

export function inStage(size: StageSize, point: Point) {
  return point.x >= 0 && point.x < size.width && point.y >= 0 && point.y < size.height
}

export function placementIssue(size: StageSize, item: StageItem) {
  return item.blocked || (item.mirrored ? '镜像立绘需要手动调整' :
    !item.visible || item.opacity <= 0 ? '立绘已隐藏' : !inStage(size, item) ? '锚点在画面外' : undefined)
}

export function groupIssue(size: StageSize, group: readonly StageItem[]) {
  for (const item of group) {
    const reason = placementIssue(size, item) || (item.source !== group[0].source ? '多选立绘必须来自同一份剧本' : '')
    if (reason) return item.name + ' · ' + reason
  }
}

export function translated(size: StageSize, group: readonly Target[], dx: number, dy: number): Target[] {
  if (!group.length || !Number.isFinite(dx) || !Number.isFinite(dy)) return []
  // Clamp the group as one unit. Clamping each item in isolation collapses
  // distances when the leading actor reaches a border.
  for (const item of group) {
    dx = Math.min(size.width - 1 - item.x, Math.max(-item.x, dx))
    dy = Math.min(size.height - 1 - item.y, Math.max(-item.y, dy))
  }
  return group.map(({key, x, y}) => ({ key, x: dx ? Math.round(x + dx) : x, y: dy ? Math.round(y + dy) : y }))
}

export function arranged(group: readonly Target[], layout: Layout): Target[] {
  const items = group.map(({ key, x, y }) => ({ key, x, y }))
  if (layout === 'horizontal' || layout === 'vertical') {
    const axis = layout === 'horizontal' ? 'y' : 'x'
    for (const item of items) item[axis] = items[0][axis]
  } else if (items.length >= 3) {
    const axis = layout === 'space-x' ? 'x' : 'y'
    const ordered = [...items].sort((a, b) => a[axis] - b[axis])
    const from = ordered[0][axis], step = (ordered[ordered.length - 1][axis] - from) / (ordered.length - 1)
    for (let i = 1; i < ordered.length - 1; i++) ordered[i][axis] = Math.round(from + step * i)
  }
  return items
}
