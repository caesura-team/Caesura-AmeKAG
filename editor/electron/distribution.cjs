const fs = require('node:fs/promises')
const {constants} = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const {execFile} = require('node:child_process')
const {createHash} = require('node:crypto')
const {verifyArtifact} = require('./export-jobs.cjs')
const {studioError} = require('./workspace.cjs')

function formatFor(platform,arch) {
  if (platform === 'win32' && arch === 'x64') return {format:'windows-installer',suffix:'.exe'}
  if (platform === 'linux' && ['x64','arm64'].includes(arch)) return {format:'linux-appimage',suffix:'.AppImage'}
  if (platform === 'darwin' && arch === 'arm64') return {format:'macos-dmg',suffix:'.dmg'}
}
const invalid = () => studioError('VERIFY_FAILED','安装包回执与本轮输入不一致。请保留原 ZIP。')
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)

function run({engineRoot,python},argv,module) {
  return new Promise((resolve,reject) => {
    const script = path.join(engineRoot,'scripts',module)
    execFile(python,['-I','-B','-S','-X','utf8',script,...argv],{
      cwd:engineRoot,windowsHide:true,shell:false,maxBuffer:1024*1024,timeout:15*60*1000,
    },(error,stdout) => {
      try {
        const result = JSON.parse(stdout)
        if (result.ok === false && typeof result.message === 'string' && /^[A-Z_]{1,48}$/.test(result.code)) {
          reject(studioError(result.code,result.message.slice(0,1024)))
        } else if (error) reject(invalid())
        else resolve(result)
      } catch { reject(studioError('BUILD_FAILED','本机安装包工具没有完成。请核对工具与磁盘空间。')) }
    })
  })
}

async function regular(file) {
  if (!file || !path.isAbsolute(file)) return false
  return fs.lstat(file).then(value => value.isFile() && value.nlink === 1,() => false)
}

const androidLibraries = ['libCaesuraAmeKAG.so','libSDL3.so']
const runtimeError = () => studioError('INVALID_RUNTIME',
  '请选择本机 arm64-v8a 目录，内含独立的 libCaesuraAmeKAG.so 和 libSDL3.so。请移除链接并检查架构与权限。')
const runtimeChanged = () => studioError('RUNTIME_CHANGED','运行库或所在文件夹已变化。请重新选择并核对 SHA-256。')

async function androidFolder(root) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || /^[/\\]{2}/.test(root) ||
    root.split(/[/\\]/).includes('..') || path.relative(root,await fs.realpath(root))) throw runtimeError()
  for (let dir=path.resolve(root);;dir=path.dirname(dir)) {
    if (!(await fs.lstat(dir)).isDirectory()) throw runtimeError()
    if (path.dirname(dir)===dir) break
  }
  const stat = await fs.lstat(root,{bigint:true})
  if (!stat.isDirectory()) throw runtimeError()
  return stat.dev+'-'+stat.ino
}

