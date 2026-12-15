const assert = require('node:assert/strict')
const {test} = require('node:test')
const path = require('node:path')
const fs = require('node:fs/promises')
const os = require('node:os')
const {createHash} = require('node:crypto')
const {Distribution,formatFor} = require('./distribution.cjs')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const key = '49434394-8966-48fd-b30c-8dd8c6ad9bec'

async function setup(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'studio-deliver-')))
  t.after(() => fs.rm(root,{recursive:true,force:true}))
  const archive = {name:'作品-linux.zip',size:4,sha256:hash('data')}
  const source = path.join(root,archive.name)
  const payload = {target:'native',phase:'succeeded',jobId:'one',output:root,artifacts:[archive]}
  await fs.writeFile(source,'data')
  let session = 's',writes = 0
  const host = new Distribution({platform:'linux',toolsRoot:root,arch:'x64',
    verify:async () => ({engineRoot:root,python:process.execPath}),
    job:(id,job) => {
      if (session!==id || job!==payload.jobId) throw Object.assign(Error('stale'),{code:'STALE_SESSION'})
      return payload
    },
    run: async (_tool,argv,module) => {
      writes++
      const output = argv[argv.indexOf('--output')+1]
      const work = argv[argv.indexOf('--work')+1]
      await fs.mkdir(work)
      await fs.writeFile(output,'binary',{flag:'wx'})
      if (argv.includes('--platform')) {
        assert.equal(module,'studio_mobile_project.py')
        return {ok:true,schema:1,platform:argv[argv.indexOf('--platform')+1],sourceSha256:archive.sha256,
          projectSha256:hash('staged'),buildNumber:7,name:'作品',version:'1',gameId:key,runtimeReady:false,
          checks:{project:'verified',source:'verified',device:'not_run',signature:'not_run',store:'not_run'},
          artifacts:[{name:path.basename(output),size:6,sha256:hash('binary')}]}
      }
      return {ok:true,schema:1,sourceSha256:archive.sha256,format:'linux-appimage',name:'作品',version:'1.2',
        inventorySha256:hash('input'),gameId:key,checks:{files:120,runtime:'not_run',signature:'not_run',source:'verified'},
        artifacts:[{name:path.basename(output),sha256:hash('binary'),size:6}]}
    }})
  return {root,payload,source,host,archive,writes:()=>writes,switch:()=>{session='t'}}
}

test('only known local targets and a verified ZIP can create the exact named installer',async t => {
  assert.equal(formatFor('win32','x64').suffix,'.exe')
  assert.equal(formatFor('darwin','arm64').suffix,'.dmg')
  assert.equal(formatFor('linux','x64').suffix,'.AppImage')
  assert.equal(formatFor('android','x64'),undefined)
  const ctx = await setup(t)
  const {host,payload} = ctx
  payload.target='web'
  await assert.rejects(host.build('s','one'),{code:'INVALID_TARGET'})
  payload.target='native'
  await assert.rejects(host.build('s','bad'),{code:'STALE_SESSION'})
  await fs.writeFile(ctx.source,'fake')
  await assert.rejects(host.build('s','one'),{code:'ARTIFACT_CHANGED'})
  assert.equal(ctx.writes(),0)
})

test('keeps installed validation separate from assembly and refuses a replaced or obsolete output',async t => {
  const {host,root,archive,switch:retire} = await setup(t)
  const receipt = await host.build('s','one')
  assert.equal(receipt.sourceSha256,archive.sha256)
  assert.match(receipt.artifacts[0].name,/\.AppImage$/)
  assert.equal(receipt.checks.runtime,'not_run')
  assert.equal(receipt.checks.signature,'not_run')
  const target = path.join(root,receipt.artifacts[0].name)
  assert.equal(await host.resolve('s','one'),target)
  await fs.writeFile(target,'update')
  await assert.rejects(host.resolve('s','one'),{code:'ARTIFACT_CHANGED'})
  retire()
  await assert.rejects(host.resolve('s','one'),{code:'STALE_SESSION'})
})

test('mobile projects preserve source identity without representing unsigned exports as device builds',async t => {
  const {host,archive}=await setup(t)
  for (const platform of ['android','ios']) {
    const result=await host.buildMobile('s','one',platform,7)
    assert.equal(result.sourceSha256,archive.sha256)
    assert.equal(result.checks.device,'not_run')
    assert.match(await host.resolve('s','one',platform),new RegExp(platform+'-7\\.zip$'))
  }
  for (const [target,number] of [['android',0],['ios',2.5],['exe',7],['android',1e12]]) {
    await assert.rejects(host.buildMobile('s','one',target,number),{code:'INVALID_TARGET'})
  }
})

