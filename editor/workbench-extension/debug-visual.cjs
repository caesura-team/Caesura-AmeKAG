const path = require('node:path')

// Resolve native byte offsets only through the compiled instruction map.
// Multiple inlined commands can share a location, but only the first binds.
function indexOutline(report, offsets, positions) {
  const byOffset = new Map()
  offsets.forEach((offset, i) => {
    if (positions[i] && !byOffset.has(offset)) byOffset.set(offset, { ...positions[i], index: i + 1 })
  })
  const nodes = [], edges = [], cues = []
  const labels = new Map()
  for (const scene of report.graph?.scenes ?? []) {
    if (!scene.label) continue
    const location = byOffset.get(scene.offset)
    if (!location) continue
    const node = { ...location, key: 'n' + location.index, label: scene.label }
    labels.set(scene.label, node.key)
    nodes.push(node)
  }
  if (positions[0] && nodes[0]?.index !== 1) {
    labels.set(null, 'n1')
    nodes.unshift({ ...positions[0], key: 'n1', label: '入口', index: 1 })
  }
  for (const link of report.graph?.links ?? []) {
    const from = labels.get(link.from)
    if (!from) continue
    edges.push({ ...byOffset.get(link.offset), key: 'e' + edges.length, from,
      to: !link.dynamic ? labels.get(link.target) : undefined,
      target: link.target, kind: link.kind, dynamic: !!link.dynamic })
  }
  for (const item of report.timeline ?? []) {
    const location = byOffset.get(item.start)
    if (!location) continue
    cues.push({ ...location, key: 'c' + location.index, cmd: item.cmd, layer: item.layer, detail: item.detail })
  }
  return { nodes, edges, cues, available: !!report.graph }
}

function visualModel(file, index, cmd, lines) {
  const { nodes, edges, cues, available } = file?.outline ?? { nodes: [], edges: [], cues: [] }
  const location = file?.positions?.[index - 1]
  const active = nodes.findLast(node => node.index <= index)
  const current = { ...location, key: 'current', cmd, label: active?.label, index }
  const points = new Set(lines)
  const all = cues.map(item => ({ ...item, current: !!location && item.line === location.line &&
    item.column === location.column, breakpoint: points.has(item.line) }))
  if (location && !all.some(item => item.current)) {
    const next = all.findIndex(item => item.index > index)
    all.splice(next < 0 ? all.length : next, 0, { ...current, current: true, breakpoint: points.has(location.line) })
  }
  return { file: file?.name.split('/').slice(2).join('/'), current, available,
    nodes: nodes.map(node => ({ ...node, current: node === active })), edges, cues: all }
}

function adjustment(actor, changes) {
  const bounds = { x: 16384, y: 16384, z: 999, opacity: 255 }
  if (!actor?.editable || !changes || typeof changes !== 'object' || !Object.keys(changes).length) {
    throw new Error('请在暂停时选择可调整的立绘。')
  }
  const result = { layer: actor.layer }
  for (const [key, value] of Object.entries(changes)) {
    if (key === 'visible' ? typeof value !== 'boolean' :
      !Object.hasOwn(bounds, key) || !Number.isInteger(value) ||
      value < (key === 'opacity' ? 0 : -bounds[key]) || value > bounds[key]) {
      throw new Error('立绘属性无效或超出可调范围。')
    }
    result[key] = value
  }
  return result
}

class VisualSession {
  constructor(vscode, adapter) {
    this.api = vscode
    this.adapter = adapter
    this.revision = 0
    this.targets = new Map()
  }

  clear() {
    this.state = undefined
    this.nextSample = Date.now() + 250
    this.targets.clear()
    this.adapter.preview.running()
  }

