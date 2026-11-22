#!/usr/bin/env node
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { StudioGameTasks } from '../editor/electron/game-tasks.cjs'

const [engineArg, pythonArg, evidenceArg, mode] = process.argv.slice(2)
if (!engineArg || !pythonArg || !evidenceArg || (mode && mode !== '--frame')) {
  throw new Error('Usage: studio_game_tasks_smoke.mjs <engine install> <python exe> <new evidence directory> [--frame]')
}
const [engine, python, evidence] = [engineArg, pythonArg, evidenceArg].map(value => path.resolve(value))
await mkdir(evidence)
const root = path.join(evidence, '短篇工程')
await mkdir(root)
const projectId = createHash('sha256').update(root).digest('hex')
const cache = path.join(evidence, '试跑缓存')
const project = { root, entry: 'story.ks', projectId }
const tasks = new StudioGameTasks(engine, python, cache)
await writeFile(path.join(root, 'caesura.project.json'), JSON.stringify({ name: '短篇工程' }))
await writeFile(path.join(root, 'story.ks'), '*start\n[save slot=1]\n[ch name="旁白" text="存档内容"]\n[p]\n[end]\n')

async function waitForSave() {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    const paths = await readdir(cache, { recursive: true })
    const save = paths.find(file => file.endsWith(path.join('saves', 'save_1.json')))
    if (save) return readFile(path.join(cache, save))
    await pause(50)
  }
  throw new Error('Real preview did not write save_1.json.')
}

try {
  await tasks.startPreview(project)
  const initialSave = await waitForSave()
  assert.ok(initialSave.byteLength > 0, 'Opening scene creates a real save')
  await tasks.stopPreview()
  await writeFile(path.join(root, 'story.ks'), '*start\n[ch name="旁白" text="预览重启"]\n[p]\n[end]\n')
  await tasks.startPreview(project)
  assert.deepEqual(await waitForSave(), initialSave, 'A fresh preview build retains the previous native save')
  await tasks.stopPreview()
  if (mode === '--frame') {
    const frame = await tasks.capturePreview(project)
    assert.equal(frame.width, 1280)
    assert.equal(frame.height, 720)
    assert.match(frame.scene, /story\.ks$/u)
    assert.equal(frame.source, 'story.ks')
    assert.equal(frame.revision, createHash('sha256').update(await readFile(path.join(root, 'story.ks'))).digest('hex'))
    assert.ok(Number.isInteger(frame.logicalWidth) && frame.logicalWidth > 0)
    assert.ok(Number.isInteger(frame.logicalHeight) && frame.logicalHeight > 0)
    await writeFile(path.join(evidence, 'native-preview.png'), Buffer.from(frame.png, 'base64'))
    assert.deepEqual(await waitForSave(), initialSave, 'The canvas snapshot preserves the visible preview save')
  }
  const exported = await tasks.exportWindows(project, path.join(evidence, '导出'))
  assert.ok((await readdir(exported.output)).some(file => file.endsWith('-win64.zip')))
  assert.deepEqual(await readdir(root), ['caesura.project.json', 'story.ks'], 'Preview kept saves outside the author project')
  console.log('Native preview, isolated save persistence and Windows export verified in', evidence)
} finally {
  await tasks.dispose()
}
