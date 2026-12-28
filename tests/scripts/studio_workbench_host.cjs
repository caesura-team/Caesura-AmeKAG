const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { setTimeout: pause } = require('node:timers/promises')
const vscode = require('vscode')

async function waitFor(operation, label) {
  const deadline = Date.now() + 30000
  do {
    const value = await operation()
    if (value) return value
    await pause(100)
  } while (Date.now() < deadline)
  throw new Error('Timed out waiting for ' + label)
}

// Run only against the scratch project created by studio_workbench_smoke.mjs.
exports.run = async function run() {
  const folder = vscode.workspace.workspaceFolders?.[0]
  const root = process.env.CAESURA_TEST_PROJECT
  const result = { checks: [] }
  const receipt = process.env.CAESURA_TEST_RECEIPT
  try {
    assert.equal(path.relative(root, folder.uri.fsPath), '')
    assert.equal(await fs.readFile(path.join(root, '.test-fixture'), 'utf8'), 'Caesura workbench smoke')
    const restricted = process.env.CAESURA_TEST_RESTRICTED === '1'
    assert.equal(vscode.workspace.isTrusted, !restricted)
    const extension = vscode.extensions.getExtension('caesura.studio-workbench')
    assert.ok(extension)
    await extension.activate()
    assert.equal(extension.isActive, true)
    result.version = vscode.version
    result.extension = extension.extensionPath
    result.checks.push('bundled Studio extension')
    const commands = await vscode.commands.getCommands(true)
    for (const command of extension.packageJSON.contributes.commands) {
      assert.ok(commands.includes(command.command), command.command)
    }
    const story = await vscode.workspace.openTextDocument(path.join(root, 'story.Ksn'))
    assert.equal(story.languageId, 'caesura-kag')
    if (restricted) {
      assert.equal(await vscode.commands.executeCommand('caesura.studio.debugKag'), undefined)
      const checked = await vscode.commands.executeCommand('caesura.studio.checkNative')
      assert.equal(checked, undefined)
      const matches = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', story.uri, new vscode.Position(3, 15))
      assert.equal(matches.length, 0)
      assert.equal(vscode.workspace.isTrusted, false)
      result.checks.push('restricted workspace keeps KAG mode without running authoring tools')
      result.passed = true
      return
    }
    if (process.env.CAESURA_TEST_VISUAL === '1') {
      await verifyVisual(folder, story, result)
      result.passed = true
      return
    }
    if (process.env.CAESURA_TEST_ADVANCED === '1') {
      await verifyAdvanced(folder, story, result)
      result.passed = true
      return
    }
    if (process.env.CAESURA_TEST_DEBUG === '1') {
      await verifyDebugger(folder, story, result)
      result.passed = true
      return
    }
    const first = await vscode.window.showTextDocument(story, vscode.ViewColumn.One)
    const script = await vscode.workspace.openTextDocument(path.join(root, 'check.js'))
    await vscode.window.showTextDocument(script, vscode.ViewColumn.Two)
    assert.ok(vscode.window.tabGroups.all.length >= 2)
    assert.equal(await first.edit(builder => builder.insert(new vscode.Position(0, 0), '; 工作区保存 🎬\n')), true)
    assert.equal(await story.save(), true)
    assert.match(await fs.readFile(story.fileName, 'utf8'), /工作区保存 🎬/)
    result.checks.push('KAG mode, split groups and UTF-8 save')

    const git = await vscode.extensions.getExtension('vscode.git').activate()
    const api = git.getAPI(1)
    const repository = await waitFor(() => api.repositories.find(repo => path.relative(root, repo.rootUri.fsPath) === ''), 'Git root')
    await repository.status()
    assert.ok(repository.state.untrackedChanges.concat(repository.state.workingTreeChanges).some(
      change => path.basename(change.uri.fsPath) === 'story.Ksn'))
    result.checks.push('Git sees project changes')

    for (const target of ['Native', 'Web']) {
      const report = await vscode.commands.executeCommand('caesura.studio.check' + target)
      assert.equal(report?.passed, true, JSON.stringify(report?.diagnostics))
      result.checks.push('Studio ' + target + ' check')
    }
    const node = process.env.CAESURA_WORKBENCH_NODE
    const task = new vscode.Task({ type: 'process' }, folder, 'Studio smoke', 'Caesura',
      new vscode.ProcessExecution(node, [script.fileName, 'task'], { cwd: root }))
    const end = new Promise(resolve => {
      const subscription = vscode.tasks.onDidEndTaskProcess(event => {
        if (event.execution.task.name === task.name) {
          subscription.dispose()
          resolve(event.exitCode)
        }
      })
    })
    await vscode.tasks.executeTask(task)
    assert.equal(await end, 0)
    assert.equal(await fs.readFile(path.join(root, 'task.txt'), 'utf8'), 'task')
    result.checks.push('integrated terminal and process task')

    const debug = new Promise(resolve => {
      const sub = vscode.debug.onDidTerminateDebugSession(session => {
        if (session.name === 'Studio debug') { sub.dispose(); resolve(true) }
      })
    })
    assert.equal(await vscode.debug.startDebugging(folder, {
      type: 'node', name: 'Studio debug', request: 'launch', runtimeExecutable: node,
      program: script.fileName, cwd: root, args: ['debug'], console: 'internalConsole',
    }), true)
    await debug
    assert.equal(await fs.readFile(path.join(root, 'debug.txt'), 'utf8'), 'debug')
    result.checks.push('Node debug adapter')
    const execute = vscode.commands.executeCommand
    const completion = await execute('vscode.executeCompletionItemProvider', story.uri, new vscode.Position(2, 2))
    assert.ok(completion.items.some(item => item.label === 'ch'), 'KAG command completion')
    const hover = await execute('vscode.executeHoverProvider', story.uri, new vscode.Position(2, 2))
    const hoverText = hover.flatMap(item => item.contents.map(markdown => markdown.value ?? markdown)).join('\n')
    assert.match(hoverText, /KAG3-compatible ch command/)
    const target = new vscode.Position(4, 15)
    const definitions = await execute('vscode.executeDefinitionProvider', story.uri, target)
    assert.equal(definitions[0]?.range.start.line, 5)
    const references = await execute('vscode.executeReferenceProvider', story.uri, target)
    assert.deepEqual(references.map(item => item.range.start.line).sort(), [4, 5])
    const edits = await execute('vscode.executeDocumentRenameProvider', story.uri, target, 'finale')
    assert.equal(edits.get(story.uri).length, 2)
    assert.equal(await vscode.workspace.applyEdit(edits), true)
    assert.match(story.getText(), /target=\*finale\]\r?\n\*finale/)
    assert.equal(await story.save(), true)
    result.checks.push('KAG completion, hover, definition, references and rename')
    const editor = await vscode.window.showTextDocument(story, vscode.ViewColumn.One)
    const original = story.getText()
    const endPosition = story.positionAt(original.length)
    assert.equal(await editor.edit(builder => builder.insert(endPosition, '[eval exp="f.a = ("]\n')), true)
    const liveIssues = () => vscode.languages.getDiagnostics(story.uri).filter(item => item.source === 'Caesura KAG')
    await waitFor(() => liveIssues().some(item => item.range.start.line === endPosition.line), 'live KAG diagnostics')
    assert.equal(await editor.edit(builder => builder.delete(new vscode.Range(endPosition, story.positionAt(story.getText().length)))), true)
    assert.equal(story.getText(), original)
    await waitFor(() => !liveIssues().length, 'KAG diagnostics cleared after repair')
    assert.equal(await story.save(), true)
    result.checks.push('live KAG diagnostics and repair')
    const preview = await execute('caesura.studio.preview')
    assert.equal(preview?.running, true)
    await execute('caesura.studio.stopPreview')
    result.checks.push('native preview launch and stop')
    if (process.env.CAESURA_TEST_AUTHORING === '1') {
      const opened = await execute('caesura.studio.openAuthoringWorkspace')
      assert.equal(opened?.launched, true)
      assert.equal(path.relative(root, opened.workspace), '')
      const storage = path.join(path.dirname(receipt), 'profile', 'User', 'globalStorage',
        'caesura.studio-workbench', 'authoring')
      await waitFor(async () => {
        for (const profile of await fs.readdir(storage).catch(() => [])) {
          const recent = path.join(storage, profile, 'recent-projects.json')
          const json = await fs.readFile(recent, 'utf8').catch(() => '')
          if (json && path.relative(root, JSON.parse(json)[0].root) === '') return true
        }
        return false
      }, 'Studio reopening the saved workbench project')
      result.checks.push('return to visual authoring in the same project')
    }
    result.passed = true
  } catch (error) {
    result.error = error.stack
    throw error
  } finally {
    await fs.writeFile(receipt, JSON.stringify(result, null, 2), { flag: 'wx' })
  }
}

