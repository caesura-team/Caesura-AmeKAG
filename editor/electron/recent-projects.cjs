const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { studioError } = require('./workspace.cjs')

function digest(text) {
  return createHash('sha256').update(text).digest('hex')
}

function changed(reason) {
  return studioError('PROJECT_CHANGED', reason + ' 旧记录和草稿已保留。若是其他工程，请使用“打开工程”。')
}

async function directory(selected, previous) {
  try {
    const root = await fs.realpath(selected)
    const stat = await fs.stat(root, { bigint: true })
    if (!stat.isDirectory()) throw new Error('请选择工程文件夹。')
    const projectId = digest(root)
    // Do not offer a different folder that was created at a vacated path.
    // Directory contents and timestamps can change during normal editing.
    const folderId = stat.ino ? digest(stat.dev + ':' + stat.ino) : undefined
    if (previous && (previous.projectId !== projectId || (previous.folderId && previous.folderId !== folderId))) {
      throw new Error('原位置已变化，请核对工程目录。')
    }
    return { root, projectId, folderId }
  } catch (error) {
    throw studioError('PROJECT_OPEN_FAILED', error.code === 'ENOENT'
      ? '找不到工程目录，请重新定位或使用“打开工程”。' : error.message)
  }
}

async function requireMissing(root) {
  try {
    await fs.lstat(root)
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw changed('无法核对原工程目录。')
  }
  throw changed('原位置仍有文件或目录，请先检查原件。')
}

// Only Studio's own draft folders are moved. Do not follow profile links or
// silently merge an earlier author's draft set with the selected destination.
async function verifyDraftDirectory(folder) {
  for (const part of [path.dirname(folder), folder]) {
    if (!(await fs.lstat(part)).isDirectory()) throw new Error('Invalid draft directory')
  }
}

async function draftNames(folder) {
  try {
    await verifyDraftDirectory(folder)
    return (await fs.readdir(folder)).sort()
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw studioError('PROFILE_READ_FAILED', '无法安全读取工程草稿目录，已保留原件。')
  }
}

async function requireFresh(folder) {
  if ((await draftNames(folder)).length) {
    throw studioError('DRAFT_EXISTS', '目标位置已有草稿，请改用新位置，或用“打开工程”检查原有草稿。')
  }
}

async function moveDrafts(source, destination, publish) {
  try {
    await requireFresh(destination)
    // Previously cleared drafts may leave an empty directory. rmdir is
    // non-recursive and fails closed if a file has appeared in the meantime.
    await fs.rmdir(destination).catch(error => { if (error.code !== 'ENOENT') throw error })
    await fs.rename(source, destination)
  } catch (error) {
    if (error.code === 'DRAFT_EXISTS') throw error
    throw studioError('PROFILE_WRITE_FAILED', '无法移动草稿，原工程记录未更改。')
  }
  try {
    await publish()
  } catch (error) {
    try {
      await fs.rename(destination, source)
    } catch {
      throw studioError('PROFILE_WRITE_FAILED', '无法更新最近工程，草稿保留在新位置的配置中，请用“打开工程”核对。')
    }
    throw error
  }
}

module.exports = { changed, digest, directory, draftNames, moveDrafts, requireFresh, requireMissing, verifyDraftDirectory }
