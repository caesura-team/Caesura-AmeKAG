const { test } = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { createHash, generateKeyPairSync, sign } = require('node:crypto')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { PlayerUpdates } = require('./player-updates.cjs')
const python = process.env.CAESURA_STUDIO_PYTHON || execFileSync(process.platform==='win32'?'python':'python3',
  ['-I','-c','import sys;print(sys.executable)'],{encoding:'utf8'}).trim()
const engineRoot = path.resolve(__dirname,'../..')
const gameId = '39e0132f-e97b-44a2-a6dc-fbe1d2b6e064'
const sha = data => createHash('sha256').update(data).digest('hex')
const digest = async file => sha(await fs.readFile(file))
const makePair = `
import sys, pathlib, json
sys.path.insert(0,str(pathlib.Path(sys.argv[1]) / 'tests/scripts'))
import test_studio_player_distribution as f
factory = f.DistributionTests("test_native_ledger_identity_and_non_default_entry")
factory.base, factory.count = pathlib.Path(sys.argv[2]), 0
for version in ("1.0", "1.2"):
    def mutate(files):
        for path in ("BUILD-INFO.json", "caesura.game.json", "projects/night/caesura.project.json"):
            value = json.loads(files[path])
            value.get("identity", value)["version"] = version
            files[path] = f.document(value)
        files[f.ENTRY] += version.encode()
    factory.fixture(mutate=mutate)
`

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'Studio 交付 ')))
  t.after(() => fs.rm(root,{recursive:true,force:true}))
  const file = name => path.join(root,name)
  await fs.mkdir(file('project'))
  await fs.mkdir(file('reserved'))
  let session = 'one', selected, destination=root, currentGame=gameId
  const current = id => {
    if (session!==id) throw Object.assign(new Error('stale'),{code:'STALE_SESSION'})
    return {workspace:{root:file('project')}}
  }
  const host = new PlayerUpdates({
    projects:{require:current,writable:async id=>current(id),runTransition:fn=>fn()},
    identity:{read:async () => ({gameId:currentGame})},
    chooseFile:async () => selected, chooseFolder:async () => destination, reserved:[file('reserved')],
    verify:async signed => ({python,engineRoot,...(signed ? {node:process.execPath,nodeSha256:await digest(process.execPath)} : {})}),
  })
  async function pick(kind,name) {
    selected = name ? file(name) : null
    const result = await host.pick('one',kind)
    if (result) {
      assert.deepEqual(Object.keys(result).sort(),['name','sha256','size','token'])
      assert.equal(result.name,path.basename(selected))
      assert.equal(result.sha256,await digest(selected))
    }
    return result
  }
  const run = (action,files,extra={}) => host.run('one',{gameId,action,files,...extra})
  return {root,file,host,pick,run,choose:value=>{destination=value},switch:()=>{session='two';host.retire('one')},
    change:()=>{currentGame='853e0922-f4c9-4b37-b156-74c4078da697'}}
}

