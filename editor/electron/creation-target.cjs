const { randomUUID } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { directory } = require('./recent-projects.cjs')
const { studioError } = require('./workspace.cjs')

function unavailable() {
  return studioError('LOCATION_CHANGED', '保存位置已变化，请重新选择文件夹。')
}

function isInside(root, candidate) {
  const relative = path.relative(root, candidate)
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))
}

async function writableParent(selected, reserved) {
  if (!selected || typeof selected !== 'string' || !path.isAbsolute(selected)) throw unavailable()
  const folder = await directory(selected)
  if (!folder.folderId) throw unavailable()
  for (const root of reserved) {
    if (isInside(await fs.realpath(root), folder.root)) {
      throw studioError('INVALID_PATH', '请选择 Studio 安装目录和设置目录以外的文件夹。')
    }
  }
  return folder
}

// Only the native picker grants a writable parent. The renderer can display
// its path, but cannot use a path of its own to replace a later selection.
class CreationTarget {
  constructor(reserved) {
    this.reserved = reserved
  }

  async select(selected) {
    if (this.pending) throw studioError('BUSY', '正在创建工程。')
    this.selection = undefined
    const folder = await writableParent(selected, this.reserved)
    this.selection = { folder, token: randomUUID() }
    return { token: this.selection.token, root: folder.root }
  }

  forget(token) {
    if (this.selection?.token === token) this.selection = undefined
  }

  async use(input, write) {
    const { name, token } = input ?? {}
    if (this.pending) throw studioError('BUSY', '正在创建工程。')
    const selected = this.selection
    if (!selected || selected.token !== token) throw unavailable()
    if (typeof name !== 'string' || !name || name !== name.trim() || !name.isWellFormed() ||
        /[\\/:*?"<>|\u0000-\u001f\u007f-\u009f]|\.$/u.test(name) || Buffer.byteLength(name) > 120 ||
        /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/iu.test(name)) {
      throw studioError('INVALID_PROJECT_NAME', '请输入可用的工程名称。')
    }
    this.pending = true
    try {
      const { folder } = selected
      const verify = async () => {
        await directory(folder.root, folder).catch(() => { throw unavailable() })
        if (this.selection !== selected) throw unavailable()
        return folder.folderId
      }
      await verify()
      const target = path.join(folder.root, name)
      let present
      try { present = await fs.lstat(target) }
      catch (error) { if (error.code !== 'ENOENT') throw unavailable() }
      if (present) throw studioError('PROJECT_EXISTS', '这里已有同名文件或文件夹。请换个工程名称或保存位置。')
      await verify()
      const result = await write(target, verify)
      this.forget(token)
      return result
    } finally {
      this.pending = false
    }
  }
}

module.exports = { CreationTarget, writableParent }
