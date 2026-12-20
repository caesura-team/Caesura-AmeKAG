const { createHash, randomUUID } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { studioError } = require('./workspace.cjs')
const { verifyRead } = require('./asset-preview.cjs')

const hash = value => typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value)
const revisions = ['existingRevision', 'sourceRevision', 'existingSha256', 'sourceSha256']
const sourceKeys = ['sourceRevision', 'sourceSha256']
const portable = name => name.normalize('NFC').toLowerCase()
function stale() {
  return studioError('ASSET_REVIEW_STALE', '素材、剧本或工程状态发生变化。请重新导入并核对。')
}
function invalidBackup() {
  return studioError('ASSET_BACKUP_FAILED', '无法安全备份原素材，已停止替换。请检查 Studio 用户目录。')
}

async function writableFolder(parent, name) {
  const target = path.join(parent, name)
  try { await fs.mkdir(target, { mode: 0o700 }) }
  catch (error) { if (error.code !== 'EEXIST') throw error }
  if (!(await fs.lstat(target)).isDirectory()) throw invalidBackup()
  return target
}

async function saveBackup(projects, session, projectId, inspection, asset) {
  if (!hash(projectId) || path.basename(asset.name) !== asset.name) throw stale()
  const base = await fs.realpath(projects.userData)
  const archive = await writableFolder(base, 'asset-backups')
  const project = await writableFolder(archive, projectId)
  const attempt = path.join(project, randomUUID())
  await fs.mkdir(attempt, { mode: 0o700 })
  if (await fs.realpath(attempt) !== attempt) throw invalidBackup()
  const file = path.join(attempt, asset.name)
  const disk = await fs.open(file, 'wx', 0o600)
  try {
    const checksum = createHash('sha256')
    let offset = 0
    let size
    do {
      const range = { offset, length: 256 * 1024, expectedRevision: inspection.existingRevision }
      const chunk = verifyRead(await projects.readAsset(session, asset.path, range), asset, range)
      if ((size !== undefined && size !== chunk.size) || !chunk.bytes.length) throw stale()
      size = chunk.size
      await disk.writeFile(chunk.bytes)
      checksum.update(chunk.bytes)
      offset += chunk.bytes.length
    } while (offset < size)
    if (checksum.digest('hex') !== inspection.existingSha256) throw stale()
    await disk.sync()
  } finally {
    await disk.close()
  }
  if (createHash('sha256').update(await fs.readFile(file)).digest('hex') !== inspection.existingSha256) {
    throw invalidBackup()
  }
  await fs.writeFile(path.join(attempt, 'original.json'), JSON.stringify({
    path: asset.path, sha256: inspection.existingSha256, savedAt: new Date().toISOString(),
  }, null, 2), { mode: 0o600, flag: 'wx' })
  return file
}

class AssetImports {
  constructor(projects, review, sharedNames = async () => []) {
    this.projects = projects
    this.review = review
    this.sharedNames = sharedNames
    this.busy = false
  }

  retire(session) {
    if (this.pending?.session === session) this.pending = undefined
    if (this.saved?.session === session) this.saved = undefined
  }

  async backup(session, relative) {
    this.projects.require(session)
    const item = this.saved
    if (!item || item.session !== session || item.relative !== relative) throw stale()
    if (!(await fs.lstat(item.file)).isFile() || await fs.realpath(item.file) !== item.file) throw invalidBackup()
    return item.file
  }

  async references(workspace, asset) {
    try {
      const result = await this.review(workspace, asset.path)
      if (result?.passed && result.oldPath === asset.path && hash(result.revision) &&
          Array.isArray(result.references) && Array.isArray(result.unproven) &&
          Array.isArray(result.issues) && !result.issues.some(item => item.severity === 'error')) return result
    } catch { /* Copying with a new name is still possible without a reference scan. */ }
    return null
  }

  async names(session, kind) {
    const [current, shared] = await Promise.all([this.projects.listAssets(session), this.sharedNames(kind)])
    const local = current.assets.filter(item => item.kind === kind && item.path === 'assets/' + kind + '/' + item.name)
    return { local, occupied: new Set([...shared, ...local.map(item => item.name)].map(portable)) }
  }