test('actual desktop host compares, exports, verifies and rolls back after the patch disappears', async t => {
  const {host,file,pick,run,root} = await fixture(t)
  execFileSync(python,['-I','-B','-c',makePair,engineRoot,root])
  const base = await pick('base','candidate-1.zip')
  const target = await pick('target','candidate-2.zip')
  const pair = {base:base.token,target:target.token}
  await assert.rejects(run('build',pair,{planSha256:'0'.repeat(64)}),{code:'PLAN_CHANGED'})
  const report = await run('plan',pair)
  assert.equal(report.phase,'planned')
  assert.equal(report.base.version,'1.0')
  assert.equal(report.target.version,'1.2')
  const planned = {planSha256:report.manifestSha256}
  const built = await run('build',pair,planned)
  assert.equal(built.phase,'awaiting_signature')
  assert.equal(built.signed,false)
  assert.equal(built.sent,false)
  assert.equal(built.artifacts.length,3)
  assert.ok(!JSON.stringify(built).includes(root))
  const patch = await host.resolve('one',built.token)
  const folder = path.dirname(patch)
  assert.equal(path.basename(patch),'update.patch')
  const signing = JSON.parse(await fs.readFile(path.join(folder,'signing-request.json')))
  const {publicKey,privateKey} = generateKeyPairSync('ed25519')
  const bytes = publicKey.export({format:'der',type:'spki'}).subarray(-32)
  const keyId = sha(bytes)
  const signature = sign(null,Buffer.from(signing.signingMessageHex,'hex'),privateKey).toString('hex')
  const policy = {schema:1,gameId,keys:{[keyId]:bytes.toString('hex')},revoked:[],minimumVersion:'1.0'}
  await fs.writeFile(file('public.json'),JSON.stringify(policy))
  await fs.writeFile(file('approved.json'),JSON.stringify({schema:1,keyId,signature,manifestSha256:report.manifestSha256}))
  const selected = await pick('authority','public.json')
  const auth = {authority:selected.token,signature:(await pick('signature','approved.json')).token}
  const apply = {base:pair.base,patch:(await pick('patch',path.relative(root,patch))).token,...auth}
  await assert.rejects(run('apply',apply,{authoritySha256:'0'.repeat(64)}),{code:'TRUST_NOT_REVIEWED'})
  const trust = {authoritySha256:selected.sha256}
  const verify=host.verify
  host.verify=async () => ({python,engineRoot,node:process.execPath})
  await assert.rejects(run('apply',apply,trust),{code:'TOOLS_NOT_FOUND'})
  host.verify=verify
  const rebuilt = await run('apply',apply,trust)
  assert.equal(rebuilt.signer,keyId)
  assert.equal(rebuilt.phase,'rebuilt')
  assert.equal(await digest(await host.resolve('one',rebuilt.token)),target.sha256)
  await fs.writeFile(patch,'damaged')
  await assert.rejects(host.resolve('one',built.token),{code:'ARTIFACT_CHANGED'})
  const manifest = await pick('manifest',path.relative(root,path.join(folder,'manifest.json')))
  const restore = {...pair,...auth,manifest:manifest.token}
  const rolled = await run('rollback',restore,trust)
  assert.equal(rolled.phase,'rolled_back')
  assert.equal(await digest(await host.resolve('one',rolled.token)),base.sha256)
  await fs.writeFile(file('public.json'),JSON.stringify({...policy,revoked:[keyId]}))
  await assert.rejects(run('rollback',restore,trust),{code:'TRUST_CHANGED'})
  const revoked = await pick('authority','public.json')
  await assert.rejects(run('rollback',{...restore,authority:revoked.token},{authoritySha256:revoked.sha256}),{code:'KEY_REVOKED'})
  assert.equal(await digest(file('candidate-1.zip')),base.sha256)
  assert.equal(await digest(file('candidate-2.zip')),target.sha256)
  const frozen = await run('snapshot',{target:pair.target},{confirmedSha256:target.sha256})
  assert.equal(frozen.sent,false)
  const copy=await host.resolve('one',frozen.token)
  assert.equal(await digest(copy),target.sha256)
  await fs.writeFile(path.join(path.dirname(copy),'personal-note.txt'),'outside the approved handoff')
  await assert.rejects(host.resolve('one',frozen.token),{code:'ARTIFACT_CHANGED'})
})

