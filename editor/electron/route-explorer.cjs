// Saved, normalized KAG buffers are the only project data handed to the
// disposable explorer process. Do not run Lua with a project as its cwd.
const path = require('node:path')
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const { studioError } = require('./workspace.cjs')

const invalid = () => studioError('INVALID_ROUTE_REQUEST','请检查探索预算、随机种子和回放序列。')
const unavailable = () => studioError('ROUTES_UNAVAILABLE','路线探索器无法启动或运行。请检查 Studio 随附的 Lua 工具。')
const cancelled = () => studioError('CANCELLED','已停止探索。')
const changed = () => studioError('STALE_ROUTE_SOURCE','剧本或入口已变化，请重新探索。')
const protocol = () => studioError('ROUTE_PROTOCOL','无法核对探索报告与剧本位置。请检查工具版本。')
const limits = ['maxTokens','maxStates','maxDepth','timeMs']
const hash = value => typeof value==='string' && /^[a-f0-9]{16}$/.test(value)
const sha = value => typeof value==='string' && /^[a-f0-9]{64}$/.test(value)
const int = (n,min=0,max=Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && n>=min && n<=max
const text = (v,max) => typeof v==='string' && v.length<=max && v.isWellFormed()
const array = (a,limit) => Array.isArray(a) && a.length<=limit
const object = v => v!==null && typeof v==='object' && !Array.isArray(v)
const maxReport = 12*1024*1024

function validate(input) {
  if (!object(input) || !['explore','replay'].includes(input.mode) ||
      !int(input.seed,1,2147483646) || !int(input.maxTokens,1,2000) || !int(input.maxStates,1,500) ||
      !int(input.maxDepth,0,64) || !int(input.timeMs,1,300000)) throw invalid()
  const keys=['mode','seed',...limits]
  if (input.mode==='replay') {
    keys.push('snapshot','decisions','proof')
    if (!sha(input.snapshot) || !hash(input.proof) || !array(input.decisions,input.maxDepth) ||
        !Array.from(input.decisions).every(n=>int(n,1,2000))) throw invalid()
  }
  if (Object.keys(input).length!==keys.length || keys.some(key=>!Object.hasOwn(input,key))) throw invalid()
  return {...input,...(input.mode==='replay'?{decisions:[...input.decisions]}:{})}
}

function inventory(workspace) {
  const bad = () => studioError('INVALID_ROUTE_PROJECT','请选择已保存的 KAG 工程，并检查剧本入口和路径。')
  if (!array(workspace.documents,65536) || !text(workspace.entry,4096)) throw bad()
  const files=[]
  let ignoredLua=0
  for (const name of workspace.documents) {
    if (!text(name,4096) || Buffer.byteLength(name)>4096 || /[\\:\x00-\x1f\x7f]/.test(name) ||
        name.split('/').some(part=>!part || part==='.' || part==='..')) throw bad()
    if (/\.lua$/i.test(name)) ignoredLua++
    else if (/\.ksn?$/i.test(name)) files.push(name)
  }
  if (!files.includes(workspace.entry) || files.length!==new Set(files).size) throw bad()
  if (files.length>1024) throw studioError('ROUTES_LIMIT','本次最多可探索 1024 章，请拆分后再试。')
  return {entry:workspace.entry,files:files.sort(),ignoredLua}
}

async function snapshot(projects,id,signal) {
  signal.throwIfAborted()
  const {entry,files,ignoredLua}=inventory(projects.require(id).workspace)
  const digest=createHash('sha256').update(JSON.stringify([entry,files]))
  const documents=new Map()
  let total=0
  for (const name of files) {
    signal.throwIfAborted()
    const item=await projects.read(id,name)
    signal.throwIfAborted()
    if (item.path!==name || !sha(item.revision) || !text(item.text,2*1024*1024) || item.text.includes('\0')) throw changed()
    const source=item.text.replace(/^\ufeff/,'').replace(/\r\n?/g,'\n')
    const bytes=Buffer.byteLength(source)
    total+=bytes
    if (bytes>2*1024*1024 || total>12*1024*1024) throw studioError('ROUTES_LIMIT','路线探索最多读取 12 MiB 剧本，每章最多 2 MiB。')
    digest.update(item.revision).update(source).update('\0')
    documents.set(name,{revision:item.revision,source})
  }
  return {entry,documents,ignoredLua,snapshot:digest.digest('hex')}
}

function wire(snapshot,input) {
  const {snapshot:unused,...settings}=input
  const files=[],lines=[]
  for (const [name,{source}] of snapshot.documents) {
    // The strict Lua JSON reader bounds a single string. Never split a
    // surrogate pair, even at a chunk boundary in a long chapter.
    let index=0,parts=0
    do {
      let end=Math.min(source.length,index+65536)
      if (end<source.length && /[\uD800-\uDBFF]/.test(source[end-1])) end--
      lines.push(JSON.stringify(source.slice(index,end)))
      index=end
      parts++
    } while (index<source.length)
    files.push({path:name,parts})
  }
  lines.unshift(JSON.stringify({schema:1,...settings,entry:snapshot.entry,files}))
  return lines.join('\n')+'\n'
}

function validateOutput(bytes,source,input) {
  let report
  try { report=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)) } catch { throw protocol() }
  const modes=input.mode==='explore'?['complete','partial']:['verified','diverged']
  if (!object(report) || report.schema!==1 || report.mode!==input.mode || report.entry!==source.entry ||
      !modes.includes(report.status) || !hash(report.sourceHash) || report.seed!==input.seed ||
      !int(report.runs,1,input.maxStates) || !int(report.elapsedMs) || !int(report.omitted) ||
      !array(report.nodes,100000) || !array(report.edges,100000) || !array(report.results,report.runs) ||
      !array(report.unvisited,200) || !int(report.unvisitedCount,report.unvisited.length) ||
      !array(report.unparsed,source.documents.size) || limits.some(key=>report.limits?.[key]!==input[key]) ||
      (report.firstFailure!==undefined && !int(report.firstFailure,1,report.results.length)) ||
      (report.limit!==undefined && !text(report.limit,32))) throw protocol()
  const grouped=new Map()
  function position(item) {
    if (!object(item) || !source.documents.has(item.path) || !int(item.offset) || !int(item.line,1) ||
        !int(item.token,1) || !text(item.cmd,1024) || (item.label!==undefined && !text(item.label,4096)) ||
        (item.presentation!==undefined && item.presentation!==true)) throw protocol()
    if (!grouped.has(item.path)) grouped.set(item.path,[])
    grouped.get(item.path).push(item)
  }
  const validId=n=>int(n,1,report.nodes.length)
  for (const [i,node] of report.nodes.entries()) {
    position(node)
    if (node.id!==i+1) throw protocol()
  }
  report.unvisited.forEach(position)
  for (const item of report.unparsed) if (!object(item) || !source.documents.has(item.path) || !text(item.reason,32)) throw protocol()
  const edges=new Set()
  for (const edge of report.edges) {
    if (!object(edge) || !validId(edge.from) || !validId(edge.to) || !int(edge.hits,1) ||
        (edge.choice!==undefined && !int(edge.choice,1,2000))) throw protocol()
    edges.add(edge.from+':'+edge.to+':'+(edge.choice??0))
  }
  for (const row of report.results) {
    if (!object(row) || !['ending','failure','loop','barrier','unknown','joined','budget'].includes(row.status) ||
        !text(row.reason,32) || !hash(row.proof) || !hash(row.state) || !int(row.random,1,2147483646) ||
        !array(row.steps,input.maxTokens) || !row.steps.every(validId) || !array(row.decisions,input.maxDepth) ||
        !array(row.choices,input.maxDepth) || row.decisions.length!==row.choices.length) throw protocol()
    if (row.where!==undefined) position(row.where)
    const picks=new Map()
    for (const [i,choice] of row.choices.entries()) {
      if (!object(choice) || !int(choice.visible,1,2000) || !int(choice.step,1,row.steps.length) ||
          !int(choice.pick,1,choice.visible) || row.decisions[i]!==choice.pick || !text(choice.text,256) ||
          !text(choice.target,16384) || !hash(choice.state) || picks.has(choice.step)) throw protocol()
      picks.set(choice.step,choice.pick)
    }
    for(let i=1;i<row.steps.length;i++) {
      if (!edges.has(row.steps[i-1]+':'+row.steps[i]+':'+(picks.get(i)??0))) throw protocol()
    }
  }
  for (const [filename,items] of grouped) {
    const data=Buffer.from(source.documents.get(filename).source)
    let line=1,index=0
    for (const item of items.sort((a,b)=>a.offset-b.offset)) {
      if (item.offset>=data.length || (data[item.offset]&0xc0)===0x80) throw protocol()
      while (index<item.offset) if (data[index++]===10) line++
      if (line!==item.line) throw protocol()
    }
  }
  if (input.mode==='replay' && report.status==='verified') {
    const [first]=report.results
    if (report.results.length!==1 || first.proof!==input.proof ||
        JSON.stringify(first.decisions)!==JSON.stringify(input.decisions)) throw protocol()
  }
  return {...report,snapshot:source.snapshot,ignoredLua:source.ignoredLua,
    revisions:Object.fromEntries([...source.documents].map(([name,item])=>[name,item.revision]))}
}

