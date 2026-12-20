const { execFile } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const path = require('node:path')
const { studioError } = require('./workspace.cjs')

const messages = {
  INVALID_NAME:'请填写 1 至 128 个字符的作品名，去除首尾空格和控制字符。',
  INVALID_VERSION:'版本必须以字母或数字开头，可包含点、加号、下划线和短横线，最多 64 个字符。',
  INVALID_GAME_ID:'清单中已有无效的游戏 ID。请恢复原工程清单，避免与旧存档失去关联。',
  INVALID_MANIFEST:'无法读取工程清单，请检查 caesura.project.json 的 JSON 内容。',
  INVALID_PLAN:'确认已失效，请重新预览。',
  INPUT_CHANGED:'预览后工程清单已变化，请重新读取。',
  BACKUP_CONFLICT:'备份文件与清单不一致，请先保留两份文件并核对。',
  NOT_WRITABLE:'工程目录不可写，请检查文件权限和空间。',
  TRANSACTION_PENDING:'工程中有待恢复的文件，请保留所有副本并先处理恢复。',
  UNSAFE_PATH:'请选择未通过链接或重定向访问的本地工程。',
  LOCATION_CHANGED:'工程目录已经改变，请重新打开。',
  UNSUPPORTED_EXCHANGE:'当前文件系统不支持安全替换，请在本机目录中操作工程副本。',
  VERIFY_FAILED:'无法核实身份变更，请核对工程清单及备份。',
  WRITE_FAILED:'无法写入工程清单，请保留原件与备份并检查磁盘。',
}
const failure = code => studioError(code,messages[code] || '无法处理作品身份，请检查工程与本机工具。')
const id = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
function valid(game) {
  return game && id.test(game.gameId) && typeof game.name === 'string' && game.name.length > 0 &&
    game.name.length <= 256 && typeof game.version === 'string' && /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$/.test(game.version)
}

async function invoke(tool,folder,operation,input) {
  const {python,engineRoot} = tool
  if (!path.isAbsolute(python) || !path.isAbsolute(engineRoot)) throw failure('TOOLS_NOT_FOUND')
  const script = path.join(engineRoot,'scripts','studio_game_identity.py')
  const args = ['-I','-B','-S','-X','utf8',script,operation,'--project',folder.root]
  return new Promise((resolve,reject) => {
    const proc = execFile(python,args,{cwd:engineRoot,windowsHide:true,shell:false,encoding:'utf8',timeout:60000,maxBuffer:65536},
      (error,stdout) => {
        try {
          const reply = JSON.parse(stdout)
          if (reply.ok === false && /^[A-Z_]{1,48}$/.test(reply.error)) return reject(failure(reply.error))
          if (error || reply.ok !== true) return reject(failure('VERIFY_FAILED'))
          resolve(reply.result)
        } catch { reject(failure(error?.code === 'ENOENT' ? 'TOOLS_NOT_FOUND' : 'VERIFY_FAILED')) }
      })
    proc.stdin.on('error',() => {})
    proc.stdin.end(input ? JSON.stringify(input) : '')
  })
}

class GameIdentity {
  constructor({verify,projects}) {
    this.verify = verify
    this.projects = projects
  }
  async run(session,command,input) {
    const tool = await this.verify()
    const {folder} = command === 'read' ? this.projects.require(session) : await this.projects.writable(session)
    await this.projects.activeDirectory(session)
    const result = await invoke(tool,folder,command,input)
    await this.projects.activeDirectory(session)
    return result
  }
  async read(session) {
    const value = await this.run(session,'read')
    if (value !== null && !valid(value)) throw failure('VERIFY_FAILED')
    return value
  }
  async plan(session,request) {
    if (!request || Object.keys(request).sort().join() !== 'independent,name,version' ||
        typeof request.independent !== 'boolean' || typeof request.name !== 'string' ||
        typeof request.version !== 'string' || request.name.length > 512 || request.version.length > 128) {
      throw failure('INVALID_REQUEST')
    }
    const ticket = randomUUID()
    this.waiting = undefined
    this.ticket = ticket
    const plan = await this.run(session,'plan',{...request})
    if (ticket !== this.ticket || plan?.projectId !== this.projects.require(session).folder.folderId ||
        !valid(plan.after) || (plan.before !== null && !valid(plan.before)) ||
        !['upgrade','independent','update'].includes(plan.action)) throw failure('INVALID_PLAN')
    this.waiting = {session,ticket,plan}
    return {token:ticket,action:plan.action,before:plan.before && {...plan.before},after:{...plan.after}}
  }
  async apply(session,token) {
    this.projects.require(session)
    const accepted = this.waiting
    if (!accepted || accepted.session !== session || token !== accepted.ticket) throw failure('INVALID_PLAN')
    this.waiting = undefined
    return this.projects.runTransition(async () => {
      if (this.ticket !== accepted.ticket) throw failure('INVALID_PLAN')
      const result = await this.run(session,'apply',{plan:accepted.plan,confirmed:true})
      if (!valid(result?.identity) || result.identity.gameId !== accepted.plan.after.gameId ||
          (result.backup !== null && !/^\.caesura-project-[0-9a-f]{64}\.bak$/.test(result.backup))) throw failure('VERIFY_FAILED')
      return result
    })
  }
}

module.exports = { GameIdentity }
