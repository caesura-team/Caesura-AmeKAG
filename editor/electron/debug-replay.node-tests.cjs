const test = require('node:test')
const assert = require('node:assert/strict')
const {createHash} = require('node:crypto')
const {mkdtemp, realpath, writeFile, link, rm} = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {minimalRoute} = require('./debug-route.cjs')
const {readReplay, validateReplay} = require('./debug-replay.cjs')
const {StudioTools} = require('./studio-tools.cjs')

const revision = 'a'.repeat(64)
const step = {id:7,logical:1,index:1,command:'endselect',path:'story.ks',line:3,column:1,depth:0,revision}
const stop = {...step,id:11,logical:2,index:2,command:'assert',line:4,stopped:true}
const choice = {x:60,y:200,step:1,epoch:8,choice:true,visible:2,pick:1,options:'c'.repeat(16)}
const sample = () => ({
  engineSha256:revision,scriptSha256:revision,resourceSha256:revision,seed:733,maxBytes:65536,
  dropped:0,inputCut:false,stop,steps:[step,stop],inputs:[choice],terminal:'exception',
  current:{id:11,state:{'f.title':'私密标题','f.secret':'SECRET'}},
})

test('export contains logical positions and digests without the private state or transport epochs', () => {
  const receipt=minimalRoute(sample())
  const encoded=JSON.stringify(receipt)
  assert.equal(receipt.schema,2)
  assert.equal(receipt.stop.logical,2)
  assert.equal(receipt.stop.line,4)
  assert.equal(receipt.inputs[0].step,1)
  assert.equal(receipt.replayable,true)
  assert.doesNotMatch(encoded,/私密标题|SECRET|f\.title|"id"|"epoch"/)
  assert.deepEqual(validateReplay(encoded),receipt)
  assert.throws(()=>validateReplay(encoded.replace('"seed":733','"seed":734')), {code:'INVALID_REPLAY'})
  assert.throws(()=>validateReplay(encoded.replace('"seed":733','"seed":0,"seed":733')), {code:'INVALID_REPLAY'})
  for (const fields of [{dropped:2},{inputCut:true},{barrier:'save'},{barrier:'debug-edit'}]) {
    const diagnostic=minimalRoute({...sample(),...fields})
    assert.equal(diagnostic.replayable,false)
    assert.throws(()=>validateReplay(JSON.stringify(diagnostic)),{code:'INVALID_REPLAY'})
  }
})

test('even a recomputed checksum cannot authorize malformed requests or non-local files', () => {
  for (const patch of [{schema:1},{seed:0},{seed:2147483647},{maxBytes:16777217},{maxBytes:65535},
    {replayable:false},{barrier:'save'},{scriptSha256:'bad'},{inputCut:true},{dropped:1},
    {steps:[]},{extra:'script'},{terminal:'continue'},{inputs:[{...choice,x:-1}]},
    {steps:[{...step,path:'../other.ks'},stop]},{inputs:[{...choice,pick:3}]},
    {steps:[{...step,logical:2},stop]},{inputs:Array(257).fill(choice)}]) {
    const {proof,...record}=minimalRoute(sample())
    const body={...record,...patch}
    const value={...body,proof:createHash('sha256').update(JSON.stringify(body)).digest('hex')}
    assert.throws(()=>validateReplay(JSON.stringify(value)),{code:'INVALID_REPLAY'})
  }
})

test('the native picker accepts only a bounded, intact regular JSON file',async t=>{
  const dir=await mkdtemp(path.join(await realpath(os.tmpdir()),'caesura-replay-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const file=path.join(dir,'路线.json')
  const receipt=minimalRoute(sample())
  await writeFile(file,JSON.stringify(receipt,null,2)+'\n')
  assert.deepEqual(await readReplay(file),receipt)
  for(const data of [Buffer.alloc(512*1024+1),Buffer.from([0xff]),Buffer.from('null'),Buffer.from('['.repeat(20000))]){
    await writeFile(file,data)
    await assert.rejects(readReplay(file),{code:'INVALID_REPLAY'})
  }
  await writeFile(file,JSON.stringify(receipt))
  await link(file,path.join(dir,'linked.json'))
  await assert.rejects(readReplay(file),{code:'INVALID_REPLAY'})
  await assert.rejects(readReplay(dir),{code:'INVALID_REPLAY'})
})

test('the renderer cannot supply a route path or bypass a pending native chooser',async()=>{
  const run='01f27fed-c5b7-446d-8f55-c18f1c340030'
  const workspace={documents:['story.ks'],entry:'story.ks'}
  const options={trace:{seed:1,maxBytes:65536},stopOnEntry:false,breakOnError:true,revisions:[],breakpoints:[]}
  let release,started=false
  const services=new StudioTools({projects:{require:()=>({workspace})},tasks:()=>{started=true},
    chooseReplay:()=>new Promise(resolve=>{release=resolve})})
  for(const replay of ['replay.json',{file:'untrusted'},null,1]) {
    await assert.rejects(services.start('id',run,{...options,replay}),{code:'INVALID_DEBUG_REQUEST'})
  }
  await assert.rejects(services.start('id',run,{...options,trace:undefined,replay:true}),{code:'INVALID_DEBUG_REQUEST'})
  const pending=services.start('id',run,{...options,replay:true})
  await new Promise(resolve=>setImmediate(resolve))
  await services.command('id',run,{command:'stop'})
  release('stale.json')
  await assert.rejects(pending,{code:'STALE_SESSION'})
  assert.equal(started,false)
})
