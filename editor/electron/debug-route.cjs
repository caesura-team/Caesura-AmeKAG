const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { studioError } = require('./workspace.cjs')

const changed = () => studioError('STALE_SOURCE','剧本或资源版本已变化，请停止当前调试并重新采样。')
const invalid = () => studioError('INVALID_ROUTE','无法核实此暂停点的路线记录。')
const digest = items => createHash('sha256').update(JSON.stringify(items)).digest('hex')
const number = n => Number.isSafeInteger(n) && n >= 0
const readable = s => typeof s === 'string' && !s.includes('\0') && s.isWellFormed()
const safe = file => readable(file) && file.split('/').every(p => p && p !== '..' && p !== '.' && !/[\\:\x00-\x1f]/.test(p))

function buildIdentity(run) {
  const info = run.core.session.info
  const prefix = 'projects/' + info.game + '/'
  const source = [],media = [],root = []
  for (const [name,hash] of Object.entries(run.revisions).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0)) {
    if (!safe(name) || !/^[a-f0-9]{64}$/.test(hash)) throw invalid()
    if (name.startsWith('assets/')) media.push([name,hash])
    if (name.startsWith('scripts/') && name.endsWith('.lua')) source.push(['runtime',name,hash])
    if (!name.startsWith(prefix) || name === info.boot_script) continue
    const relative=name.slice(prefix.length)
    if (/\.(ksn?|lua)$/i.test(relative) || relative==='caesura.project.json') source.push([relative,hash])
    else if (!relative.startsWith('assets/')) media.push(['project',relative,hash])
    root.push([relative,hash])
  }
  return {root,names:digest(root.map(([name])=>name).sort()),
    scriptSha256:digest(source),resourceSha256:digest(media),engineSha256:run.revisions[info.engine_binary]}
}

async function verifySource(run) {
  const {root} = run.identity
  await run.owner.projects.activeDirectory(run.sessionId)
  const expected=new Set(root.filter(([name]) => /\.(ksn?|lua)$/i.test(name)).map(([name]) => name))
  const available=await run.owner.projects.require(run.sessionId).worker.request('workspace.info')
  if (available.entry !== run.project.entry || available.documents.some(file => !expected.has(file))) throw changed()
  let cursor = 0
  async function worker() {
    while (cursor < root.length) {
      const [file,wanted] = root[cursor++]
      run.ensure()
      const filename = path.join(run.project.root,file)
      const stat = await fs.lstat(filename,{bigint:true})
      if (!stat.isFile() || stat.nlink!==1n || path.relative(filename,await fs.realpath(filename))) throw changed()
      const handle = await fs.open(filename,'r')
      try {
        const descriptor = await handle.stat({bigint:true})
        if (descriptor.ino !== stat.ino || descriptor.dev !== stat.dev) throw changed()
        const hash = createHash('sha256')
        for await (const bytes of handle.createReadStream({autoClose:false})) hash.update(bytes)
        const after=await fs.lstat(filename,{bigint:true})
        if (hash.digest('hex')!==wanted || after.ino!==stat.ino || after.mtimeNs!==stat.mtimeNs ||
            after.dev!==stat.dev || after.nlink!==1n || !after.isFile() ||
            path.relative(filename,await fs.realpath(filename))) throw changed()
      } finally { await handle.close() }
    }
  }
  try {
    await Promise.all(Array.from({length:3},worker))
    run.ensure()
    // A new file can shadow an engine asset or make a dynamic reference
    // resolvable. Recheck the complete input set, including these additions.
    const names = await run.owner.tasks().debugInputNames(run.project,run.core.cancel.signal)
    if (names !== run.identity.names) throw changed()
  } catch { throw changed() }
  run.ensure()
  await run.owner.projects.activeDirectory(run.sessionId)
}

