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
  ambiguous: boolean
  ending: boolean
  uncertain: boolean
  exit: 'exit' | 'unknown' | 'closed'
  component: number
}
export interface StoryEdge extends Omit<Link, 'from'> {
  from: string
  to?: string
  path: string
  state: ResolutionState
}

export const nodeId = (path: string, label: string | null) => JSON.stringify([path, label])
export type StoryGraph = ReturnType<typeof buildStoryGraph>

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
  const linksFrom = new Map<string, StoryEdge[]>()
  const linksTo = new Map<string, StoryEdge[]>()
  const edges: StoryEdge[] = []
  const exits = new Set<string>()
  const unknown = new Set<string>()
  for (const { path, scenes, exits: ends = [], unknown: uncertain = [] } of fragments) {
    for (const name of ends) exits.add(nodeId(path, name))
    for (const name of uncertain) unknown.add(nodeId(path, name))
    const runtimePath = path.replace(/^assets\/script\//, '')
    // A duplicated packaged path is ambiguous. Don't fabricate a target.
    byRuntimePath.set(runtimePath, byRuntimePath.has(runtimePath) ? null : path)
    for (const { label, offset } of scenes) {
      const id = nodeId(path, label)
      const previous = nodes.get(id)
      if (previous) { previous.ambiguous = true; unknown.add(id); continue }
      nodes.set(id, { id, path, label, offset, reachable: false, cycle: false, exit: 'unknown',
        ambiguous: false, uncertain: false, ending: exits.has(id), component: -1 })
      outgoing.set(id, [])
      incoming.set(id, [])
      linksFrom.set(id, [])
      linksTo.set(id, [])
    }
  }
  for (const { path, links } of fragments) {
    for (const link of links) {
      const from = nodeId(path, link.from)
      if (!nodes.has(from)) continue
      const { target, kind, offset, dynamic, edit } = link
      const resolved = link.resolution
      // The language service is authoritative. Older outline-only hosts
      // know only raw strings and must never guess a remote label by name.
      let destination: string | undefined
      let state: ResolutionState = dynamic ? 'dynamic' : resolved?.state ?? 'resolved'
      if (state === 'resolved') {
        if (resolved) {
          destination = nodeId(resolved.file ?? '', resolved.name ? '*' + resolved.name : null)
        } else if (target.includes('::')) {
          const match = /^([^:*\\\u0000-\u001f]+\.ksn?)::(\*[A-Za-z_]\w*)$/i.exec(target)
          if (!match || match[1].includes('..') || match[1].split('/').some(part => !part || part === '.')) {
            state = 'invalid'
          } else {
            destination = nodeId(kind === 'choice' ? match[1] : 'assets/script/' + match[1], match[2])
          }
        } else if (target.startsWith('*')) {
          destination = nodeId(path, target)
        } else if (byRuntimePath.get(target) === null) {
          state = 'ambiguous'
        } else {
          destination = nodeId(byRuntimePath.get(target) ?? '', null)
        }
        if (destination) {
          const node = nodes.get(destination)
          if (!target || !node) state = 'missing'
          else if (node.ambiguous) state = 'ambiguous'
        }
      }
      const to = state === 'resolved' ? destination : undefined
      const edge = { from, to, path, target, offset, kind, edit, state, resolution:resolved }
      edges.push(edge)
      linksFrom.get(from)!.push(edge)
      if (!to) unknown.add(from)
      if (to) {
        linksTo.get(to)!.push(edge)
        outgoing.get(from)!.push(to)
        incoming.get(to)!.push(from)
      }
    }
  }

  const entryId = nodeId(entry, null)
  const reachable = reachableFrom([entryId], outgoing)
  const { components, owners } = connectedComponents(nodes.keys(), outgoing, incoming)
  const program = components.map(ids => ({ outgoing: new Set<number>(), predecessors: 0, depth: 0,
    exit: ids.some(id => exits.has(id)), uncertain: ids.some(id => unknown.has(id)) }))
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
  // Reverse topological order visits every successor before its sources.
  // A cycle can be escapable and still contain an unresolved branch.
  for (let i = ready.length - 1; i >= 0; i--) {
    const component = program[ready[i]]
    for (const next of component.outgoing) {
      component.exit ||= program[next].exit
      component.uncertain ||= program[next].uncertain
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
      node.uncertain = program[index].uncertain
      node.exit = program[index].exit ? 'exit' : node.uncertain ? 'unknown' : 'closed'
      column.push(node)
    }
  })
  return { nodes: [...nodes.values()], edges, columns, byId: nodes, outgoing: linksFrom, incoming: linksTo }
}
