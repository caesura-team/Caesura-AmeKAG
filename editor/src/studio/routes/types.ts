// A renderer chooses limits and menu ordinals. Executables, project roots
// and the saved script snapshot belong to the desktop process.
export interface RouteLimits {
  maxTokens:number
  maxStates:number
  maxDepth:number
  timeMs:number
}

export type RouteInput = RouteLimits & {seed:number} & (
  | {mode:'explore'}
  | {mode:'replay';snapshot:string;decisions:number[];proof:string}
)
export type RouteLocation = {
  path:string
  line:number
  offset:number
  token:number
  cmd:string
  label?:string
  presentation?:boolean
}
export type RouteNode = RouteLocation & {id:number}
export type RouteEdge = {from:number;to:number;choice?:number;hits:number}
export type RouteChoice = {
  step:number
  pick:number
  visible:number
  text:string
  target:string
  state:string
}
export type RouteResult = {
  status:'ending'|'failure'|'barrier'|'unknown'|'budget'|'loop'|'joined'
  reason:string
  where?:RouteLocation
  choices:RouteChoice[]
  decisions:number[]
  steps:number[]
  state:string
  random:number
  proof:string
}
export type RouteReport = {
  schema:1
  mode:'explore'|'replay'
  entry:string
  status:'complete'|'partial'|'verified'|'diverged'
  snapshot:string
  sourceHash:string
  revisions:Record<string,string>
  ignoredLua:number
  seed:number
  limits:RouteLimits
  runs:number
  elapsedMs:number
  firstFailure?:number
  limit?:string
  omitted:number
  nodes:RouteNode[]
  edges:RouteEdge[]
  results:RouteResult[]
  unvisited:RouteLocation[]
  unvisitedCount:number
  unparsed:{path:string;reason:string}[]
}
