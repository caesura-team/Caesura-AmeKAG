const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { GameIdentity } = require('./game-identity.cjs')
const { directory } = require('./recent-projects.cjs')
const { execFileSync } = require('node:child_process')
const python = process.env.CAESURA_STUDIO_PYTHON || execFileSync(process.platform === 'win32' ? 'python' : 'python3',
  ['-I','-c','import sys;print(sys.executable)'],{encoding:'utf8'}).trim()

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'Studio Identity ')))
  t.after(() => fs.rm(root,{recursive:true,force:true}))
  const file = path.join(root,'caesura.project.json')
  const raw = JSON.stringify({name:'长夜',entry:'late.ks',version:'1.0',custom:{keep:true}})
  await fs.writeFile(file,raw)
  const folder = await directory(root)
  let live = 's'
  const check = id => {
    if (live !== id) throw Object.assign(new Error('session'),{code:'STALE_SESSION'})
    return {folder}
  }
  const host = new GameIdentity({
    verify:async () => ({python,engineRoot:path.resolve(__dirname,'../..')}),
    projects:{require:check,writable:async id => check(id),activeDirectory:async id => check(id).folder.root,
      runTransition:fn => fn()},
  })
  return {host,file,raw,change:() => {live='t'}}
}

test('an explicitly reviewed identity survives display changes and rotates only on request',async t => {
  const {host,file,raw} = await fixture(t)
  assert.equal(await host.read('s'),null)
  const preview = await host.plan('s',{name:'夜班车',version:'1.0',independent:false})
  assert.equal(preview.action,'upgrade')
  assert.equal(await fs.readFile(file,'utf8'),raw)
  await assert.rejects(host.apply('s','forged'),{code:'INVALID_PLAN'})
  const result = await host.apply('s',preview.token)
  assert.equal(result.identity.gameId,preview.after.gameId)
  assert.equal(await fs.readFile(path.join(path.dirname(file),result.backup),'utf8'),raw)
  await assert.rejects(host.apply('s',preview.token),{code:'INVALID_PLAN'})
  const update = await host.plan('s',{name:'新站',version:'1.1',independent:false})
  assert.equal(update.after.gameId,result.identity.gameId)
  await host.apply('s',update.token)
  const independent = await host.plan('s',{name:'新站',version:'1.1',independent:true})
  assert.notEqual(independent.after.gameId,result.identity.gameId)
  assert.equal((await host.read('s')).gameId,result.identity.gameId)
  assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')).custom,{keep:true})
})
test('a session change, altered manifest or obsolete confirmation cannot retarget an identity',async t => {
  const {host,file,raw,change} = await fixture(t)
  const old = await host.plan('s',{name:'旧预览',version:'1.0',independent:true})
  const next = await host.plan('s',{name:'新预览',version:'1.0',independent:true})
  await assert.rejects(host.apply('s',old.token),{code:'INVALID_PLAN'})
  await fs.writeFile(file,raw+'\n')
  await assert.rejects(host.apply('s',next.token),{code:'INPUT_CHANGED'})
  await assert.rejects(host.plan('s',{name:'作品',version:'1.0',independent:false,gameId:'override'}),{code:'INVALID_REQUEST'})
  const plan = await host.plan('s',{name:'待确认',version:'1.1',independent:false})
  change()
  await assert.rejects(host.apply('t',plan.token),{code:'INVALID_PLAN'})
  await assert.rejects(host.apply('s',plan.token),{code:'STALE_SESSION'})
  assert.equal(await fs.readFile(file,'utf8'),raw+'\n')
})
