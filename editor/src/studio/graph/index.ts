import type { Asset, Edge, IndexedFile, IndexView } from '../../../professional/semantic-index.mjs'
import { graphInput } from '../navigation/catalog'
import type { StoryFragment } from '../storyGraph'

interface Chapter {
  fragment:StoryFragment
  edges:Map<number,Edge>
  assets:Map<string|null,Asset[]>
  dependencies:Map<string,IndexedFile | boolean>
}

// References in dead text still matter to F2. Only the playable graph prunes
// commands following an unconditional transfer in the same labelled block.
function trimAfterTransfer(file:IndexedFile, fragment:StoryFragment) {
  const stops = new Map<string|null,number>()
  const choices = new Map<number,Edge>()
  function stop(from:string|null, token:number) {
    stops.set(from,Math.min(stops.get(from) ?? Infinity,token))
  }
  for (const exit of file.data.exits) if (!exit.conditional) stop(exit.from,exit.token)
  for (const edge of file.data.edges) {
    if (edge.kind === 'choice') choices.set(edge.token,edge)
    if (!edge.conditional && (edge.kind === 'jump' || edge.kind === 'link')) stop(edge.from,edge.token)
  }
  if (choices.size) {
    let visible:Edge|undefined, empty = false
    for (const token of file.data.tokens) {
      const option = choices.get(token.token)
      if (option) {
        if (!option.target) empty = true
        if (!option.conditional) visible = option
      }
      if (token.cmd === 'endbutton' || token.cmd === 'endselect') {
        if (visible && !empty) stop(visible.from,token.token)
        visible = undefined
        empty = false
      }
    }
  }
  const live = (row:{from:string|null;token:number}) => row.token <= (stops.get(row.from) ?? Infinity)
  fragment.links = fragment.links.filter((_,index) => live(file.data.edges[index]))
  fragment.exits = file.data.exits.filter(exit => exit.cmd !== 'return' && live(exit)).map(exit => exit.from)
  fragment.unknown = [...file.data.issues,...file.data.exits.filter(e => e.cmd === 'return')].filter(live).map(row => row.from)
}

// Key by immutable file snapshots. Validate the destination identities too:
// a closed dialog can miss several generations of view.affected.
export function collectChapters() {
  const cache = new WeakMap<IndexedFile,Chapter>()
  return (view:IndexView) => {
    const chapters = new Map<string,Chapter>()
    const sources = new Map<string,string>()
    const fragments:StoryFragment[] = []
    const revision = (path:string) => view.files.get(path) ?? view.errors.has(path)
    for (const [path,file] of view.files) {
      let chapter = cache.get(file)
      if (!chapter || [...chapter.dependencies].some(([name,old]) => old !== revision(name))) {
        const {fragments:[fragment]} = graphInput({...view,files:new Map([[path,file]]),errors:new Map()})
        trimAfterTransfer(file,fragment)
        const dependencies = new Map<string,IndexedFile | boolean>()
        const edges = new Map<number,Edge>()
        for (const edge of file.data.edges) {
          edges.set(edge.start,edge)
          if (edge.path && edge.path !== path) dependencies.set(edge.path,revision(edge.path))
        }
        const assets = new Map<string|null,Asset[]>()
        let index = 0, label:string|null = null
        const definitions = file.data.definitions
        for (const asset of file.data.assets) {
          while (index < definitions.length && definitions[index].start <= asset.start) label = '*' + definitions[index++].name
          if (!assets.has(label)) assets.set(label,[])
          assets.get(label)!.push(asset)
        }
        chapter = {fragment,edges,assets,dependencies}
        cache.set(file,chapter)
      }
      chapters.set(path,chapter)
      fragments.push(chapter.fragment)
      sources.set(path,file.source)
    }
    return {fragments,sources,chapters,problems:[...view.errors].map(([path,message]) => path + ' · ' + message)}
  }
}