async function verifyVisual(folder, story, result) {
  const editor = await vscode.window.showTextDocument(story)
  const original = await fs.readFile(story.fileName, 'utf8')
  const point = new vscode.SourceBreakpoint(new vscode.Location(story.uri, new vscode.Position(4, 0)))
  const events = []
  let session, ended
  const tracker = vscode.debug.registerDebugAdapterTrackerFactory('caesura-kag', {
    createDebugAdapterTracker(active) {
      session = active
      return { onDidSendMessage(message) {
        if (message.event === 'stopped') events.push(message.body.reason)
        if (message.event === 'terminated') ended = true
      } }
    },
  })
  const request = (command, args) => session.customRequest(command, { threadId: 1, ...args })
  const visual = () => request('caesuraVisual')
  const act = (view, action, key, changes) => request('caesuraVisualAction', { revision: view.revision, action, key, changes })
  const stop = async line => {
    await waitFor(() => events.shift() || ended, 'visual stop ' + line)
    assert.ok(!ended)
    const state = await visual()
    assert.equal(state.current.line, line)
    assert.equal(state.waiting, false)
    return state
  }
  try {
    vscode.debug.addBreakpoints([point])
    assert.ok(await vscode.debug.startDebugging(folder, { type: 'caesura-kag', name: 'KAG 预览', request: 'launch' }))
    const first = await stop(5)
    assert.equal(first.current.label, '*start')
    assert.ok(first.edges.some(link => link.target === '*arrival' && link.kind === 'call'))
    assert.ok(first.cues.some(cue => cue.cmd === 'csp' && cue.line === 4))
    const actor = first.actors.find(item => item.name === '夏音')
    assert.deepEqual([actor.x, actor.y, actor.z, actor.line], [360, 72, 3, 4])
    const node = first.nodes.find(n => n.label === '*arrival')
    await act(first, 'reveal', node.key)
    await waitFor(() => editor.selection.active.line === 6, 'scene to editor')
    assert.equal((await visual()).current.line, 5)
    await act(first, 'reveal', actor.key)
    await waitFor(() => editor.selection.active.line === 3, 'actor to editor')
    const cue = first.cues.find(cue => cue.cmd === 'csd')
    await act(first, 'breakpoint', cue.key)
    await waitFor(() => vscode.debug.breakpoints.some(b => b.location?.range.start.line === 11), 'visual breakpoint')
    result.checks.push('node, track and actor navigate to source without resuming, visual breakpoint')
    await assert.rejects(act(first, 'reveal', '../story.Ksn'))
    await assert.rejects(act(first, 'adjust', actor.key, { x: 90, opacity: 300 }))
    assert.equal((await visual()).actors[0].x, 360)
    await act(first, 'adjust', actor.key, { x: 480, y: 85, z: 4, opacity: 183 })
    const changed = await visual()
    assert.deepEqual([changed.actors[0].x, changed.actors[0].y, changed.actors[0].z, changed.actors[0].opacity], [480, 85, 4, 183])
    await assert.rejects(act(first, 'adjust', actor.key, { x: 7 }))
    result.checks.push('native transform, opacity and stale or out-of-range edit rejection')
    await request('stepIn')
    const inside = await stop(8)
    assert.equal(inside.current.label, '*arrival')
    assert.equal(inside.current.cmd, 'csl')
    await request('next')
    const moved = await stop(9)
    assert.equal(moved.actors[0].x, 680)
    await request('stepBack')
    const restored = await stop(8)
    assert.deepEqual([restored.actors[0].x, restored.actors[0].line], [480, 4])
    result.checks.push('source step and reverse restore actor, origin and active node')
    await request('continue')
    const input = await waitFor(async () => {
      const view = await visual()
      return view?.waiting && view
    }, 'dialogue waiting')
    assert.equal(input.current.line, 9)
    await assert.rejects(act(input, 'adjust', input.actors[0].key, { visible: false }))
    await request('caesuraInput', { x: 400, y: 400 })
    const final = await stop(12)
    assert.equal(final.current.label, '*end')
    await request('next')
    assert.equal((await stop(13)).actors.length, 0)
    await request('next')
    const live = await waitFor(async () => {
      const view = await visual()
      if (events.length) throw new Error('No visual update during the native wait.')
      return view?.running && view.current && view
    }, 'running KAG stage')
    assert.equal(live.current.cmd, 'wait')
    assert.equal(live.current.line, 13)
    await stop(14)
    result.checks.push('nonblocking native stage sampling during timed cues')
    await request('continue')
    const waits = []
    await waitFor(async () => {
      if (ended) throw new Error('Missing automatic dialogue frame ' + (waits.length + 1))
      const view = await visual()
      if (view.waiting && view.revision !== waits.at(-1)?.revision) waits.push(view)
      return waits.length === 2
    }, 'two consecutive automatic lines')
    assert.deepEqual(waits.map(view => view.current.line), [15, 16])
    await assert.rejects(act(waits[0], 'reveal', 'current'))
    result.checks.push('consecutive automatic dialogue refreshes and invalidates old input')
    assert.equal(await fs.readFile(story.fileName, 'utf8'), original)
    result.checks.push('input lock, branch change, actor removal and preserved source')
  } finally {
    if (session && !ended) await vscode.debug.stopDebugging(session)
    vscode.debug.removeBreakpoints(vscode.debug.breakpoints.filter(b => b.location?.uri.fsPath === story.fileName))
    tracker.dispose()
  }
}

