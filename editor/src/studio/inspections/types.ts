export type InspectionCommand =
  | {action:'status'|'cancel'}
  | {action:'setAll'; enabled:boolean}
  | {action:'add'; json:string}
  | {action:'remove'; id:string}
  | {action:'enable'; id:string; enabled:boolean}
  | {action:'run'; path:string; text:string}

export interface InspectionDiagnostic {
  code:string
  severity:'info'|'warning'|'error'
  path:string
  line:number
  column:number
  endLine:number
  endColumn:number
  message:string
}

export interface InspectionRule {
  id:string
  name:string
  builtIn:boolean
  enabled:boolean
  blocked:boolean
  extensions:string[]
  reason?:'CAPABILITY'|'INCOMPATIBLE'|'UNSUPPORTED_RULE'|'TIMEOUT'|'CRASHED'|'INVALID_REPLY'
}

export interface InspectionReport {
  protocol:'Caesura.Studio.Inspections/1'
  sessionId:string
  enabled:boolean
  rules:InspectionRule[]
  checked:number
  truncated:boolean
  diagnostics:InspectionDiagnostic[]
  document?:{path:string; textSha256:string}
}
