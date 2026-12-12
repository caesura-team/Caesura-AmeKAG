import { useLayoutEffect, useRef, useState } from 'react'
import type { DebugVisual, StageCue, StageProps } from './stageTypes'

interface Props {
  visual: DebugVisual
  locked: boolean
  send: StageProps['onAction']
}

const commands = new Map([
  ['bg', '背景'], ['csp', '登场'], ['csd', '离场'], ['csl', '移动'], ['ch', '对白'], ['text', '旁白'],
  ['call', '调用'], ['return', '返回'], ['jump', '跳转'], ['goto', '跳转'], ['next', '继续'],
  ['choice', '选项'], ['select', '选择'], ['button', '选项'], ['p', '翻页'], ['end', '结束'], ['save', '存档'],
  ['playbgm', '音乐'], ['playse', '音效'], ['playvoice', '语音'], ['stopbgm', '停音乐'], ['stopse', '停音效'],
  ['stopvoice', '停语音'], ['trans', '转场'], ['wait', '等待'], ['label', '场景'],
  ['set', '赋值'], ['inc', '递增'], ['dec', '递减'], ['eval', '求值'],
])

// Long chapters can contain thousands of cues. Only mount the visible span
// and a margin large enough to tab into adjacent columns without a remount.
function useStrip(count: number, width: number, activeIndex: number) {
  const ref = useRef<HTMLDivElement>(null)
  const [page, setPage] = useState(0)
  const update = () => {
    if (ref.current) setPage(Math.floor(ref.current.scrollLeft / width / 16))
  }

  useLayoutEffect(() => {
    function reveal() {
      const area = ref.current
      if (!area) return
      if (activeIndex >= 0) {
        const left = activeIndex * width
        if (left < area.scrollLeft || left + width > area.scrollLeft + area.clientWidth) {
          area.scrollLeft = Math.max(0, left - (area.clientWidth - width) / 2)
        }
      }
      update()
    }
    reveal()
    if (!ref.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(reveal)
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [count, width, activeIndex])

  const start = Math.min(Math.max(0, count - 64), Math.max(0, page * 16 - 16))
  return { ref, start, end: Math.min(count, start + 64), update }
}

function focusIndex(items: { key: string; current: boolean }[], selected?: string) {
  const chosen = items.findIndex(item => item.key === selected)
  return chosen >= 0 ? chosen : items.findIndex(item => item.current)
}

const nodeWidth = 104

export function StageGraph({ visual, locked, send }: Props) {
  const { nodes, edges, revision, selected } = visual
  const indexes = new Map(nodes.map((node, index) => [node.key, index]))
  const links = edges.filter(edge => !edge.to && indexes.has(edge.from))
  const externalIndex = links.findIndex(edge => edge.key === selected)
  const count = nodes.length + links.length
  const { ref, start, end, update } = useStrip(count, nodeWidth,
    externalIndex < 0 ? focusIndex(nodes, selected) : nodes.length + externalIndex)

  if (!nodes.length) return <p className="stage-empty">当前剧本没有可定位的场景</p>
  return (
    <div ref={ref} className="stage-strip stage-graph" onScroll={update}>
      <div className="stage-graph-content" style={{ width: count * nodeWidth }}>
        <svg aria-hidden="true" width={(end - start) * nodeWidth} height={26} style={{ left: start * nodeWidth }}>
          {edges.map(edge => {
            const from = indexes.get(edge.from)
            const to = edge.to ? indexes.get(edge.to) : undefined
            if (from === undefined || to === undefined || Math.min(from, to) >= end || Math.max(from, to) < start) return null
            const x = (from - start) * nodeWidth + 52
            const y = (to - start) * nodeWidth + 52
            const depth = Math.max(0, 15 - Math.abs(to - from) * 4)
            const route = x === y ? 'M' + (x - 11) + ' 25 c0 -26 22 -26 22 0' :
              'M' + x + ' 25 C' + x + ' ' + depth + ' ' + y + ' ' + depth + ' ' + y + ' 25'
            const tip = x === y ? y + 11 : y
            return (
              <g key={edge.key} data-live={nodes[from].current} data-kind={edge.kind}>
                <title>{commands.get(edge.kind) ?? edge.kind} → {edge.target}</title>
                <path d={route} />
                <path d={'M' + (tip - 3) + ' 21l3 4 3-4'} />
              </g>
            )
          })}
        </svg>
        <div className="stage-node-row" style={{ paddingLeft: start * nodeWidth }}>
          {nodes.slice(start, end).map(node => (
            <button key={node.key} type="button" data-node={node.key} aria-current={node.current}
              aria-pressed={node.key === selected} disabled={locked || !node.line}
              title={node.label + (node.line ? ' · 第 ' + node.line + ' 行' : '')}
              onClick={() => send({ action: 'reveal', key: node.key, revision })}>{node.label}</button>
          ))}
          {links.slice(Math.max(0, start - nodes.length), Math.max(0, end - nodes.length)).map(edge => (
            <button key={edge.key} type="button" data-edge={edge.key} aria-pressed={edge.key === selected}
              disabled={locked || (!edge.line && !edge.external)}
              title={(commands.get(edge.kind) ?? edge.kind) + ' · ' + (edge.target || '动态目标')}
              onClick={() => send({ action: 'reveal', key: edge.key, revision })}>
              {edge.external ? '↗ ' : '? '}{edge.target || '动态目标'}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

function lane(cue: StageCue): 'audio' | 'visual' | 'story' {
  if (/^(?:play|stop)(?:bgm|voice|se)$/.test(cue.cmd)) return 'audio'
  if (/^(?:bg|csp|csl|csd|trans|fg)$/.test(cue.cmd)) return 'visual'
  return 'story'
}

const cueWidth = 54

export function StageTimeline({ visual, locked, send }: Props) {
  const { cues, selected, revision } = visual
  const { ref, start, end, update } = useStrip(cues.length, cueWidth, focusIndex(cues, selected))
  if (!cues.length) return <p className="stage-empty">当前指令没有可定位的演出事件</p>
  return (
    <div className="stage-timeline">
      <div className="stage-legend" aria-hidden="true">
        <span>行</span><span>剧情</span><span>画面</span><span>声音</span>
      </div>
      <div className="stage-strip" ref={ref} onScroll={update}>
        <div className="stage-ticks" style={{ width: cues.length * cueWidth, paddingLeft: start * cueWidth }}>
          {cues.slice(start, end).map((cue, offset) => {
            const inline = cues[start + offset - 1]?.line === cue.line || cues[start + offset + 1]?.line === cue.line
            const position = '第 ' + cue.line + ' 行' + (cue.column ? '，第 ' + cue.column + ' 列' : '')
            const title = '[' + cue.cmd + '] ' + (cue.detail || '') + ' · ' + position
            const breakpoint = (cue.breakpoint ? '移除断点' : '添加断点') + ' · ' + position
            return (
              <div key={cue.key} className="stage-tick" data-current={cue.current}>
                <button type="button" data-break={cue.key} aria-pressed={cue.breakpoint} title={breakpoint}
                  aria-label={breakpoint} disabled={locked || !cue.line}
                  onClick={() => send({ action: 'breakpoint', key: cue.key, revision })}>
                  {cue.breakpoint && <i aria-hidden="true" />}{cue.line}{inline && cue.column && ':' + cue.column}
                </button>
                <button type="button" data-cue={cue.key} data-lane={lane(cue)} disabled={locked || !cue.line}
                  aria-current={cue.current} aria-pressed={cue.key === selected} title={title} aria-label={title}
                  onClick={() => send({ action: 'reveal', key: cue.key, revision })}>
                  {commands.get(cue.cmd) || cue.cmd}
                </button>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