async function verifyDebugger(folder, story, result) {
  await vscode.window.showTextDocument(story)
  const type = 'caesura-kag'
  const events = []
  const recent = []
  const displayed = new Set()
  let session
  const tracker = vscode.debug.registerDebugAdapterTrackerFactory(type, {
    createDebugAdapterTracker(active) {
      session = active
      return { onWillReceiveMessage(message) {
        recent.push([message.seq, message.command, message.arguments?.frameId])
        if (recent.length > 16) recent.shift()
      }, onDidSendMessage(message) {
        if (message.command === 'scopes' && message.success) {
          const request = recent.find(([seq]) => seq === message.request_seq)
          if (request) displayed.add(request[2])
        }
        if (message.type === 'event') events.push(message)
        if (message.type === 'response' && message.command === 'setBreakpoints') events.push(message)
        if (message.type === 'response' && !message.success && !['evaluate', 'variables'].includes(message.command)) {
          result.lastError = { command: message.command, seq: message.request_seq,
            message: message.message, recent: recent.slice() }
        }
      } }
    },
  })
  const breakpoint = (uri, line) => new vscode.SourceBreakpoint(new vscode.Location(uri, new vscode.Position(line - 1, 0)))
  const call = breakpoint(story.uri, 6)
  const after = breakpoint(story.uri, 10)
  const other = vscode.Uri.joinPath(folder.uri, 'assets', 'script', 'other.Ksn')
  const nested = breakpoint(other, 2)
  const request = (command, args = {}) => session.customRequest(command, { threadId: 1, ...args })
  const frameAt = async (reason, line, file = story.uri) => {
    const event = await waitFor(() => events.find(item => item.event === 'stopped'), 'KAG stop at ' + line)
    events.splice(0, events.indexOf(event) + 1)
    assert.equal(event.body.reason, reason)
    const { stackFrames } = await request('stackTrace')
    assert.equal(stackFrames[0].line, line)
    assert.equal(path.relative(file.fsPath, stackFrames[0].source.path), '')
    // The workbench asks for scopes asynchronously after the stop. Wait
    // until it has actually loaded this frame before issuing another step.
    await waitFor(() => displayed.has(stackFrames[0].id), 'workbench scopes at ' + line)
    return stackFrames
  }
  const watch = async (frame, expression) => (await request('evaluate', { frameId: frame.id, expression, context: 'watch' })).result
  try {
    vscode.debug.addBreakpoints([call, after])
    assert.equal(await vscode.commands.executeCommand('caesura.studio.debugKag'), true, JSON.stringify(result))
    const [first] = await frameAt('breakpoint', 6)
    assert.equal(await watch(first, 'f.score'), '1')
    const { scopes } = await request('scopes', { frameId: first.id })
    const ref = scopes.find(s => s.name === 'lf').variablesReference
    assert.ok((await request('variables', { variablesReference: ref })).variables.some(v => v.name === 'value' && v.value === '7'))
    await assert.rejects(watch(first, 'f.score = 100'))
    result.checks.push('native pre-command breakpoint, scopes and read-only watch')
    await request('stepIn')
    const frames = await frameAt('step', 13)
    assert.deepEqual(frames.map(f => f.line), [13, 6])
    assert.equal(await watch(frames[1], 'lf.value'), '7')
    await request('next')
    const [inner] = await frameAt('step', 14)
    assert.equal(await watch(inner, 'lf.value'), '42')
    await assert.rejects(request('variables', { variablesReference: ref }))
    await request('stepOut')
    const [caller] = await frameAt('step', 7)
    assert.equal(await watch(caller, 'lf.value'), '7')
    assert.equal(await watch(caller, 'f.score'), '2')
    result.checks.push('step in, over, out, caller locals and expired references')
    vscode.debug.addBreakpoints([nested])
    await waitFor(() => events.some(item => item.command === 'setBreakpoints' && item.body?.breakpoints[0]?.verified), 'live breakpoint binding')
    await request('next')
    const cross = await frameAt('breakpoint', 2, other)
    assert.deepEqual(cross.map(f => f.line), [2, 7])
    await request('continue')
    for (const label of ['dialogue', 'page']) {
      const input = await waitFor(() => events.find(item => item.event === 'caesuraInput'), 'native ' + label + ' wait')
      events.splice(0, events.indexOf(input) + 1)
      if (label === 'dialogue') {
        await request('pause')
        const [wait] = await frameAt('pause', 8)
        assert.equal(await watch(wait, 'f.score'), '3')
        await request('continue')
        const ready = await waitFor(() => events.find(item => item.event === 'caesuraInput'), 'resumed input')
        events.splice(0, events.indexOf(ready) + 1)
      }
      await request('caesuraInput', { x: 600, y: 500 })
    }
    const [last] = await frameAt('breakpoint', 10)
    assert.equal(await watch(last, 'f.score'), '3')
    result.checks.push('live cross-scene breakpoint interrupts step over, preview input preserves next stop')
    await request('stepBack')
    await frameAt('step', 9)
    await request('stepBack')
    await frameAt('step', 8)
    await request('stepBack')
    const restored = await frameAt('step', 3, other)
    assert.deepEqual(restored.map(frame => frame.line), [3, 7])
    assert.equal(await watch(restored[1], 'lf.value'), '7')
    await request('stepOut')
    await frameAt('step', 8)
    await request('continue')
    for (const label of ['dialogue', 'page']) {
      const input = await waitFor(() => events.find(item => item.event === 'caesuraInput'), 'replayed ' + label)
      events.splice(0, events.indexOf(input) + 1)
      await request('caesuraInput', { x: 600, y: 500 })
    }
    await frameAt('breakpoint', 10)
    result.checks.push('reverse across page, dialogue and cross-scene return then replay both inputs')
    await request('continue')
    await waitFor(() => events.some(item => item.event === 'terminated'), 'story end')
    result.checks.push('normal story termination')
    vscode.debug.removeBreakpoints([call, nested, after])
    displayed.clear()
    events.length = 0
    assert.equal(await vscode.debug.startDebugging(folder, {
      type, request: 'launch', name: 'KAG entry', stopOnEntry: true,
    }), true)
    const [entry] = await frameAt('entry', 3)
    assert.equal(await watch(entry, 'f.score'), 'nil')
    await request('stepIn')
    await frameAt('step', 4)
    await request('next')
    await frameAt('step', 5)
    await request('next')
    await frameAt('step', 6)
    await request('next')
    const [over] = await frameAt('step', 7)
    assert.equal(await watch(over, 'f.score'), '2')
    await vscode.debug.stopDebugging(session)
    await waitFor(() => events.some(item => item.event === 'terminated'), 'user stop')
    result.checks.push('fresh stopOnEntry, removed breakpoints, step over call and manual stop')
    displayed.clear()
    events.length = 0
    const editor = await vscode.window.showTextDocument(story)
    const start = breakpoint(story.uri, 3)
    vscode.debug.addBreakpoints([start])
    await vscode.commands.executeCommand('workbench.action.debug.start')
    await frameAt('breakpoint', 3)
    vscode.debug.removeBreakpoints([start])
    assert.equal(await editor.edit(edit => edit.insert(new vscode.Position(0, 0), '; changed\n')), true)
    await waitFor(() => events.some(item => item.event === 'terminated'), 'source changed')
    assert.equal(story.isDirty, true)
    assert.equal(await story.save(), true)
    assert.equal(result.lastError, undefined)
    result.checks.push('F5 without launch.json, first token breakpoint, edit stops debugging and preserves the edit')
  } finally {
    if (session && !events.some(item => item.event === 'terminated')) await vscode.debug.stopDebugging(session)
    vscode.debug.removeBreakpoints([call, after, nested])
    tracker.dispose()
  }
}

