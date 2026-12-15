const { createHash, randomUUID } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { studioError } = require('./workspace.cjs')
const { assetDialogFilters, assetInfo } = require('./asset-preview.cjs')

const maxText = 2 * 1024 * 1024
const maxJson = 16 * 1024 * 1024
const maxRecent = 12
function verifyAsset(asset, kind = asset?.kind) {
  const media = assetInfo(asset?.path)
  if (!media || media.kind !== kind || asset.kind !== kind ||
      asset.name !== asset.path.split('/').at(-1)) {
    throw studioError('WORKER_PROTOCOL', 'The project service returned an invalid asset.')
  }
  return asset
}

function digest(text) {
  return createHash('sha256').update(text).digest('hex')
}

function verifyPath(relative) {
  if (typeof relative !== 'string' || relative.length > 4096 ||
      /[\\:\u0000-\u001f]/u.test(relative) ||
      relative.split('/').some(part => part === '' || part === '.' || part === '..')) {
    throw studioError('INVALID_PATH', 'Select a project-relative file.')
  }
}

function verifyWorkspace(info) {
  if (!info || typeof info.name !== 'string' || typeof info.entry !== 'string' ||
      !Array.isArray(info.documents)) {
    throw studioError('WORKER_PROTOCOL', 'The project service returned invalid project information.')
  }
  info.documents.forEach(verifyPath)
  if (info.entry || info.documents.length) verifyPath(info.entry)
}

function verifyText(text) {
  if (typeof text !== 'string' || !text.isWellFormed()) {
    throw studioError('INVALID_UTF8', 'The document contains invalid text.')
  }
  if (Buffer.byteLength(text) > maxText) {
    throw studioError('TOO_LARGE', 'The document exceeds the 2 MiB text limit.')
  }
}

function verifyRevision(revision) {
  if (typeof revision !== 'string' || !/^[a-f0-9]{64}$/u.test(revision)) {
    throw studioError('INVALID_REQUEST', 'Read the latest file revision before saving.')
  }
}

