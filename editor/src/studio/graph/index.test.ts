import { expect, it } from 'vitest'
import { SemanticIndex } from '../../../professional/semantic-index.mjs'
import { buildStoryGraph, nodeId } from '../storyGraph'
import { sampleView, sampleDocuments, station, east, west } from './sample'
import { collectChapters } from './index'

it('does not count an unreachable end after a guaranteed transfer as a route ending', async () => {
  const docs = sampleDocuments()
  const first = docs.get(station)!.data
  const collector = collectChapters()
  const index = new SemanticIndex()
  const start = nodeId(station,'*start')
  const after = buildStoryGraph(collector(await sampleView(docs,index)).fragments,station)
  expect(after.byId.get(start)).toMatchObject({exit:'exit',ending:false})
  for (const edge of first.edges) if (edge.kind === 'choice') edge.conditional = true
  const conditional = buildStoryGraph(collectChapters()(await sampleView(docs)).fragments,station)
  expect(conditional.byId.get(start)?.ending).toBe(true)
  first.edges = [first.edges[0],{...first.edges[1],kind:'jump',name:'start',target:'*start',
    path:undefined,conditional:false}]
  const loop = buildStoryGraph(collectChapters()(await sampleView(docs)).fragments,station)
  expect(loop.byId.get(start)).toMatchObject({cycle:true,exit:'closed',ending:false})
})

it('refreshes changed destinations and their reverse edges, retaining unchanged fragments', async () => {
  const index = new SemanticIndex()
  const docs = sampleDocuments()
  const collect = collectChapters()
  const original = await sampleView(docs,index)
  const first = collect(original)
  const edited = docs.get(east)!
  edited.source = edited.source.replace('*beach','*shore')
  edited.data = structuredClone(edited.data)
  edited.data.definitions[0].name = 'shore'
  edited.data.definitions[0].expected = 'shore'
  const snapshot = await sampleView(docs,index)
  const next = collect(snapshot)
  expect(next.fragments.find(f => f.path === west)).toBe(first.fragments.find(f => f.path === west))
  expect(next.fragments.find(f => f.path === station)).not.toBe(first.fragments.find(f => f.path === station))
  expect(next.fragments.find(f => f.path === station)?.links[1].resolution?.state).toBe('missing')
  expect(next.fragments).toEqual(collectChapters()(snapshot).fragments)
  docs.delete(west)
  const deleted = await sampleView(docs,index)
  const result = collect(deleted)
  expect(result.fragments).toEqual(collectChapters()(deleted).fragments)
  expect(buildStoryGraph(result.fragments,station).byId.has(nodeId(west,'*home'))).toBe(false)
  expect(first.fragments.find(f => f.path === station)?.links[1].resolution?.state).toBe('resolved')
})

it('attributes an asset to its owning label and reuses the service reverse file index', async () => {
  const docs = sampleDocuments()
  const data = docs.get(west)!.data
  const def = data.definitions[1]
  const path = 'assets/bg/home.png'
  data.assets.push({ ...def, cmd:'bg', field:'storage', mode:'static', path, start:def.end + 1 })
  const view = await sampleView(docs)
  const result = collectChapters()(view)
  expect(result.chapters.get(west)?.assets.get('*night')?.[0].path).toBe(path)
  expect(view.media.get(path)?.size).toBe(1)
})
