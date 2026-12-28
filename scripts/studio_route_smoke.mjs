#!/usr/bin/env node
// Real debugger transport, graphics, save barriers and immutable game inputs.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile, copyFile, unlink } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { StudioTools } from '../editor/electron/studio-tools.cjs'
import { StudioProjects } from '../editor/electron/projects.cjs'
import { StudioGameTasks } from '../editor/electron/game-tasks.cjs'
import { WorkspaceWorker } from '../editor/electron/workspace.cjs'

const [engine,python,node,output,override] = process.argv.slice(2)
assert.ok([engine,python,node,output].every(value => value && path.isAbsolute(value)))
const professional = override ?? fileURLToPath(new URL('../editor/professional',import.meta.url))
const executable = path.join(engine,process.platform === 'win32' ? 'CaesuraAmeKAG.exe' : 'CaesuraAmeKAG')
const root = path.join(output,'岔路')
const file = path.join(root,'story.Ksn')
const image = path.join(root,'assets/fg/girl_uniform.png')
const source = [
  '*start','[set var=f.branch value=0]','[select]','[sel target=*left text="森林"]','[sel target=*right text="城市"]',
  '[endselect]','[end]','*left','[set var=f.branch value=1]','[random var=f.luck min=1 max=10000]',
  '[ch text="左"]','[save slot=3]','[p]','[end]','*right','[set var=f.branch value=2]',
  '[random var=f.luck min=1 max=10000]','[ch text="右"]','[p]',
  '[assert exp="f.branch == 1" msg="预置断言"]','[end]',
].join('\r\n')+'\n'
await mkdir(output)
await mkdir(path.dirname(image),{recursive:true})
await copyFile(new URL('../assets/fg/girl_uniform.png',import.meta.url),image)
await writeFile(file,source)
await writeFile(path.join(root,'caesura.project.json'),JSON.stringify({name:'岔路',entry:'story.Ksn'}))
const events = [], cache = path.join(output,'cache')
const tasks = new StudioGameTasks(engine,python,cache,node,executable)
const projects = new StudioProjects(path.join(output,'profile'),dir => new WorkspaceWorker(
  spawn(executable,['--studio-workspace',dir],{cwd:engine,stdio:['pipe','pipe','pipe'],windowsHide:true})),id=>tools.retire(id))
let selected = path.join(output,'selected-route.json')
const tools = new StudioTools({professional,projects,tasks:()=>tasks,publish:event=>events.push(event),
  chooseReplay:async()=>selected})
