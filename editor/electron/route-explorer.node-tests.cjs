const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { EventEmitter, once } = require('node:events')
const { PassThrough } = require('node:stream')
const { createHash } = require('node:crypto')
const { RouteExplorer } = require('./route-explorer.cjs')

const entry = 'assets/script/main.ks'
const story = '\ufeff*start\r\n[select][sel target=*ok text="到站 🚆"][endselect]\r\n*ok\r\n[ch text="终点"][p][end]'
const options = { mode:'explore',seed:100,maxTokens:2000,maxStates:500,maxDepth:32,timeMs:10000 }
const digest = data => createHash('sha256').update(data).digest('hex')
function fixture(install,launch,verify) {
  const workspace = { sessionId:'one',root:path.resolve('untrusted/project'),entry,documents:[entry,'unsafe.lua'] }
  let text = story
  const calls = []
  const projects = {
    require(id) {
      if (id!==workspace.sessionId) throw Error('expired')
      return { workspace }
    },
    async read(id,filename) {
      assert.equal(id,workspace.sessionId)
      assert.equal(filename,entry)
      const data = text
      calls.push(filename)
      return { path:filename,text:data,revision:digest(data) }
    },
  }
  const service = new RouteExplorer({projects,tasks:()=>({engineRoot:install}),launch,verify})
  return { service,workspace,calls,projects,change(value) { text=value } }
}
function controlled() {
  const events = new EventEmitter()
  const start = (exe,args,opts) => {
    const child = new EventEmitter()
    Object.assign(child,{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()})
    child.kill = () => { child.killed=true;setImmediate(()=>child.emit('close',null,'SIGKILL')) }
    let data=''
    child.stdin.setEncoding('utf8')
    child.stdin.on('data',chunk=>data+=chunk)
    child.stdin.on('end',()=>events.emit('started',{exe,args,opts,child,data}))
    return child
  }
  return {start,events}
}

test('invalid budgets, paths, replay proofs and extra executable options never spawn Lua or read a document', async () => {
  const host=fixture(path.resolve('engine'),()=>assert.fail('must not launch'))
  for(const patch of [{seed:0},{seed:2147483647},{maxStates:501},{maxDepth:65},{timeMs:300001},
    {maxTokens:2001},{maxTokens:3.2},{entry:'unsafe.lua'},{script:'print(1)'},{mode:'replay'},
    {mode:'replay',decisions:[-2],snapshot:'f'.repeat(64),proof:'e'.repeat(16)}]) {
    await assert.rejects(host.service.run('one',{...options,...patch}),{code:'INVALID_ROUTE_REQUEST'})
  }
  host.workspace.documents.push('../oops.ks')
  await assert.rejects(host.service.run('one',options),{code:'INVALID_ROUTE_PROJECT'})
  assert.deepEqual(host.calls,[])
})

test('the isolated interpreter only sees project-relative, normalized KAG texts on stdin; cancellation drains it', async () => {
  const control = controlled()
  const engineRoot = path.resolve('trusted')
  const host=fixture(engineRoot,control.start)
  const started=once(control.events,'started')
  const pending=host.service.run('one',options)
  const [{exe,args,opts,child,data}]=await started
  assert.deepEqual(args,['-E','scripts/studio_route_explorer.lua'])
  assert.equal(exe,path.join(engineRoot,'external/lua',process.platform==='win32'?'lua.exe':'lua'))
  assert.equal(opts.cwd,engineRoot)
  assert.equal(opts.windowsHide,true)
  assert.notEqual(opts.shell,true)
  const [header,source]=data.trim().split('\n').map(line=>JSON.parse(line))
  assert.deepEqual(header.files,[{path:entry,parts:1}])
  assert.equal(source,story.slice(1).replaceAll('\r\n','\n'))
  assert(!data.includes('unsafe.lua'))
  assert(!data.includes(host.workspace.root))
  await assert.rejects(host.service.run('one',options),{code:'ROUTES_BUSY'})
  assert.equal(await host.service.cancel('other'),false)
  const rejected=assert.rejects(pending,{code:'CANCELLED'})
  assert.equal(await host.service.cancel('one'),true)
  await rejected
  assert.equal(child.killed,true)
  assert.equal(await host.service.cancel('one'),false)
  await host.service.dispose()
  await assert.rejects(host.service.run('one',options),{code:'CANCELLED'})
})

test('cancelling while diagnostics are pending prevents a retired request from reading or starting', async () => {
  let release
  const gate=new Promise(resolve=>{release=resolve})
  const host=fixture(path.resolve('trusted'),()=>assert.fail('must not launch'),()=>gate)
  const pending=host.service.run('one',options)
  const drained=host.service.cancel('one')
  release()
  await assert.rejects(pending,{code:'CANCELLED'})
  assert.equal(await drained,true)
  assert.deepEqual(host.calls,[])
})

test('a malformed tool result never becomes a route, a different chapter or a byte offset',async () => {
  const control=controlled()
  const host=fixture(path.resolve('engine'),control.start)
  for(const reply of ['{}','not JSON','{"nodes":[{"path":"../other.ks"}]}']) {
    const started=once(control.events,'started')
    const pending=host.service.run('one',options)
    const [{child}]=await started
    child.stdout.end(reply)
    child.emit('close',0,null)
    await assert.rejects(pending,{code:'ROUTE_PROTOCOL'})
  }
})

if(process.env.CAESURA_TEST_ENGINE) {
  const engineRoot=path.resolve(process.env.CAESURA_TEST_ENGINE)
  test('real route exploration, checked replay, source change rejection and chunk boundaries',async () => {
    const host=fixture(engineRoot)
    // A surrogate pair crosses the nominal boundary of a JSON chunk.
    host.change(';'+'x'.repeat(65534)+'🚆\n'+story.slice(1)+'\n;'+'多'.repeat(100000))
    const report=await host.service.run('one',options)
    assert.equal(report.status,'complete')
    assert.match(report.snapshot,/^[0-9a-f]{64}$/)
    assert.equal(report.ignoredLua,1)
    assert.equal(report.results.length,1)
    assert.equal(report.results[0].where.label,'*ok')
    assert.equal(report.results[0].choices[0].text,'到站 🚆')
    const replay={...options,mode:'replay',decisions:[1],snapshot:report.snapshot,proof:report.results[0].proof}
    const verified=await host.service.run('one',replay)
    assert.equal(verified.status,'verified')
    assert.equal((await host.service.run('one',{...replay,decisions:[2]})).status,'diverged')
    host.change(story)
    await assert.rejects(host.service.run('one',replay),{code:'STALE_ROUTE_SOURCE'})
  })
  test('an edit between collecting the project and publishing output invalidates the entire run',async () => {
    const host=fixture(engineRoot)
    const original=host.projects.read
    host.projects.read=async (...args)=>{
      const doc=await original(...args)
      host.change(story+'\n; outside edit')
      return doc
    }
    await assert.rejects(host.service.run('one',options),{code:'STALE_ROUTE_SOURCE'})
  })
}
