#!/usr/bin/env node
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { StudioGameTasks } from '../editor/electron/game-tasks.cjs'
import { WorkspaceWorker } from '../editor/electron/workspace.cjs'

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

async function coldBoot(game, test) {
  const binary = path.join(game, process.platform === 'win32' ? 'CaesuraAmeKAG.exe' : 'CaesuraAmeKAG')
  const worker = new WorkspaceWorker(spawn(binary, ['--studio-preview-stdio'], {
    cwd: game, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  }), { runtime: true })
  try {
    await worker.request('ping')
    await test(worker)
  } finally {
    await worker.close()
  }
}

try {
  await tasks.startPreview(project)
  const initialSave = await waitForSave()
  assert.ok(initialSave.byteLength > 0, 'Opening scene creates a real save')
  await tasks.stopPreview()
  await writeFile(path.join(root, 'story.ks'), '*start\n[csp name="Aina" x=210 y=170 z=7 storage="assets/fg/girl_uniform.png"]\n[ch name="旁白" text="预览重启"]\n[p]\n[end]\n')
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
    assert.deepEqual(frame.anchors, [{ tokenIndex: 2, x: 210, y: 170, z: 7 }])
    await writeFile(path.join(evidence, 'native-preview.png'), Buffer.from(frame.png, 'base64'))
    assert.deepEqual(await waitForSave(), initialSave, 'The canvas snapshot preserves the visible preview save')

    const branching = '*start\n[pt speed=10000]\n[select]\n[sel target=*forest text="走向森林"]\n[sel target=*city text="进城"]\n[endselect]\n[end]\n' +
      '*forest\n[ch text="森林里的结局"]\n[p]\n[end]\n*city\n[ch text="城市的结局"]\n[p]\n[end]\n'
    await writeFile(path.join(root, 'story.ks'), branching)
    const choice = await tasks.capturePreview(project)
    const first = await tasks.capturePreview(project, { frameId: choice.frameId, x: 75, y: 455 })
    const restart = await tasks.capturePreview(project)
    const second = await tasks.capturePreview(project, { frameId: restart.frameId, x: 75, y: 500 })
    assert.ok(first.tokenIndex > choice.tokenIndex && second.tokenIndex > first.tokenIndex)
    await writeFile(path.join(evidence, 'forest.png'), Buffer.from(first.png, 'base64'))
    await writeFile(path.join(evidence, 'city.png'), Buffer.from(second.png, 'base64'))
    assert.ok(first.png !== second.png, 'The different endings must render different dialogue frames')
    const paused = await tasks.capturePreview(project, { frameId: second.frameId, stopAt: second.tokenIndex })
    assert.equal(paused.pausedAt, second.tokenIndex, 'Replay really stops before the requested KAG token')
    await writeFile(path.join(root, 'story.ks'), branching.replace('城市的结局', '修改过的结局'))
    await assert.rejects(tasks.capturePreview(project, { frameId: paused.frameId, x: 120, y: 500 }),
      { code: 'PREVIEW_INPUT_STALE' })
  }
  await writeFile(path.join(root, 'story.ks'), '*start\n[load slot=1]\n[save slot=1]\n' +
    '[select]\n[sel target=*forest text="走向森林"]\n[sel target=*city text="进城"]\n[endselect]\n[end]\n' +
    '*forest\n[ch text="森林里的结局"]\n[p]\n[end]\n*city\n[ch text="城市的结局"]\n[p]\n[end]\n')
  const exported = await tasks.exportNative(project, path.join(evidence, '导出'))
  const suffix = process.platform === 'win32' ? '-win64.zip' : `-${process.platform}.zip`
  assert.ok((await readdir(exported.output)).some(file => file.endsWith(suffix)))
  if (mode === '--frame') {
    const game = path.join(evidence, '独立玩家')
    await cp(path.join(exported.output, path.basename(root) + '-game'), game, { recursive: true })
    for (const [expectedLoad, choiceY] of [['error', 455], ['ok', 500]]) {
      await coldBoot(game, async worker => {
        const deadline = Date.now() + 8000
        let observed = ''
        while (Date.now() < deadline) {
          const { result } = await worker.request('eval', { code: [
            "local ctx = require('kag_runner').get_ctx()",
            "if ctx and ctx._choiceMode then return tostring(ctx.tf.load_result) end",
            "return 'waiting'",
          ].join('\n') })
          observed = result
          if (observed !== 'waiting') break
          await pause(60)
        }
        assert.equal(observed, expectedLoad)
        await worker.request('eval', { code: `_G._GAME_MOUSE_X = 75; _G._GAME_MOUSE_Y = ${choiceY}; _G._KAG_onClick(); return true` })
        let state
        while (Date.now() < deadline) {
          ;({ state } = await worker.request('getState'))
          if (state.token_index > (choiceY === 500 ? 13 : 7)) break
          await pause(60)
        }
        assert.ok(state.token_index > (choiceY === 500 ? 13 : 7), 'the requested native ending actually ran')
      })
    }
  }
  assert.deepEqual(await readdir(root), ['caesura.project.json', 'story.ks'], 'Preview kept saves outside the author project')
  console.log('Native preview, isolated save persistence and desktop export verified in', evidence)
} finally {
  await tasks.dispose()
}
