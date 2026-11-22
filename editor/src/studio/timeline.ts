import type { PositionedEdit } from './positionedEdits'

export interface TimelineCue {
  label: string | null
  cmd: string
  detail?: string
  start: number
  end: number
  expected?: string
  group?: number
  order?: number
}

export function canSwapTimelineCues(a: TimelineCue, b: TimelineCue | undefined): b is TimelineCue {
  return !!b && a.label === b.label && a.group !== undefined && a.group === b.group
    && a.order !== undefined && b.order !== undefined && Math.abs(a.order - b.order) === 1
    && !!a.expected && !!b.expected && (a.end <= b.start || b.end <= a.start)
}

export function planTimelineSwap(a: TimelineCue, b: TimelineCue): PositionedEdit[] {
  if (!canSwapTimelineCues(a, b)) throw new Error('只能调整同一段连续演出中的相邻动作。')
  return [
    { start: a.start, end: a.end, expected: a.expected!, text: b.expected! },
    { start: b.start, end: b.end, expected: b.expected!, text: a.expected! },
  ]
}
