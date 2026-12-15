import { useEffect, useRef, useState } from 'react'
import { Glyph } from './launcher/Symbol'

const storageKey = 'caesura.studio.workbench.v1'

const defaults = {
  navigatorVisible: true,
  composerVisible: true,
  navigatorWidth: 232,
  composerWidth: 316,
  stageWidth: 462,
  wordWrap: true,
  minimap: false,
}

export type PaneWidth = 'navigatorWidth' | 'composerWidth' | 'stageWidth'
export const presetLabels = { writing: '编剧', stage: '演出', debug: '调试' } as const
export type WorkbenchPreset = keyof typeof presetLabels
type Layout = typeof defaults & { preset?: WorkbenchPreset }
const presets: Record<WorkbenchPreset, Layout> = {
  writing: { ...defaults, navigatorWidth: 216, composerVisible: false, preset: 'writing' },
  stage: { ...defaults, navigatorVisible: false, composerWidth: 406, preset: 'stage' },
  debug: { ...defaults, navigatorWidth: 264, composerVisible: false, stageWidth: 520, preset: 'debug' },
}

const bounds: Record<PaneWidth, readonly [number, number]> = {
  navigatorWidth: [176, 396],
  composerWidth: [248, 460],
  stageWidth: [300, 820],
}

function clampWidth(pane: PaneWidth, value: number) {
  const [min, max] = bounds[pane]
  return Math.max(min, Math.min(max, Math.round(value)))
}

function restore(): Layout {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null') as Partial<Layout> | null
    if (!saved) return defaults
    const width = (pane: PaneWidth) => {
      const value = saved[pane]
      return typeof value === 'number' && Number.isFinite(value) ? clampWidth(pane, value) : defaults[pane]
    }
    const flag = (key: 'navigatorVisible' | 'composerVisible' | 'wordWrap' | 'minimap') =>
      typeof saved[key] === 'boolean' ? saved[key] : defaults[key]
    return { preset: typeof saved.preset === 'string' && Object.hasOwn(presets, saved.preset) ? saved.preset : undefined,
      navigatorWidth: width('navigatorWidth'), composerWidth: width('composerWidth'), stageWidth: width('stageWidth'),
      navigatorVisible: flag('navigatorVisible'), composerVisible: flag('composerVisible'),
      wordWrap: flag('wordWrap'), minimap: flag('minimap') }
  } catch { return defaults }
}

export function useWorkbenchLayout() {
  const [layout, setLayout] = useState(restore)
  const [viewport, setViewport] = useState(() => window.innerWidth)
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(layout)) } catch { /* Session controls still work. */ }
  }, [layout])
  useEffect(() => {
    const measure = () => setViewport(window.innerWidth)
    window.addEventListener('resize', measure)
    measure()
    return () => window.removeEventListener('resize', measure)
  }, [])

  function set<K extends keyof Layout>(key: K, value: Layout[K]) {
    setLayout(current => current[key] === value ? current : { ...current, preset: undefined, [key]: value })
  }

  const navigatorMax = clampWidth('navigatorWidth', Math.floor(viewport * 0.30))
  const compact = viewport < 890
  const remaining = viewport - 350 - (!compact && layout.navigatorVisible ? Math.min(layout.navigatorWidth, navigatorMax) : 0)
  const composerMax = clampWidth('composerWidth', Math.min(viewport * .36, remaining))
  const stageMax = clampWidth('stageWidth', Math.min(viewport * .52, remaining))
  return { layout, compact, set, reset: () => setLayout(defaults), choose: (preset: WorkbenchPreset) => setLayout(presets[preset]),
    navigatorMax, composerMax, stageMax,
    stageWidth: Math.min(layout.stageWidth, stageMax),
    navigatorWidth: Math.min(layout.navigatorWidth, navigatorMax), composerWidth: Math.min(layout.composerWidth, composerMax) }
}

export function LayoutSwitcher({ preset, choose, reset, debug, disabled }: {
  preset?: WorkbenchPreset; choose: (preset: WorkbenchPreset) => void; reset: () => void
  debug: boolean; disabled: boolean
}) {
  return <div className="studio-layout-switch">
    <select aria-label="工作区布局" title="选择工作区布局" value={preset ?? ''} disabled={disabled}
      onChange={event => choose(event.target.value as WorkbenchPreset)}>
      <option value="" disabled>工作区布局</option>
      {Object.entries(presetLabels).map(([value, label]) =>
        <option key={value} value={value} disabled={value === 'debug' && !debug}>{label}布局</option>)}
    </select>
    <button type="button" aria-label="还原工作台布局" title="还原工作台布局" disabled={disabled} onClick={reset}>
      <Glyph name="refresh" size={16} />
    </button>
  </div>
}

export function PaneDivider({ pane, width, maximum, onWidth }: {
  pane: PaneWidth
  width: number
  maximum: number
  onWidth: (width: number) => void
}) {
  const drag = useRef<{ pointer: number; x: number; width: number }>()
  const left = pane === 'navigatorWidth'
  const sign = left ? 1 : -1
  const [min] = bounds[pane]
  const resize = (size: number) => onWidth(Math.min(maximum, clampWidth(pane, size)))

  return (
    <div className="studio-divider" role="separator" tabIndex={0} aria-orientation="vertical"
      aria-label={left ? '调整左侧栏宽度' : pane === 'stageWidth' ? '调整调试舞台宽度' : '调整剧情制作栏宽度'}
      aria-controls={left ? 'studio-navigator' : pane === 'stageWidth' ? 'studio-stage-dock' : 'studio-composer-dock'}
      aria-valuemin={min} aria-valuemax={maximum} aria-valuenow={width}
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current) return
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { pointer: event.pointerId, x: event.clientX, width }
      }}
      onPointerMove={(event) => {
        const start = drag.current
        if (start?.pointer === event.pointerId) resize(start.width + sign * (event.clientX - start.x))
      }}
      onLostPointerCapture={(event) => {
        if (drag.current?.pointer === event.pointerId) drag.current = undefined
      }}
      onDoubleClick={() => resize(defaults[pane])}
      onKeyDown={(event) => {
        const key = event.key
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return
        event.preventDefault()
        if (key === 'Home') resize(min)
        else if (key === 'End') resize(maximum)
        else resize(width + sign * (key === 'ArrowRight' ? 1 : -1) * 16)
      }} />
  )
}
