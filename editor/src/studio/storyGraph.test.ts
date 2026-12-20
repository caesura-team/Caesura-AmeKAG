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

  it('preserves both a reachable ending and an uncertain side branch in a cycle', () => {
    const script = part('assets/script/main.ks', '*again', [
      {from:null, kind:'next', target:'*again', offset:1},
      {from:'*again', kind:'choice', target:'*again', offset:13},
      {from:'*again', kind:'choice', target:'assets/script/final.ks::*yes', offset:17},
      {from:'*again', kind:'jump', target:'$f.route', offset:28, dynamic:true},
    ])
    const last = part('assets/script/final.ks', '*yes', [])
    last.exits = ['*yes']
    const graph = buildStoryGraph([script, last], script.path)
    const loop = graph.nodes.find(n => n.label === '*again')!
    const end = graph.nodes.find(n => n.label === '*yes')!
    expect(loop).toMatchObject({cycle:true, exit:'exit', uncertain:true})
    expect(end).toMatchObject({reachable:true, ending:true, uncertain:false})
    expect(graph.incoming.get(end.id)).toEqual([expect.objectContaining({from:loop.id, kind:'choice'})])
    expect(graph.outgoing.get(loop.id)).toHaveLength(3)
    expect(graph.byId.get(end.id)).toBe(end)
  })

  it('does not resolve duplicates or accept invalid qualified label syntax in old outlines', () => {
    const main = part('story.ks', '*start', [
      {from:null, kind:'call', target:'chapter.ks::*next', offset:3},
      {from:null, kind:'call', target:'chapter.ks::*2bad', offset:5},
    ])
    const chapter = part('assets/script/chapter.ks', '*next', [])
    chapter.scenes.push({label:'*next', offset:14})
    const graph = buildStoryGraph([chapter,main],main.path)
    expect(graph.edges.map(e => e.state)).toEqual(['ambiguous','invalid'])
    expect(graph.nodes.find(n => n.label === '*next')).toMatchObject({ambiguous:true, reachable:false})
  })
})
