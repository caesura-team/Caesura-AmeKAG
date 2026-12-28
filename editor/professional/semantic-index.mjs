// Shared by the standalone renderer and the optional extension. No host I/O:
// the caller supplies session-scoped readers and the installed KAG parser.
const key = (path, name) => JSON.stringify([path, name])
const normalize = raw => raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
const cancelled = () => Object.assign(new Error('索引请求已取消。'), { name: 'AbortError' })
const isChapter = value => typeof value === 'string' && /\.ksn?$/i.test(value) &&
  value.split('/').every(part => part && part !== '.' && part !== '..' && !/[\\:\0-\x1f]/.test(part))

function destination(file, edge) {
  if (edge.mode === 'label' && edge.name) {
    if (edge.path === undefined) return { file, name: edge.name }
    if (isChapter(edge.path)) return { file: edge.path, name: edge.name }
  }
  if (edge.mode === 'file' && isChapter(edge.path)) return { file: edge.path, name: null }
}

function connect(files, errors, old, changed) {
  const back = new Map(old?.back)
  const dependencies = new Map(old?.dependencies)
  const media = new Map(old?.media)
  const affected = new Set(changed)
  // Copy only lists that have an entering or leaving edge. Existing views
  // stay valid as snapshots while a new generation is being assembled.
  function mutate(map, id, source, entry) {
    let list = map.get(id)
    if (!list) {
      if (!entry) return
      map.set(id, list = new Map())
    } else if (list === (map === back ? old?.back : map === media ? old?.media : old?.dependencies)?.get(id)) {
      map.set(id, list = new Map(list))
    }
    if (entry) list.set(source, entry)
    else list.delete(source)
    if (!list.size) map.delete(id)
  }
  function apply(file, item, adding) {
    if (!item) return
    for (const edge of item.data.edges) {
      if (edge.kind === 'next') continue
      const to = destination(file, edge)
      if (!to) continue
      const at = key(file, edge.start)
      mutate(back, key(to.file, to.name), at, adding && { file, edge })
      if (to.file !== file) mutate(dependencies, to.file, at, adding && file)
    }
    for (const asset of item.data.assets) {
      if (asset.mode !== 'static' || !asset.path) continue
      mutate(media, asset.path, key(file, asset.start), adding && { file, asset })
    }
  }
  for (const file of changed) {
    for (const parent of old?.dependencies.get(file)?.values() ?? []) affected.add(parent)
    apply(file, old?.files.get(file), false)
    apply(file, files.get(file), true)
    for (const parent of dependencies.get(file)?.values() ?? []) affected.add(parent)
  }
  const incoming = (file, name) => [...(back.get(key(file, name))?.values() ?? [])].sort((a,b) =>
    a.file.localeCompare(b.file) || a.edge.start - b.edge.start)
  function resolve(origin, edge) {
    if (edge.mode === 'dynamic') return { state: 'dynamic' }
    const to = destination(origin, edge)
    if (!to) return { state: 'invalid' }
    const target = files.get(to.file)
    if (!target) return { ...to, state: errors.has(to.file) ? 'unreadable' : 'missing' }
    if (to.name === null) return { ...to, state: 'resolved', start: 0, end: 0 }
    const options = target.labels.get(to.name) ?? []
    if (options.length !== 1) {
      const uncertain = target.data.issues.some(i => i.kind === 'syntax' || i.kind === 'limit')
      return { ...to, state: options.length ? 'ambiguous' : uncertain ? 'unreadable' : 'missing' }
    }
    return { ...to, state: 'resolved', start: options[0].start, end: options[0].end }
  }
  return { files, errors, affected: [...affected], incoming, resolve, back, dependencies, media }
}

export class SemanticIndex {
  #generation = 0
  cancel() { ++this.#generation }

  async sync({ paths, active, buffers, read, parse, reload = true, signal, progress }) {
    if (signal?.aborted) throw cancelled()
    const generation = ++this.#generation
    const check = () => { if (signal?.aborted || generation !== this.#generation) throw cancelled() }
    const prior = this.view
    const names = [...new Set(paths.filter(isChapter))].sort()
    const files = new Map()
    const errors = new Map()
    const changed = new Set()
    const stats = { parsed: 0, reused: 0, read: 0, total: names.length, completed: 0, bytes: 0 }
    const encoder = new TextEncoder()
    const done = new Map()
    let cost = 0
    async function load(file) {
      check()
      const old = prior?.files.get(file)
      const open = buffers.get(file)
      const version = open?.version ?? 0
      try {
        if (!open && !reload && old && !old.open) {
          cost += old.bytes
          if (cost > 64 * 1024 * 1024) throw new Error('工程索引已达到 64 MiB 上限。')
          done.set(file, old)
          stats.reused++
          return
        }
        if (!open) stats.read++
        const doc = open ?? await read(file)
        check()
        if (!doc || typeof doc.text !== 'string' || !doc.revision || /[\0\ud800-\udfff]/u.test(doc.text)) {
          throw new Error('无法读取有效的 UTF-8 文稿。')
        }
        const source = normalize(doc.text)
        const bytes = source === old?.source ? old.bytes : encoder.encode(source).length
        cost += bytes
        if (bytes > 2 * 1024 * 1024 || cost > 64 * 1024 * 1024) throw new Error('超过语言服务的文稿或索引容量。')
        let data, labels
        if (old && old.source === source) {
          stats.reused++
          data = old.data
          labels = old.labels
          if (old.raw === doc.text && old.version === version && old.revision === doc.revision &&
              old.open === !!open && old.dirty === !!open?.dirty) { done.set(file, old); return }
        } else {
          stats.parsed++
          data = await parse(file, source, signal)
          check()
          if (!data || data.schema !== 1) throw new Error('语言服务版本不兼容。')
          labels = new Map()
          for (const def of data.definitions) {
            if (!labels.has(def.name)) labels.set(def.name, [])
            labels.get(def.name).push(def)
          }
        }
        done.set(file, { file, source, bytes, raw: doc.text, revision: doc.revision, version,
          open: !!open, dirty: !!open?.dirty, data, labels })
        changed.add(file)
      } catch (error) {
        check()
        if (error?.name === 'AbortError') throw error
        errors.set(file, error instanceof Error ? error.message : '无法分析该剧本。')
        changed.add(file)
      } finally {
        stats.completed++
        if (!signal?.aborted) progress?.({ ...stats })
      }
    }
    if (names.includes(active)) await load(active)
    const queue = names.filter(path => path !== active).sort((a,b) => Number(buffers.has(b)) - Number(buffers.has(a)))
    let index = 0
    const worker = async () => {
      while (index < queue.length) await load(queue[index++])
    }
    await Promise.all(Array.from({ length: Math.min(3, queue.length) }, worker))
    check()
    for (const name of names) if (done.has(name)) files.set(name, done.get(name))
    for (const path of prior?.files.keys() ?? []) if (!files.has(path)) changed.add(path)
    for (const path of prior?.errors.keys() ?? []) if (!errors.has(path)) changed.add(path)
    stats.bytes = cost
    const view = connect(files, errors, prior, changed)
    this.view = { ...view, stats, generation }
    return this.view
  }
}
