export type Track = 'background' | 'character' | 'camera' | 'music' | 'sound' | 'voice' | 'clock'
export type Attribute = 'x' | 'y' | 'alpha' | 'rotation' | 'scale' | 'scale_x' | 'scale_y'
  | 'anchor_x' | 'anchor_y' | 'clip_x' | 'clip_y' | 'clip_w' | 'clip_h'
export type Easing = 'linear' | 'ease_in' | 'ease_out' | 'ease_in_out' | 'back_out' | 'cubic_bezier'
export type Curve = {x1:number; y1:number; x2:number; y2:number}

// Source positions are half-open UTF-8 byte ranges in the normalized buffer.
// Time is local to one straight-line fragment, in integer milliseconds.
export interface PerformanceClip {
  start:number
  end:number
  at:number
  delay:number
  duration:number
  blocking:boolean
  cmd:string
  track:Track
  target:string
  asset?:string
  timeKey?:string
  fields:Record<string, {start:number; end:number; value:string}>
}

export interface PerformanceSequence {
  label:string | null
  start:number
  end:number
  duration:number
  clips:PerformanceClip[]
  barrier:{cmd:string; start:number; kind:'input'|'flow'|'script'|'dynamic'|'unknown'|'audio'|'comment'|'end'|'invalid'|'scene'}
  issue?:string
}
