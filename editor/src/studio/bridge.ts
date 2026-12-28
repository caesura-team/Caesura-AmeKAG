import type { StoryFragment } from './storyGraph'
import type { TimelineCue } from './timeline'
import type { PositionedEdit } from './positionedEdits'
import type { DebugOptions, DebugEvent, DebugCommand } from './debug/types'
import type { LanguageInput, LanguageResult } from './language'
import type { ScmReply, ScmRequest } from './scm'
import type { TerminalBridge } from './terminal'

export type StudioResult<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string } }

export const mcpClients = {
  codex: 'Codex', cursor: 'Cursor', vscode: 'VS Code', claude: 'Claude', gemini: 'Gemini CLI',
  opencode: 'OpenCode', 'opencode-v1': 'OpenCode v1', cline: 'Cline', roo: 'Roo Code',
  windsurf: 'Windsurf', json: '通用 JSON',
}
export type McpClient = keyof typeof mcpClients

export interface StudioRecentProject {
  projectId: string
  name: string
  root: string
  missing?: boolean
}

export type ToolGroup = 'workspace' | 'native' | 'web' | 'debug' | 'terminal' | 'git'
export interface ToolIssue {
  code: 'MISSING' | 'CHANGED' | 'INVALID' | 'ARCHITECTURE' | 'VERSION' | 'PROTOCOL' | 'PLATFORM'
    | 'UNREADABLE' | 'NOT_BUNDLED'
  component: 'manifest' | 'studio' | 'engine' | 'runtime' | 'lua' | 'python' | 'node' | 'scripts'
    | 'templates' | 'web' | 'debug' | 'terminal' | 'git'
}
export interface ToolReport {
  studioVersion: string
  engineVersion: string | null
  platform: 'windows-x64' | 'linux-x64' | 'macos-arm64' | 'unsupported'
  checks: Record<ToolGroup, ToolIssue[]>
}

export interface StudioWorkspace extends StudioRecentProject {
  sessionId: string
  entry: string
  documents: string[]
  draftRemainder?: boolean
  imported?: { source: string; draftCount: number; draftRemainder?: boolean }
  recovery?: { blocked:boolean; message:string }
  compatibility?: { entryMode: 'explicit' | 'inferred' | 'unmanaged'; version: string }
}

export interface StudioDocument {
  path: string
  text: string
  revision: string
}

export interface StudioDraft {
  related?: string[]
  path: string
  text: string
  baseRevision: string
}

export type StudioTemplate = 'blank' | 'basic' | 'showcase'
export interface StudioProjectFolder { token: string; root: string }
export interface StudioCreation { name: string; token: string; story?: string }

export type StudioAssetKind = 'bg' | 'fg' | 'bgm' | 'se' | 'voice'

export interface StudioAsset {
  path: string
  kind: StudioAssetKind
  name: string
  recoveryPending?: boolean
}

export type ImportResolution = 'keep' | 'rename' | 'replace' | 'cancel'
export interface StudioImportConflict {
  conflict: true
  protectedName?: boolean
  token: string
  asset: StudioAsset
  identical: boolean
  blocked?: string
  suggestion: string
  references: StudioAssetReferenceReport['references']
  unproven: StudioAssetReferenceReport['unproven']
}

export interface StudioSceneOutline {
  performance?: import('./performance/types').PerformanceSequence[]
  performanceUnavailable?: boolean
  scenes: { label: string | null; offset: number }[]
  labels: string[]
  appendOffset: number
  graph?: Omit<StoryFragment, 'path'>
  timeline?: TimelineCue[]
  properties?: {
    placementBlocked?: boolean
    layer?: string
    label: string | null
    offset: number
    name: string
    tokenIndex?: number
    x?: Omit<PositionedEdit, 'text'> & { value: number }
    y?: Omit<PositionedEdit, 'text'> & { value: number }
    z?: Omit<PositionedEdit, 'text'> & { value: number }
  }[]
}

export interface StudioFrame {
  frameId: string
  scene: string
  tokenIndex: number
  width: number
  height: number
  png: string
  source?: string
  revision?: string
  logicalWidth?: number
  logicalHeight?: number
  anchors?: { tokenIndex: number; x: number; y: number; z: number
    layer?: string; name?: string; w?: number; h?: number; visible?: boolean; opacity?: number
    blocked?: string; mirrored?: boolean }[]
  pausedAt?: number
  requestedStop?: number
}