// Never load a selected library. Re-read the two handles at build time into an
// exclusive private snapshot. The Python exporter hashes the snapshot again.
async function inspectAndroidRuntime(root,destination) {
  const folder = await androidFolder(root)
  const files = {}, identities = []
  const block = Buffer.alloc(128*1024)
  for (const name of androidLibraries) {
    const filename = path.join(root,name)
    const info = await fs.lstat(filename,{bigint:true})
    if (!info.isFile() || info.nlink!==1n || info.size<64n || info.size>512n*1024n*1024n) throw runtimeError()
    const same = other => other.isFile() && other.nlink===1n && other.dev===info.dev && other.ino===info.ino &&
      other.size===info.size && other.mtimeNs===info.mtimeNs && other.ctimeNs===info.ctimeNs
    const file = await fs.open(filename,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    let copy
    try {
      if (!same(await file.stat({bigint:true}))) throw runtimeChanged()
      if (destination) copy=await fs.open(path.join(destination,name),'wx',0o600)
      const hash = createHash('sha256')
      const size = Number(info.size)
      for (let offset=0;offset<size;) {
        const {bytesRead} = await file.read(block,0,Math.min(size-offset,block.length),offset)
        if (!bytesRead) throw runtimeChanged()
        if (!offset && (bytesRead<64 || block.subarray(0,6).toString('hex')!=='7f454c460201' ||
          block.readUInt16LE(16)!==3 || block.readUInt16LE(18)!==183)) throw runtimeError()
        hash.update(block.subarray(0,bytesRead))
        if (copy && (await copy.write(block,0,bytesRead,offset)).bytesWritten!==bytesRead) throw runtimeChanged()
        offset += bytesRead
      }
      if (!same(await file.stat({bigint:true})) || !same(await fs.lstat(filename,{bigint:true}))) throw runtimeChanged()
      files[name] = hash.digest('hex')
      identities.push([info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].join('-'))
    } finally {
      try {await file.close()} finally {await copy?.close()}
    }
  }
  if (folder!==await androidFolder(root)) throw runtimeChanged()
  // Sorted keys and compact UTF-8 JSON match studio_mobile_project.runtime_digest.
  const sha256 = createHash('sha256').update(JSON.stringify(files)).digest('hex')
  return {root,identity:[folder,...identities].join('/'),review:{name:path.basename(root),sha256,files}}
}

class Distribution {
  constructor({platform=process.platform,arch=process.arch,verify,job,toolsRoot,plugin,run:execute=run}) {
    this.target = formatFor(platform,arch)
    this.arch = arch
    this.verify = verify
    this.job = job
    this.execute = execute
    this.tools = {root:toolsRoot,plugin}
    this.receipts = new Map()
    this.icons = new Map()
    this.android = new Map()
    this.pendingRuntime = null
    this.active = null
  }

  async options(session) {
    const tool = this.target
    if (!tool) return null
    const {root,plugin} = this.tools
    let available = tool.format === 'macos-dmg'
    if (root && tool.format === 'windows-installer') {
      available = await regular(path.join(root,'Bin/makensis.exe')) && await regular(plugin)
    } else if (root && tool.format === 'linux-appimage') {
      available = await regular(path.join(root,'runtime-'+this.arch)) &&
        await regular(path.join(root,'linux-'+this.arch,'mksquashfs'))
    }
    return {...tool,available,icon:this.icons.get(session)?.name,androidRuntime:this.android.get(session)?.review}
  }

  async selectTools(session,root,plugin) {
    if (!this.target || this.target.format === 'macos-dmg' || this.active || !path.isAbsolute(root) ||
        (plugin && !path.isAbsolute(plugin))) throw studioError('INVALID_TARGET','当前无法切换安装工具。')
    this.tools = {root,plugin}
    return this.options(session)
  }

  async selectIcon(session,file) {
    if (this.active) throw studioError('EXPORT_BUSY','请等待当前构建结束。')
    if (!file) this.icons.delete(session)
    else {
      if (path.extname(file).toLowerCase() !== '.png' || !await regular(file) || (await fs.stat(file)).size > 8*1024*1024 ||
        path.relative(await fs.realpath(file),file)) throw studioError('INVALID_ICON','请选择本机不超过 8 MiB 的独立 PNG 文件。')
      const bytes = await fs.readFile(file)
      if (bytes.length < 33 || bytes.length > 8*1024*1024 || bytes.subarray(0,8).toString('hex') !== '89504e470d0a1a0a' ||
        bytes.readUInt32BE(16) !== bytes.readUInt32BE(20) || bytes.readUInt32BE(16) < 16 || bytes.readUInt32BE(16) > 1024) {
        throw studioError('INVALID_ICON','请选择宽高相同、16 至 1024 像素的 PNG 图标。')
      }
      this.icons.set(session,{file,name:path.basename(file),sha256:createHash('sha256').update(bytes).digest('hex')})
    }
    return this.options(session)
  }

  retire(session) {
    this.icons.delete(session)
    this.android.delete(session)
    if (this.pendingRuntime?.session===session) this.pendingRuntime.cancelled=true
    for (const [id,row] of this.receipts) if (row.session === session) this.receipts.delete(id)
  }

  async selectAndroidRuntime(session,root) {
    if (this.active) throw studioError('EXPORT_BUSY','请等待当前构建结束。')
    if (root===null) {
      this.android.delete(session)
      return this.options(session)
    }
    const owner = this.pendingRuntime = {session,cancelled:false}
    const task = this.active = inspectAndroidRuntime(root)
    try {
      const selection = await task
      if (owner.cancelled) throw studioError('STALE_SESSION','当前工程已切换，请重新选择运行库。')
      this.android.set(session,selection)
      return this.options(session)
    } catch (error) {
      if (error.code==='STALE_SESSION') throw error
      throw runtimeError()
    } finally {
      this.pendingRuntime=null
      this.active=null
    }
  }

  async buildMobile(session,id,platform,buildNumber,reviewedSha256) {
    if (!['ios','android'].includes(platform) || !Number.isSafeInteger(buildNumber) ||
        buildNumber<1 || buildNumber>2100000000) throw studioError('INVALID_TARGET','请选择移动目标和有效的整数构建号。')
    const runtime = platform==='android' ? this.android.get(session) : undefined
    if (reviewedSha256!==runtime?.review.sha256) {
      throw studioError('RUNTIME_NOT_REVIEWED','请核对本次选择的 Android 运行库摘要，再生成工程。')
    }
    return this.build(session,id,{platform,buildNumber,runtime})
  }

  async build(session,id,mobile) {
    if (this.active) throw studioError('EXPORT_BUSY','正在生成安装包。')
    const task = this.assemble(session,id,mobile)
    this.active = task
    try { return await task } finally { this.active = null }
  }

  async assemble(session,id,mobile) {
    const job = this.job(session,id)
    const target = this.target
    if (!target || !['native','windows'].includes(job.target)) throw studioError('INVALID_TARGET','请先导出本机游戏 ZIP。')
    const archive = await verifyArtifact(job)
    const tool = await this.verify()
    const {root,plugin} = this.tools
    if (!mobile && target.format !== 'macos-dmg' && !root) throw studioError('TOOLS_NOT_FOUND','请先选择本机安装工具。')
    const icon = this.icons.get(session)
    const hash = job.artifacts[0].sha256
    const stem = path.basename(archive).slice(0,-4)
    const suffix = mobile ? '-' + mobile.platform + '-' + mobile.buildNumber + '.zip' : target.suffix
    const runtime = mobile?.runtime
    const filename = stem + '-' + hash.slice(0,10) + (icon ? '-' + icon.sha256.slice(0,8) : '') +
      (runtime ? '-arm64-' + runtime.review.sha256.slice(0,12) : '') + suffix
    const output = path.join(job.output,filename)
    const temp = await fs.realpath(os.tmpdir())
    const work = await fs.mkdtemp(path.join(temp,'caesura-delivery-'))
    const created = await fs.lstat(work,{bigint:true})
    try {
      const args = ['--archive',archive,'--sha256',hash,'--work',path.join(work,'build'),'--output',output]
      if (mobile) args.push('--platform',mobile.platform,'--build-number',String(mobile.buildNumber))
      else {
        args.push('--format',target.format)
        if (root) args.push('--tool-root',root)
        if (plugin) args.push('--nsis-plugin',plugin)
      }
      if (icon) {
        const snapshot = path.join(work,'icon.png')
        if (!await regular(icon.file) || (await fs.stat(icon.file)).size > 8*1024*1024) throw invalid()
        const bytes = await fs.readFile(icon.file)
        if (createHash('sha256').update(bytes).digest('hex') !== icon.sha256) throw studioError('SOURCE_CHANGED','图标已变化，请重新选择。')
        await fs.writeFile(snapshot,bytes,{flag:'wx'})
        args.push('--icon',snapshot)
      }
      if (runtime) {
        const snapshot = path.join(work,'arm64-v8a')
        await fs.mkdir(snapshot,{mode:0o700})
        const current = await inspectAndroidRuntime(runtime.root,snapshot).catch(error => {
          if (error.code==='ENOSPC') throw studioError('NO_SPACE','磁盘空间不足，请释放空间后再生成运行库副本。')
          throw runtimeChanged()
        })
        if (runtime!==this.android.get(session) || current.identity!==runtime.identity ||
            current.review.sha256!==runtime.review.sha256) throw runtimeChanged()
        args.push('--android-runtime',snapshot,'--runtime-sha256',runtime.review.sha256)
      }
      this.job(session,id)
      const result = await this.execute(tool,args,mobile ? 'studio_mobile_project.py' : 'studio_player_distribution.py')
      this.job(session,id)
      if (result?.ok !== true || result.schema !== 1 || result.sourceSha256 !== hash ||
          (mobile ? result.platform !== mobile.platform || !hex(result.projectSha256) ||
            result.buildNumber !== mobile.buildNumber || result.checks?.project !== 'verified' ||
            result.runtimeReady !== !!runtime || result.runtimeSha256 !== runtime?.review.sha256
            : result.format !== target.format || !hex(result.inventorySha256)) ||
          result.checks?.source !== 'verified' ||
          result.artifacts?.length !== 1 || result.artifacts[0]?.name !== filename ||
          (icon && (mobile ? result.iconSha256 : result.checks.iconSha256) !== icon.sha256)) throw invalid()
      const state = {session,filename,output:job.output,artifacts:result.artifacts,phase:'succeeded'}
      await verifyArtifact(state,mobile ? undefined : filename)
      this.receipts.set(this.key(id,mobile?.platform),state)
      if (this.receipts.size > 16) this.receipts.delete(this.receipts.keys().next().value)
      return result
    } finally {
      // Remove only our original, still-private attempt, never the output or
      // an unexpected replacement at the temporary path.
      const now = await fs.lstat(work,{bigint:true}).catch(() => null)
      if (now && now.isDirectory() && created.ino === now.ino && created.dev === now.dev &&
          path.dirname(work) === temp && (await fs.realpath(work)) === work) {
        await fs.rm(work,{recursive:true,force:true,maxRetries:2}).catch(() => {})
      }
    }
  }

  key(id,platform) {
    if (platform!==undefined && !['ios','android'].includes(platform)) throw invalid()
    return id + ':' + (platform ?? 'native')
  }

  async resolve(session,id,platform) {
    this.job(session,id)
    const item = this.receipts.get(this.key(id,platform))
    if (!item || item.session !== session) throw studioError('EXPORT_PENDING','未找到本轮安装包。')
    return verifyArtifact(item,platform ? undefined : item.filename)
  }
}

module.exports = {Distribution,formatFor}
