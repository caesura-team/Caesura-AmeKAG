// Keys and revisions belong to one live native preview. Source positions are
// one-based, in the same UTF-16 coordinates as the script editor.
import type { Target } from '../stage/geometry'

interface StageLocation {
  key: string
  index?: number
  line?: number
  column?: number
}

export interface StageNode extends StageLocation {
  label: string
  current: boolean
}

export interface StageEdge extends StageLocation {
  from: string
  to?: string
  target: string
  kind: string
  dynamic?: boolean
  external?: boolean
}

export interface StageCue extends StageLocation {
  cmd: string
  layer?: string
  detail?: string
  current: boolean
  breakpoint: boolean
}

export interface StageActor extends StageLocation {
  name: string
  layer: string
  file: string
  scene?: string
  source?: string
  changed?: Array<'x' | 'y' | 'z'>
  placementCommand?: string
  placementBlocked?: boolean
  mirrored?: boolean
  x: number
  y: number
  z: number
  w?: number
  h?: number
  opacity: number
  visible: boolean
  editable: boolean
}

export interface DebugVisual {
  revision: number
  width: number
  height: number
  file?: string
  current: StageLocation & { cmd: string; label?: string }
  reason?: string
  running?: boolean
  waiting: boolean
  selected?: string
  available?: boolean
  nodes: StageNode[]
  edges: StageEdge[]
  cues: StageCue[]
  actors: StageActor[]
}

export type StageChanges = Partial<Pick<StageActor, 'x' | 'y' | 'z' | 'opacity' | 'visible'>>

export type StageAction =
  | { action: 'reveal' | 'breakpoint'; key: string; revision: number }
  | { action: 'adjust'; key: string; revision: number; changes: StageChanges }
  | { action: 'input'; x: number; y: number; revision: number }
  | { action: 'apply'; key: string; revision: number; targets?: Target[] }

export interface StageProps {
  visual: DebugVisual | undefined
  png: string | undefined
  onAction: (action: StageAction) => void
  busy: boolean
}
