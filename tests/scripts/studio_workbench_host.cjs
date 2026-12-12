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
      const checked = await vscode.commands.executeCommand('caesura.studio.checkNative')
      assert.equal(checked, undefined)
      const matches = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', story.uri, new vscode.Position(3, 15))
      assert.equal(matches.length, 0)
      assert.equal(vscode.workspace.isTrusted, false)
      result.checks.push('restricted workspace keeps KAG mode without running authoring tools')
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
