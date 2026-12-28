#!/usr/bin/env node
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { StudioGameTasks } from '../editor/electron/game-tasks.cjs'

const options = process.argv.slice(2)
if (options.length !== 3) {
  throw new Error('Usage: studio_preview_benchmark.mjs <engine install> <private python> <new evidence folder>')
}
const [engine, python, evidence] = options.map(argument => path.resolve(argument))
await mkdir(evidence)
const root = path.join(evidence, 'fixed-project')
await mkdir(root)
await writeFile(path.join(root, 'caesura.project.json'), '{"name":"Studio preview benchmark"}')
const project = { root, entry: 'story.Ksn', projectId: createHash('sha256').update(root).digest('hex') }
const tasks = new StudioGameTasks(engine, python, path.join(evidence, 'preview'))
const durationMs = []
let warmReuses = 0
const screenshots = new Set()

try {
  for (let take = 0; take < 33; take++) {
    const source = `*start\n[bg storage="assets/bg/classroom.png"]\n[ch name="旁白" text="已保存的第 ${take + 100} 次更新"]\n[p]\n[end]\n`
    await writeFile(path.join(root, project.entry), source)
    const start = performance.now()
    const frame = await tasks.capturePreview(project)
    const elapsed = performance.now() - start
    assert.equal(frame.revision, createHash('sha256').update(source).digest('hex'))
    assert.ok(frame.png.length && frame.scene.endsWith('/story.Ksn'))
    if (take >= 3) {
      durationMs.push(Number(elapsed.toFixed(2)))
      if (frame.reusedPreview) warmReuses++
      screenshots.add(createHash('sha256').update(frame.png).digest('hex'))
      if (take === 3 || take === 32) {
        await writeFile(path.join(evidence, take === 3 ? 'first-warm.png' : 'last-warm.png'), Buffer.from(frame.png, 'base64'))
      }
    }
  }
  await writeFile(path.join(root, project.entry), '*start\n[bg storage="assets/bg/hana.png"]\n[ch text="更新了背景"]\n[p]\n[end]\n')
  assert.equal((await tasks.capturePreview(project)).reusedPreview, false, 'A changed media reference must cause a fresh build')
  assert.equal(screenshots.size, 30, 'Every updated dialogue produced a distinct native frame')
} finally {
  await tasks.dispose()
}

const ordered = [...durationMs].sort((a, b) => a - b)
const p95Ms = ordered[Math.ceil(ordered.length * 0.95) - 1]
const payload = {
  platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model,
  method: 'Save a changed dialogue, rebuild its preview, launch and capture a native engine frame',
  initialWarmupRuns: 3, samples: durationMs, warmReuses, p95Ms, targetMs: 2000, withinTarget: p95Ms <= 2000,
}
await writeFile(path.join(evidence, 'preview-benchmark.json'), JSON.stringify(payload, null, 2) + '\n')
console.log(JSON.stringify({ p95Ms, warmReuses, targetMs: payload.targetMs, withinTarget: payload.withinTarget, evidence }))
