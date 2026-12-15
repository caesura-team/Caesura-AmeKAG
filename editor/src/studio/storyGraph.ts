import type { PositionedEdit } from './positionedEdits'
import type { ResolutionState, Target } from '../../professional/semantic-index.mjs'

export interface StoryFragment {
  path: string
  scenes: { label: string | null; offset: number }[]
  exits?: (string | null)[]
  unknown?: (string | null)[]
  links: {
    from: string | null
    target: string
    kind: 'next' | 'jump' | 'choice' | 'call' | 'link'
    resolution?: Target
    offset: number
    dynamic?: boolean
    edit?: Omit<PositionedEdit, 'text'>
  }[]
}

type Link = StoryFragment['links'][number]
export interface StoryNode {
  id: string
  path: string
  label: string | null
  offset: number
  reachable: boolean
  cycle: boolean
  exit: 'exit' | 'unknown' | 'closed'
  component: number
}
export interface StoryEdge extends Omit<Link, 'from'> {
  from: string
  to?: string
  path: string
  state: ResolutionState
}

const nodeId = (path: string, label: string | null) => JSON.stringify([path, label])

function reachableFrom(entries: string[], outgoing: Map<string, string[]>): Set<string> {
  const seen = new Set<string>()
  const queue = [...entries]
  for (let i = 0; i < queue.length; i++) {
    const source = queue[i]
    if (seen.has(source)) continue
    seen.add(source)
    for (const next of outgoing.get(source) ?? []) if (!seen.has(next)) queue.push(next)
  }
  return seen
}

/** Iterative Kosaraju. The story can contain cycles and very deep chains. */
function connectedComponents(ids: Iterable<string>, outgoing: Map<string, string[]>, incoming: Map<string, string[]>) {
  const completed: string[] = []
  const seen = new Set<string>()
  for (const id of ids) {
    if (seen.has(id)) continue
    seen.add(id)
    const active = [{ id, next: 0 }]
    while (active.length) {
      const top = active[active.length - 1]
      const neighbour = (outgoing.get(top.id) ?? [])[top.next++]
      if (neighbour === undefined) {
        completed.push(top.id)
        active.pop()
      } else if (!seen.has(neighbour)) {
        seen.add(neighbour)
        active.push({ id: neighbour, next: 0 })
      }
    }
  }

  const owners = new Map<string, number>()
  const components: string[][] = []
  for (const id of completed.reverse()) {
    if (owners.has(id)) continue
    const component = [id]
    const index = components.length
    components.push(component)
    owners.set(id, index)
    for (let i = 0; i < component.length; i++) {
      for (const neighbour of incoming.get(component[i]) ?? []) {
        if (owners.has(neighbour)) continue
        owners.set(neighbour, index)
        component.push(neighbour)
      }
    }
  }
  return { components, owners }
}

export function buildStoryGraph(inputs: readonly StoryFragment[], entry: string) {
  const fragments = [...inputs].sort((a, b) => a.path.localeCompare(b.path))
  const nodes = new Map<string, StoryNode>()
  const byRuntimePath = new Map<string, string | null>()
  const outgoing = new Map<string, string[]>()
  const incoming = new Map<string, string[]>()
  const edges: StoryEdge[] = []
  const exits: string[] = []
  const unknown: string[] = []
  for (const { path, scenes, exits: ends = [], unknown: uncertain = [] } of fragments) {
    for (const name of ends) exits.push(nodeId(path, name))
    for (const name of uncertain) unknown.push(nodeId(path, name))
    const runtimePath = path.replace(/^assets\/script\//, '')
    // A duplicated packaged path is ambiguous. Don't fabricate a target.
    byRuntimePath.set(runtimePath, byRuntimePath.has(runtimePath) ? null : path)
    for (const { label, offset } of scenes) {
      const id = nodeId(path, label)
      if (nodes.has(id)) { unknown.push(id); continue }
      nodes.set(id, { id, path, label, offset, reachable: false, cycle: false, exit: 'unknown', component: -1 })
      outgoing.set(id, [])
      incoming.set(id, [])
    }
  }
  for (const { path, links } of fragments) {
    for (const link of links) {
      const from = nodeId(path, link.from)
      if (!nodes.has(from)) continue
      const { target, kind, offset, dynamic, edit } = link
      const resolved = link.resolution
      const destination = resolved ? nodeId(resolved.file ?? '', resolved.name ? '*' + resolved.name : null)
        : target.startsWith('*') ? nodeId(path, target)
        : nodeId(byRuntimePath.get(target) ?? '', null)
      const to = (!resolved || resolved.state === 'resolved') && !dynamic && target.length > 0 && nodes.has(destination)
        ? destination : undefined
      const state = dynamic ? 'dynamic' : to ? 'resolved'
        : resolved && resolved.state !== 'resolved' ? resolved.state : 'missing'
      edges.push({ from, to, path, target, offset, kind, edit, state, resolution:resolved })
      if (!to) unknown.push(from)
      if (to) {
        outgoing.get(from)!.push(to)
        incoming.get(to)!.push(from)
      }
    }
  }

  const entryId = nodeId(entry, null)
  const reachable = reachableFrom([entryId], outgoing)
  const reachesExit = reachableFrom(exits, incoming)
  const reachesUnknown = reachableFrom(unknown, incoming)
  const { components, owners } = connectedComponents(nodes.keys(), outgoing, incoming)
  const program = components.map(() => ({ outgoing: new Set<number>(), predecessors: 0, depth: 0 }))
  for (const { from, to } of edges) {
    if (!to) continue
    const source = owners.get(from)!
    const dest = owners.get(to)!
    if (source === dest || program[source].outgoing.has(dest)) continue
    program[source].outgoing.add(dest)
    program[dest].predecessors++
  }
  const ready = program.flatMap((node, index) => node.predecessors === 0 ? [index] : [])
  for (let i = 0; i < ready.length; i++) {
    const component = program[ready[i]]
    for (const next of component.outgoing) {
      const destination = program[next]
      destination.depth = Math.max(destination.depth, component.depth + 1)
      if (--destination.predecessors === 0) ready.push(next)
    }
  }
  const columns: StoryNode[][] = []
  components.forEach((component, index) => {
    const { depth } = program[index]
    const column = columns[depth] ?? (columns[depth] = [])
    const cycle = component.length > 1 || (outgoing.get(component[0]) ?? []).includes(component[0])
    for (const id of component) {
      const node = nodes.get(id)!
      node.reachable = reachable.has(id)
      node.cycle = cycle
      node.component = index
      node.exit = reachesExit.has(id) ? 'exit' : reachesUnknown.has(id) ? 'unknown' : 'closed'
      column.push(node)
    }
  })
  return { nodes: [...nodes.values()], edges, columns }
}
