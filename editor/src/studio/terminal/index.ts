import type { StudioResult } from '../bridge'

export type TerminalRequest =
  | { action: 'open'; cols: number; rows: number }
  | { action: 'input'; id: string; data: string }
  | { action: 'resize'; id: string; cols: number; rows: number }
  | { action: 'close'; id: string }

export type TerminalReply = { id: string; shell: string } | null

export type TerminalEvent = { sessionId: string; id: string } & (
  | { kind: 'output'; data: string }
  | { kind: 'exit'; code: number }
)

export interface TerminalBridge {
  terminal?(sessionId: string, input: TerminalRequest): Promise<StudioResult<TerminalReply>>
  onTerminalEvent?(callback: (event: TerminalEvent) => void): () => void
}

export { TerminalPane } from './Terminal'
