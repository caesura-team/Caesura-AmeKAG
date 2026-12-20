import { nodeId, type StoryGraph, type StoryNode } from '../storyGraph'

export type Point = { x:number; y:number }
export type Viewport = Point & { width:number; height:number }
export type Card = Point & { node:StoryNode }
export type Line = { from:Card; to:Card }
export const cardWidth = 186
export const cardHeight = 76
const dx = cardWidth + 66, dy = cardHeight + 22
const margin = 26, tile = 800, maxPosition = 8_000_000
const storageKey = (id:string) => 'caesura.studio.graph.v1.' + id

export function readLayout(project:string, storage?: Pick<Storage,'getItem'>) {
  const pins = new Map<string,Point>()
  try {
    const values: unknown = JSON.parse((storage ?? localStorage).getItem(storageKey(project)) ?? '[]')
    if (Array.isArray(values)) for (const row of values.slice(-2048)) {
      if (!Array.isArray(row)) continue
      const [id,x,y] = row
      if (typeof id === 'string' && id.length <= 1024 && [x,y].every(n =>
        Number.isSafeInteger(n) && n >= 0 && n <= maxPosition)) pins.set(id,{ x,y })
    }
  } catch { /* A missing or damaged preference never affects source. */ }
  return pins
}

export function saveLayout(project:string, pins:ReadonlyMap<string,Point>, storage?: Pick<Storage,'setItem'>) {
  try {
    const values = [...pins].slice(-2048).map(([id,p]) => [id,p.x,p.y])
    ;(storage ?? localStorage).setItem(storageKey(project),JSON.stringify(values))
    return true
  } catch { return false }
}

export function moved(x:number, y:number): Point {
  const clamp = (n:number) => Math.max(12,Math.min(maxPosition,Math.round(n)))
  return { x:clamp(x), y:clamp(y) }
}

const area = (left:number, top:number, right:number, bottom:number) => ({
  x:Math.floor(left/tile),y:Math.floor(top/tile),right:Math.floor(right/tile),bottom:Math.floor(bottom/tile),
})
function cells(region:ReturnType<typeof area>, visit:(key:string) => void) {
  for (let x=region.x; x<=region.right; x++) {
    for (let y=region.y; y<=region.bottom; y++) visit(x + ',' + y)
  }
}
const bounds = ({from:a,to:b}:Line) => ({
  left:Math.min(a.x,b.x), top:Math.min(a.y,b.y),
  right:Math.max(a.x,b.x) + cardWidth + 44, bottom:Math.max(a.y,b.y) + cardHeight,
})

/** Layout runs only on a topology/fold/pin change. Scrolling queries a
 * small spatial index; an edge spanning the whole game occupies one slot. */
export function arrange(graph:StoryGraph, folded:ReadonlySet<string>, pins:ReadonlyMap<string,Point>) {
  const positions = new Map<string,Card>()
  const lines:Line[] = [], longLines:Line[] = []
  const buckets = new Map<string,{cards:Card[]; lines:Line[]}>()
  const bucket = (key:string) => {
    if (!buckets.has(key)) buckets.set(key,{cards:[],lines:[]})
    return buckets.get(key)!
  }
  const blocked = new Set<string>()
  for (const [id,p] of pins) {
    const node = graph.byId.get(id)
    if (!node || (node.label && folded.has(node.path))) continue
    // A pin may straddle up to four automatic grid cells.
    const x = Math.floor((p.x-margin)/dx), y = Math.floor((p.y-margin)/dy)
    for (const col of [x,x+1]) for (const row of [y,y+1]) {
      if (Math.abs(col*dx + margin - p.x) < cardWidth + 8 &&
          Math.abs(row*dy + margin - p.y) < cardHeight + 8) blocked.add(col + ',' + row)
    }
  }
  let width = 0, height = 0, depth = 0
  for (const column of graph.columns) {
    let row = 0, shown = false
    for (const node of column) {
      if (node.label && folded.has(node.path)) continue
      shown = true
      while (blocked.has(depth + ',' + row)) row++
      const point = pins.get(node.id) ?? {x:depth * dx + margin, y:row++ * dy + margin}
      const card = { node, ...point }
      positions.set(node.id, card)
      bucket(Math.floor(card.x/tile) + ',' + Math.floor(card.y/tile)).cards.push(card)
      width = Math.max(width,card.x + cardWidth + 56)
      height = Math.max(height,card.y + cardHeight + margin)
    }
    if (shown) depth++
  }
  const representative = (id:string) => positions.get(id) ?? positions.get(nodeId(graph.byId.get(id)!.path,null))
  const distinct = new Set<string>()
  for (const edge of graph.edges) {
    if (!edge.to) continue
    const from = representative(edge.from), to = representative(edge.to)
    if (!from || !to || (from === to && edge.from !== edge.to)) continue
    const id = from.node.id + '\0' + to.node.id
    if (distinct.has(id)) continue
    distinct.add(id)
    const line = { from,to }
    lines.push(line)
    const {left,top,right,bottom} = bounds(line)
    const region = area(left,top,right,bottom)
    if ((region.right - region.x + 1) * (region.bottom - region.y + 1) > 16) longLines.push(line)
    else cells(region,key => bucket(key).lines.push(line))
  }
  return {width,height,positions,lines,buckets,longLines}
}

export function inViewport(layout:ReturnType<typeof arrange>, rect:Viewport) {
  const cards:Card[] = [], visible = new Set<Line>()
  const left = rect.x - dx, top = rect.y - dy
  const right = rect.x + rect.width + dx, bottom = rect.y + rect.height + dy
  function collect(line:Line) {
    const b = bounds(line)
    if (b.right >= left && b.bottom >= top && b.left <= right && b.top <= bottom) visible.add(line)
  }
  cells(area(left - cardWidth,top - cardHeight,right,bottom), key => {
    const bucket = layout.buckets.get(key)
    if (!bucket) return
    for (const card of bucket.cards) {
      if (card.x + cardWidth >= left && card.y + cardHeight >= top && card.x <= right && card.y <= bottom) cards.push(card)
    }
    for (const line of bucket.lines) collect(line)
  })
  for (const line of layout.longLines) collect(line)
  return { cards, lines:[...visible] }
}
