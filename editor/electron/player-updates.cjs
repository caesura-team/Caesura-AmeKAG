const fs = require('node:fs/promises')
const {constants} = require('node:fs')
const {execFile} = require('node:child_process')
const {createHash,randomUUID} = require('node:crypto')
const os = require('node:os')
const path = require('node:path')
const {CreationTarget} = require('./creation-target.cjs')
const {studioError} = require('./workspace.cjs')

const archive = 8 * 1024 ** 3
const manifest = 32 * 1024 ** 2
const inputs = {
  base:['完整旧版游戏','zip',archive], target:['完整新版游戏','zip',archive],
  patch:['差分包','patch',archive+manifest],manifest:['独立更新清单','json',manifest],
  authority:['可信发布者公钥策略','json',1024**2],signature:['外部签名','json',8192],
}
const actions = {
  plan:{roles:['base','target'],phase:'planned'},
  build:{roles:['base','target'],phase:'awaiting_signature',confirmation:'planSha256'},
  apply:{roles:['base','patch','authority','signature'],phase:'rebuilt',confirmation:'authoritySha256'},
  rollback:{roles:['base','target','manifest','authority','signature'],phase:'rolled_back',confirmation:'authoritySha256'},
  snapshot:{roles:['target'],phase:'local_snapshot',confirmation:'confirmedSha256'},
}
const hex = value => typeof value==='string' && /^[a-f0-9]{64}$/.test(value)
const exact = (value,keys) => value && typeof value==='object' && !Array.isArray(value) &&
  keys.length===Object.keys(value).length && keys.every(k=>Object.hasOwn(value,k))
const invalid = () => studioError('INVALID_REQUEST','本次操作无效，请重新选择更新方式与文件。')
const changed = () => studioError('INPUT_CHANGED','选择已失效，请重新选择并核对文件摘要。')
const inconsistent = () => studioError('VERIFY_FAILED','无法核实更新工具返回的结果，请保留原件。')
const unavailable = () => studioError('INVALID_PATH','请选择无链接的独立本地文件，核对文件格式和大小。')
const local = name => typeof name==='string' && path.isAbsolute(name) && !/^[/\\]{2}/.test(name) &&
  !name.split(/[/\\]/).includes('..') && !/[\x00-\x1f\x7f:]/.test(name.slice(path.parse(name).root.length))

