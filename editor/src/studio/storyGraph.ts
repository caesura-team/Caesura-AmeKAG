import type { PositionedEdit } from './positionedEdits'

export interface StoryFragment {
  path: string
  scenes: { label: string | null; offset: number }[]
  links: {
    from: string | null
    target: string
    kind: 'next' | 'jump' | 'choice' | 'call'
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
}
export interface StoryEdge extends Omit<Link, 'from'> {
  from: string
  to?: string
  path: string
  state: 'resolved' | 'missing' | 'dynamic'
}

const nodeId = (path: string, label: string | null) => JSON.stringify([path, label])

function reachableFrom(entry: string, outgoing: Map<string, string[]>): Set<string> {
  const seen = new Set<string>()
  const queue = [entry]
  for (let i = 0; i < queue.length; i++) {
    const source = queue[i]
    if (seen.has(source)) continue
    seen.add(source)
    queue.push(...(outgoing.get(source) ?? []))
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
  for (const { path, scenes } of fragments) {
    const runtimePath = path.replace(/^assets\/script\//, '')
    // A duplicated packaged path is ambiguous. Don't fabricate a target.
    byRuntimePath.set(runtimePath, byRuntimePath.has(runtimePath) ? null : path)
    for (const { label, offset } of scenes) {
      const id = nodeId(path, label)
      nodes.set(id, { id, path, label, offset, reachable: false, cycle: false })
      outgoing.set(id, [])
      incoming.set(id, [])
    }
  }
  for (const { path, links } of fragments) {
    for (const link of links) {
      const from = nodeId(path, link.from)
      if (!nodes.has(from)) continue
      const { target, kind, offset, dynamic, edit } = link
      const destination = target.startsWith('*') ? nodeId(path, target)
        : nodeId(byRuntimePath.get(target) ?? '', null)
      const to = !dynamic && target.length > 0 && nodes.has(destination) ? destination : undefined
      edges.push({ from, to, path, target, offset, kind, edit, state: dynamic ? 'dynamic' : to ? 'resolved' : 'missing' })
      if (to) {
        outgoing.get(from)!.push(to)
        incoming.get(to)!.push(from)
      }
    }
  }

  const entryId = nodeId(entry, null)
  const reachable = reachableFrom(entryId, outgoing)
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
      column.push(node)
    }
  })
  return { nodes: [...nodes.values()], edges, columns }
}
