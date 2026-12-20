export type ScmRequest =
  | { action: 'status' }
  | { action: 'stage' | 'unstage'; revision: string; path: string }
  | { action: 'diff'|'scenes'; revision: string; path: string; staged: boolean }
  | { action: 'review'; revision: string; message: string }
  | { action: 'commit'; ticket: string }

export interface Change {
  path: string
  status: string
  conflict?:string
}

export interface ScmStatus {
  kind: 'status'
  revision: string
  branch: string | null
  head: string | null
  working: Change[]
  staged: Change[]
  hiddenStaged: number
  hiddenWorking: number
  readOnly?: string
  commitBlocked?: string
}

export type Inspection =
  | { kind: 'diff'; path: string; staged: boolean; patch: string }
  | { kind:'scenes'; path:string; staged:boolean; revision:string; before:string; after:string;
      ours?:string; theirs?:string; conflict?:string }
  | { kind: 'review'; revision: string; message: string; patch: string; files: string[]; ticket: string }
export type ScmReply = ScmStatus | Inspection | { kind: 'unavailable'; message: string }
