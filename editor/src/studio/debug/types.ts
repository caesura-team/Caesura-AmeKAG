import type { PositionedEdit } from '../positionedEdits'
import type { DebugVisual, StageAction } from './stageTypes'

export interface Location {
  path: string
  line: number
  column: number
}
export interface SourcePoint extends Location {
  enabled: boolean
  condition?: string
  hitCondition?: string
  logMessage?: string
  verified?: boolean
  message?: string
}
export interface Frame {
  id: number
  name: string
  path?: string
  line: number
  column: number
  revision?: string
}
export interface Scope {
  name: string
  variablesReference: number
}
export interface Variable extends Scope {
  value: string
  type: string
  evaluateName?: string
}
export interface Evaluation {
  result: string
  type: string
  variablesReference: number
}
export interface WritebackPlan {
  path: string
  line: number
  revision: string
  edits: PositionedEdit[]
}
export interface DebugOptions {
  trace?: {seed:number;maxBytes:number;profile:boolean}
  replay?: true
  stopOnEntry: boolean
  breakOnError: boolean
  breakpoints: SourcePoint[]
  revisions: { path: string; revision: string }[]
}

export type Move = 'next' | 'stepIn' | 'stepOut' | 'stepBack' | 'reverseContinue' | 'continue'
export type DebugCommand =
  | { command:'route'|'failureRoute'|'exportRoute';pauseId:number }
  | { command:'rewindChoice';pauseId:number;choiceId:number }
  | { command: 'stop' | 'pause' }
  | ({ command: 'select' } & Location)
  | { command: 'points'; path: string; points: SourcePoint[] }
  | { command: 'stage'; action: StageAction }
  | { command: 'exceptions'; enabled: boolean }
  | { command: Move | 'stack'; pauseId: number }
  | { command: 'scopes'; pauseId: number; frameId: number }
  | { command: 'variables'; pauseId: number; variablesReference: number }
  | { command: 'evaluate'; pauseId: number; frameId: number; expression: string }
  | { command: 'setVariable'; pauseId: number; variablesReference: number; name: string; value: string }
  | { command: 'setExpression'; pauseId: number; frameId: number; expression: string; value: string }
  | { command: 'watchData'; pauseId: number; frameId: number; paths: string[] }

export type DebugEvent = { sessionId: string; runId: string; seq: number } & (
  | { kind: 'stopped'; pauseId: number; reason: string; description?: string }
  | { kind: 'running' | 'variables' | 'ended' }
  | { kind: 'frame'; visual: DebugVisual; png?: string }
  | { kind: 'bindings'; path: string; points: SourcePoint[] }
  | ({ kind: 'navigate' } & Location)
  | { kind: 'output'; text: string; error: boolean; path?: string; line?: number; column?: number }
)
export type Phase = 'idle' | 'starting' | 'running' | 'waiting' | 'paused' | 'stopping'
export interface ConsoleItem {
  text: string
  type: 'error' | 'message' | 'input' | 'result' | 'task'
  location?: Location
}
export const stopReasons = new Map([
  ['step', '单步'], ['entry', '入口'], ['breakpoint', '命中断点'], ['data breakpoint', '变量已变化'],
  ['pause', '已暂停'], ['exception', '指令异常'],
])
export function pointKey(point: Location) {
  return JSON.stringify([point.path, point.line, point.column])
}
