import type { StoryFragment } from './storyGraph'
import type { TimelineCue } from './timeline'
import type { PositionedEdit } from './positionedEdits'

export type StudioResult<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string } }

export interface StudioRecentProject {
  projectId: string
  name: string
  root: string
}

export interface StudioWorkspace extends StudioRecentProject {
  sessionId: string
  entry: string
  documents: string[]
}

export interface StudioDocument {
  path: string
  text: string
  revision: string
}

export interface StudioDraft {
  path: string
  text: string
  baseRevision: string
}

export type StudioTemplate = 'blank' | 'basic' | 'showcase'

export type StudioAssetKind = 'bg' | 'fg' | 'bgm' | 'se' | 'voice'

export interface StudioAsset {
  path: string
  kind: StudioAssetKind
  name: string
}

export interface StudioSceneOutline {
  scenes: { label: string | null; offset: number }[]
  labels: string[]
  appendOffset: number
  graph?: Omit<StoryFragment, 'path'>
  timeline?: TimelineCue[]
  properties?: {
    label: string | null
    offset: number
    name: string
    x?: Omit<PositionedEdit, 'text'> & { value: number }
    y?: Omit<PositionedEdit, 'text'> & { value: number }
  }[]
}

export interface StudioFrame {
  frameId: string
  scene: string
  tokenIndex: number
  width: number
  height: number
  png: string
}

export interface StudioBridge {
  previewFrame?(sessionId: string): Promise<StudioResult<StudioFrame>>
  listAssets?(sessionId: string): Promise<StudioResult<{ assets: StudioAsset[] }>>
  importAsset?(sessionId: string, kind: StudioAssetKind): Promise<StudioResult<StudioAsset | null>>
  assetPreviewUrl?(sessionId: string, path: string): Promise<StudioResult<string>>
  sceneBoundaries?(sessionId: string, input: { path: string; text: string }): Promise<StudioResult<StudioSceneOutline>>
  openGuide?(): Promise<StudioResult<unknown>>
  createProject?(template: StudioTemplate): Promise<StudioResult<StudioWorkspace | null>>
  previewStart?(sessionId: string): Promise<StudioResult<{ running: boolean }>>
  exportWindows?(sessionId: string): Promise<StudioResult<{ output: string; log: string } | null>>
  exportWeb?(sessionId: string): Promise<StudioResult<{ output: string; log: string } | null>>
  onCloseRequested?(callback: () => void): () => void
  confirmWindowClose?(): Promise<StudioResult<unknown>>
  initialProject?(): Promise<StudioResult<StudioWorkspace | null>>
  openProject(): Promise<StudioResult<StudioWorkspace | null>>
  reopenProject(projectId: string): Promise<StudioResult<StudioWorkspace | null>>
  recentProjects(): Promise<StudioResult<StudioRecentProject[]>>
  closeProject(sessionId: string): Promise<StudioResult<unknown>>
  readDocument(sessionId: string, path: string): Promise<StudioResult<StudioDocument>>
  saveDocument(sessionId: string, path: string, text: string, expectedRevision: string): Promise<StudioResult<StudioDocument>>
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