// A picker selection is a capability for one role within one project. Paths
// and file contents never return to the renderer, including on errors.
async function inspect(file,limit) {
  try {
    if (!local(file) || path.relative(file,await fs.realpath(file))) throw unavailable()
    const before = await fs.lstat(file,{bigint:true})
    const same = info => info.isFile() && info.nlink===1n && info.ino===before.ino && info.dev===before.dev &&
      info.mtimeNs===before.mtimeNs && info.ctimeNs===before.ctimeNs && info.size===before.size
    if (!same(before) || before.size<=0n || before.size>BigInt(limit)) throw unavailable()
    const handle = await fs.open(file,constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
    try {
      if (!same(await handle.stat({bigint:true}))) throw unavailable()
      const hash = createHash('sha256')
      const size = Number(before.size)
      for await (const chunk of handle.createReadStream({autoClose:false,start:0,end:size-1})) hash.update(chunk)
      if (!same(await handle.stat({bigint:true})) || !same(await fs.lstat(file,{bigint:true}))) throw unavailable()
      return {name:path.basename(file),size,sha256:hash.digest('hex')}
    } finally { await handle.close() }
  } catch { throw unavailable() }
}

function execute({python,engineRoot},request) {
  if (!path.isAbsolute(python) || !path.isAbsolute(engineRoot)) throw inconsistent()
  return new Promise((resolve,reject) => {
    const script = path.join(engineRoot,'scripts','studio_player_update.py')
    const child = execFile(python,['-I','-B','-S','-X','utf8',script,'studio'],{
      cwd:engineRoot,windowsHide:true,shell:false,encoding:'utf8',maxBuffer:1024**2,timeout:15*60*1000,
    },(error,stdout) => {
      try {
        const result = JSON.parse(stdout)
        if (result.ok===false && typeof result.message==='string' && /^[A-Z_]{1,48}$/.test(result.code)) {
          reject(studioError(result.code,result.message.slice(0,1024)))
        } else if (error) reject(inconsistent())
        else resolve(result)
      } catch { reject(studioError('UPDATE_FAILED','更新工具未完成，请核对安装和磁盘空间。')) }
    })
    child.stdin.on('error',()=>{})
    child.stdin.end(JSON.stringify(request))
  })
}

async function verifyFiles(folder,artifacts) {
  try {
    if (path.relative(folder,await fs.realpath(folder)) || (await fs.readdir(folder)).length!==artifacts.length) {
      throw inconsistent()
    }
    for (const item of artifacts) {
      const actual = await inspect(path.join(folder,item.name),archive+manifest)
      if (item.sha256!==actual.sha256 || item.size!==actual.size) throw inconsistent()
    }
    return path.join(folder,artifacts[0].name)
  } catch { throw studioError('ARTIFACT_CHANGED','更新文件夹已移动或内容已改变，请重新核对。') }
}

function validate(result,request) {
  const {action,gameId,inputs:files} = request
  const names = action==='plan' ? [] : action==='build'
    ? ['update.patch','manifest.json','signing-request.json'] : ['player.zip']
  if (result?.ok!==true || result.schema!==1 || result.sent!==false || result.gameId!==gameId ||
      result.phase!==actions[action].phase || !Array.isArray(result.artifacts) || result.artifacts.length!==names.length ||
      names.some((name,i)=>result.artifacts[i]?.name!==name || !hex(result.artifacts[i].sha256) ||
        !Number.isSafeInteger(result.artifacts[i].size) || result.artifacts[i].size<1)) throw inconsistent()
  if (action!=='snapshot' && !hex(result.manifestSha256)) throw inconsistent()
  if (action==='plan' || action==='build') {
    if (result.signed!==false || result.base?.sha256!==files.base.sha256 || result.target?.sha256!==files.target.sha256 ||
        !Number.isSafeInteger(result.reusedBytes) || result.reusedBytes<0 ||
        ['added','removed','modified'].some(k=>!Number.isSafeInteger(result.changeCounts?.[k]) ||
          !Array.isArray(result.examples?.[k]) || result.examples[k].some(name=>typeof name!=='string')) ||
        (action==='build' && (result.manifestSha256!==request.planSha256 ||
          result.artifacts[1].sha256!==result.manifestSha256))) throw inconsistent()
  } else if (action==='snapshot') {
    if (result.artifacts[0].sha256!==files.target.sha256) throw inconsistent()
  } else if (!hex(result.signer) || typeof result.version!=='string' ||
      (action==='rollback' && (result.artifacts[0].sha256!==files.base.sha256 ||
        result.manifestSha256!==files.manifest.sha256))) throw inconsistent()
}

class PlayerUpdates {
  constructor({projects,identity,chooseFile,chooseFolder,verify,reserved=[]}) {
    Object.assign(this,{projects,identity,chooseFile,chooseFolder,verify,reserved})
    this.selections = new Map()
    this.receipts = new Map()
  }

  retire(session) {
    if (this.owner?.session===session) this.owner.cancelled=true
    for (const [role,item] of this.selections) if (item.session===session) this.selections.delete(role)
    for (const [token,item] of this.receipts) if (item.session===session) this.receipts.delete(token)
    if (this.plan?.session===session) this.plan=undefined
  }

  async exclusive(session,action) {
    if (this.active) throw studioError('EXPORT_BUSY','请等待当前更新任务结束。')
    const owner = this.owner = {session,cancelled:false}
    const check = () => {
      if (owner.cancelled) throw studioError('STALE_SESSION','窗口或工程已切换，请重新选择。')
      this.projects.require(session)
    }
    try {
      check()
      this.active=action(check)
      return await this.active
    } finally { this.active=undefined;this.owner=undefined }
  }

  pick(session,role) {
    return this.exclusive(session,async check => {
      if (typeof role!=='string' || !Object.hasOwn(inputs,role)) throw invalid()
      const [title,extension,limit] = inputs[role]
      const file = await this.chooseFile({title:'选择'+title,properties:['openFile'],filters:[{name:title,extensions:[extension]}]})
      check()
      if (!file) return null
      // Cancelling leaves the prior review intact. Once a replacement is
      // chosen, even an unreadable file retires the previous capability.
      this.selections.delete(role)
      this.plan=undefined
      if (path.extname(file).toLowerCase()!=='.'+extension) throw unavailable()
      const review = {...await inspect(file,limit),token:randomUUID()}
      check()
      this.selections.set(role,{session,file,review})
      return {...review}
    })
  }

  request(session,input) {
    const action=input?.action
    if (typeof action!=='string' || !Object.hasOwn(actions,action)) throw invalid()
    const {roles,confirmation}=actions[action]
    const keys=['action','gameId','files']
    if (confirmation) keys.push(confirmation)
    if (!exact(input,keys) || !exact(input.files,roles) || typeof input.gameId!=='string') throw invalid()
    const files={}
    for (const role of roles) {
      const row=this.selections.get(role)
      if (!row || row.session!==session || input.files[role]!==row.review.token) throw changed()
      files[role]={path:row.file,sha256:row.review.sha256}
    }
    const request = {schema:1,action,gameId:input.gameId,inputs:files}
    if (action==='build') {
      if (!this.plan || this.plan.session!==session || this.plan.gameId!==input.gameId ||
          this.plan.sha256!==input.planSha256) throw studioError('PLAN_CHANGED','请先比较这两份 ZIP。')
      request.planSha256=input.planSha256
    } else if (action==='snapshot') {
      if (input.confirmedSha256!==files.target.sha256) throw studioError('CONFIRMATION_REQUIRED','请确认交接文件摘要。')
      request.confirmedSha256=input.confirmedSha256
    } else if (files.authority) {
      if (input.authoritySha256!==files.authority.sha256) {
        throw studioError('TRUST_NOT_REVIEWED','请从独立可信来源核对发布者策略的 SHA-256。')
      }
      request.authoritySha256=input.authoritySha256
    }
    return request
  }

  run(session,input) {
    return this.exclusive(session,check => this.projects.runTransition(async () => {
      const {workspace} = await this.projects.writable(session)
      check()
      const request = this.request(session,input)
      const {gameId,action} = request
      if (action==='plan') this.plan=undefined
      if ((await this.identity.read(session))?.gameId!==gameId) throw studioError('WRONG_GAME','工程身份已变化，请重新读取作品信息。')
      check()
      if (action==='plan') return this.process(session,request,check)
      const folder = await this.chooseFolder({title:'选择输出位置，将建立独立的新文件夹',properties:['openDirectory','createDirectory']})
      check()
      if (!folder) return null
      if (!local(folder)) throw unavailable()
      const selection = new CreationTarget([workspace.root,...this.reserved])
      const {token,root} = await selection.select(folder)
      if (path.relative(folder,root)) throw unavailable()
      const name = 'Caesura-'+action+'-'+gameId.slice(0,8)+'-'+randomUUID().slice(0,8)
      return selection.use({name,token},async (destination,verify) => {
        if ((await this.identity.read(session))?.gameId!==gameId) throw studioError('WRONG_GAME','工程身份已变化，请重新读取作品信息。')
        return this.process(session,{...request,destination,parentId:await verify()},check)
      })
    }))
  }

  async process(session,request,check) {
    const signed=!!request.inputs.authority
    const tools = await this.verify(signed)
    if (signed) {
      if (!hex(tools.nodeSha256) || !tools.node || !path.isAbsolute(tools.node)) {
        throw studioError('TOOLS_NOT_FOUND','验签需要已核验的 Node.js 与校验脚本，请检查 Studio 安装。')
      }
      Object.assign(request,{node:tools.node,nodeSha256:tools.nodeSha256})
    }
    const temp = await fs.realpath(os.tmpdir())
    const root = await fs.mkdtemp(path.join(temp,'caesura-update-'))
    const owner = await fs.lstat(root,{bigint:true})
    try {
      check()
      const result = await execute(tools,{...request,work:path.join(root,'work')})
      check()
      validate(result,request)
      if (request.action==='plan') {
        this.plan={session,gameId:result.gameId,sha256:result.manifestSha256}
        return result
      }
      await verifyFiles(request.destination,result.artifacts)
      check()
      const token=randomUUID()
      this.receipts.set(token,{session,folder:request.destination,artifacts:result.artifacts})
      if (this.receipts.size>16) this.receipts.delete(this.receipts.keys().next().value)
      return {...result,token,folderName:path.basename(request.destination)}
    } finally {
      const now = await fs.lstat(root,{bigint:true}).catch(()=>null)
      if (now?.isDirectory() && now.dev===owner.dev && now.ino===owner.ino &&
          path.dirname(root)===temp && await fs.realpath(root)===root) {
        await fs.rm(root,{recursive:true,force:true,maxRetries:2}).catch(()=>{})
      }
    }
  }

  async resolve(session,token) {
    this.projects.require(session)
    const row = this.receipts.get(token)
    if (!row || row.session!==session) throw studioError('EXPORT_PENDING','找不到本次更新输出。')
    const file = await verifyFiles(row.folder,row.artifacts)
    this.projects.require(session)
    if (this.receipts.get(token)!==row) throw changed()
    return file
  }
}

module.exports={PlayerUpdates,inspect}
