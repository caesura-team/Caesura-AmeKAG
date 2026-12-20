import { describe, expect, it } from 'vitest'
import { buildStoryGraph, nodeId, type StoryFragment } from '../storyGraph'
import { arrange, inViewport, readLayout, saveLayout } from './layout'

const path = 'assets/script/story.ks'
function chain(size: number) {
  const scenes: StoryFragment['scenes'] = [{ label: null, offset:0 }]
  const links: StoryFragment['links'] = []
  for (let index = 1; index < size; index++) {
    const label = '*s' + index
    links.push({ from:scenes[index - 1].label, kind:'next', target:label, offset:index })
    scenes.push({ label, offset:index })
  }
  return buildStoryGraph([{ path, scenes, links, exits:[scenes.at(-1)!.label] }], path)
}

describe('story viewport', () => {
  it('can inspect both ends of a 10,000-scene chain without rendering the entire document', () => {
    const layout = arrange(chain(10000), new Set(), new Map())
    const final = layout.positions.get(nodeId(path, '*s9999'))!
    expect(final.x).toBeGreaterThan(4000)
    const last = inViewport(layout, { x:final.x - 600, y:0, width:900, height:480 })
    expect(last.cards.length).toBeLessThan(16)
    expect(last.cards.some(card => card.node.label === '*s9999')).toBe(true)
    expect(last.lines.some(line => line.to.node.label === '*s9999')).toBe(true)
    const first = inViewport(layout, { x:0, y:0, width:900, height:480 })
    expect(first.cards[0].node.label).toBe(null)
    expect(first.cards.some(card => card.node.label === '*s9999')).toBe(false)
  })

  it('folds chapters without losing cross-file edges or manual coordinates', () => {
    const other = 'assets/script/other.ks'
    const entry = nodeId(path,null)
    const pins = new Map([[entry,{x:123,y:456}]])
    const graph = buildStoryGraph([
      {path, scenes:[{label:null,offset:0}], links:[{kind:'jump',target:'other.ks::*end',from:null,offset:2}]},
      {path:other, scenes:[{label:null,offset:0},{label:'*end',offset:12}], exits:['*end'],
        links:[{kind:'next',target:'*end',from:null,offset:12}]},
    ], path)
    const folded = arrange(graph,new Set([other]),pins)
    expect(folded.positions.size).toBe(2)
    expect(folded.positions.get(entry)).toMatchObject({x:123,y:456})
    expect(folded.lines).toHaveLength(1)
    expect(folded.lines[0].to.node.path).toBe(other)
    expect(folded.lines[0].to.node.label).toBe(null)
    expect(arrange(graph,new Set(),pins).positions.get(entry)).toMatchObject({x:123,y:456})
  })

  it('keeps manual pins private to the project and rejects corrupt or unbounded coordinates', () => {
    const rows = new Map<string,string>()
    const store = { getItem:(key:string) => rows.get(key) ?? null, setItem:(key:string,data:string) => { rows.set(key,data) } }
    const id = nodeId(path,'*s1')
    const pins = new Map([[id, {x:223,y:94}], ['unbounded',{x:1e55,y:-1}]])
    saveLayout('a',pins,store)
    expect(readLayout('a',store)).toEqual(new Map([[id,{x:223,y:94}]]))
    expect(readLayout('b',store).size).toBe(0)
    for (const key of rows.keys()) rows.set(key, '{bad')
    expect(readLayout('a',store).size).toBe(0)
  })
})