  async begin(session, source, kind) {
    if (this.busy) throw studioError('BUSY', '正在导入素材。')
    this.busy = true
    this.pending = undefined
    try {
      const { workspace } = this.projects.require(session)
      await this.projects.activeDirectory(session)
      const { local, occupied } = await this.names(session, kind)
      const name = path.basename(source)
      const exact = local.find(item => item.name === name)
      const alias = local.find(item => portable(item.name) === portable(name))
      // A new project file would silently override the installed fallback
      // for every existing scene. Also keep case-only aliases portable.
      const protectedName = !exact && occupied.has(portable(name))
      if (!protectedName) {
        try { return await this.projects.importAsset(session, source, kind) }
        catch (error) { if (error.code !== 'ASSET_EXISTS') throw error }
      }
      // An older worker cannot issue a review. Never send a resolution to a
      // service that might ignore the extra parameters and import the old name.
      const keys = protectedName ? sourceKeys : revisions
      const inspection = await this.projects.inspectImport(session, source, kind, protectedName)
      if (keys.some(key => !hash(inspection[key])) || inspection.kind !== kind ||
          inspection.name !== name || inspection.path !== 'assets/' + kind + '/' + name) throw stale()
      const asset = exact ?? alias ?? { path: inspection.path, name, kind }
      const identical = !protectedName && inspection.sourceSha256 === inspection.existingSha256
      const report = protectedName ? null : await this.references(workspace, asset)
      const ext = path.extname(asset.name)
      const stem = asset.name.slice(0, -ext.length)
      let suggestion = ''
      for (let i = 2; i < occupied.size + 3; i++) {
        const option = stem + ' (' + i + ')' + ext
        if (!occupied.has(portable(option))) { suggestion = option; break }
      }
      let blocked
      if (protectedName) blocked = alias
        ? '已有拼写相近的工程素材。请使用不同名称，避免其他系统混用两份文件。'
        : '这个名称已由共享素材使用。改名导入可保留原有场景的画面或声音。'
      else if (identical) blocked = '内容相同，可直接使用已有素材。'
      else if (!report) blocked = '无法核实素材引用，可以改名导入。'
      else if (report.unproven.length || report.retainsOriginal) blocked = '有未核实的动态引用，请保留原件或改名导入。'
      else if (await this.projects.hasDrafts(session)) blocked = '请先处理本机草稿，再重新导入。'
      this.projects.require(session)
      const token = randomUUID()
      this.pending = { session, token, source, asset, inspection, revision: report?.revision, blocked, protectedName }
      return { conflict: true, token, asset, identical, blocked, suggestion, protectedName,
        references: report?.references ?? [], unproven: report?.unproven ?? [] }
    } finally { this.busy = false }
  }

  async resolve(session, token, action, name) {
    const current = this.pending
    if (this.busy || !current || session !== current.session || token !== current.token) throw stale()
    this.pending = undefined
    if (action === 'cancel') return null
    this.busy = true
    try {
      const { workspace } = this.projects.require(session)
      const { source, asset, inspection } = current
      await this.projects.activeDirectory(session)
      if (action === 'keep') {
        if (current.protectedName) return null
        const range = { length: 16, offset: 0, expectedRevision: inspection.existingRevision }
        verifyRead(await this.projects.readAsset(session, asset.path, range), asset, range)
        return asset
      }
      if (action === 'replace') {
        if (current.blocked || !current.revision || await this.projects.hasDrafts(session)) throw stale()
        name = asset.name
      } else if (action !== 'rename' || typeof name !== 'string' || !name.isWellFormed() ||
          /[\\/:*?"<>|\u0000-\u001f]/u.test(name) || name.trim() !== name ||
          name.toLowerCase() === asset.name.toLowerCase() ||
          path.extname(name).toLowerCase() !== path.extname(asset.name).toLowerCase()) {
        throw studioError('INVALID_ASSET_NAME', '请使用不同的文件名，并保留原扩展名。')
      }
      if (action === 'rename' && (await this.names(session, asset.kind)).occupied.has(portable(name))) {
        throw studioError('ASSET_EXISTS', '工程或共享素材已使用此名称。')
      }
      const keys = current.protectedName ? sourceKeys : revisions
      const latest = await this.projects.inspectImport(session, source, asset.kind, current.protectedName)
      if (latest.path !== inspection.path || !keys.every(key => latest[key] === inspection[key])) throw stale()
      let file
      if (action === 'replace') {
        try { file = await saveBackup(this.projects, session, workspace.projectId, inspection, asset) }
        catch (error) { if (error.code === 'ASSET_REVIEW_STALE') throw error; throw invalidBackup() }
        const report = await this.references(workspace, asset)
        if (!report || current.revision !== report.revision || report.unproven.length ||
            report.retainsOriginal || await this.projects.hasDrafts(session)) throw stale()
      }
      await this.projects.activeDirectory(session)
      const reviewed = Object.fromEntries(keys.map(key => [key, inspection[key]]))
      const resolution = current.protectedName ? 'copy' : action
      const result = await this.projects.importAsset(session, source, asset.kind, { resolution, name, ...reviewed })
      if (file) this.saved = { session, relative: result.path, file }
      return result
    } finally { this.busy = false }
  }
}

module.exports = { AssetImports }
