import { useState } from 'react'
import type { PositionedEdit } from './positionedEdits'
import { canSwapTimelineCues, planTimelineSwap, type TimelineCue } from './timeline'

const cueLabels: Record<string, string> = {
  ch: '角色台词', p: '等待翻页', text: '旁白',
  bg: '背景', csp: '显示立绘', csl: '移动立绘', csd: '隐藏立绘',
  playbgm: '背景音乐', playse: '音效', playvoice: '语音',
  stopbgm: '停止背景音乐', stopse: '停止音效', stopvoice: '停止语音',
  wait: '等待', trans: '转场', select: '选择', end: '结束',
  tween:'补间', camera:'镜头', delay:'等待',
  jump: '跳转', goto: '跳转', call: '调用', return: '返回', save: '存档',
}

export function AuthorTimeline({ cues, disabled, navigate, apply }: {
  cues: TimelineCue[]
  disabled: boolean
  navigate: (offset: number) => void
  apply: (edits: readonly PositionedEdit[]) => void
}) {
  const [error, setError] = useState<string>()

  function swap(first: TimelineCue, second: TimelineCue) {
    try {
      apply(planTimelineSwap(first, second))
      setError(undefined)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '无法调整演出顺序。')
    }
  }

  return (
    <details className="studio-position-inspector studio-timeline">
      <summary>演出时间线</summary>
      <ol>
        {cues.map((cue, index) => {
          const earlier = cues[index - 1]
          const later = cues[index + 1]
          const label = cueLabels[cue.cmd] ?? cue.cmd
          return (
            <li key={cue.start}>
              <button className="studio-cue-location" type="button" onClick={() => navigate(cue.start)}
                title={cue.detail ? label + ' · ' + cue.detail : label}>
                <strong>{label}</strong>
                {cue.detail && <span>{cue.detail}</span>}
              </button>
              <button type="button" aria-label={`上移 ${label}`}
                disabled={disabled || !canSwapTimelineCues(cue, earlier)}
                onClick={() => swap(cue, earlier)}>↑</button>
              <button type="button" aria-label={`下移 ${label}`}
                disabled={disabled || !canSwapTimelineCues(cue, later)}
                onClick={() => swap(cue, later)}>↓</button>
            </li>
          )
        })}
      </ol>
      {error && <p role="alert" className="studio-error">{error}</p>}
    </details>
  )
}
