import { describe, expect, it } from 'vitest'
import { buildStoryGraph, type StoryFragment } from './storyGraph'

function part(path: string, label: string, links: StoryFragment['links']): StoryFragment {
  return { path, scenes: [{ label: null, offset: 0 }, { label, offset: 12 }], links }
}

describe('Studio project graph', () => {
  it('uses file plus label identity and marks cycles without looping', () => {
    const a = part('story.ks', '*start', [
      { from: null, target: '*start', kind: 'next', offset: 0 },
      { from: '*start', target: 'side.ks', kind: 'jump', offset: 23 },
    ])
    const b = part('side.ks', '*start', [
      { from: null, target: '*start', kind: 'next', offset: 0 },
      { from: '*start', target: 'story.ks', kind: 'choice', offset: 27 },
    ])
    const graph = buildStoryGraph([a, b], 'story.ks')
    expect(graph.nodes).toHaveLength(4)
    expect(graph.nodes.every((node) => node.reachable && node.cycle)).toBe(true)
    expect(graph.columns).toHaveLength(1)
    const jump = graph.edges.find((edge) => edge.kind === 'jump')!
    expect(graph.nodes.find((node) => node.id === jump.to)?.path).toBe('side.ks')
  })

  it('keeps dynamic and missing edges distinct and links their source locations', () => {
    const a = part('story.ks', '*unused', [
      { from: null, target: '$f.next', kind: 'jump', offset: 12, dynamic: true },
      { from: null, target: '*missing', kind: 'choice', offset: 30 },
    ])
    const graph = buildStoryGraph([a], 'story.ks')
    expect(graph.edges.map((edge) => [edge.state, edge.offset])).toEqual([
      ['dynamic', 12], ['missing', 30],
    ])
    expect(graph.nodes.find((node) => node.label === '*unused')?.reachable).toBe(false)
  })

  it('uses the actual packaged script path without adding a guessed basename edge', () => {
    const a = part('story.ks', '*start', [
      { from: null, target: 'nested/side.ks', kind: 'jump', offset: 4 },
      { from: null, target: 'side.ks', kind: 'jump', offset: 47 },
    ])
    const b = part('assets/script/nested/side.ks', '*start', [])
    const graph = buildStoryGraph([a, b], 'story.ks')
    expect(graph.edges.map((edge) => edge.state)).toEqual(['resolved', 'missing'])
    expect(graph.nodes.find((node) => node.path === b.path && node.label === null)?.reachable).toBe(true)
  })
})
