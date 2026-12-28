const { randomUUID } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { isDeepStrictEqual } = require('node:util')
const { studioError } = require('./workspace.cjs')
const { hasPendingTransaction } = require('./text-transactions.cjs')
const { assetDialogFilters, assetInfo } = require('./asset-preview.cjs')
const {
  changed, digest, directory, draftNames, moveDrafts, requireFresh, requireMissing, verifyDraftDirectory,
} = require('./recent-projects.cjs')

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
  if (info.compatibility !== undefined &&
      (!['explicit', 'inferred', 'unmanaged'].includes(info.compatibility?.entryMode) ||
       typeof info.compatibility.version !== 'string' || info.compatibility.version.length > 128)) {
    throw studioError('WORKER_PROTOCOL', 'The project compatibility summary is invalid.')
  }
}

function needsKsn(info) {
  return info.documents.some(file => /\.ksn?$/i.test(file) && !file.endsWith('.Ksn'))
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

function verifyDocument(result, relative) {
  if (result?.path !== relative) {
    throw studioError('WORKER_PROTOCOL', 'The project service returned the wrong document.')
  }
  verifyText(result.text)
  verifyRevision(result.revision)
  return result
}

async function readJson(filename, fallback) {
  let file
  try {
    file = await fs.open(filename, 'r')
    if ((await file.stat()).size > maxJson) throw new Error('Studio data exceeds the read limit.')
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.readFile()))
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

function foreignDraft() {
  return studioError('DRAFT_EXISTS', '这个位置保留了另一份工程的草稿。请把新工程放到其他目录，旧草稿会继续保留。')
}

function relatedDrafts(related,owner,documents) {
  if (related===undefined) return undefined
  if (!Array.isArray(related) || related.length<2 || related.length>50 ||
      new Set(related).size!==related.length || !related.includes(owner)) {
    throw studioError('INVALID_PATH','关联草稿列表无效。')
  }
  for (const name of related) {
    verifyPath(name)
    if (!/\.(ksn?|lua)$/i.test(name) || (documents && !documents.includes(name))) {
      throw studioError('INVALID_PATH','关联草稿包含未登记的工程文稿。')
    }
  }
  return [...related]
}

async function readDraft(file) {
  try {
    await verifyDraftDirectory(path.dirname(file))
    const stat = await fs.lstat(file)
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('Invalid draft file')
    const draft = await readJson(file, null)
    verifyPath(draft.path)
    verifyText(draft.text)
    verifyRevision(draft.baseRevision)
    relatedDrafts(draft.related,draft.path)
    if (draft.folderId !== undefined) verifyRevision(draft.folderId)
    if (path.basename(file) !== digest(draft.path) + '.json') throw new Error('Unexpected draft identity')
    return draft
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw studioError('PROFILE_READ_FAILED', '草稿读取失败，已保留原件。请关闭占用草稿的程序后重试。若仍失败，请备份并检查 Studio 用户目录中的 drafts。')
  }
}

async function inspectDrafts(folder, expectedOwner, opening) {
  const records = []
  for (const file of await draftNames(folder)) {
    if (!/^[0-9a-f]{64}\.json$/u.test(file)) {
      // An interrupted write can leave a partial .tmp alongside valid drafts.
      // Opening never consumes or removes it. Relocation still rejects any
      // unverified file instead of silently moving unrelated profile data.
      if (!opening) throw studioError('PROFILE_READ_FAILED', '草稿目录含未核对的文件。请先备份并核对 Studio 用户目录中的草稿。')
      if (!['.DS_Store', 'Thumbs.db', 'desktop.ini'].includes(file)) opening.draftRemainder = true
      continue
    }
    const draft = await readDraft(path.join(folder, file))
    if (!draft) throw changed('草稿已被移走。')
    if (draft.folderId !== undefined && draft.folderId !== expectedOwner) throw foreignDraft()
    records.push({ file, path: draft.path, baseRevision: draft.baseRevision,
      folderId: draft.folderId, snapshot: digest(JSON.stringify(draft)) })
  }
  return records
}

// Legacy claims and cross-volume relocations change the draft's owner.
// Keep the original files intact until publishing the recent record succeeds.
async function bindDrafts(folder, drafts, folderId, publish) {
  const backups = []
  try {
    for (const record of drafts) {
      if (record.folderId === folderId) continue
      const target = path.join(folder, record.file)
      const draft = await readDraft(target)
      if (!draft || digest(JSON.stringify(draft)) !== record.snapshot) throw changed('草稿在确认后发生变化。')
      const backup = path.join(path.dirname(folder),
        '.draft-' + path.basename(folder) + '-' + record.file + '-' + randomUUID() + '.bak')
      // Leave the canonical draft discoverable until writeJson atomically
      // replaces it. A killed process cannot strand the only copy in a .bak.
      await fs.copyFile(target, backup, fs.constants.COPYFILE_EXCL)
      backups.push({ target, backup })
      await writeJson(target, { ...draft, folderId })
    }
    await publish()
  } catch (error) {
    const restored = await Promise.allSettled(backups.map(({ target, backup }) => fs.rename(backup, target)))
    if (restored.some(result => result.status === 'rejected')) {
      throw studioError('PROFILE_WRITE_FAILED', '草稿恢复未完成，请保留 Studio 用户目录 drafts 中的 .bak 原件。')
    }
    throw error
  }
  await Promise.allSettled(backups.map(({ backup }) => fs.unlink(backup)))
}

class StudioProjects {
  constructor(userData, createWorker, retire = async () => {}, confirmLegacyDrafts, transactions, importKs) {
    this.userData = userData
    this.createWorker = createWorker
    this.retire = retire
    this.confirmLegacyDrafts = confirmLegacyDrafts
    this.transactions = transactions
    this.importKs = importKs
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

  async importScript(selected) {
    if (selected === null) return null
    if (typeof selected !== 'string' || !path.isAbsolute(selected) || path.extname(selected).toLowerCase() !== '.ks') {
      throw studioError('INVALID_PATH', '请选择一个 .ks 剧本。')
    }
    return this.runTransition(async () => {
      const source = await directory(path.dirname(selected))
      const file = path.basename(selected)
      const stat = await fs.lstat(path.join(source.root, file))
      if (!stat.isFile() || stat.nlink !== 1) throw studioError('KSN_INVALID', '请选择普通的 .ks 剧本文件。')
      return this.openImported(source, { file })
    })
  }

  async legacySource(folder) {
    const probe = await this.createWorker(folder.root)
    try {
      const info = await probe.request('workspace.info')
      verifyWorkspace(info)
      await directory(folder.root, folder)
      return needsKsn(info)
    } finally { await probe.close() }
  }

  async copySaved(source, destination, verify, duplicate) {
    return this.runTransition(async () => {
      await this.ensureFreshCopyDestination(destination)
      await directory(source.root, source)
      if (this.importKs && await this.legacySource(source)) {
        return this.openImported(source, { destination, verify })
      }
      const result = await duplicate(source, destination, await verify())
      await verify()
      await directory(source.root, source)
      return this.openPublishedDirectory(destination, result.folderId)
    })
  }

  // The importer publishes a new sibling without editing the source. An
  // existing sibling is usable only after the importer verifies its origin.
  // Stay in the same serialized transition until the new workspace is open.
  async openImported(folder, options = {}) {
    const { file, previous, destination } = options
    if (!this.importKs || !folder.folderId) throw changed('无法核对导入来源。')
    const source = file ? path.join(folder.root, file) : folder.root
    const parent = await directory(path.dirname(destination ?? source))
    const stem = file ? path.parse(file).name : path.basename(source)
    if (!stem || !parent.folderId) throw changed('无法核对工程保存位置。')
    const target = destination ?? path.join(parent.root, stem + '-Ksn')
    const prior = await fs.lstat(target).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (prior && (destination || !prior.isDirectory())) throw studioError('PROJECT_EXISTS', '副本位置被占用，原件已保留。')
    const existing = prior ? await directory(target) : undefined
    if (!existing && !destination) await this.ensureFreshCopyDestination(target)
    await this.profileWrites
    const owner = previous ?? folder
    const originalDrafts = this.draftDirectory(owner.projectId)
    const retained = {}
    const drafts = await inspectDrafts(originalDrafts, owner.folderId, retained)
    const draftCount = drafts.filter(draft => !file || draft.path === file).length
    const verify = async () => {
      if (this.disposed) throw studioError('STALE_SESSION', 'Studio 正在关闭。')
      if (options.verify && await options.verify() !== parent.folderId) throw changed('目标位置发生了变化。')
      await directory(folder.root, folder)
      await directory(parent.root, parent)
      if (await hasPendingTransaction(folder.root)) {
        throw studioError('TEXT_RECOVERY_REQUIRED', '原工程有未完成的保存操作，请先使用原版本恢复。')
      }
    }
    await verify()
    const result = await this.importKs({ root: source, folderId: folder.folderId }, target, parent.folderId, !!destination)
    await verify()
    const created = await directory(target)
    if (created.root !== target || !created.folderId || created.folderId !== result?.folderId ||
        (existing && created.folderId !== existing.folderId)) throw changed('转换后的工程目录发生了变化。')
    return this.openDirectory(target, created, undefined, { source, draftCount, originalDrafts, ...retained })
  }

  async originalDrafts(sessionId) {
    const folder = this.require(sessionId).originalDrafts
    if (!folder) throw studioError('NOT_FOUND', '没有可查看的原工程草稿。')
    await verifyDraftDirectory(folder)
    this.require(sessionId)
    return folder
  }

  async openPublished(root, folderId) {
    return this.runTransition(() => this.openPublishedDirectory(root, folderId))
  }

  async openPublishedDirectory(root, folderId) {
    const folder = await directory(root)
    if (!folderId || folder.folderId !== folderId) {
      throw studioError('CREATED_NOT_OPENED', '刚创建的工程位置发生了变化，请先核对原件。')
    }
    return this.openDirectory(root, folder)
  }

  get recentFile() {
    return path.join(this.userData, 'recent-projects.json')
  }

  async recentProjects() {
    await this.profileWrites
    return Promise.all((await this.readRecents()).map(async item => {
      const { projectId, root, name } = item
      const missing = await directory(root, item).then(() => false, () => true)
      return { projectId, root, name, missing }
    }))
  }

  async readRecents() {
    const items = await readJson(this.recentFile, [])
    if (!Array.isArray(items)) throw studioError('PROFILE_READ_FAILED', 'Invalid recent project data.')
    return items.filter(item =>
      item && typeof item.name === 'string' && typeof item.root === 'string' &&
      path.isAbsolute(item.root) && item.projectId === digest(item.root)).slice(0, maxRecent)
  }

  async recentRecord(projectId) {
    await this.profileWrites
    const item = (await this.readRecents()).find(record => record.projectId === projectId)
    if (!item) throw studioError('NOT_FOUND', '找不到这条最近工程记录，请使用“打开工程”。')
    return item
  }

  async recentDirectory(projectId) {
    const item = await this.recentRecord(projectId)
    return (await directory(item.root, item)).root
  }

  async recentSource(projectId) {
    const item = await this.recentRecord(projectId)
    const folder = await directory(item.root, item)
    const check = async () => {
      const record = await this.recentRecord(projectId)
      return (await directory(record.root, folder)).root
    }
    return { root: folder.root, check }
  }

  draftDirectory(projectId) {
    return path.join(this.userData, 'drafts', projectId)
  }

  async ensureFreshCopyDestination(destination) {
    if (typeof destination !== 'string' || !path.isAbsolute(destination)) {
      throw studioError('INVALID_PATH', '请选择新工程的保存位置。')
    }
    const parent = await fs.realpath(path.dirname(destination))
    await this.profileWrites
    await requireFresh(this.draftDirectory(digest(path.join(parent, path.basename(destination)))))
  }

  async reopen(projectId) {
    return this.runTransition(async () => {
      const previous = await this.recentRecord(projectId)
      return this.openDirectory(previous.root, previous)
    })
  }

  async relocate(projectId, selectedRoot, confirm) {
    if (selectedRoot === null) return null
    if (typeof selectedRoot !== 'string' || !path.isAbsolute(selectedRoot) || typeof confirm !== 'function') {
      throw studioError('INVALID_REQUEST', '请先选择新位置并确认重新定位。')
    }
    return this.runTransition(async () => {
      const previous = await this.recentRecord(projectId)
      await requireMissing(previous.root)
      return this.openDirectory(selectedRoot, undefined, { previous, confirm })
    })
  }

  async reviewMove(previous, folder, worker, info) {
    const { entry, documents, name } = info
    const folderName = previous.name === path.basename(previous.root) && name === path.basename(folder.root)
    if ((!folderName && name !== previous.name) || !entry || !documents.includes(entry) ||
        (previous.entry !== undefined && previous.entry !== entry)) {
      throw changed('目标工程名称或入口与原记录不一致。')
    }
    const revision = async relative => {
      if (!documents.includes(relative)) throw changed('目标工程缺少剧本 ' + relative + '。')
      try {
        const document = await worker.request('document.read', { path: relative })
        return verifyDocument(document, relative).revision
      } catch (error) {
        throw changed('无法核对剧本 ' + relative + '。' + error.message)
      }
    }
    const entryRevision = await revision(entry)
    if (previous.entryRevision !== undefined && previous.entryRevision !== entryRevision) {
      throw changed('入口剧本 ' + entry + ' 与上次读取的内容不一致。')
    }
    const drafts = await inspectDrafts(this.draftDirectory(previous.projectId), previous.folderId)
    for (const draft of drafts) {
      const actual = draft.path === entry ? entryRevision : await revision(draft.path)
      if (actual !== draft.baseRevision) throw changed(draft.path + ' 与原草稿的基础版本不同。')
    }
    await requireMissing(previous.root)
    await directory(folder.root, folder)
    await requireFresh(this.draftDirectory(folder.projectId))
    return { name, entry, entryRevision, drafts }
  }

  async openDirectory(selectedRoot, expected, relocation, imported) {
    const folder = await directory(selectedRoot, expected)
    const { root, projectId } = folder
    const notices = {}
    if (await hasPendingTransaction(root)) {
      // A recovery can write into the selected folder. Never perform one on
      // a legacy source just to obtain a copy.
      if (this.importKs && await this.legacySource(folder)) {
        throw studioError('TEXT_RECOVERY_REQUIRED', '旧工程有未完成的保存操作，请先用原版本恢复。')
      }
      try {
        if (!this.transactions) throw studioError('TEXT_RECOVERY_REQUIRED', '请使用原来的 Studio 安装和用户配置重新打开。')
        const receipt = await this.transactions.recover(folder)
        notices.recovery = { blocked:false,message:receipt.status === 'rolled_back'
          ? '已恢复中断保存前的文稿。请核对草稿后重新保存。' : '已核对上次保存的全部文稿。' }
      } catch (error) {
        notices.recovery = {blocked:true,message:error.message + ' 工程已只读打开，请保留原稿和恢复目录。'}
      }
      await directory(root,folder)
    }
    const worker = await this.createWorker(root)
    let workspace, old
    try {
      let info = await worker.request('workspace.info')
      verifyWorkspace(info)
      const convert = this.importKs && needsKsn(info)
      if (imported && (convert || !info.documents.some(file => file.endsWith('.Ksn')))) {
        throw studioError('KSN_INVALID', '未找到完整的 .Ksn 副本，原工程未修改。')
      }
      let approved
      const previous = relocation?.previous
      const destination = this.draftDirectory(projectId)
      if (previous) {
        approved = await this.reviewMove(previous, folder, worker, info)
        const confirmed = await relocation.confirm({
          name: previous.name, oldRoot: previous.root, newRoot: root,
          ...(convert && { convert: true }),
          draftCount: approved.drafts.length,
          verified: Boolean(previous.entryRevision && previous.folderId && approved.drafts.every(row => row.folderId)),
        })
        if (confirmed !== true || this.disposed) return null
        if (convert) {
          const latest = await worker.request('workspace.info')
          verifyWorkspace(latest)
          if (!isDeepStrictEqual(await this.reviewMove(previous, folder, worker, latest), approved)) {
            throw changed('工程或草稿在确认期间发生变化。')
          }
          return await this.openImported(folder, { previous })
        }
      } else {
        if (convert) return await this.openImported(folder)
        await this.profileWrites
        const drafts = await inspectDrafts(destination, folder.folderId, notices)
        const legacy = drafts.filter(row => !row.folderId)
        if (legacy.length) {
          const prior = (await this.readRecents()).find(item => item.projectId === projectId)
          if (prior?.folderId && prior.folderId !== folder.folderId) throw foreignDraft()
          if (!this.confirmLegacyDrafts) {
            throw studioError('DRAFT_EXISTS', '旧版草稿缺少目录身份，请在启动中心核对工程后再打开。')
          }
          const confirmed = await this.confirmLegacyDrafts({ name: info.name, root, draftCount: legacy.length })
          if (confirmed !== true || this.disposed) return null
          approved = { drafts, name: info.name, entry: info.entry }
        }
      }
      await this.updateProfile(async () => {
        const records = await this.readRecents()
        const existing = records.find(item => item.projectId === projectId)
        let entryRevision
        if (previous) {
          const original = records.find(item => item.projectId === previous.projectId)
          if (!isDeepStrictEqual(original, previous)) throw changed('原记录在确认期间发生变化。')
          info = await worker.request('workspace.info')
          verifyWorkspace(info)
          const latest = await this.reviewMove(previous, folder, worker, info)
          if (!isDeepStrictEqual(latest, approved)) throw changed('工程或草稿在确认期间发生变化。')
          if (this.disposed) throw studioError('STALE_SESSION', 'Studio 正在关闭，已取消重新定位。')
          entryRevision = latest.entryRevision
        } else {
          const drafts = await inspectDrafts(destination, folder.folderId, notices)
          if (approved) {
            info = await worker.request('workspace.info')
            verifyWorkspace(info)
            if (!isDeepStrictEqual(approved, { drafts, name: info.name, entry: info.entry })) {
              throw changed('工程或旧草稿在确认期间发生变化。')
            }
          } else if (drafts.some(row => !row.folderId)) throw changed('出现了未经核对的旧草稿。')
          if (existing?.folderId && folder.folderId !== existing.folderId) {
            if (drafts.length) throw foreignDraft()
          } else if (existing?.entry === info.entry) {
            entryRevision = existing.entryRevision
          }
        }
        await directory(root, folder)
        if (this.disposed) throw studioError('STALE_SESSION', 'Studio 正在关闭。')
        const project = { ...folder, name: info.name, entry: info.entry, entryRevision, compatibility: info.compatibility }
        const remaining = records.filter(item =>
          item.projectId !== projectId && item.projectId !== previous?.projectId)
        const publish = () => bindDrafts(destination, approved?.drafts ?? [], folder.folderId,
          () => writeJson(this.recentFile, [project, ...remaining].slice(0, maxRecent)))
        workspace = {
          root, projectId, name: info.name, sessionId: randomUUID(), entry: info.entry, documents: info.documents,
          ...(imported && { imported: { source: imported.source, draftCount: imported.draftCount,
            ...(imported.draftRemainder && { draftRemainder: true }) } }),
          ...(info.compatibility && { compatibility: info.compatibility }), ...notices,
        }
        if (previous && approved.drafts.length) {
          await moveDrafts(this.draftDirectory(previous.projectId), destination, publish)
        } else await publish()
        old = this.active
        this.active = { workspace, worker, entryRevision, folder,
          ...((imported?.draftCount || imported?.draftRemainder) && { originalDrafts: imported.originalDrafts }) }
      })
    } finally {
      if (this.active?.worker !== worker) await worker.close()
    }
    if (old) await Promise.all([old.worker.close(), this.retire(old.workspace.sessionId)])
    return workspace
  }

  require(sessionId) {
    if (!this.active || sessionId !== this.active.workspace.sessionId) {
      throw studioError('STALE_SESSION', 'That project session has closed.')
    }
    return this.active
  }

  async activeDirectory(sessionId) {
    const { folder } = this.require(sessionId)
    const { root } = await directory(folder.root, folder)
    this.require(sessionId)
    return root
  }

  async verifyLaunch({ sessionId, entry }) {
    await this.writable(sessionId)
    await this.activeDirectory(sessionId)
    const session = this.require(sessionId)
    const info = await session.worker.request('workspace.info')
    await this.activeDirectory(sessionId)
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
    const prior = session.workspace
    session.workspace = { ...session.workspace, name: info.name, entry: info.entry, documents: info.documents,
      ...(info.compatibility && { compatibility: info.compatibility }) }
    if (prior.name !== info.name || prior.entry !== info.entry || !isDeepStrictEqual(prior.compatibility, info.compatibility)) {
      await this.rememberEntry(session, prior.entry === info.entry ? session.entryRevision : undefined)
      this.require(sessionId)
    }
    return session.workspace
  }

  // Reuse the renderer's normal entry read or acknowledged save. An extra
  // read at open time could block a workspace with a damaged first document.
  async rememberEntry(session, revision) {
    const { projectId, name, entry } = session.workspace
    await this.updateProfile(async () => {
      if (this.active !== session || session.workspace.entry !== entry) return
      const records = await this.readRecents()
      const current = records.find(item => item.projectId === projectId)
      if (!current) return
      Object.assign(current, { entry, name, entryRevision: revision, compatibility: session.workspace.compatibility })
      await writeJson(this.recentFile, records)
      session.entryRevision = revision
    }).catch(() => {
      // A failed cache update cannot turn an acknowledged save into a retry.
      // Relocation must still match the older revision, if any.
      session.entryRevision = undefined
    })
  }

  async close(sessionId) {
    await this.runTransition(async () => {
      const { worker } = this.require(sessionId)
      this.active = null
      await Promise.all([worker.close(), this.retire(sessionId)])
    })
  }

  async requestDocument(sessionId, method, params) {
    if (method !== 'document.read') await this.writable(sessionId)
    const session = this.require(sessionId)
    const result = await session.worker.request(method, params)
    this.require(sessionId)
    verifyDocument(result, params.path)
    if (params.path === session.workspace.entry && session.entryRevision !== result.revision) {
      await this.rememberEntry(session, result.revision)
      this.require(sessionId)
    }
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
    if (!/\.(?:ksn?|lua)$/i.test(relative)) throw studioError('INVALID_PATH', '请选择 .Ksn 或 .lua 文件。')
    return this.runTransition(async () => {
      const active = this.require(sessionId)
      const draft = await this.loadDraft(sessionId, relative)
      if (draft) throw studioError('DRAFT_EXISTS', '同名剧本有待恢复的草稿，请使用其他文件名。')
      const guard = preserveEntry ? { expectedEntry: active.workspace.entry } : {}
      const result = await this.requestDocument(sessionId, 'document.create', { path: relative, text, ...guard })
      // The engine owns manifest precedence and entry selection. Creating
      // story.Ksn can replace a Lua or nested fallback immediately.
      try {
        const workspace = await this.refresh(sessionId)
        if (!workspace.documents.includes(relative)) throw studioError('PROJECT_CHANGED', '工程目录已更改。')
        if (workspace.entry === relative) await this.rememberEntry(active, result.revision)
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

  async writable(sessionId) {
    const session = this.require(sessionId)
    if (session.committing) throw studioError('TEXT_TRANSACTION_BUSY', '正在保存整组文稿，请稍候。')
    const root = await this.activeDirectory(sessionId)
    if (session.workspace.recovery?.blocked || await hasPendingTransaction(root)) {
      throw studioError('TEXT_RECOVERY_REQUIRED', session.workspace.recovery?.message ??
        '多文件保存尚未完成，请先保留工程及日志，等待保存结束后重新打开。')
    }
    this.require(sessionId)
    return session
  }

  async saveBatch(sessionId,changes) {
    return this.runTransition(async () => {
      const session = await this.writable(sessionId)
      if (!this.transactions) throw studioError('TOOLS_NOT_FOUND','多文件保存工具不可用。')
      if (!Array.isArray(changes) || changes.some(change => !session.workspace.documents.includes(change?.path))) {
        throw studioError('INVALID_PATH','批量保存只能修改当前工程已登记的文稿。')
      }
      session.committing = true
      try {
        const receipt = await this.transactions.commit(session.folder,changes)
        const entry = receipt.files.find(row => row.path === session.workspace.entry)
        if (entry) await this.rememberEntry(session,entry.revision)
        return receipt
      } catch (error) {
        if (error.code === 'TEXT_RECOVERY_REQUIRED' || error.code === 'TEXT_TRANSACTION_BUSY') {
          session.workspace = { ...session.workspace,recovery:{blocked:true,message:error.message} }
        }
        throw error
      } finally { session.committing = false }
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

  async inspectImport(sessionId, source, kind, sourceOnly = false) {
    assetDialogFilters(kind)
    const { worker } = this.require(sessionId)
    const info = await worker.request(sourceOnly ? 'assets.inspectSource' : 'assets.inspectImport', { source, kind })
    this.require(sessionId)
    return verifyAsset(info, kind)
  }

  async hasDrafts(sessionId) {
    await this.profileWrites
    const { workspace } = this.require(sessionId)
    const files = await draftNames(this.draftDirectory(workspace.projectId))
    this.require(sessionId)
    return files.some(file => !['.DS_Store', 'Thumbs.db', 'desktop.ini'].includes(file))
  }

  async importAsset(sessionId, source, kind, reviewed) {
    await this.writable(sessionId)
    assetDialogFilters(kind)
    if (typeof source !== 'string' || !path.isAbsolute(source)) {
      throw studioError('INVALID_ASSET', 'Select a local asset file.')
    }
    const { worker } = this.require(sessionId)
    const asset = await worker.request('assets.import', { ...reviewed, source, kind })
    this.require(sessionId)
    if (reviewed && asset?.name !== reviewed.name) throw studioError('ASSET_CHANGED', '素材文件名发生变化，请刷新目录。')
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
    return path.join(this.draftDirectory(workspace.projectId), digest(relative) + '.json')
  }

  async loadDraft(sessionId, relative) {
    const target = this.draftFile(sessionId, relative)
    await this.profileWrites
    const draft = await readDraft(target)
    const { folder } = this.require(sessionId)
    if (!draft) return null
    if (!draft.folderId || draft.folderId !== folder.folderId) throw foreignDraft()
    return { path: draft.path, text: draft.text, baseRevision: draft.baseRevision,
      ...(draft.related && {related:draft.related}) }
  }

  async storeDraft(sessionId, draft) {
    const { path: relative, text, baseRevision } = draft ?? {}
    verifyText(text)
    verifyRevision(baseRevision)
    const target = this.draftFile(sessionId, relative)
    const related = relatedDrafts(draft.related,relative,this.require(sessionId).workspace.documents)
    return this.updateProfile(async () => {
      const { folderId } = this.require(sessionId).folder
      const current = await readDraft(target)
      if (!folderId || (current && current.folderId !== folderId)) throw foreignDraft()
      return writeJson(target, { path: relative, text, baseRevision, folderId, ...(related && {related}) })
    })
  }

  async clearDraft(sessionId, relative, text) {
    verifyText(text)
    const target = this.draftFile(sessionId, relative)
    return this.updateProfile(async () => {
      const { folderId } = this.require(sessionId).folder
      const current = await readDraft(target)
      if (current && (!folderId || current.folderId !== folderId)) throw foreignDraft()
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