export type StudioCheckTarget = 'native' | 'web'

export interface StudioDiagnostic {
  path?: string
  line?: number
  column?: number
  endLine?: number
  endColumn?: number
  target?: string
  severity: 'error' | 'warning' | 'info'
  code: string
  message: string
}

export interface StudioCheckReport {
  schema: 1
  target: StudioCheckTarget
  diagnostics: StudioDiagnostic[]
  passed: boolean
}

export type StudioExportTarget = 'native' | 'windows' | 'web'

export type GameIdentity = {gameId:string;name:string;version:string}
export type UpdateRole = 'base'|'target'|'patch'|'manifest'|'authority'|'signature'
export type UpdateFile = {token:string;name:string;size:number;sha256:string}
export type UpdateRequest = {
  gameId:string
  files:Partial<Record<UpdateRole,string>>
} & ({action:'plan'} | {action:'build';planSha256:string} | {action:'apply'|'rollback';authoritySha256:string}
  | {action:'snapshot';confirmedSha256:string})
type UpdateVersion = {name:string;version:string;bytes:number;sha256:string}
export type UpdateComparison = {
  signed:false
  manifestSha256:string
  base:UpdateVersion
  target:UpdateVersion
  reusedBytes:number
  changeCounts:Record<'added'|'removed'|'modified',number>
  examples:Record<'added'|'removed'|'modified',string[]>
}
type UpdateDelivery = {token:string;folderName:string;artifacts:Omit<UpdateFile,'token'>[]}
export type UpdateResult = {gameId:string;sent:false} & (
  ({phase:'planned'} & UpdateComparison) |
  ({phase:'awaiting_signature'} & UpdateDelivery & UpdateComparison) |
  ({phase:'rebuilt'|'rolled_back';signer:string;version:string;manifestSha256:string} & UpdateDelivery) |
  ({phase:'local_snapshot'} & UpdateDelivery))
export type AndroidRuntime = {name:string;sha256:string;files:Record<'libCaesuraAmeKAG.so'|'libSDL3.so',string>}
export type InstallerOptions = {format:'windows-installer'|'linux-appimage'|'macos-dmg';suffix:string;available:boolean;icon?:string
  androidRuntime?:AndroidRuntime}
export type MobileReceipt = GameIdentity & {platform:'android'|'ios';buildNumber:number;applicationId:string
  sourceSha256:string;projectSha256:string;runtimeReady:boolean;runtimeSha256?:string;resourceCount:number
  artifacts:{name:string;size:number;sha256:string}[]}
export type InstallerReceipt = GameIdentity & {format:InstallerOptions['format'];sourceSha256:string;inventorySha256:string
  sizeGroups?:Record<string,number>
  architecture:string;entry:string;checks:{files:number;signature:string;notarization?:string;runtime?:string}
  artifacts:{name:string;size:number;sha256:string}[]}
export type IdentityPlan = {token:string;action:'upgrade'|'update'|'independent';before:GameIdentity|null;after:GameIdentity}

export interface StudioExportJob {
  jobId: string
  target: StudioExportTarget
  phase: 'checking' | 'building' | 'verifying' | 'publishing' | 'cancelling' | 'succeeded' | 'failed' | 'cancelled'
  cancellable: boolean
  output: string
  log: string
  error?: { code: string; message: string }
  artifacts?: { name: string; sha256: string; size: number }[]
}

export function exportFinished(job: StudioExportJob): boolean {
  return job.phase === 'succeeded' || job.phase === 'failed' || job.phase === 'cancelled'
}

export interface StudioTranslationEntry {
  key: string
  scene: string
  source: string
  translation: string
  previous?: string
  status: 'translated' | 'missing' | 'unproven'
}

export interface StudioTranslationReport {
  schema: 1
  language: string
  targetPath: string
  revision: string
  passed: boolean
  applied: boolean
  unchanged?: boolean
  entries: StudioTranslationEntry[]
  issues: { severity: StudioDiagnostic['severity']; code: string; message: string; key?: string; scene?: string }[]
}

