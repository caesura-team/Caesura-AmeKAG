#!/usr/bin/env node
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { StudioGameTasks } from '../editor/electron/game-tasks.cjs'

const names = process.argv.slice(2)
if (names.length !== 4) throw new Error('Usage: studio_translation_smoke.mjs <engine install> <python> <node> <new evidence folder>')
const [engine, python, node, evidence] = names.map(value => path.resolve(value))
await mkdir(evidence)
const root = path.join(evidence, '翻译协作 作品')
await mkdir(path.join(root, 'assets', 'lang'), { recursive: true })
await writeFile(path.join(root, 'caesura.project.json'), '{"name":"翻译协作"}')
await writeFile(path.join(root, 'story.Ksn'), '*start\n[i18n language=ja]\n[ch text="Hello {greeting}"]\n[p]\n[end]\n')
const locale = path.join(root, 'assets', 'lang', 'ja.lua')
const initial = 'return { greeting = "友達", lines = {} }\n'
await writeFile(locale, initial)

const project = { root, entry: 'story.Ksn', projectId: createHash('sha256').update(root).digest('hex') }
const tasks = new StudioGameTasks(engine, python, path.join(evidence, '本地预览'), node)
const csv = path.join(evidence, '译员交接.csv')
try {
  const lint = await tasks.localize(project, 'ja')
  assert.equal(lint.entries[0].status, 'missing')
  await tasks.localize(project, 'ja', ['--export-csv', csv])
  const exported = await readFile(csv, 'utf8')
  assert.ok(exported.includes('Hello {greeting},'))
  // The fixture is one CSV row without commas/quotes in its test fields.
  await writeFile(csv, exported.replace('Hello {greeting},', 'Hello {greeting},ようこそ {greeting}'))
  const preview = await tasks.localize(project, 'ja', ['--import-csv', csv])
  assert.equal(preview.passed, true)
  assert.equal(preview.applied, false)
  assert.equal(await readFile(locale, 'utf8'), initial)
  const applied = await tasks.localize(project, 'ja', [
    '--import-csv', csv, '--apply', '--expected-revision', preview.revision,
  ])
  assert.equal(applied.applied, true)
  assert.ok((await readFile(locale, 'utf8')).includes('ようこそ {greeting}'))
  const native = await tasks.capturePreview(project)
  await writeFile(path.join(evidence, 'translated-native.png'), Buffer.from(native.png, 'base64'))
  const web = await tasks.exportWeb(project, path.join(evidence, 'Web 导出'))
  const archives = web.artifacts.filter(artifact => artifact.name.endsWith('-web.zip'))
  assert.equal(archives.length, 1, 'the export published one Web ZIP')
  const [archive] = archives
  const expectedText = 'ようこそ 友達'
  const actions = path.join(evidence, 'browser-actions.json')
  const actionBytes = JSON.stringify({ schema: 1, steps: [{ wait: { selector: '.caesura-message', text: expectedText } }] })
  await writeFile(actions, actionBytes)
  console.log(JSON.stringify({
    web: web.output, expectedText, evidence,
    archive: path.join(web.output, archive.name), archiveSha256: archive.sha256,
    actions, actionsSha256: createHash('sha256').update(actionBytes).digest('hex'),
  }))
} finally {
  await tasks.dispose()
}
