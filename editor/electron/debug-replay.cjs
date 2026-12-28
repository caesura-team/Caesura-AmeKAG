// Only the main process owns the native file picker, this validated document,
// and the isolated preview. The renderer can ask for replay but cannot send a
// file path, Lua, a saved breakpoint or a recorded click to this runner.
const fs = require('node:fs/promises')
const { constants } = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { setTimeout:delay } = require('node:timers/promises')
const { studioError } = require('./workspace.cjs')
const { buildIdentity, verifySource, readRoute, minimalRoute } = require('./debug-route.cjs')

const control = "return require('kag_debug').studio."
const invalid = () => studioError('INVALID_REPLAY','请选择未截断、未修改且可回放的第 2 版调试路线。')
const stale = () => studioError('STALE_SOURCE','路线的引擎、剧本或资源已变化，请使用录制时的版本。')
const blocked = () => studioError('REPLAY_UNSAFE','路线涉及未验证的入口脚本、不可逆指令或未完整记录的状态，已停止回放。')
const mismatch = () => studioError('REPLAY_MISMATCH','路线中的指令、输入、可见选项或停点状态与实际运行不符，已停止回放。')
const timeout = () => studioError('REPLAY_TIMEOUT','调试路线回放超时，已停止调试副本。')
const maxBytes = 512 * 1024
const sha = value => createHash('sha256').update(value).digest('hex')
const hash = value => typeof value==='string' && /^[a-f0-9]{64}$/.test(value)
const integer = (value,min,max) => Number.isSafeInteger(value) && value>=min && value<=max
const same = (a,b) => a.dev===b.dev && a.ino===b.ino && a.size===b.size &&
  a.mtimeNs===b.mtimeNs && a.isFile() && b.isFile() && a.nlink===1n && b.nlink===1n
function fields(value,keys) {
  return !!value && typeof value==='object' && !Array.isArray(value) &&
    Object.keys(value).length===keys.length && keys.every(key=>Object.hasOwn(value,key))
}
function menu(value) {
  if (typeof value.choice!=='boolean' || typeof value.options!=='string') return false
  return value.choice ? integer(value.visible,1,2000) && /^[a-f0-9]{16}$/.test(value.options) :
    value.visible===0 && value.options===''
}
function location(value,n) {
  return fields(value,['logical','index','path','line','column','revision','command','depth']) &&
    value.logical===n && integer(value.index,1,2097152) && integer(value.depth,0,256) &&
    integer(value.line,1,2097152) && integer(value.column,1,2097152) && hash(value.revision) &&
    typeof value.command==='string' && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(value.command) &&
    typeof value.path==='string' && value.path.isWellFormed() && Buffer.byteLength(value.path)<=4096 &&
    /\.ksn?$/i.test(value.path) && value.path.split('/').every(s=>s && s!=='.' && s!=='..' && !/[\\:\x00-\x1f\x7f]/.test(s))
}

// Studio writes JSON.stringify with optional indentation. The round trip
// rejects duplicate keys, escaped aliases and ambiguous numeric literals.
function validateReplay(raw) {
  if (typeof raw!=='string' || Buffer.byteLength(raw)>maxBytes) throw invalid()
  let quoted=false, escaped=false, depth=0, compact=''
  for (const ch of raw) {
    if (!quoted && /[ \r\n\t]/.test(ch)) continue
    if (!quoted && (ch==='[' || ch==='{') && ++depth>12) throw invalid()
    if (!quoted && (ch===']' || ch==='}')) --depth
    if (!escaped && ch==='"') quoted=!quoted
    escaped=quoted && !escaped && ch==='\\'
    compact+=ch
  }
  let route
  try { route=JSON.parse(raw) } catch { throw invalid() }
  const keys=['kind','schema','engineSha256','resourceSha256','scriptSha256','seed','maxBytes',
    'steps','inputs','inputCut','dropped','terminal','stop','stateSha256','replayable','proof']
  if (route?.terminal==='waiting') keys.push('waiting')
  if (!fields(route,keys) || JSON.stringify(route)!==compact || route.schema!==2 || route.kind!=='caesura-failure-route' ||
      ![route.engineSha256,route.resourceSha256,route.scriptSha256,route.stateSha256,route.proof].every(hash) ||
      !integer(route.seed,1,2147483646) || !integer(route.maxBytes,65536,16777216) ||
      route.replayable!==true || route.inputCut!==false || route.dropped!==0 ||
      !['token','exception','waiting'].includes(route.terminal) ||
      !Array.isArray(route.steps) || !integer(route.steps.length,1,256) ||
      !route.steps.every((item,i)=>location(item,i+1)) ||
      !location(route.stop,route.steps.length) || JSON.stringify(route.stop)!==JSON.stringify(route.steps.at(-1)) ||
      !Array.isArray(route.inputs) || route.inputs.length>256) throw invalid()
  if (route.terminal==='waiting' && !(fields(route.waiting,['choice','visible','options']) && menu(route.waiting))) throw invalid()
  let prior=1
  for (const item of route.inputs) {
    if (!fields(item,['step','x','y','choice','visible','options','pick']) || !integer(item.step,prior,route.steps.length) ||
        !integer(item.x,0,1919) || !integer(item.y,0,1079) || !menu(item) || !integer(item.pick,0,item.visible)) throw invalid()
    prior=item.step
  }
  const {proof,...body}=route
  if (sha(JSON.stringify(body))!==proof) throw invalid()
  return route
}