async function readJson(filename, fallback) {
  let file
  try {
    file = await fs.open(filename, 'r')
    if ((await file.stat()).size > maxJson) throw new Error('Studio data exceeds the read limit.')
    return JSON.parse(await file.readFile('utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return fallback
    throw studioError('PROFILE_READ_FAILED', error.message)
  } finally {
    await file?.close()
  }
}

async function writeJson(filename, value) {
  const temporary = filename + '.' + randomUUID() + '.tmp'
  let file
  try {
    await fs.mkdir(path.dirname(filename), { recursive: true })
    file = await fs.open(temporary, 'wx', 0o600)
    await file.writeFile(JSON.stringify(value), 'utf8')
    await file.sync()
    await file.close()
    file = undefined
    await fs.rename(temporary, filename)
  } catch (error) {
    throw studioError('PROFILE_WRITE_FAILED', error.message)
  } finally {
    await file?.close().catch(() => {})
    await fs.unlink(temporary).catch(() => {})
  }
}

class StudioProjects {
  constructor(userData, createWorker, retire = async () => {}) {
    this.userData = userData
    this.createWorker = createWorker
    this.retire = retire
    this.active = null
    this.disposed = false
    this.transitions = Promise.resolve()
    this.profileWrites = Promise.resolve()
  }

  runTransition(action) {
    if (this.disposed) return Promise.reject(studioError('STALE_SESSION', 'Studio is closing.'))
    const operation = this.transitions.then(action)
    this.transitions = operation.catch(() => {})
    return operation
  }

  async open(selectedRoot) {
    if (selectedRoot === null) return null
    return this.runTransition(() => this.openDirectory(selectedRoot))
  }

  get recentFile() {
    return path.join(this.userData, 'recent-projects.json')
  }

  async recentProjects() {
    await this.profileWrites
    return this.readRecents()
  }

  async readRecents() {
    const items = await readJson(this.recentFile, [])
    if (!Array.isArray(items)) throw studioError('PROFILE_READ_FAILED', 'Invalid recent project data.')
    return items.filter(item =>
      item && typeof item.name === 'string' && typeof item.root === 'string' &&
      path.isAbsolute(item.root) && item.projectId === digest(item.root))
  }

  async reopen(projectId) {
    return this.runTransition(async () => {
      const previous = (await this.recentProjects()).find(item => item.projectId === projectId)
      if (!previous) throw studioError('NOT_FOUND', 'That recent project was not found.')
      return this.openDirectory(previous.root, previous.projectId)
    })
  }

  async openDirectory(selectedRoot, expectedProjectId) {
    let canonical
    try {
      canonical = await fs.realpath(selectedRoot)
      if (!(await fs.stat(canonical)).isDirectory()) throw new Error('The selected path is not a folder.')
    } catch (error) {
      throw studioError('PROJECT_OPEN_FAILED', error.message)
    }

    const projectId = digest(canonical)
    if (expectedProjectId && expectedProjectId !== projectId) {
      throw studioError('PROJECT_OPEN_FAILED', 'The project folder moved. Select its new location to open it.')
    }
    const worker = this.createWorker(canonical)
    let workspace
    try {
      const info = await worker.request('workspace.info')
      verifyWorkspace(info)
      const project = { projectId, root: canonical, name: info.name }
      workspace = { ...project, sessionId: randomUUID(), entry: info.entry, documents: info.documents }
      await this.updateProfile(async () => {
        const previous = await this.readRecents()
        const remaining = previous.filter(item => item.projectId !== project.projectId)
        await writeJson(this.recentFile, [project, ...remaining].slice(0, maxRecent))
      })
    } catch (error) {
      await worker.close()
      throw error
    }

    const old = this.active
    this.active = { workspace, worker }
    if (old) await Promise.all([old.worker.close(), this.retire(old.workspace.sessionId)])
    return workspace
  }

  require(sessionId) {
    if (!this.active || sessionId !== this.active.workspace.sessionId) {
      throw studioError('STALE_SESSION', 'That project session has closed.')
    }
    return this.active
  }

  async verifyLaunch({ sessionId, entry }) {
    const session = this.require(sessionId)
    const info = await session.worker.request('workspace.info')
    const current = this.require(sessionId).workspace
    verifyWorkspace(info)
    if (info.entry !== entry || current.entry !== entry) {
      throw studioError('PROJECT_CHANGED', '工程入口已变化，请重新检查工程后再运行。')
    }
  }

  async refresh(sessionId) {
    const session = this.require(sessionId)
    const info = await session.worker.request('workspace.info')
    this.require(sessionId)
    verifyWorkspace(info)
    session.workspace = { ...session.workspace, name: info.name, entry: info.entry, documents: info.documents }
    return session.workspace
  }

  async close(sessionId) {
    await this.runTransition(async () => {
      const { worker } = this.require(sessionId)
      this.active = null
      await Promise.all([worker.close(), this.retire(sessionId)])
    })
  }

  async requestDocument(sessionId, method, params) {
    const session = this.require(sessionId)
    const result = await session.worker.request(method, params)
    this.require(sessionId)
    if (result?.path !== params.path) {
      throw studioError('WORKER_PROTOCOL', 'The project service returned the wrong document.')
    }
    verifyText(result.text)
    verifyRevision(result.revision)
    return result
  }

  async read(sessionId, relative) {
    verifyPath(relative)
    return this.requestDocument(sessionId, 'document.read', { path: relative })
  }

  async createDocument(sessionId, relative, text, preserveEntry = false) {
    verifyPath(relative)
    verifyText(text)
    if (typeof preserveEntry !== 'boolean') throw studioError('INVALID_REQUEST', 'Invalid copy option.')
    if (!/\.(?:ks|lua)$/i.test(relative)) throw studioError('INVALID_PATH', '请选择 .ks 或 .lua 文件。')
    return this.runTransition(async () => {
      const active = this.require(sessionId)
      const draft = await this.loadDraft(sessionId, relative)
      if (draft) throw studioError('DRAFT_EXISTS', '同名剧本有待恢复的草稿，请使用其他文件名。')
      const guard = preserveEntry ? { expectedEntry: active.workspace.entry } : {}
      const result = await this.requestDocument(sessionId, 'document.create', { path: relative, text, ...guard })
      // The engine owns manifest precedence and entry selection. Creating
      // story.ks can replace a Lua or nested fallback immediately.
      try {
        const workspace = await this.refresh(sessionId)
        if (!workspace.documents.includes(relative)) throw studioError('PROJECT_CHANGED', '工程目录已更改。')
        return { ...result, entry: workspace.entry, documents: workspace.documents }
      } catch {
        // Publication has already succeeded. Never ask the author to retry
        // a completed write simply because a separate inventory read failed.
        this.require(sessionId)
        const workspace = active.workspace
        const documents = [...new Set([...workspace.documents, relative])].sort()
        active.workspace = { ...workspace, documents }
        return { ...result, entry: workspace.entry, documents, refreshFailed: true }
      }
    })
  }

  async save(sessionId, relative, text, expectedRevision) {
    verifyPath(relative)
    verifyText(text)
    verifyRevision(expectedRevision)
    return this.requestDocument(sessionId, 'document.save', { path: relative, text, expectedRevision })
  }

  async listAssets(sessionId) {
    const { worker } = this.require(sessionId)
    const response = await worker.request('assets.list', {})
    this.require(sessionId)
    if (!Array.isArray(response?.assets)) {
      throw studioError('WORKER_PROTOCOL', 'The project service returned an invalid asset list.')
    }
    return { assets: response.assets.map(asset => verifyAsset(asset)) }
  }

  async importAsset(sessionId, source, kind) {
    assetDialogFilters(kind)
    if (typeof source !== 'string' || !path.isAbsolute(source)) {
      throw studioError('INVALID_ASSET', 'Select a local asset file.')
    }
    const { worker } = this.require(sessionId)
    const asset = await worker.request('assets.import', { source, kind })
    this.require(sessionId)
    return verifyAsset(asset, kind)
  }

  async readAsset(sessionId, relative, options) {
    const { worker } = this.require(sessionId)
    const result = await worker.request('assets.read', { ...options, path: relative })
    this.require(sessionId)
    return result
  }

  draftFile(sessionId, relative) {
    verifyPath(relative)
    const { workspace } = this.require(sessionId)
    return path.join(this.userData, 'drafts', workspace.projectId, digest(relative) + '.json')
  }

  async loadDraft(sessionId, relative) {
    const target = this.draftFile(sessionId, relative)
    await this.profileWrites
    const draft = await readJson(target, null)
    this.require(sessionId)
    if (draft === null) return draft
    try {
      if (draft?.path !== relative) throw new Error('The draft does not match this document.')
      verifyText(draft.text)
      verifyRevision(draft.baseRevision)
    } catch (error) {
      throw studioError('PROFILE_READ_FAILED', error.message)
    }
    return draft
  }

  async storeDraft(sessionId, draft) {
    const { path: relative, text, baseRevision } = draft ?? {}
    verifyText(text)
    verifyRevision(baseRevision)
    const target = this.draftFile(sessionId, relative)
    return this.updateProfile(() => writeJson(target, { path: relative, text, baseRevision }))
  }

  async clearDraft(sessionId, relative, text) {
    verifyText(text)
    const target = this.draftFile(sessionId, relative)
    return this.updateProfile(async () => {
      const current = await readJson(target, null)
      if (current?.text === text) {
        await fs.unlink(target).catch(error => {
          if (error.code !== 'ENOENT') throw studioError('PROFILE_WRITE_FAILED', error.message)
        })
      }
    })
  }

  updateProfile(action) {
    const operation = this.profileWrites.then(action)
    this.profileWrites = operation.catch(() => {})
    return operation
  }

  async dispose() {
    this.disposed = true
    await this.transitions
    const old = this.active
    this.active = null
    if (old) await Promise.all([old.worker.close(), this.retire(old.workspace.sessionId)])
    await this.profileWrites
  }
}

module.exports = { StudioProjects }
