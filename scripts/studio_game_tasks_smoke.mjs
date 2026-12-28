#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { promisify } from 'node:util'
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
const project = { root, entry: 'story.Ksn', projectId }
const tasks = new StudioGameTasks(engine, python, cache)
await writeFile(path.join(root, 'caesura.project.json'), JSON.stringify({ name: '短篇工程' }))
await writeFile(path.join(root, 'story.Ksn'), '*start\n[save slot=1]\n[ch name="旁白" text="存档内容"]\n[p]\n[end]\n')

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
  const child = spawn(binary, ['--studio-preview-stdio', '--resource-root', game], {
    cwd: game, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  })
  const worker = new WorkspaceWorker(child, { runtime: true })
  try {
    await worker.request('ping')
    await test(worker)
  } finally {
    await worker.close()
  }
  assert.equal(child.exitCode, 0, 'the extracted player shut down cleanly')
}

async function unpackPlayer(archive) {
  const unpacked = path.join(evidence, '独立玩家')
  await mkdir(unpacked)
  await promisify(execFile)(python, ['-I', '-B', '-X', 'utf8', '-c', `
from pathlib import Path
import os
import sys
from zipfile import ZipFile

with ZipFile(sys.argv[1]) as archive:
    bad_member = archive.testzip()
    if bad_member is not None:
        raise ValueError("Player ZIP member failed CRC: " + bad_member)
    for member in archive.infolist():
        extracted = Path(archive.extract(member, sys.argv[2]))
        # Python's ZIP extractor leaves Unix execute bits to the caller.
        if os.name != "nt" and not member.is_dir():
            executable = (member.external_attr >> 16) & 0o111
            if executable:
                extracted.chmod(extracted.stat().st_mode | executable)
`, archive, unpacked], { windowsHide: true, timeout: 30000 })
  const entries = await readdir(unpacked, { withFileTypes: true })
  assert.equal(entries.length, 1, 'the exported ZIP contains one player directory')
  assert.ok(entries[0].isDirectory(), 'the ZIP root is a directory')
  return path.join(unpacked, entries[0].name)
}

