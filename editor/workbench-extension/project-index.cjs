const fs = require('node:fs/promises')
const { existsSync } = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')

const positions = new WeakMap()
function ranges(doc) {
  let byByte = positions.get(doc)
  if (byByte) return byByte
  byByte = new Map([[0,[0,0]]])
  const bytes = Buffer.from(doc.source)
  const offsets = [0]
  for (const item of [...doc.data.definitions,...doc.data.edges]) offsets.push(item.start,item.end)
  let line = 0, column = 0, prior = 0
  for (const offset of [...new Set(offsets)].sort((a,b) => a-b)) {
    const lines = bytes.toString('utf8',prior,offset).split('\n')
    line += lines.length - 1
    column = (lines.length === 1 ? column : 0) + lines.at(-1).length
    byByte.set(offset,[line,column])
    prior = offset
  }
  positions.set(doc,byByte)
  return byByte
}

function location(view,file,span) {
  const points = ranges(view.files.get(file))
  return {file,name:span.name,range:[...points.get(span.start),...points.get(span.end)]}
}

function byteAt(doc,line,column) {
  if (!Number.isSafeInteger(line) || !Number.isSafeInteger(column) || line < 0 || column < 0) return
  let pos = 0
  for (let i=0; i<line; i++) {
    pos = doc.source.indexOf('\n',pos) + 1
    if (!pos) return
  }
  const end = doc.source.indexOf('\n',pos)
  if (pos + column > (end < 0 ? doc.source.length : end)) return
  return Buffer.byteLength(doc.source.slice(0,pos + column))
}

const obsolete = () => Object.assign(new Error('工程索引已更新。'),{name:'AbortError'})

class ProjectIndex {
  constructor(root,language) {
    this.root = root
    this.language = language
    this.serial = 0
    this.pending = import(existsSync(path.join(__dirname,'professional'))
      ? './professional/semantic-index.mjs' : '../professional/semantic-index.mjs')
      .then(({SemanticIndex}) => new SemanticIndex())
  }

  async read(file) {
    const base = await fs.realpath(this.root)
    const filename = path.resolve(base,file)
    if (path.relative(base,filename).split(path.sep).join('/') !== file || path.relative(filename,await fs.realpath(filename))) {
      throw new Error('不读取重定向的工程文件。')
    }
    const stat = await fs.lstat(filename,{bigint:true})
    if (!stat.isFile() || stat.nlink !== 1n || stat.size > 2097152n) throw new Error('剧本不是独立普通文件或超过 2 MiB。')
    const handle = await fs.open(filename,'r')
    try {
      const real = await handle.stat({bigint:true})
      if (real.ino !== stat.ino || real.dev !== stat.dev || real.size !== stat.size || real.mtimeNs !== stat.mtimeNs) throw obsolete()
      const bytes = Buffer.alloc(Number(real.size)+1)
      const { bytesRead } = await handle.read(bytes,0,bytes.length,0)
      if (bytesRead !== Number(stat.size) || (await handle.stat({bigint:true})).mtimeNs !== stat.mtimeNs) throw obsolete()
      const data = bytes.subarray(0,bytesRead)
      return {text:new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(data),
        revision:createHash('sha256').update(data).digest('hex')}
    } finally { await handle.close() }
  }

  async sync({paths,buffers,active,signal,reload=true,progress}) {
    const serial = ++this.serial
    const index = await this.pending
    if (this.closed || serial !== this.serial) throw obsolete()
    const view = await index.sync({paths,buffers,active,signal,reload,progress,read:file => this.read(file),
      parse:async (file,text) => (await this.language.query({documents:[file]},
        {method:'semantics',text,path:file},signal)).data})
    if (this.closed || serial !== this.serial) throw obsolete()
    this.view = view
    return view
  }

  at(view,file,line,column) {
    if (!view || this.closed || this.view !== view) return
    const doc = view.files.get(file)
    if (!doc) return
    const byte = byteAt(doc,line,column)
    if (byte === undefined) return
    const def = doc.data.definitions.find(d => d.start - 1 <= byte && byte <= d.end)
    const edge = doc.data.edges.find(e => e.kind !== 'next' && byte <= e.end &&
      byte >= (e.mode === 'label' ? e.end - Buffer.byteLength(e.target) : e.start))
    if (!edge && !def) return
    const target = def ? {file,name:def.name,start:def.start,end:def.end,
      state:doc.labels.get(def.name)?.length === 1 ? 'resolved' : 'ambiguous'} : view.resolve(file,edge)
    if (target.state !== 'resolved') return {target}
    const declaration = location(view,target.file,target)
    const callers = view.incoming(target.file,target.name).map(({file,edge}) => location(view,file,edge))
    const subject = location(view,file,def ?? edge)
    return {target,declaration,callers,subject}
  }

  invalidate() {
    this.view = undefined
    this.serial++
    this.language.cancelIndex()
  }
  dispose() {
    this.closed = true
    this.invalidate()
  }
}

module.exports = { ProjectIndex }