export interface StudioAssetReferenceReport {
  schema: 1
  oldPath: string
  newPath: string | null
  revision: string
  passed: boolean
  applied: boolean
  retainsOriginal: boolean
  references: { path: string; line: number; column: number; command: string; kind: 'rewrite' | 'retained'; before?: string; after?: string }[]
  unproven: { path: string; line?: number; command?: string; reason: string }[]
  issues: { severity: StudioDiagnostic['severity']; code: string; message: string }[]
}

export interface StudioBridge extends TerminalBridge {
  toolReport?(refresh?: boolean): Promise<StudioResult<ToolReport>>
  exportDiagnostics?(): Promise<StudioResult<boolean>>
  revealRecent?(projectId: string): Promise<StudioResult<null>>
  duplicateRecent?(projectId: string): Promise<StudioResult<StudioWorkspace | null>>
  relocateRecent?(projectId: string): Promise<StudioResult<StudioWorkspace | null>>
  sourceControl?(sessionId: string, input: ScmRequest): Promise<StudioResult<ScmReply>>
  saveHandoff?(sessionId:string,report:import('./scm/handoff').HandoffReport):Promise<StudioResult<boolean>>
  languageQuery?(sessionId: string, input: LanguageInput): Promise<StudioResult<LanguageResult>>
  cancelIndex?(sessionId: string): Promise<StudioResult<boolean>>
  exploreRoutes?(sessionId:string,input:import('./routes/types').RouteInput):
    Promise<StudioResult<import('./routes/types').RouteReport>>
  cancelRoutes?(sessionId:string):Promise<StudioResult<boolean>>
  inspections?(sessionId:string,command:import('./inspections/types').InspectionCommand):
    Promise<StudioResult<import('./inspections/types').InspectionReport>>
  debugStart?(sessionId: string, runId: string, options: DebugOptions): Promise<StudioResult<{ runId: string }>>
  debugCommand?(sessionId: string, runId: string, input: DebugCommand): Promise<StudioResult<unknown>>
  onDebugEvent?(callback: (event: DebugEvent) => void): () => void
  previewStop?(sessionId: string): Promise<StudioResult<unknown>>
  previewStatus?(sessionId: string): Promise<StudioResult<{ running: boolean }>>
  assetReferences?(sessionId: string, asset: string, newLeaf?: string): Promise<StudioResult<StudioAssetReferenceReport>>
  assetRename?(sessionId: string, asset: string, newLeaf: string, revision: string): Promise<StudioResult<StudioAssetReferenceReport>>
  authorPlatform?: string
  readIdentity?(id:string):Promise<StudioResult<GameIdentity|null>>
  distributionOptions?(id:string):Promise<StudioResult<InstallerOptions|null>>
  chooseInstallerTools?(id:string):Promise<StudioResult<InstallerOptions|null>>
  chooseInstallerIcon?(id:string,reset:boolean):Promise<StudioResult<InstallerOptions|null>>
  chooseAndroidRuntime?(id:string,reset:boolean):Promise<StudioResult<InstallerOptions|null>>
  buildInstaller?(id:string,jobId:string):Promise<StudioResult<InstallerReceipt>>
  buildMobileProject?(id:string,jobId:string,platform:'android'|'ios',buildNumber:number,reviewedSha256?:string):Promise<StudioResult<MobileReceipt>>
  showInstaller?(id:string,jobId:string,platform?:'android'|'ios'):Promise<StudioResult<unknown>>
  chooseUpdateInput?(id:string,role:UpdateRole):Promise<StudioResult<UpdateFile|null>>
  runPlayerUpdate?(id:string,input:UpdateRequest):Promise<StudioResult<UpdateResult|null>>
  showPlayerUpdate?(id:string,token:string):Promise<StudioResult<unknown>>
  planIdentity?(id:string,input:{name:string;version:string;independent:boolean}):Promise<StudioResult<IdentityPlan>>
  applyIdentity?(id:string,token:string):Promise<StudioResult<{identity:GameIdentity;backup:string|null;changed:boolean}>>
  localizeLint?(sessionId: string, language: string): Promise<StudioResult<StudioTranslationReport>>
  localizeExport?(sessionId: string, language: string): Promise<StudioResult<{ output: string } | null>>
  localizePreview?(sessionId: string, language: string): Promise<StudioResult<StudioTranslationReport | null>>
  localizeApply?(sessionId: string, language: string, revision: string): Promise<StudioResult<StudioTranslationReport>>
  checkProject?(sessionId: string, target: StudioCheckTarget): Promise<StudioResult<StudioCheckReport>>
  startExport?(sessionId: string, target: StudioExportTarget): Promise<StudioResult<StudioExportJob | null>>
  exportStatus?(sessionId: string, jobId: string): Promise<StudioResult<StudioExportJob>>
  cancelExport?(sessionId: string, jobId: string): Promise<StudioResult<StudioExportJob>>
  showExport?(sessionId: string, jobId: string): Promise<StudioResult<unknown>>
  previewFrame?(sessionId: string, input?: { frameId: string; x: number; y: number } |
    { frameId: string; stopAt: number }): Promise<StudioResult<StudioFrame>>
  listAssets?(sessionId: string): Promise<StudioResult<{ assets: StudioAsset[] }>>
  importAsset?(sessionId: string, kind: StudioAssetKind): Promise<StudioResult<StudioAsset | StudioImportConflict | null>>
  resolveImport?(sessionId: string, token: string, action: ImportResolution, name?: string): Promise<StudioResult<StudioAsset | null>>
  showAssetBackup?(sessionId: string, path: string): Promise<StudioResult<null>>
  assetPreviewUrl?(sessionId: string, path: string): Promise<StudioResult<string>>
  sceneBoundaries?(sessionId: string, input: { path: string; text: string }): Promise<StudioResult<StudioSceneOutline>>
  openGuide?(): Promise<StudioResult<unknown>>
  openWorkbench?(sessionId: string): Promise<StudioResult<{ launched: true }>>
  chooseProjectFolder?(): Promise<StudioResult<StudioProjectFolder | null>>
  forgetProjectFolder?(token: string): Promise<StudioResult<null>>
  createProject?(template: StudioTemplate, input?: StudioCreation): Promise<StudioResult<StudioWorkspace | null>>
  duplicateProject?(sessionId: string): Promise<StudioResult<StudioWorkspace | null>>
  previewStart?(sessionId: string): Promise<StudioResult<{ running: boolean }>>
  exportWindows?(sessionId: string): Promise<StudioResult<{ output: string; log: string } | null>>
  exportWeb?(sessionId: string): Promise<StudioResult<{ output: string; log: string } | null>>
  onCloseRequested?(callback: () => void): () => void
  confirmWindowClose?(): Promise<StudioResult<unknown>>
  initialProject?(): Promise<StudioResult<StudioWorkspace | null>>
  openProject(): Promise<StudioResult<StudioWorkspace | null>>
  importScript?(): Promise<StudioResult<StudioWorkspace | null>>
  mcpConfig?(sessionId: string, client: McpClient, writable: boolean): Promise<StudioResult<string>>
  revealOriginalDrafts?(sessionId: string): Promise<StudioResult<null>>
  refreshProject?(sessionId: string): Promise<StudioResult<StudioWorkspace>>
  reopenProject(projectId: string): Promise<StudioResult<StudioWorkspace | null>>
  recentProjects(): Promise<StudioResult<StudioRecentProject[]>>
  closeProject(sessionId: string): Promise<StudioResult<unknown>>
  readDocument(sessionId: string, path: string): Promise<StudioResult<StudioDocument>>
  createDocument?(sessionId: string, path: string, text: string, preserveEntry?: boolean): Promise<StudioResult<StudioDocument & {
    entry?: string; documents?: string[]; refreshFailed?: boolean
  }>>
  saveDocument(sessionId: string, path: string, text: string, expectedRevision: string): Promise<StudioResult<StudioDocument>>
  saveBatch?(sessionId:string, changes:{path:string;text:string;expectedRevision:string}[]):
    Promise<StudioResult<{status:'committed';files:{path:string;revision:string}[]}>>
  loadDraft(sessionId: string, path: string): Promise<StudioResult<StudioDraft | null>>
  storeDraft(sessionId: string, draft: StudioDraft): Promise<StudioResult<unknown>>
  clearDraft(sessionId: string, path: string, text: string): Promise<StudioResult<unknown>>
}

declare global {
  interface Window {
    caesuraStudio?: StudioBridge
  }
}

export async function request<T>(operation: () => Promise<StudioResult<T>>): Promise<StudioResult<T>> {
  try {
    return await operation()
  } catch {
    return { ok: false, error: { code: 'CONNECTION_LOST', message: '无法连接 Studio 服务。请重试。' } }
  }
}