  async capture(waiting, focusLayer, running) {
    const { positions } = require('./debug-model.cjs')
    const { files, session, cancel } = this.adapter
    const raw = await this.adapter.evaluateLua("return require('kag_debug').studio.stage(" + (waiting || '') + ")")
    if (raw === 'stale') return
    const stage = JSON.parse(raw)
    const file = files.get(stage.scene)
    const prepare = async source => {
      if (!source || source.indexUnavailable) return
      try { await positions(session, source, cancel.signal) }
      catch (error) {
        if (cancel.signal.aborted) throw error
        // Preserve the native preview for a scene beyond the indexer's
        // size/grammar limits. Never guess a coordinate for such a file.
        source.indexUnavailable = true
      }
    }
    await prepare(file)
    const model = visualModel(file, stage.index, stage.command, [])
    const targets = new Map()
    const bind = (item, owner) => {
      if (item.line && owner) targets.set(item.key, { item, owner })
    }
    for (const item of [model.current, ...model.nodes, ...model.cues]) bind(item, file)
    for (const edge of model.edges) {
      const external = !edge.dynamic && files.get('assets/script/' + edge.target)
      if (external) {
        edge.external = true
        targets.set(edge.key, { item: { line: 1, column: 1 }, owner: external })
      } else bind(edge, file)
    }
    const actors = []
    for (const actor of stage.actors) {
      const source = files.get(actor.scene)
      await prepare(source)
      const item = { ...actor, ...source?.positions?.[actor.index - 1], key: 'a' + actors.length,
        editable: actor.editable && !running && !waiting && !this.adapter.exception }
      bind(item, source)
      actors.push(item)
    }
    this.targets = targets
    this.file = file
    this.state = { ...model, actors, waiting: !!waiting, running, revision: ++this.revision, width: stage.width, height: stage.height,
      selected: actors.find(a => a.layer === focusLayer)?.key, reason: this.adapter.stopReason }
    this.refreshPoints()
    return this.state
  }

  pointsByToken() {
    const bound = new Map()
    if (!this.file?.positions) return bound
    for (const point of this.api.debug.breakpoints) {
      if (!(point instanceof this.api.SourceBreakpoint) || path.relative(this.file.path, point.location.uri.fsPath)) continue
      const { line, character } = point.location.range.start
      // Match the adapter's first instruction at or after the requested column.
      const index = this.file.positions.findIndex(pos => pos?.line === line + 1 && pos.column >= character + 1) + 1
      if (!index) continue
      if (!bound.has(index)) bound.set(index, [])
      bound.get(index).push(point)
    }
    return bound
  }

  refreshPoints() {
    if (!this.state) return
    const points = this.pointsByToken()
    for (const cue of this.state.cues) cue.breakpoint = points.get(cue.index)?.some(b => b.enabled) ?? false
  }

  select(editor, position) {
    if (!this.state || !this.file || path.relative(this.file.path, editor.document.uri.fsPath)) return
    const line = position.line + 1
    // A synthetic entry node may share the first cue's location. Prefer
    // the actual cue there, and compare columns across both kinds of item.
    const items = [...this.state.nodes, ...this.state.cues].filter(item => item.line === line)
      .sort((left, right) => left.column - right.column)
    const target = items.findLast(item => item.column <= position.character + 1) ?? items[0]
    if (target && this.state.selected !== target.key) {
      this.state.selected = target.key
      this.adapter.preview.update(this.state)
    }
  }

  async action({ action, revision, key, changes }) {
    const state = this.state
    if (!state || state.revision !== revision) throw new Error('画面已更新，请重新选择。')
    this.adapter.tools.ensureFolder(this.adapter.folder)
    if (action === 'adjust') {
      this.adapter.paused()
      const actor = state.actors.find(item => item.key === key)
      const payload = adjustment(actor, changes)
      await this.adapter.sendData('adjust', payload)
      await this.adapter.render(false, actor.layer)
      return
    }
    const target = this.targets.get(key)
    if (!target) throw new Error('该指令没有可用的源码位置。')
    const { owner, item } = target
    const api = this.api
    const uri = api.Uri.file(owner.path)
    const pos = new api.Position(item.line - 1, item.column - 1)
    if (action === 'breakpoint' && state.cues.includes(item)) {
      const existing = this.pointsByToken().get(item.index) ?? []
      if (!existing.length) api.debug.addBreakpoints([new api.SourceBreakpoint(new api.Location(uri, pos))])
      else if (existing.length === 1 && existing[0].enabled && !existing[0].condition && !existing[0].hitCondition && !existing[0].logMessage) {
        api.debug.removeBreakpoints(existing)
      } else throw new Error('请在源码中管理禁用的断点、条件断点或多个断点。')
      return
    }
    if (action !== 'reveal') throw new Error('无效的调试操作。')
    const column = api.window.visibleTextEditors.find(e => e.document.uri.fsPath === owner.path)?.viewColumn
      ?? api.ViewColumn.One
    await api.window.showTextDocument(uri, { viewColumn: column, preserveFocus: true, preview: false,
      selection: new api.Range(pos, pos) })
    state.selected = key
    this.adapter.preview.update(state)
  }
}

module.exports = { indexOutline, visualModel, adjustment, VisualSession }