function invoke(launch,engineRoot,input,source,signal) {
  const exe=path.join(engineRoot,'external/lua',process.platform==='win32'?'lua.exe':'lua')
  const data=wire(source,input)
  signal.throwIfAborted()
  return new Promise((resolve,reject)=>{
    const buffers=[]
    let child,failed,size=0
    try {
      child=launch(exe,['-E','scripts/studio_route_explorer.lua'],{
        cwd:engineRoot,shell:false,windowsHide:true,stdio:['pipe','pipe','pipe'],
        env:Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(?:SystemRoot|WINDIR|TEMP|TMP|LANG|LC_ALL)$/i.test(key))),
      })
    } catch { reject(unavailable());return }
    const stop=error=>{
      if (failed) return
      failed=error
      child.kill('SIGKILL')
    }
    const onAbort=()=>stop(signal.reason)
    signal.addEventListener('abort',onAbort,{once:true})
    // The Lua limit produces a partial report. This second limit guards a
    // wedged parser or interpreter, including child startup and JSON output.
    const timer=setTimeout(()=>stop(studioError('ROUTE_TIMEOUT','解释器超时，已停止本次探索。')),input.timeMs+2500)
    child.stdout.on('data',chunk=>{
      size+=chunk.length
      if (size>maxReport) stop(protocol())
      else buffers.push(chunk)
    })
    child.stderr.resume()
    child.on('error',()=>{ failed??=unavailable() })
    child.once('close',code=>{
      clearTimeout(timer)
      signal.removeEventListener('abort',onAbort)
      if (failed || code!==0) reject(failed??unavailable())
      else resolve(Buffer.concat(buffers))
    })
    child.stdin.on('error',()=>stop(unavailable()))
    child.stdin.end(data)
  })
}