test('the host owns the picker, requires exact role, review and project, and rejects aliases', async t => {
  const {host,file,pick,run,choose,change} = await fixture(t)
  await fs.writeFile(file('new.zip'),'game')
  const selected = await pick('target','new.zip')
  const snapshot = {confirmedSha256:selected.sha256}
  const files = {target:selected.token}
  assert.equal(await pick('target',null),null)
  await assert.rejects(pick('__proto__','new.zip'),{code:'INVALID_REQUEST'})
  await assert.rejects(pick('authority','new.zip'),{code:'INVALID_PATH'})
  await assert.rejects(run('snapshot',files,{confirmedSha256:'1'.repeat(64)}),{code:'CONFIRMATION_REQUIRED'})
  await assert.rejects(run('snapshot',files,{...snapshot,path:file('new.zip')}),{code:'INVALID_REQUEST'})
  await assert.rejects(run('snapshot',{target:file('new.zip')},snapshot),{code:'INPUT_CHANGED'})
  await assert.rejects(run('apply',files,snapshot),{code:'INVALID_REQUEST'})
  await assert.rejects(run('plan',{base:selected.token,target:selected.token}),{code:'INPUT_CHANGED'})
  await assert.rejects(host.run('other',{action:'snapshot',gameId,files,...snapshot}),{code:'STALE_SESSION'})
  choose(null)
  assert.equal(await run('snapshot',files,snapshot),null)
  for (const name of ['project','reserved']) {
    choose(file(name))
    await assert.rejects(run('snapshot',files,snapshot),{code:'INVALID_PATH'})
    assert.deepEqual(await fs.readdir(file(name)),[])
  }
  change()
  await assert.rejects(run('snapshot',files,snapshot),{code:'WRONG_GAME'})
  await fs.link(file('new.zip'),file('copy.zip'))
  await assert.rejects(pick('target','copy.zip'),{code:'INVALID_PATH'})
  await fs.unlink(file('copy.zip'))
  await fs.mkdir(file('inside'))
  await fs.writeFile(file('inside/b.zip'),'other')
  await fs.symlink(file('inside'),file('alias'),process.platform==='win32'?'junction':'dir')
  await assert.rejects(pick('base','alias/b.zip'),{code:'INVALID_PATH'})
})

test('a late native selection cannot leak into another session and simultaneous requests are rejected', async t => {
  const {host,file,pick,switch:retire} = await fixture(t)
  await fs.writeFile(file('game.zip'),'zip')
  let release
  host.chooseFile = () => new Promise(resolve=>{release=resolve})
  const pending = pick('target','game.zip')
  await assert.rejects(pick('base','game.zip'),{code:'EXPORT_BUSY'})
  retire()
  release(file('game.zip'))
  await assert.rejects(pending,{code:'STALE_SESSION'})
  await assert.rejects(host.resolve('two','anything'),{code:'EXPORT_PENDING'})
})

test('renderer detachment invalidates an open dialog even before the project service closes', async t => {
  const {host,file,pick} = await fixture(t)
  await fs.writeFile(file('game.zip'),'zip')
  let release
  host.chooseFile = () => new Promise(resolve=>{release=resolve})
  const pending = pick('target','game.zip')
  host.retire('one')
  release(file('game.zip'))
  await assert.rejects(pending,{code:'STALE_SESSION'})
  assert.equal(host.selections.size,0)
})

test('renderer detachment before the chosen output folder returns stops all writes',async t => {
  const {file,host,run,root,pick} = await fixture(t)
  await fs.writeFile(file('saved.zip'),'abc')
  const selected=await pick('target','saved.zip')
  const entered=Promise.withResolvers(), accepted=Promise.withResolvers()
  host.chooseFolder=()=>{entered.resolve();return accepted.promise}
  const before=await fs.readdir(root)
  const pending=run('snapshot',{target:selected.token},{confirmedSha256:selected.sha256})
  await entered.promise
  host.retire('one')
  accepted.resolve(root)
  await assert.rejects(pending,{code:'STALE_SESSION'})
  assert.deepEqual(await fs.readdir(root),before)
})

test('cancelling preserves the old file but a failed replacement invalidates its grant',async t => {
  const {file,pick,run,choose}=await fixture(t)
  await fs.writeFile(file('original.zip'),'abc')
  const chosen=await pick('target','original.zip')
  const submit=()=>run('snapshot',{target:chosen.token},{confirmedSha256:chosen.sha256})
  choose(null)
  assert.equal(await pick('target',null),null)
  assert.equal(await submit(),null)
  await assert.rejects(pick('target','gone.zip'),{code:'INVALID_PATH'})
  await assert.rejects(submit(),{code:'INPUT_CHANGED'})
})