async function readReplay(filename) {
  if (typeof filename!=='string' || !path.isAbsolute(filename) || !/\.json$/i.test(filename) ||
      (process.platform==='win32' && (!/^[a-z]:[\\/]/i.test(filename) || filename.slice(2).includes(':')))) throw invalid()
  try {
    const before=await fs.lstat(filename,{bigint:true})
    if (!before.isFile() || before.nlink!==1n || before.size>BigInt(maxBytes) ||
        path.relative(filename,await fs.realpath(filename))) throw invalid()
    const file=await fs.open(filename,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      if (!same(before,await file.stat({bigint:true}))) throw invalid()
      const bytes=Buffer.alloc(Number(before.size)+1)
      const {bytesRead}=await file.read(bytes,0,bytes.length,0)
      if (bytesRead!==Number(before.size) || !same(before,await file.stat({bigint:true})) ||
          !same(before,await fs.lstat(filename,{bigint:true})) || path.relative(filename,await fs.realpath(filename))) throw invalid()
      return validateReplay(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,bytesRead)))
    } finally { await file.close() }
  } catch { throw invalid() }
}

function verifyIdentity(identity,route) {
  if (['engineSha256','resourceSha256','scriptSha256'].some(key=>identity[key]!==route[key])) throw stale()
}

// The generated shim can load an entry.lua before token 1. Only the exact
// Studio template entries qualify. Never execute a project-supplied loader
// to determine whether its contents might be safe.
async function trustedBoot(install,{game,info},identity) {
  for (const [file,revision] of identity.root) {
    if (!/\.lua$/i.test(file)) continue
    if (file!=='entry.lua') return false
    let allowed=false
    for (const name of ['blank','basic','showcase']) {
      const template=path.join(install,'tools','project_templates',name,'entry.lua')
      try {
        if (sha(await fs.readFile(template))===revision) { allowed=true;break }
      } catch { /* A missing optional template cannot authorize an entry. */ }
    }
    if (!allowed || sha(await fs.readFile(path.join(game,'projects',info.game,file)))!==revision) return false
  }
  return true
}

async function checkBuild(run,route,{game,info}) {
  run.ensure()
  const ledger=JSON.parse(await fs.readFile(path.join(game,'.caesura-output.json'),'utf8'))
  const identity=buildIdentity({core:{session:{info}},revisions:ledger.files})
  verifyIdentity(identity,route)
  if (!await trustedBoot(run.owner.tasks().engineRoot,{game,info},identity)) throw blocked()
  run.ensure()
}

function verifyMenu(expected,actual) {
  if (!actual || actual.choice!==expected.choice || actual.options!==expected.options || actual.visible!==expected.visible) throw mismatch()
}

async function replay(run,route,limitMs=60000) {
  const {core}=run
  const {signal}=core.cancel
  const deadline=performance.now()+limitMs
  function ensure() {
    signal.throwIfAborted()
    run.ensure()
    if (performance.now()>deadline) throw timeout()
  }
  const request=async action=>{
    ensure()
    const value=await core.evaluateLua(control+action)
    ensure()
    return value
  }
  verifyIdentity(run.identity,route)
  await verifySource(run)
  const {positions}=require(path.join(run.owner.professional,'debug-model.cjs'))
  const verified=new Set()
  async function match(state,expected) {
    if (!expected || !integer(state.epoch,1,Number.MAX_SAFE_INTEGER) ||
        state.logical!==expected.logical || state.index!==expected.index ||
        state.command!==expected.command || state.depth!==expected.depth) throw mismatch()
    const file=core.files.get(state.scene)
    if (!file || run.relative(file.path)!==expected.path || run.revisions[file.name]!==expected.revision) throw mismatch()
    if (verified.has(expected)) return
    const at=(await positions(core.session,file,signal))[expected.index-1]
    if (!at || at.line!==expected.line || at.column!==expected.column) throw mismatch()
    verified.add(expected)
  }

  // Only validated, bounded integers from the receipt can be passed as
  // arguments. Never evaluate user text. Each token is held by the Lua
  // pre-dispatch hook until its immutable source association is checked.
  await request('beginReplay()')
  let released=0,consumed=0
  for (;;) {
    const raw=await request('replayState()')
    if (raw==='running') { await delay(8,undefined,{signal});continue }
    if (raw==='barrier') throw blocked()
    if (raw==='ended') throw mismatch()
    let state
    try { state=JSON.parse(raw) } catch { throw mismatch() }
    if (state.kind==='token') {
      await match(state,route.steps[released])
      if (released+1===route.steps.length && route.terminal==='token') break
      await request('replayNext('+state.logical+')')
      released++
    } else {
      await match(state,route.steps[released-1])
      const click=route.inputs[consumed]
      if (state.kind==='waiting' && click?.step===released) {
        verifyMenu(click,state.menu)
        const pick=await request('replayInput('+[click.x,click.y,state.epoch,state.logical].join(',')+')')
        if (String(click.pick)!==String(pick)) throw mismatch()
        consumed++
        continue
      }
      if (state.kind!==route.terminal || released!==route.steps.length) throw mismatch()
      if (state.kind==='waiting') verifyMenu(route.waiting,state.menu)
      break
    }
  }
  if (consumed!==route.inputs.length || verified.size!==route.steps.length) throw mismatch()
  ensure()
  const snapshot=await core.replaySnapshot()
  const actual=minimalRoute(await readRoute(run,snapshot))
  if (!actual.replayable || actual.proof!==route.proof) throw mismatch()
  await verifySource(run)
  ensure()
  return snapshot
}

module.exports={readReplay,validateReplay,checkBuild,trustedBoot,replay}
