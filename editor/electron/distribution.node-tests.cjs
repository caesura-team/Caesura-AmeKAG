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