class RouteExplorer {
  constructor({projects,tasks,verify,launch=spawn}) {
    this.projects=projects
    this.tasks=tasks
    this.verify=verify
    this.launch=launch
    this.running=null
    this.closed=false
  }

  async run(id,input) {
    if (this.closed) throw cancelled()
    const options=validate(input)
    if (this.running) throw studioError('ROUTES_BUSY','请先停止正在进行的探索。')
    const controller=new AbortController()
    const job={id,controller}
    this.running=job
    job.finished=this.explore(id,options,controller.signal)
    try { return await job.finished }
    finally { if (this.running===job) this.running=null }
  }

  async explore(id,input,signal) {
    await this.verify?.(id)
    signal.throwIfAborted()
    const first=await snapshot(this.projects,id,signal)
    if (input.mode==='replay' && first.snapshot!==input.snapshot) throw changed()
    const root=this.tasks().engineRoot
    if (typeof root!=='string' || !path.isAbsolute(root)) throw unavailable()
    const output=await invoke(this.launch,root,input,first,signal)
    signal.throwIfAborted()
    const report=validateOutput(output,first,input)
    const last=await snapshot(this.projects,id,signal)
    signal.throwIfAborted()
    if (last.snapshot!==first.snapshot || last.ignoredLua!==first.ignoredLua) throw changed()
    return report
  }

  async cancel(id) {
    const job=this.running
    if (!job || job.id!==id) return false
    job.controller.abort(cancelled())
    await Promise.allSettled([job.finished])
    return true
  }

  async dispose() {
    this.closed=true
    if (this.running) await this.cancel(this.running.id)
  }
}
module.exports={RouteExplorer}
