import { describe, expect, it } from 'vitest'
import { SemanticIndex, type Edge, type Semantics } from '../../../professional/semantic-index.mjs'
import { buildStoryGraph } from '../storyGraph'
import { graphInput, catalog, symbolAt } from './catalog'

const file = 'assets/script/one.ks'
const next = 'assets/script/two.ks'
const body = '*top\n[jump target="two.ks::*top"]'
const bytes = (s: string) => new TextEncoder().encode(s).byteLength
const span = (start: number, expected: string) => ({start, end: start + bytes(expected), expected, token: 2, cmd:'jump'})
const jump: Edge = { ...span(bytes(body) - 5, 'top'), kind: 'jump', mode:'label', name:'top', target:'two.ks::*top', from:'*top', path:next }
const data = (source: string): Semantics => ({
  schema: 1, bytes: bytes(source), tokens: [], complete: true, issues: [], assets: [], exits: [],
  definitions: [{ ...span(1, 'top'), name:'top' }],
  edges: [{ ...span(1, 'top'), kind:'next', from: null, target:'*top', mode:'label', name:'top' }],
})

async function fixture(mode: 'end'|'loop'|'dynamic'|'duplicate'|'missing'|'read' = 'end') {
  return new SemanticIndex().sync({
    paths: [file,next,'missing.ks'], active:file, buffers: new Map([[file,{ text:body, revision:'1', version:1, dirty:true }]]),
    read: async path => {
      if (path === 'missing.ks' || mode === 'read') throw new Error('读取失败')
      return { text: mode === 'loop' ? body.replace('two.ks', 'one.ks') : '*top\n[end]', revision:'2' }
    },
    parse: async (path, source) => {
      const result = data(source)
      if (path === file) result.edges.push(jump)
      else if (mode === 'end') result.exits.push({ ...span(5, '[end]'), from:'*top', cmd:'end' })
      else if (mode === 'loop') result.edges.push({ ...jump, target:'one.ks::*top', path:file })
      else if (mode === 'dynamic') result.edges.push({ ...jump, mode:'dynamic', path:undefined })
      else if (mode === 'duplicate') result.definitions.push({ ...result.definitions[0] })
      else if (mode === 'missing') result.definitions = []
      return result
    },
  })
}

describe('one navigation catalog for graph and editor', () => {
  it('finds qualified targets and preserves per-file scope, edit positions and status', async () => {
    const view = await fixture()
    const rows = catalog(view)
    expect(rows.some(row => row.file === file && row.dirty)).toBe(true)
    expect(rows.some(row => row.file === 'missing.ks' && row.state === 'unreadable')).toBe(true)
    expect(symbolAt(view,file,jump.start)).toMatchObject({state:'resolved',file:next,name:'top'})
    expect(symbolAt(view,file,0)).toMatchObject({state:'resolved',file,name:'top'})
    expect(symbolAt(view,file,7)).toBeUndefined()
    const graph = buildStoryGraph(graphInput(view).fragments,file)
    expect(graph.nodes.find(n => n.path === next && n.label === '*top')).toMatchObject({reachable:true,exit:'exit'})
    expect(graph.nodes.find(n => n.path === file && !n.label)?.exit).toBe('exit')
    expect(graph.edges.find(e => e.kind === 'jump')?.edit).toEqual({start:jump.start - 9,end:jump.end,expected:jump.target})
  })
  it('treats a loop with no exit separately from unknown flow', async () => {
    const graph = buildStoryGraph(graphInput(await fixture('loop')).fragments,file)
    expect(graph.nodes.filter(n => n.cycle)).toHaveLength(2)
    expect(graph.nodes.every(n => n.exit === 'closed')).toBe(true)
    for (const mode of ['dynamic','duplicate','missing','read'] as const) {
      const view = await fixture(mode)
      const result = buildStoryGraph(graphInput(view).fragments,file)
      expect(result.nodes.find(n => n.path === file && !n.label)?.exit).toBe('unknown')
      if (mode !== 'dynamic') expect(result.edges.find(e => e.kind === 'jump')?.state)
        .toBe(({duplicate:'ambiguous',missing:'missing',read:'unreadable'})[mode])
    }
  })
  it('runs both reverse reachability and SCC over a 10,000-node chain with no recursion', () => {
    const scenes = Array.from({length:10000}, (_,i) => ({label:i ? '*' + i : null,offset:i}))
    const links = scenes.slice(1).map(({label,offset},i) => ({ from:scenes[i].label,kind:'jump' as const, target:label!,offset }))
    const graph = buildStoryGraph([{path:file,scenes,links,exits:['*9999']}],file)
    expect(graph.nodes.every(n => n.exit === 'exit' && n.reachable)).toBe(true)
  })
})