const audit = {schema:1,ok:false}
try {
  const {sessionId:id} = await projects.open(root)
  const entry = await projects.read(id,'story.Ksn')
  let run = randomUUID()
  const config = {stopOnEntry:false,breakOnError:true,revisions:[{path:entry.path,revision:entry.revision}],
    breakpoints:[5,6,11,12,13,18].map(line => ({path:entry.path,line})),trace:{seed:733,maxBytes:1048576,profile:true}}
  await tools.start(id,run,config)
  let pauseId
  const ask = (command,props={}) => tools.command(id,run,{command,pauseId,...props})
  async function take(kind,allow=()=>true) {
    const end=Date.now()+30000
    do {
      const at=events.findIndex(e=>e.kind===kind && allow(e))
      if(at!==-1) return events.splice(at,1)[0]
      if(events.some(e=>e.kind==='ended')) throw Error('Unexpected session end '+events.map(e=>e.text||e.kind).join(' '))
      await delay(25)
    } while(Date.now()<end)
    throw Error('Timeout '+kind+' '+events.map(e=>e.text||e.kind).join(' '))
  }
  async function stop(line) {
    pauseId=(await take('stopped')).pauseId
    const top=(await ask('stack'))[0]
    assert.equal(top.path,entry.path)
    assert.equal(top.line,line)
    return ask('route')
  }
  async function choose(y) {
    const frame=await take('frame',e=>e.visual.waiting && e.png)
    await ask('stage',{action:{action:'input',revision:frame.visual.revision,x:75,y}})
  }
  const buttons=async () => tools.run.core.evaluateLua(
    "local ctx=require('kag_runner').get_ctx();local t={};for i,v in ipairs(ctx._choiceButtons or {}) do t[i]=v.target end;return table.concat(t,',')")
  await stop(5)
  assert.equal(await buttons(),'*left')
  await ask('stepBack')
  await stop(4)
  assert.equal(await buttons(),'','the rewound menu must not retain its future rows')
  await ask('continue')
  await stop(5)
  assert.equal(await buttons(),'*left')
  await ask('continue')
  await stop(6)
  assert.equal(await buttons(),'*left,*right')
  await ask('points',{path:entry.path,points:config.breakpoints.slice(2)})
  await ask('continue')
  await choose(455)
  const left = audit.left = await stop(11)
  assert.equal(left.current.state['f.branch'],'1')
  assert.equal(left.seed,733)
  assert.ok(left.performance?.samples > 0 && left.performance.frameMs >= left.performance.scriptMs)
  assert.ok(left.performance.luaKB > 0)
  assert.equal(left.performance.gpuMs,null,'GPU completion is not measured by the CPU profiler')
  assert.ok(left.choiceId && left.bytes <= left.maxBytes)
  assert.equal(left.writes['f.branch'].line,9)
  assert.equal(left.inputs.at(-1).y,455)
  const failure = await ask('failureRoute')
  assert.equal(failure.scriptSha256,left.scriptSha256)
  assert.equal(failure.inputs.length,1)
  assert.ok(!JSON.stringify(failure).includes(root))
  await writeFile(file,source+'; 外部更改\n')
  await assert.rejects(ask('rewindChoice',{choiceId:left.choiceId}),{code:'STALE_SOURCE'})
  await writeFile(file,source)
  const saved = await readFile(image)
  await writeFile(image,Buffer.concat([saved,Buffer.from('changed')]))
  await assert.rejects(ask('rewindChoice',{choiceId:left.choiceId}),{code:'STALE_SOURCE'})
  await writeFile(image,saved)
  const extra = path.join(root,'assets/fg/新增.png')
  await writeFile(extra,saved,{flag:'wx'})
  for (const request of ['failureRoute','stepBack','reverseContinue','rewindChoice']) {
    await assert.rejects(ask(request,{choiceId:left.choiceId}),{code:'STALE_SOURCE'})
    assert.equal((await ask('stack'))[0].line,11,'rejecting a changed file set must keep the same pause')
  }
  await unlink(extra)
  await unlink(image)
  await assert.rejects(ask('failureRoute'),{code:'STALE_SOURCE'})
  await writeFile(image,saved,{flag:'wx'})
  await writeFile(path.join(root,'assets','.DS_Store'),'local Finder file',{flag:'wx'})
  assert.equal((await ask('failureRoute')).resourceSha256,left.resourceSha256)
  await ask('rewindChoice',{choiceId:left.choiceId})
  const restored = audit.restored = await stop(3)
  assert.equal(restored.current.state['f.branch'],'0')
  assert.equal(restored.current.state['f.luck'],undefined)
  await ask('continue')
  await choose(500)
  const right = audit.right = await stop(18)
  assert.equal(right.current.state['f.branch'],'2')
  assert.equal(right.current.state['f.luck'],left.current.state['f.luck'])
  assert.equal(right.inputs.length,1)
  assert.equal(right.inputs[0].y,500)
  const exported = await ask('failureRoute')
  assert.equal(exported.schema,2)
  assert.equal(exported.stop.logical,exported.steps.length)
  assert.equal(exported.inputs[0].pick,2)
  assert.equal(exported.inputs[0].visible,2)
  assert.ok(!JSON.stringify(exported).includes('城市'))
  assert.ok(!JSON.stringify(exported).includes('f.branch'))
  await writeFile(selected,JSON.stringify(exported,null,2)+'\n')
  await ask('rewindChoice',{choiceId:right.choiceId})
  await stop(3)
  await ask('continue')
  await choose(455)
  await stop(11)
  await ask('continue')
  // Finish the line before [save] is reached. The player is still waiting
  // for its ordinary click even though the debugger resumed.
  await choose(200)
  await stop(12)
  const blocked = audit.blocked = await ask('failureRoute')
  assert.equal(blocked.stop.line,12,'the previous reversible token is not the paused save instruction')
  assert.equal(blocked.stop.command,'save')
  assert.equal(blocked.replayable,false)
  await ask('continue')
  const after = audit.afterSave = await stop(13)
  assert.ok(!after.choiceId)
  assert.match(after.barrier,/save/)
  await assert.rejects(ask('rewindChoice',{choiceId:left.choiceId}))
  await ask('stop')
  await take('ended')
  assert.deepEqual(await readdir(cache),[])
  // The second route was reached after rewinding. Its original frame epochs
  // are no longer valid in a fresh process, and breakpoints must not consume
  // the recorded input during replay.
  events.length=0
  run=randomUUID()
  await tools.start(id,run,{...config,replay:true,stopOnEntry:true})
  const reproduced=audit.reproduced=await stop(18)
  assert.deepEqual(reproduced.current.state,right.current.state)
  assert.equal(reproduced.inputs.length,1)
  assert.equal(reproduced.inputs[0].y,500)
  assert.equal(reproduced.seed,right.seed)
  await ask('stepBack')
  await stop(17)
  await ask('continue')
  await stop(18)
  await ask('continue')
  await choose(200)
  await choose(200)
  await stop(20)
  const exception = audit.exception = await ask('failureRoute')
  assert.equal(exception.terminal,'exception')
  assert.equal(exception.stop.command,'assert')
  assert.equal(exception.replayable,true)
  assert.ok(!JSON.stringify(exception).includes('预置断言'))
  await ask('stop')
  await take('ended')
  assert.deepEqual(await readdir(cache),[])
  selected=path.join(output,'exception.json')
  await writeFile(selected,JSON.stringify(exception))
  events.length=0
  run=randomUUID()
  await tools.start(id,run,{...config,breakOnError:false,replay:true})
  const failed=await stop(20)
  assert.equal(failed.terminal,'exception')
  assert.equal((await ask('failureRoute')).proof,exception.proof)
  await ask('stop')
  await take('ended')
  assert.deepEqual(await readdir(cache),[])

  // A route is untrusted data. A forged checksum must never authorize the
  // next instruction, even when its source and ordinal are exactly correct.
  const forged = structuredClone(blocked)
  delete forged.proof
  delete forged.barrier
  forged.replayable=true
  forged.steps.push({...forged.stop,logical:forged.steps.length+1})
  forged.stop={...forged.stop,index:13,command:'p',line:13,logical:forged.steps.length+1}
  forged.steps.push(forged.stop)
  forged.proof=createHash('sha256').update(JSON.stringify(forged)).digest('hex')
  selected=path.join(output,'rejected.json')
  await writeFile(selected,JSON.stringify(forged))
  events.length=0
  run=randomUUID()
  await assert.rejects(tools.start(id,run,{...config,replay:true}),{code:'REPLAY_UNSAFE'})
  assert.ok(!events.some(item=>item.kind==='stopped'))
  assert.deepEqual(await readdir(cache),[])
  selected=path.join(output,'selected-route.json')
  await writeFile(extra,saved,{flag:'wx'})
  run=randomUUID()
  await assert.rejects(tools.start(id,run,{...config,replay:true}),{code:'STALE_SOURCE'})
  assert.deepEqual(await readdir(cache),[])
  await unlink(extra)
  assert.equal(await readFile(file,'utf8'),source)
  audit.ok=true
} catch(error) {
  audit.error=error.stack
  throw error
} finally {
  await projects.dispose()
  await tasks.dispose()
  await writeFile(path.join(output,'route.json'),JSON.stringify(audit,null,2))
  console.log('Native route and save barriers',audit.ok)
}
