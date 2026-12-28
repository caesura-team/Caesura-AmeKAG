const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { StudioGameTasks } = require('./game-tasks.cjs')
const { StudioProjects } = require('./projects.cjs')

const clients = ['codex', 'cursor', 'vscode', 'claude', 'gemini', 'opencode', 'opencode-v1', 'cline', 'roo', 'windsurf', 'json']

test('the MCP bridge rejects unrecognized clients, paths and non-boolean permissions before launching any tool', async t => {
  const tasks = new StudioGameTasks('/missing', '/missing/python', '/missing/cache')
  t.after(() => tasks.dispose())
  const projects = { activeDirectory: () => assert.fail('invalid input must never be resolved') }
  for (const [client, mode] of [['--engine', false], ['../cursor', true], [{project:'/other'}, false], ['unknown', false],
    ['codex', '--write'], ['json', 1], [['codex'], false], ['gemini', undefined], ['opencode', {write:true}]]) {
    await assert.rejects(tasks.mcpConfig(projects, 'current', client, mode), {code:'INVALID_REQUEST'})
  }
})

if (process.env.CAESURA_TEST_ENGINE) {
  async function fixture(t) {
    const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'Studio MCP 配置 ')))
    const folder = path.join(base, '短篇 🌙')
    await fs.mkdir(folder)
    await fs.writeFile(path.join(folder, 'story.Ksn'), '*start\n[end]\n')
    const installed = path.resolve(process.env.CAESURA_TEST_ENGINE)
    const engine = path.join(installed, process.platform === 'win32' ? 'CaesuraAmeKAG.exe' : 'CaesuraAmeKAG')
    const interpreter = process.env.CAESURA_STUDIO_PYTHON || process.env.PYTHON ||
      (process.platform === 'win32' ? 'python' : 'python3')
    const python = execFileSync(interpreter, ['-I','-B','-X','utf8','-c','import sys;print(sys.executable)'],
      {encoding:'utf8', windowsHide:true}).trim()
    const projects = new StudioProjects(path.join(base, 'private'), () => ({
      request: async method => {
        assert.equal(method, 'workspace.info')
        return { name: '短篇', entry: 'story.Ksn', documents: ['story.Ksn'] }
      },
      close: async () => {},
    }))
    const tasks = new StudioGameTasks(installed, python, path.join(base, 'cache'), undefined, engine)
    t.after(async () => {
      await tasks.dispose()
      await projects.dispose()
      await fs.rm(base, {recursive:true, force:true})
    })
    const {sessionId} = await projects.open(folder)
    return {base,projects,sessionId,tasks,engine,python,folder,installed}
  }

  test('Studio uses the author CLI for every MCP client and adds write access only when selected', async t => {
    const {base,projects,sessionId,tasks,engine,folder,python,installed} = await fixture(t)
    const original = await fs.readdir(base, {recursive:true})
    for (const client of clients) {
      const actual = await tasks.mcpConfig(projects, sessionId, client, false)
      const expected = execFileSync(python, ['-I','-B','-X','utf8',path.join(installed,'scripts','caesura.py'),
        'mcp','--project',folder,'--engine',engine,'--config',client], {encoding:'utf8', windowsHide:true})
      assert.equal(actual, expected)
      assert.ok(actual.includes('--mcp') && !actual.includes('--write'))
      assert.ok(actual.includes('短篇 🌙'))
      if (client === 'codex') assert.match(actual, /^\[mcp_servers\.caesura\]/)
      else assert.ok(JSON.parse(actual))
    }
    const modified = JSON.parse(await tasks.mcpConfig(projects, sessionId, 'vscode', true))
    assert.equal(modified.servers.caesura.command, await fs.realpath(engine))
    assert.deepEqual(modified.servers.caesura.args, ['--mcp', folder, '--write'])
    assert.deepEqual(await fs.readdir(base, {recursive:true}), original)
    assert.equal(await fs.readFile(path.join(folder, 'story.Ksn'), 'utf8'), '*start\n[end]\n')
  })

  test('late configuration cannot be returned after closing the session or changing project identity', async t => {
    const {tasks, projects, sessionId} = await fixture(t)
    const directory = projects.activeDirectory.bind(projects)
    let calls = 0
    projects.activeDirectory = async id => {
      if (++calls === 2) await projects.close(id)
      return directory(id)
    }
    await assert.rejects(tasks.mcpConfig(projects, sessionId, 'cursor', false), {code:'STALE_SESSION'})
    await assert.rejects(tasks.mcpConfig(projects, sessionId, 'codex', false), {code:'STALE_SESSION'})
  })

  test('a pending text recovery still permits read-only configuration but blocks a write grant', async t => {
    const {tasks, projects, sessionId, folder} = await fixture(t)
    await fs.mkdir(path.join(folder, '.caesura-studio-transaction'))
    await assert.rejects(tasks.mcpConfig(projects, sessionId, 'json', true), {code:'TEXT_RECOVERY_REQUIRED'})
    assert.ok(!(await tasks.mcpConfig(projects, sessionId, 'json', false)).includes('--write'))
  })

  test('does not deliver a configuration when the author tools close during the last directory check', async t => {
    const {tasks, projects, sessionId} = await fixture(t)
    const directory = projects.activeDirectory.bind(projects)
    let calls = 0
    projects.activeDirectory = async id => {
      const root = await directory(id)
      if (++calls === 2) await tasks.dispose()
      return root
    }
    await assert.rejects(tasks.mcpConfig(projects, sessionId, 'json', false), {code:'STALE_SESSION'})
  })
}