async function androidFixture(t) {
  const ctx = await setup(t)
  const folder = path.join(ctx.root,'arm64-v8a')
  await fs.mkdir(folder)
  const files = {}
  for (const name of ['libCaesuraAmeKAG.so','libSDL3.so']) {
    const header = Buffer.alloc(64)
    header.set([0x7f,69,76,70,2,1,1])
    header.writeUInt16LE(3,16)
    header.writeUInt16LE(183,18)
    const bytes = Buffer.concat([header,Buffer.from(name)])
    await fs.writeFile(path.join(folder,name),bytes)
    files[name] = hash(bytes)
  }
  await fs.writeFile(path.join(folder,'release.keystore'),'never copy this')
  const sha256 = hash(JSON.stringify(files))
  const execute = ctx.host.execute
  let snapshot
  ctx.host.execute = async (tool,args,module) => {
    const result = await execute(tool,args,module)
    if (!args.includes('--android-runtime')) return result
    snapshot = args[args.indexOf('--android-runtime')+1]
    assert.notEqual(snapshot,folder)
    assert.equal(args[args.indexOf('--runtime-sha256')+1],sha256)
    assert.deepEqual((await fs.readdir(snapshot)).sort(),Object.keys(files))
    for (const [name,digest] of Object.entries(files)) {
      assert.equal(hash(await fs.readFile(path.join(snapshot,name))),digest)
    }
    return {...result,runtimeReady:true,runtimeSha256:sha256}
  }
  return {...ctx,folder,files,sha256,snapshot:()=>snapshot}
}

test('only a reviewed Android pair reaches an isolated build and iOS never receives it',async t => {
  const {host,folder,files,sha256,snapshot,writes} = await androidFixture(t)
  const first = await host.buildMobile('s','one','android',7)
  const selected = await host.selectAndroidRuntime('s',folder)
  assert.equal(selected.androidRuntime.sha256,sha256)
  assert.deepEqual(selected.androidRuntime.files,files)
  assert.ok(!JSON.stringify(selected).includes(path.dirname(folder)))
  assert.equal((await host.options('other')).androidRuntime,undefined)
  await assert.rejects(host.buildMobile('s','one','android',7),{code:'RUNTIME_NOT_REVIEWED'})
  await assert.rejects(host.buildMobile('s','one','android',7,'0'.repeat(64)),{code:'RUNTIME_NOT_REVIEWED'})
  await assert.rejects(host.buildMobile('s','one','ios',7,sha256),{code:'RUNTIME_NOT_REVIEWED'})
  assert.equal(writes(),1)
  const ios = await host.buildMobile('s','one','ios',7)
  assert.equal(ios.runtimeReady,false)
  const second = await host.buildMobile('s','one','android',7,sha256)
  assert.notEqual(second.artifacts[0].name,first.artifacts[0].name)
  assert.equal(second.runtimeSha256,sha256)
  await assert.rejects(fs.stat(snapshot()),{code:'ENOENT'})
  assert.equal((await host.selectAndroidRuntime('s',null)).androidRuntime,undefined)
  await assert.rejects(host.buildMobile('s','one','android',7,sha256),{code:'RUNTIME_NOT_REVIEWED'})
})

test('rejects invalid architecture, aliases, hard links, and changed or replaced Android inputs',async t => {
  const {host,root,folder,sha256,writes} = await androidFixture(t)
  const file = path.join(folder,'libSDL3.so')
  const original = await fs.readFile(file)
  const link = path.join(root,'alias')
  await fs.symlink(folder,link,process.platform==='win32'?'junction':'dir')
  await assert.rejects(host.selectAndroidRuntime('s',link),{code:'INVALID_RUNTIME'})
  await fs.link(file,path.join(root,'shared.so'))
  await assert.rejects(host.selectAndroidRuntime('s',folder),{code:'INVALID_RUNTIME'})
  await fs.unlink(path.join(root,'shared.so'))
  const other = Buffer.from(original)
  other.writeUInt16LE(62,18)
  await fs.writeFile(file,other)
  await assert.rejects(host.selectAndroidRuntime('s',folder),{code:'INVALID_RUNTIME'})
  await fs.writeFile(file,original)
  await host.selectAndroidRuntime('s',folder)
  await fs.appendFile(file,'changed')
  await assert.rejects(host.buildMobile('s','one','android',7,sha256),{code:'RUNTIME_CHANGED'})
  await fs.writeFile(file,original)
  await host.selectAndroidRuntime('s',folder)
  await fs.rename(file,path.join(folder,'prior.so'))
  await fs.writeFile(file,original)
  await assert.rejects(host.buildMobile('s','one','android',7,sha256),{code:'RUNTIME_CHANGED'})
  assert.equal(writes(),0)
})

test('retiring a project discards pending runtime choices and mismatched build receipts',async t => {
  const {host,folder,sha256} = await androidFixture(t)
  const pending = host.selectAndroidRuntime('s',folder)
  host.retire('s')
  await assert.rejects(pending,{code:'STALE_SESSION'})
  assert.equal((await host.options('s')).androidRuntime,undefined)
  await host.selectAndroidRuntime('s',folder)
  const execute = host.execute
  host.execute = async (...args) => ({...await execute(...args),runtimeSha256:'c'.repeat(64)})
  await assert.rejects(host.buildMobile('s','one','android',7,sha256),{code:'VERIFY_FAILED'})
  await assert.rejects(host.resolve('s','one','android'),{code:'EXPORT_PENDING'})
  host.retire('s')
  assert.equal((await host.options('s')).androidRuntime,undefined)
})