async function verifyAdvanced(folder, story, result) {
  await vscode.window.showTextDocument(story)
  const stops = [], output = []
  let session, capabilities, ended = false
  const tracker = vscode.debug.registerDebugAdapterTrackerFactory('caesura-kag', {
    createDebugAdapterTracker(active) {
      session = active
      return { onDidSendMessage(message) {
        if (message.command === 'initialize') capabilities = message.body
        if (message.event === 'stopped') stops.push(message.body)
        if (message.event === 'output') output.push(message.body.output)
        if (message.event === 'terminated') ended = true
      } }
    },
  })
  const bp = (line, condition, hit, log) => new vscode.SourceBreakpoint(
    new vscode.Location(story.uri, new vscode.Position(line - 1, 0)), true, condition, hit, log)
  const points = [bp(11, undefined, undefined, '奖励 {f.score}'), bp(12, 'f.score >= 1 && lf.value == 42', '2')]
  const request = (command, args = {}) => session.customRequest(command, { threadId: 1, ...args })
  async function at(reason, ...lines) {
    const stop = await waitFor(() => stops.shift() || (ended && { reason: 'ended' }), 'stop at ' + lines)
    assert.equal(stop.reason, reason, JSON.stringify({ stop, output }))
    const { stackFrames } = await request('stackTrace')
    assert.deepEqual(stackFrames.map(frame => frame.line), lines)
    return stackFrames
  }
  const evaluate = async (frame, expression) => (await request('evaluate', { context: 'repl', expression, frameId: frame.id })).result
  const ref = async (frame, name) => (await request('scopes', { frameId: frame.id })).scopes.find(s => s.name === name).variablesReference
  try {
    vscode.debug.addBreakpoints(points)
    assert.equal(await vscode.commands.executeCommand('caesura.studio.debugKag'), true)
    await waitFor(() => capabilities, 'initialize')
    for (const key of ['ConditionalBreakpoints', 'HitConditionalBreakpoints', 'LogPoints', 'DataBreakpoints',
      'SetVariable', 'StepBack', 'ExceptionInfoRequest']) assert.equal(capabilities['supports' + key], true, key)
    const [inner, caller] = await at('breakpoint', 12, 5)
    assert.match(output.join(''), /奖励 0[\s\S]*奖励 1/)
    assert.equal(await evaluate(inner, 'f.score + lf.value * 2'), '85')
    assert.equal(await evaluate(caller, 'lf.value'), '7')
    await assert.rejects(evaluate(inner, 'os.execute("test")'))
    result.checks.push('conditional hit count, interpolated logpoints, read-only console arithmetic')
    const local = await ref(caller, 'lf')
    await assert.rejects(request('setVariable', { variablesReference: local, name: 'value', value: 'false; f.x=7' }))
    await request('setVariable', { variablesReference: local, name: 'value', value: '15' })
    assert.equal(await evaluate(caller, 'lf.value'), '15')
    assert.equal(await evaluate(inner, 'lf.value'), '42')
    const global = await ref(inner, 'f')
    const info = await request('dataBreakpointInfo', { variablesReference: global, name: 'score' })
    assert.ok(info.dataId)
    const { breakpoints } = await request('setDataBreakpoints', { breakpoints: [{ dataId: info.dataId, accessType: 'write' }] })
    assert.equal(breakpoints[0].verified, true)
    await request('continue')
    const [changed] = await at('data breakpoint', 13, 5)
    assert.equal(await evaluate(changed, 'f.score'), '2')
    await request('setDataBreakpoints', { breakpoints: [] })
    result.checks.push('write caller locals, data breakpoint on native variable change')
    await request('stepBack')
    const [before, restoredCaller] = await at('step', 12, 5)
    assert.equal(await evaluate(before, 'f.score'), '1')
    assert.equal(await evaluate(restoredCaller, 'lf.value'), '15')
    await request('stepOut')
    const [returned] = await at('step', 6)
    assert.equal(await evaluate(returned, 'f.score'), '2')
    await request('reverseContinue')
    const [previous] = await at('step', 12, 5)
    assert.equal(await evaluate(previous, 'f.score'), '1')
    result.checks.push('restore native call frames, re-execute and reverse continue')
    await request('setExceptionBreakpoints', { filters: ['kag'] })
    await request('continue')
    const [error] = await at('exception', 8)
    const detail = await request('exceptionInfo')
    assert.match(detail.description, /积分不符/)
    assert.match(detail.description, /story\.Ksn:8\b/)
    assert.equal(await evaluate(error, 'f.score'), '3')
    await request('stepBack')
    const [retry] = await at('step', 8)
    await request('setExpression', { frameId: retry.id, expression: 'f.score', value: '99' })
    assert.equal(await evaluate(retry, 'f.score'), '99')
    await request('continue')
    await waitFor(() => ended || stops.length, 'completion after correction')
    assert.equal(ended, true)
    result.checks.push('exception location, restore before failure, edit watch and retry')
    await waitFor(() => vscode.debug.activeDebugSession?.id !== session.id, 'failed session released')
    vscode.debug.removeBreakpoints(points)
    const editor = await vscode.window.showTextDocument(story)
    const source = [
      '*start', '[set var=f.score value=1]', '[macro name=bonus]',
      '[inc var=f.score by=1]', '[inc var=f.score by=2]', '[endmacro]',
      '[bonus]', '[set var=f.flag value=false]',
      '[if exp="true"]', '[macro name=dynamicbonus]', '[inc var=f.score by=3]', '[endmacro]',
      '[endif]', '[dynamicbonus]', '[set var=f.flag value=true]', '[end]',
    ].join('\n')
    assert.ok(await editor.edit(edit => edit.replace(new vscode.Range(story.positionAt(0),
      story.positionAt(story.getText().length)), source)))
    assert.ok(await story.save())
    ended = false
    points.splice(0, points.length, bp(8), bp(15), bp(1, undefined, undefined, '开场 {{ok}} {f.score ?? 0}'))
    vscode.debug.addBreakpoints(points)
    assert.ok(await vscode.debug.startDebugging(folder, { type: 'caesura-kag', request: 'launch', name: 'Macro test', stopOnEntry: true }))
    const [start] = await at('entry', 1)
    assert.ok(output.some(line => line.includes('开场 {ok} 0')))
    await assert.rejects(request('stepBack'))
    assert.equal(await evaluate(start, 'f.score'), 'nil')
    await request('continue')
    const [afterMacro] = await at('breakpoint', 8)
    assert.equal(await evaluate(afterMacro, 'f.score'), '4')
    await request('stepBack')
    const [inMacro] = await at('step', 7)
    assert.equal(await evaluate(inMacro, 'f.score'), '2')
    await request('continue')
    await at('breakpoint', 8)
    await request('continue')
    const [afterDynamic] = await at('breakpoint', 15)
    assert.equal(await evaluate(afterDynamic, 'f.score'), '7')
    await assert.rejects(request('stepBack'))
    assert.equal(await evaluate(afterDynamic, 'f.flag'), 'false')
    const quoted = JSON.stringify('测试 "quoted" \\n {f.score} 结束')
    await request('setExpression', { expression: 'f.flag', frameId: afterDynamic.id, value: quoted })
    assert.equal(await evaluate(afterDynamic, 'f.flag'), quoted)
    await request('continue')
    await waitFor(() => ended, 'macro completion')
    result.checks.push('static macro replay and dynamic macro barrier preserve source lines and pause')
  } finally {
    if (session && !ended) await vscode.debug.stopDebugging(session)
    vscode.debug.removeBreakpoints(points)
    tracker.dispose()
  }
}