try {
  // An ordinary preview can correctly wait on a title before the first
  // story token. It must become stoppable without any simulated input.
  const entry = path.join(root, project.entry)
  const original = await readFile(entry)
  await writeFile(entry, [
    '*start', '[save slot=9]', '[ch text="标题后才会显示"]', '[p]', '[end]',
    '; @caesura-ui-v1', '[ui_theme data=[=[{"schema":1,"title":"候车室","systemMenu":true}]=]]', '',
  ].join('\n'))
  const title = await tasks.startPreview(project)
  assert.equal(title.running, true)
  assert.match(tasks.active.running.getLogs(), /\[Player menu\] Title ready: /u)
  assert.doesNotMatch(tasks.active.running.getLogs(), /\[KAG Runner\] Started:/u)
  assert.ok(!(await readdir(cache, { recursive: true })).some(file => file.endsWith('save_9.json')))
  await tasks.stopPreview()
  assert.equal(tasks.active, null)
  await writeFile(entry, original)
  console.log('Preview reached its title, waited without executing the story and stopped on request.')

  await tasks.startPreview(project)
  const initialSave = await waitForSave()
  assert.ok(initialSave.byteLength > 0, 'Opening scene creates a real save')
  await tasks.stopPreview()
  await writeFile(path.join(root, 'story.Ksn'), '*start\n[csp name="Aina" x=210 y=170 z=7 storage="assets/fg/girl_uniform.png"]\n[ch name="旁白" text="预览重启"]\n[p]\n[end]\n')
  await tasks.startPreview(project)
  assert.deepEqual(await waitForSave(), initialSave, 'A fresh preview build retains the previous native save')
  await tasks.stopPreview()
  if (mode === '--frame') {
    const frame = await tasks.capturePreview(project)
    assert.equal(frame.width, 1280)
    assert.equal(frame.height, 720)
    assert.match(frame.scene, /story\.Ksn$/u)
    assert.equal(frame.source, 'story.Ksn')
    assert.equal(frame.revision, createHash('sha256').update(await readFile(path.join(root, 'story.Ksn'))).digest('hex'))
    assert.ok(Number.isInteger(frame.logicalWidth) && frame.logicalWidth > 0)
    assert.ok(Number.isInteger(frame.logicalHeight) && frame.logicalHeight > 0)
    assert.deepEqual(frame.anchors, [{ tokenIndex: 2, x: 210, y: 170, z: 7,
      name: 'Aina', layer: '0', w: 840, h: 980, opacity: 255, visible: true }])
    await writeFile(path.join(evidence, 'native-preview.png'), Buffer.from(frame.png, 'base64'))
    assert.deepEqual(await waitForSave(), initialSave, 'The canvas snapshot preserves the visible preview save')

    const branching = '*start\n[pt speed=10000]\n[select]\n[sel target=*forest text="走向森林"]\n[sel target=*city text="进城"]\n[endselect]\n[end]\n' +
      '*forest\n[ch text="森林里的结局"]\n[p]\n[end]\n*city\n[ch text="城市的结局"]\n[p]\n[end]\n'
    await writeFile(path.join(root, 'story.Ksn'), branching)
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
    await writeFile(path.join(root, 'story.Ksn'), branching.replace('城市的结局', '修改过的结局'))
    await assert.rejects(tasks.capturePreview(project, { frameId: paused.frameId, x: 120, y: 500 }),
      { code: 'PREVIEW_INPUT_STALE' })
  }
  await writeFile(path.join(root, 'story.Ksn'), '*start\n[load slot=1]\n[save slot=1]\n' +
    '[select]\n[sel target=*forest text="走向森林"]\n[sel target=*city text="进城"]\n[endselect]\n[end]\n' +
    '*forest\n[ch text="森林里的结局"]\n[p]\n[end]\n*city\n[ch text="城市的结局"]\n[p]\n[end]\n')
  const exported = await tasks.exportNative(project, path.join(evidence, '导出'))
  const suffix = process.platform === 'win32' ? '-win64.zip' : `-${process.platform}.zip`
  const delivery = exported.artifacts.find(artifact => artifact.name.endsWith(suffix))
  assert.ok(delivery)
  const archive = path.join(exported.output, delivery.name)
  assert.equal(createHash('sha256').update(await readFile(archive)).digest('hex'), delivery.sha256)
  if (mode === '--frame') {
    const game = await unpackPlayer(archive)
    for (const [expectedLoad, choiceIndex, ending] of [
      ['error', 1, '森林里的结局'], ['ok', 2, '城市的结局'],
    ]) {
      await coldBoot(game, async worker => {
        const deadline = Date.now() + 8000
        let choice
        while (Date.now() < deadline) {
          const { result } = await worker.request('eval', { code: [
            "local ctx = require('kag_runner').get_ctx()",
            `local button = ctx and ctx._choiceButtonsActive and ctx._choiceButtonsActive[${choiceIndex}]`,
            "if ctx and ctx._choiceMode and button then",
            "  return require('capability_json').encode({load=tostring(ctx.tf.load_result), y=button.y})",
            "end",
            "return 'waiting'",
          ].join('\n') })
          if (result !== 'waiting') {
            choice = JSON.parse(result)
            break
          }
          await pause(60)
        }
        assert.equal(choice?.load, expectedLoad)
        assert.ok(Number.isFinite(choice.y), 'the rendered choice supplies its upper edge')
        await worker.request('eval', { code: `_G._GAME_MOUSE_X = 75; _G._GAME_MOUSE_Y = ${choice.y}; _G._KAG_onClick(); return true` })
        let shown
        while (Date.now() < deadline) {
          ;({ result: shown } = await worker.request('eval', { code: [
            "local ctx = require('kag_runner').get_ctx()",
            "if not ctx or ctx._choiceMode or not ctx.waiting_input then return 'waiting' end",
            "local text = {}",
            "for _, draw in ipairs(require('kag.text_scene').get_state(ctx).draws) do",
            "  if draw.text then text[#text + 1] = draw.text end",
            "end",
            "return table.concat(text)",
          ].join('\n') }))
          if (shown && shown !== 'waiting') break
          await pause(60)
        }
        assert.equal(shown, ending, 'the extracted player displays the exact requested ending')
      })
    }
    console.log('The player extracted from the exported ZIP ran both endings and loaded its save after restart.')
  }
  assert.deepEqual(await readdir(root), ['caesura.project.json', 'story.Ksn'], 'Preview kept saves outside the author project')
  console.log('Native preview, isolated save persistence and desktop export verified in', evidence)
} finally {
  await tasks.dispose()
}
