#!/usr/bin/env node
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as pause } from 'node:timers/promises'
import { StudioGameTasks } from '../editor/electron/game-tasks.cjs'

const inputs = process.argv.slice(2)
if (inputs.length !== 4) {
  throw new Error('Usage: studio_export_smoke.mjs <engine install> <python exe> <node exe> <new evidence folder>')
}
const [engine, python, node, evidence] = inputs.map(value => path.resolve(value))
const root = path.join(evidence, '两条街的故事')
const output = path.join(evidence, '导出')
const scene = path.join(root, 'story.Ksn')
const original = '*start\n[ch name="旁白" text="沿着河走。"]\n[p]\n[end]\n'
const project = { root, entry: 'story.Ksn', sessionId: 'session' }
await mkdir(evidence)
await mkdir(root)
await mkdir(output)
await writeFile(path.join(root, 'caesura.project.json'), JSON.stringify({ name: '两条街的故事' }))
await writeFile(scene, original)
const tasks = new StudioGameTasks(engine, python, path.join(evidence, 'cache'), node)

async function digest(filename) {
  return createHash('sha256').update(await readFile(filename)).digest('hex')
}

async function runExport(target, name) {
  const { jobId } = tasks.startExport(project.sessionId, project, target, output)
  const deadline = Date.now() + 120000
  while (Date.now() < deadline) {
    const status = tasks.exportStatus(project.sessionId, jobId)
    if (['succeeded', 'failed', 'cancelled'].includes(status.phase)) {
      await writeFile(path.join(evidence, name + '.json'), JSON.stringify(status, null, 2))
      return status
    }
    await pause(30)
  }
  throw new Error('Timed out waiting for export ' + jobId)
}

async function verifiedArchive(target, name) {
  const result = await runExport(target, name)
  assert.equal(result.phase, 'succeeded', JSON.stringify(result))
  const archive = path.join(output, result.artifacts[0].name)
  assert.equal(await digest(archive), result.artifacts[0].sha256)
  return archive
}

async function controlledExport(name, allowPhase) {
  const child = spawn(python, [
    '-I', '-B', '-u', '-X', 'utf8', path.join(engine, 'scripts/studio_export.py'),
    '--project', root, '--entry', 'story.Ksn', '--target', 'windows', '--output', output,
    '--engine', path.join(engine, 'CaesuraAmeKAG.exe'),
  ], {
    cwd: engine,
    env: { ...process.env, CAESURA_LUA: path.join(engine, 'external/lua/lua.exe') },
    stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  })
  let logs = ''
  const transcript = []
  const reader = createInterface({ input: child.stdout })
  child.stderr.setEncoding('utf8').on('data', chunk => { logs += chunk })
  const closed = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  closed.catch(() => {})
  try {
    for await (const line of reader) {
      const event = JSON.parse(line)
      transcript.push(event)
      if (event.event === 'gate') {
        const proceed = await allowPhase(event.phase)
        child.stdin.write(proceed ? 'continue\n' : 'cancel\n')
      }
    }
  } finally {
    child.stdin.end()
    reader.close()
    await closed
    await writeFile(path.join(evidence, name + '.json'), JSON.stringify({ transcript, logs }, null, 2))
  }
  return transcript.at(-1)
}

try {
  const windows = await verifiedArchive('windows', 'windows-success')
  const web = await verifiedArchive('web', 'web-success')
  const nativeSha256 = await digest(windows)
  const webSha256 = await digest(web)

  const cancelled = await controlledExport('cancel-after-build', phase => phase === 'building')
  assert.equal(cancelled.code, 'CANCELLED')
  assert.equal(await digest(windows), nativeSha256)

  const changed = await controlledExport('input-changed', async phase => {
    if (phase === 'publishing') await writeFile(scene, original.replace('沿着河走。', '换一条街。'))
    return true
  })
  assert.equal(changed.code, 'INPUT_CHANGED')
  assert.equal(await digest(windows), nativeSha256)

  const authorOwned = path.join(output, path.basename(root) + '-game', '作者笔记.txt')
  const changedOutput = await controlledExport('output-changed-during-build', async phase => {
    if (phase === 'publishing') await writeFile(authorOwned, '原创资产')
    return true
  })
  assert.equal(changedOutput.code, 'PUBLISH_FAILED')
  assert.match(changedOutput.message, /Output changed during packaging/u)

  const rejected = await runExport('windows', 'modified-output-refused')
  assert.equal(rejected.phase, 'failed')
  assert.match(rejected.error.message, /modified output/u)
  assert.equal(await readFile(authorOwned, 'utf8'), '原创资产')
  assert.equal(await digest(windows), nativeSha256)
  assert.equal(await digest(web), webSha256)
  assert.ok(!(await readdir(output)).some(name => name.startsWith('.caesura-studio-export-')))
  console.log('Verified Windows and Web export, cancellation, source and output drift, and preservation in', evidence)
} finally {
  await tasks.dispose()
}
