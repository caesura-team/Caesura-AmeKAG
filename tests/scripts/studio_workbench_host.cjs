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
    const story = await vscode.workspace.openTextDocument(path.join(root, 'story.ks'))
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
      change => path.basename(change.uri.fsPath) === 'story.ks'))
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

async function verifyDebugger(folder, story, result) {
  await vscode.window.showTextDocument(story)
  const type = 'caesura-kag'
  const events = []
  let session
  const tracker = vscode.debug.registerDebugAdapterTrackerFactory(type, {
    createDebugAdapterTracker(active) {
      session = active
      return { onDidSendMessage(message) {
        if (message.type === 'event') events.push(message)
        if (message.type === 'response' && message.command === 'setBreakpoints') events.push(message)
        if (message.type === 'response' && !message.success && !['evaluate', 'variables'].includes(message.command)) {
          result.lastError = message.message
        }
      } }
    },
  })
  const breakpoint = (uri, line) => new vscode.SourceBreakpoint(new vscode.Location(uri, new vscode.Position(line - 1, 0)))
  const call = breakpoint(story.uri, 6)
  const after = breakpoint(story.uri, 10)
  const other = vscode.Uri.joinPath(folder.uri, 'assets', 'script', 'other.ks')
  const nested = breakpoint(other, 2)
  const request = (command, args = {}) => session.customRequest(command, { threadId: 1, ...args })
  const frameAt = async (reason, line, file = story.uri) => {
    const event = await waitFor(() => events.find(item => item.event === 'stopped'), 'KAG stop at ' + line)
    events.splice(0, events.indexOf(event) + 1)
    assert.equal(event.body.reason, reason)
    const { stackFrames } = await request('stackTrace')
    assert.equal(stackFrames[0].line, line)
    assert.equal(path.relative(file.fsPath, stackFrames[0].source.path), '')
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
    await request('continue')
    await waitFor(() => events.some(item => item.event === 'terminated'), 'story end')
    result.checks.push('normal story termination')
    vscode.debug.removeBreakpoints([call, nested, after])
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
