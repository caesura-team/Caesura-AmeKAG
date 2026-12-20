export type Span = { token: number; cmd: string; start: number; end: number }
export type Literal = Span & { expected: string }
export type Label = Literal & { name: string }
export type Edge = Literal & {
  from: string | null; kind: 'next' | 'jump' | 'call' | 'choice' | 'link'; target: string
  mode: 'label' | 'file' | 'dynamic' | 'invalid'; name?: string; path?: string; conditional?: boolean
  caption?: Pick<Literal,'start'|'end'|'expected'>
  condition?: Pick<Literal,'start'|'end'|'expected'>
  lineId?: Param
}
export type Asset = Literal & {
  field: string; path: string; mode: 'static' | 'dynamic' | 'invalid'
  dataBytes?: number; reason?: string; preload?: 'single' | 'quoted' | 'bare'
}
export type Param = Pick<Literal, 'start' | 'end' | 'expected'> & { field: string }
export type CastLine = Span & {
  from: string | null; opaque?: boolean
  speaker?: Param; text?: Param; portrait?: Param; voice?: Param
  lineId?: Param; voiceEn?: Param; voiceJa?: Param; voiceZh?: Param
}
export type Issue = Literal & { kind: string; from: string | null }
export type Semantics = {
  schema: 1; bytes: number; complete: boolean; tokens: Span[]; definitions: Label[]; edges: Edge[]
  assets: Asset[]; issues: Issue[]; exits: (Literal & { from: string | null; conditional?: boolean })[]
  cast?: CastLine[]
  castAssets?: (Pick<Literal,'start'|'end'|'expected'> & { id:string; path:string })[]
  castIssue?: boolean
}
export type SemanticsSource = { text: string; revision: string; version?: number; dirty?: boolean }
export type IndexedFile = {
  file: string; source: string; raw: string; bytes: number; version: number; revision: string
  open: boolean; dirty: boolean; data: Semantics; labels: ReadonlyMap<string, Label[]>
}
export type ResolutionState = 'resolved' | 'dynamic' | 'ambiguous' | 'missing' | 'unreadable' | 'invalid'
export type Target = { state: ResolutionState; file?: string; name?: string | null; start?: number; end?: number }
export type Stats = { read: number; parsed: number; reused: number; total: number; completed: number; bytes: number }
export interface IndexView {
  generation: number
  files: ReadonlyMap<string, IndexedFile>
  errors: ReadonlyMap<string, string>
  affected: string[]
  stats: Stats
  incoming(file: string, name: string | null): { file: string; edge: Edge }[]
  resolve(file: string, edge: Edge): Target
  media: ReadonlyMap<string, ReadonlyMap<string, { file: string; asset: Asset }>>
}
export class SemanticIndex {
  readonly view?: IndexView
  cancel(): void
  sync(request: {
    paths: readonly string[]; active?: string; buffers: ReadonlyMap<string, SemanticsSource>
    read: (path: string) => Promise<SemanticsSource>
    parse: (path: string, source: string, signal?: AbortSignal) => Promise<Semantics>
    progress?: (stats: Stats) => void
    signal?: AbortSignal; reload?: boolean
  }): Promise<IndexView>
}