async function readRoute(run, replaySnapshot) {
  if (!run.recording) throw studioError('NOT_RECORDING','本次调试未启用路线记录。')
  const raw = await run.core.evaluateLua("return require('kag_debug').studio.route()")
  if (!readable(raw) || Buffer.byteLength(raw)>512*1024) throw invalid()
  const data = JSON.parse(raw)
  if (data?.schema !== 1 || !Array.isArray(data.steps) || data.steps.length>256 || !Array.isArray(data.inputs) ||
      data.inputs.length>256 || data.seed!==run.recording.seed || !number(data.bytes) ||
      data.maxBytes!==run.recording.maxBytes || data.bytes>data.maxBytes || !number(data.current?.id)) throw invalid()
  const {positions} = require(path.join(run.owner.professional,'debug-model.cjs'))
  const where = async row => {
    if (!row || !number(row.id) || !number(row.index) || !readable(row.command) || !number(row.depth)) throw invalid()
    const file = run.core.files.get(row.scene)
    const point = file && (await positions(run.core.session,file,run.core.cancel.signal))[row.index-1]
    return {id:row.id,logical:row.logical,index:row.index,command:row.command,depth:row.depth,stopped:row.stopped===true,
      ...(point && {path:run.relative(file.path),line:point.line,column:point.column,revision:run.revisions[file.name]})}
  }
  const steps = []
  for (const row of data.steps) steps.push(await where(row))
  // Irreversible commands intentionally have no checkpoint. The active
  // stack, never the last retained step, identifies the actual failure.
  const frames = replaySnapshot?.frames ?? run.core.paused().frames
  const top = frames[0]
  const stop = top && await where({ ...top,id:data.current.id,logical:data.logical,depth:frames.length-1,stopped:true })
  const writes = Object.create(null)
  for (const [key,row] of Object.entries(data.writes || {})) {
    if (key.length>256) throw invalid()
    writes[key] = await where(row)
  }
  const state = Object.create(null)
  for (const [key,value] of Object.entries(data.current.state ?? {})) {
    if (key.length>256 || !readable(value) || value.length>1024) throw invalid()
    state[key]=value
  }
  const inputs = data.inputs.map(input => {
    const {x,y,step,epoch,choice,visible,pick,options}=input
    if (![x,y,step,epoch].every(number) || typeof choice!=='boolean') throw invalid()
    if (!number(visible) || !number(pick) || !readable(options)) throw invalid()
    return {x,y,step,epoch,choice,visible,pick,options}
  })
  const {engineSha256,scriptSha256,resourceSha256} = run.identity
  let performance
  if (run.profile) {
    const {stats} = await run.core.session.worker.request('stats')
    const t=stats?.host?.timings
    if (number(t?.samples) && t.samples>0) {
      const sample = n => Number.isFinite(n) && n>=0 ? n : null
      const avg = n => sample(n)===null ? null : n/t.samples
      performance = {samples:t.samples,frameMs:avg(t.frame_ms),scriptMs:avg(t.script_ms),gcMs:avg(t.gc_ms),
        resourcesMs:avg(t.resources_ms),audioMs:avg(t.audio_ms),renderMs:avg(t.render_ms),
        slowestFrameMs:sample(t.slowest_frame_ms),slowestScriptMs:sample(t.slowest_script_ms),
        luaKB:sample(stats.lua_kb),gpuMs:null,voices:stats.audio?.supported ? sample(stats.audio.live_voices) : null,
        textures:stats.render?.resource_counts_available ? sample(stats.render.resources?.textures) : null,
        cacheBytes:stats.async_loader?.supported ? sample(stats.async_loader.cache_bytes) : null}
    }
  }
  const terminal = (replaySnapshot?.reason ?? run.core.stopReason) === 'exception' ? 'exception' : data.waiting ? 'waiting' : 'token'
  return {schema:1,engineSha256,scriptSha256,resourceSha256,seed:data.seed,steps,stop,writes,inputs,terminal,waiting:data.waiting,
    replayLimit:run.bootSupported===false ? 'project-lua' : data.stateCut ? 'state-limit' : undefined,
    performance,
    inputCut:data.inputCut===true,dropped:data.dropped,bytes:data.bytes,maxBytes:data.maxBytes,earliest:data.earliest,
    barrier:readable(data.barrier) ? data.barrier.slice(0,96) : undefined,
    choiceId:number(data.choiceId) ? data.choiceId : undefined,current:{id:data.current.id,state}}
}

function minimalRoute(report) {
  const {engineSha256,scriptSha256,resourceSha256,seed,maxBytes,inputCut,dropped,stop,terminal,waiting}=report
  const barrier=report.barrier ?? report.replayLimit
  const location=({logical,index,path,line,column,revision,command,depth})=>
    ({logical,index,path,line,column,revision,command,depth})
  const steps=report.steps.map(location)
  const inputs=report.inputs.map(({step,x,y,choice,visible,options,pick})=>({step,x,y,choice,visible,options,pick}))
  const replayable=!!stop?.path && stop.id>0 && !inputCut && !barrier && !dropped && steps.length>0 &&
    steps.every((step,i)=>step.path && step.logical===i+1) && digest(location(stop))===digest(steps.at(-1))
  const stateSha256=digest(Object.entries(report.current.state).sort(([a],[b])=>a<b?-1:a>b?1:0))
  const body={schema:2,kind:'caesura-failure-route',engineSha256,scriptSha256,resourceSha256,
    seed,maxBytes,steps,inputs,inputCut,dropped,...(barrier && {barrier}),terminal,...(waiting && {waiting}),
    ...(stop && {stop:location(stop)}),stateSha256,replayable}
  return {...body,proof:digest(body)}
}
module.exports={buildIdentity,verifySource,readRoute,minimalRoute}
