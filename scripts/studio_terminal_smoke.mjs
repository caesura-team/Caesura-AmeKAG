#!/usr/bin/env node
// Authorize only a new, isolated fixture. Never launch in a supplied project.
import assert from 'node:assert/strict'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { StudioTerminal } from '../editor/electron/terminal.cjs'

const [resources, evidence] = process.argv.slice(2)
if (![resources, evidence].every(item => item && path.isAbsolute(item))) {
  throw new Error('Usage: studio_terminal_smoke.mjs <packaged resources> <new evidence directory>')
}
await mkdir(evidence)
const root = path.join(await realpath(evidence), '剧本 工程')
await mkdir(root)
const workspace = { root, sessionId: 'fixture' }
const worker = path.join(resources, 'studio-pty/terminal-worker.cjs')
const binary = path.join(resources, 'toolchain/node', process.platform === 'win32' ? 'node.exe' : 'bin/node')
const receipt = { platform: process.platform, passed: false, prompts: 0, exits: [] }
let text = ''
const terminal = new StudioTerminal({
  worker, node: () => binary,
  authorize: active => {
    assert.equal(active, workspace)
    return ++receipt.prompts === 2
  },
  publish: event => {
    assert.equal(event.sessionId, workspace.sessionId)
    if (event.kind === 'output') text = (text + event.data).slice(-65536)
    else receipt.exits.push({ id: event.id, code: event.code })
  },
})
const request = input => terminal.request(workspace, input, () => {})
const open = { action: 'open', cols: 90, rows: 20 }
try {
  assert.equal(await request(open), null)
  assert.equal(terminal.live, null)
  const { id, shell } = await request(open)
  receipt.shell = shell
  assert.equal(receipt.prompts, 2)
  await request({ action: 'resize', id, cols: 84, rows: 16 })
  // Neither calculated value occurs in the input. An echoed command alone can't pass.
  const command = process.platform === 'win32'
    ? '[IO.File]::WriteAllText((Join-Path $pwd "answer.txt"),(90+11).ToString()); Write-Output (500+231)'
    : 'echo $((90+11)) > answer.txt; echo $((500+231))'
  await request({ action: 'input', id, data: command + '\r' })
  const deadline = Date.now() + 15000
  while (!text.includes('731') && Date.now() < deadline && !receipt.exits.length) await pause(50)
  assert.ok(text.includes('731'), 'The interactive shell must calculate and print the expected value.')
  assert.equal((await readFile(path.join(root, 'answer.txt'), 'utf8')).trim(), '101')
  await terminal.retire(workspace.sessionId)
  assert.equal(receipt.exits.length, 1)
  assert.equal(receipt.exits[0].id, id)
  await assert.rejects(request({ action: 'input', id, data: 'echo closed\r' }), { code: 'STALE_SESSION' })
  receipt.passed = true
} finally {
  await terminal.retire(workspace.sessionId)
  await writeFile(path.join(evidence, 'result.json'), JSON.stringify(receipt, null, 2))
  console.log(receipt)
}
