import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const modifier = process.platform === 'darwin' ? 4 : 2

// Act only on the native prompt belonging to this harness's own Studio
// process, matching both the exact warning and the freshly created fixture.
export async function verifyWindowsTerminal({ project, evidenceDirectory, withStudio, until }) {
  const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const dialog = async (pid, allow) => {
    const command = [
      "$ErrorActionPreference = 'Stop'",
      '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)',
      'Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes',
      'Add-Type -Namespace StudioTest -Name TaskDialog -MemberDefinition \'[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr hwnd, uint message, IntPtr id, IntPtr data);\'',
      '$element=[System.Windows.Automation.AutomationElement]',
      '$tree=[System.Windows.Automation.TreeScope]',
      '$any=[System.Windows.Automation.Condition]::TrueCondition',
      '$byPid=[System.Windows.Automation.PropertyCondition]::new($element::ProcessIdProperty,[int]$env:STUDIO_TEST_PID)',
      '$limit=[DateTime]::UtcNow.AddSeconds(12)',
      '$found=@()',
      'do {',
      '  $items=$element::RootElement.FindAll($tree::Children,$byPid)',
      '  foreach($item in $items){',
      '   $owned=@($item) + @($item.FindAll($tree::Descendants,[System.Windows.Automation.PropertyCondition]::new($element::ClassNameProperty,"#32770")))',
      '   foreach($window in $owned){',
      '    if($window.Current.ProcessId -ne [int]$env:STUDIO_TEST_PID){continue}',
      '    $found += $window.Current.ClassName',
      '    if($window.Current.ClassName -ne "#32770"){continue}',
      '    $controls=$window.FindAll($tree::Descendants,$any)',
      '    $names=@($controls | ForEach-Object {$_.Current.Name})',
      '    $found += $names',
      '    if($names -notcontains "在此工程打开本地终端？" -or !($names -join " ").Contains($env:STUDIO_TEST_ROOT)){continue}',
      '    $matching=@($controls | Where-Object { $_.Current.Name -eq $env:STUDIO_TEST_CHOICE -and $_.Current.AutomationId -eq $env:STUDIO_TEST_BUTTON })',
      '    if($matching.Count -ne 1) { throw "Unexpected dialog options" }',
      // TaskDialog exposes its choices as Pane elements without InvokePattern.
      // TDM_CLICK_BUTTON (commctrl.h) targets only the verified fixture handle.
      '    $button=[int]($matching[0].Current.AutomationId.Split("_")[1])',
      '    $handle=$window.Current.NativeWindowHandle',
      '    if(!$handle -or ![StudioTest.TaskDialog]::PostMessageW([IntPtr]$handle, (0x0400+102), [IntPtr]$button, [IntPtr]::Zero)){throw "Cannot select the fixture choice"}',
      '    exit 0',
      '   }',
      '  }',
      '  Start-Sleep -Milliseconds 80',
      '} while([DateTime]::UtcNow -lt $limit)',
      '$found | Sort-Object -Unique | Write-Output',
      'throw "The owned project consent prompt was not found"',
    ].join('\n')
    await exec(powershell, ['-NoProfile', '-NonInteractive', '-Command', command], {
      windowsHide: true, timeout: 18000,
      env: { ...process.env, STUDIO_TEST_PID: String(pid), STUDIO_TEST_ROOT: project,
        STUDIO_TEST_CHOICE: allow ? '打开终端' : '取消', STUDIO_TEST_BUTTON: 'CommandButton_' + (allow ? 101 : 100) },
    })
  }
  await withStudio('win-terminal', async ui => {
    const { call, evaluate, pid } = ui
    const { terminal, shown, click, wait, key, capture } = studioUI(ui, until, evidenceDirectory)
    await terminal()
    const start = '.studio-terminal .terminal-toolbar button:only-of-type'
    await click(start)
    await dialog(pid, false)
    await wait(start + ':enabled')
    assert.equal(await evaluate('!!document.querySelector(".studio-terminal .xterm")'), false)
    await click(start)
    await dialog(pid, true)
    await shown('.terminal-toolbar', 'powershell.exe')
    await until(() => evaluate('document.activeElement?.matches(".xterm-helper-textarea")'), 'focused xterm')
    const command = 'Write-Output (2200+112); (90+7) | Set-Content -Encoding ascii result.txt'
    await call('Input.insertText', { text: command })
    await key('Enter', 'Enter', 13)
    await until(async () => (await readFile(path.join(project, 'result.txt'), 'utf8').catch(() => '')).trim() === '97',
      'real PowerShell output in the selected project')
    await shown('.xterm-rows', '2312')
    await capture('terminal-active')
    await terminal()
    await wait('.studio-bottom[hidden]')
    await terminal()
    await shown('.xterm-rows', '2312')
    await click('.terminal-toolbar button:last-child')
    await wait('.terminal-transcript')
    await shown('.terminal-transcript', '2312')
    console.log('Studio cancelled and approved its own fixture dialog, executed a real shell in the project, retained the terminal across panel switches and stopped it.')
  })
}

export function studioUI({ call, evaluate }, until, evidenceDirectory) {
  const query = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
  const wait = selector => until(() => evaluate('Boolean(' + query(selector) + ')'), selector)
  async function click(selector) {
    const point = await until(() => evaluate('(() => { const el = ' + query(selector) +
      '; if (!el || el.disabled) return; el.scrollIntoView({block:"nearest", inline:"nearest"});' +
      ' const r=el.getBoundingClientRect(); if (r.width && r.height) return { x: r.x+r.width/2, y:r.y+r.height/2 } })()'), 'click ' + selector)
    for (const type of ['mousePressed', 'mouseReleased']) await call('Input.dispatchMouseEvent', {
      ...point, type, button: 'left', clickCount: 1, buttons: type === 'mousePressed' ? 1 : 0,
    })
  }
  async function key(key, code, windowsVirtualKeyCode, modifiers = 0) {
    for (const type of ['keyDown', 'keyUp']) await call('Input.dispatchKeyEvent', {
      type, key, code, windowsVirtualKeyCode, modifiers,
      ...(key === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}),
    })
  }
  const shortcut = (name, shift = false) => key(shift ? name : name.toLowerCase(), 'Key' + name, name.charCodeAt(0), modifier | (shift ? 8 : 0))
  const terminal = () => key(String.fromCharCode(96), 'Backquote', 192, modifier)
  async function field(selector, text) {
    await click(selector)
    await shortcut('A')
    await call('Input.insertText', { text })
  }
  const shown = (selector, text) => until(() => evaluate(query(selector) + '?.innerText.includes(' + JSON.stringify(text) + ')'), selector + ' displays ' + text)
  async function capture(name) {
    const { data } = await call('Page.captureScreenshot', { format: 'png' })
    await writeFile(path.join(evidenceDirectory, name + '.png'), Buffer.from(data, 'base64'))
  }
  return { query, click, wait, key, shortcut, terminal, field, shown, capture }
}

export async function verifyTasks({ project, filename, evidenceDirectory, withStudio, until }) {
  await writeFile(path.join(project, 'caesura.project.json'), JSON.stringify({ name: '任务测试', entry: 'story.Ksn' }))
  await writeFile(filename, '*start\n[jump target=*missing]\n[end]\n')
  await withStudio('tasks-checks', async ui => {
    const { call, evaluate } = ui
    const { wait, click, key, shortcut, shown, capture } = studioUI(ui, until, evidenceDirectory)
    await shortcut('B', true)
    await shown('.kag-problem-sources', '本机游戏 通过')
    await wait('.kag-problems [title^="KAG_MISSING_LABEL"]')
    await shortcut('P', true)
    await wait('.studio-quick-field input')
    await call('Input.insertText', { text: '检查工程 · Web 游戏' })
    await key('Enter', 'Enter', 13)
    await shown('.kag-problem-sources', 'Web 游戏 通过')
    assert.ok(await evaluate('document.querySelectorAll(".kag-problems [title^=KAG_MISSING_LABEL]").length >= 2'))
    await click('.kag-problems [title^="KAG_MISSING_LABEL"]')
    await shown('.studio-status', '行 2，列 1')
    await capture('tasks-problems')
    await click('.studio-bottom header button:nth-of-type(2)')
    await shown('.kag-output', 'Web 游戏 · KAG_MISSING_LABEL')
    await shown('.kag-output', '本机游戏 · KAG_MISSING_LABEL')
  })
  const text = '*start\n[ch text="等候预览。"]\n[p]\n[end]\n'
  await writeFile(filename, text)
  await withStudio('tasks-preview', async ui => {
    const { evaluate } = ui
    const { key, shown } = studioUI(ui, until, evidenceDirectory)
    const f5 = flags => key('F5', 'F5', 116, flags)
    await f5(modifier)
    await shown('.studio-toolbar', '停止预览')
    await f5(8)
    await shown('.studio-project-result', '预览已停止')
    await until(() => evaluate('!document.querySelector(".studio-message.studio-error") && document.querySelector(".studio-toolbar").innerText.includes("运行预览")'), 'cancelled preview without failure')
    await f5(modifier)
    await shown('.studio-project-result', '预览已启动')
    await shown('.studio-toolbar', '停止预览')
    await f5(8)
    await shown('.studio-project-result', '预览已停止')
    assert.equal(await readFile(filename, 'utf8'), text)
    console.log('Native and Web checks retained separate reports. Studio cancelled preparation, then started and stopped a real player.')
  })
}

export async function verifyComposition({ filename, evidenceDirectory, withStudio, until }) {
  const original = '\uFEFF*start\r\n; 等车 🌃\r\n[p]\r\n[end]\r\n'
  const committed = original.replace('🌃', '🌃月台')
  await writeFile(filename, original)
  await withStudio('composition', async ui => {
    const { call, evaluate } = ui
    const { wait, shown, shortcut, key } = studioUI(ui, until, evidenceDirectory)
    await key('\\', 'Backslash', 220, modifier)
    await wait('[data-group="2"][data-current=true] .monaco-editor')
    await shortcut('G')
    await wait('.studio-quick-field input')
    await call('Input.insertText', { text: '2:8' })
    await key('Enter', 'Enter', 13)
    await shown('.studio-status', '行 2，列 8')
    await call('Input.imeSetComposition', { text: 'yue', selectionStart: 3, selectionEnd: 3 })
    await shown('[data-group="2"] .studio-editor', 'yue')
    await shortcut('S')
    assert.equal(await evaluate('document.querySelector(".studio-toolbar .studio-primary").disabled'), true,
      'The candidate must not be writable while the IME is composing')
    assert.equal(await readFile(filename, 'utf8'), original, 'A preedit must never be saved')
    await call('Input.insertText', { text: '月台' })
    await shown('[data-group="1"] .studio-editor', '月台')
    await shown('[data-group="2"] .studio-editor', '月台')
    await shortcut('S')
    await shown('.studio-status', '已保存')
    assert.equal(await readFile(filename, 'utf8'), committed)
    for (let i = 0; i < 2; ++i) await key('ArrowLeft', 'ArrowLeft', 37, 8)
    await shown('.studio-status', '行 2，列 8')
  })
  await withStudio('composition-reopen', async ui => {
    const { call } = ui
    const { shown, shortcut } = studioUI(ui, until, evidenceDirectory)
    await shown('.studio-status', '行 2，列 8')
    await call('Input.insertText', { text: '渡口' })
    await shown('.studio-status', '尚未保存')
    await shortcut('S')
    await shown('.studio-status', '已保存')
    assert.equal(await readFile(filename, 'utf8'), committed.replace('月台', '渡口'))
  })
  console.log('Verified split composition, saved bytes and selection replacement after process restart.')
}

export async function verifyGroups({ project, filename, evidenceDirectory, withStudio, until }) {
  const second = path.join(project, 'parallel.Ksn')
  const original = '\uFEFF*start\r\n[ch text="海岸"]\r\n[end]\r\n'
  const parallel = '*start\n[ch text="旧城"]\n[return]\n'
  await writeFile(filename, original)
  await writeFile(second, parallel)
  await withStudio('groups', async ui => {
    const { call, evaluate } = ui
    const { wait, shown, shortcut, key, capture, click } = studioUI(ui, until, evidenceDirectory)
    const first = '[data-group="1"]'
    const next = '[data-group="2"]'
    const split = () => key('\\', 'Backslash', 220, modifier)
    const focus = n => key(String(n), 'Digit' + n, 48 + n, modifier)
    async function prompt(letter, text) {
      await shortcut(letter)
      await wait('.studio-quick-field input')
      await call('Input.insertText', { text })
      await key('Enter', 'Enter', 13)
      await until(() => evaluate('!document.querySelector(".studio-quick") && !!document.activeElement?.closest(".monaco-editor")'), 'editor focus after ' + letter)
    }
    await split()
    await wait(next + '[data-current=true] .monaco-editor')
    assert.equal(await evaluate('document.querySelectorAll(".studio-editor-groups").length'), 1)
    assert.equal(await evaluate('document.querySelectorAll(".studio-editor-group").length'), 2)
    await prompt('G', '2:11')
    await shown('.studio-status', '行 2，列 11')
    await shortcut('P', true)
    await wait('.studio-quick-field input')
    await call('Input.insertText', { text: '切换行注释' })
    await shown('.studio-quick [aria-selected=true]', '切换行注释')
    await key('Enter', 'Enter', 13)
    await shown(next + ' .studio-editor', ';')
    await shown(first + ' .studio-editor', ';')
    await shortcut('Z')
    await until(() => evaluate('!document.querySelector(".studio-tab [aria-label=未保存]")'), 'undo palette operation')
    await prompt('G', '2:11')
    await call('Input.insertText', { text: '夏日' })
    await shown(first + ' .studio-editor', '夏日海岸')
    await shown(next + ' .studio-editor', '夏日海岸')
    assert.equal(await evaluate('document.querySelectorAll(".studio-editor-group").length'), 2)
    await shortcut('Z')
    await until(() => evaluate('!document.querySelector(".studio-tab [aria-label=未保存]")'), 'a shared undo stack')
    await prompt('G', '2:12')
    await split()
    await until(() => evaluate('document.querySelectorAll(".studio-editor-group").length === 1 && !!document.activeElement?.closest(".monaco-editor")'), 'focus after merging a shared model')
    await shown('.studio-status', '行 2，列 12')
    await call('Input.insertText', { text: '边的' })
    await shown(first + ' .studio-editor', '海边的岸')
    await shortcut('Z')
    await until(() => evaluate('!document.querySelector(".studio-tab [aria-label=未保存]")'), 'undo after merging a shared model')
    await split()
    await wait(next + '[data-current=true] .monaco-editor')
    await prompt('P', 'parallel')
    await shown(next + ' .studio-editor', '旧城')
    await shown(first + ' .studio-editor', '海岸')
    // Change pane focus between launch and cancellation, and edit immediately
    // afterwards. The modified document must be tracked and recoverable.
    await key('F5', 'F5', 116, modifier)
    await shown('.studio-toolbar', '停止预览')
    await click(first + ' .studio-group-title')
    await key('F5', 'F5', 116, 8)
    await shown('.studio-project-result', '预览已停止')
    await wait(first + '[data-current=true]')
    await shown('.studio-status', 'story.Ksn')
    await call('Input.insertText', { text: '测试' })
    await wait('.studio-tab [title="story.Ksn"] [aria-label=未保存]')
    await shortcut('Z')
    await until(() => evaluate('!document.querySelector(".studio-tab [aria-label=未保存]")'), 'undo after cancelling a preview')
    await focus(2)
    await prompt('G', '2:11')
    await call('Input.insertText', { text: '雨中' })
    await shown(next + ' .studio-editor', '雨中旧城')
    await key('F9', 'F9', 120)
    await wait(next + ' .kag-point')
    await focus(1)
    await wait(first + '[data-current=true]')
    await prompt('G', '2:11')
    await call('Input.insertText', { text: '晴朗的' })
    await shown(first + ' .studio-editor', '晴朗的海岸')
    assert.equal(await evaluate('!!document.querySelector(\'' + first + ' .kag-point\')'), false)
    await shortcut('S')
    await until(async () => await readFile(filename, 'utf8') === original.replace('海岸', '晴朗的海岸'), 'first group save')
    assert.equal(await readFile(second, 'utf8'), parallel)
    await capture('groups-edit')
    await focus(2)
    await wait(next + '[data-current=true]')
    await shown('.studio-status', 'parallel.Ksn')
    await key('F9', 'F9', 120)
    await until(() => evaluate('!document.querySelector(".kag-point")'), 'second group breakpoint removed')
    await prompt('G', '2:13')
    await split()
    await until(() => evaluate('document.querySelectorAll(".studio-editor-group").length === 1'), 'merge groups')
    await shown('.studio-editor', '雨中旧城')
    await shown('.studio-status', '行 2，列 13')
    await call('Input.insertText', { text: '的' })
    await shown('.studio-editor', '雨中的旧城')
    await shortcut('S')
    await until(async () => await readFile(second, 'utf8') === parallel.replace('旧城', '雨中的旧城'), 'second group save')
    await shown('.studio-status', '已保存')
    await split()
    await wait(next + '[data-current=true] .monaco-editor')
    await prompt('P', 'story.Ksn')
    await shown(next + ' .studio-editor', '晴朗的海岸')
    await prompt('G', '3:1')
    await call('Input.insertText', { text: '[eval exp="f.a = ("]' })
    await wait('[data-issues]:not([data-issues="0"])')
    await focus(1)
    await shortcut('M', true)
    await click('.kag-problems [data-severity=error]')
    await shown('.studio-status', 'story.Ksn')
    await shown(first + ' .studio-editor', '雨中的旧城')
    await click('[aria-label="关闭 story.Ksn"]')
    await click('.studio-dialog-actions button:nth-child(2)')
    await until(() => evaluate('document.querySelectorAll(".studio-tab").length === 1 && !!document.querySelector("[data-issues=\\"0\\"]")'), 'closed group releases diagnostics')
    await prompt('P', 'story.Ksn')
    await shown('.studio-review', '找到未保存的草稿')
    await click('.studio-review button:nth-of-type(2)')
    await until(() => evaluate('!document.querySelector(".studio-review")'), 'discarded invalid draft')
    await click('.studio-project-actions button:last-child')
    await wait('.studio-welcome button')
    console.log('Split editors shared model undo, routed breakpoints and saved each focused tab without modifying its peer.')
  })
}

export async function verifyInline({ filename, evidenceDirectory, withStudio, until }) {
  await writeFile(filename, '*start\r\n[set f.x 2][set f.x 3]\r\n[end]\r\n')
  await withStudio('inline', async ui => {
    const { call, evaluate } = ui
    const { key, shortcut, shown, wait, capture, click } = studioUI(ui, until, evidenceDirectory)
    const f = (number, modifiers = 0) => key('F' + number, 'F' + number, 111 + number, modifiers)
    await shortcut('G')
    await wait('.studio-quick-field input')
    await call('Input.insertText', { text: '2:12' })
    await key('Enter', 'Enter', 13)
    await shown('.studio-status', '行 2，列 12')
    await f(9)
    await wait('.kag-point')
    await f(9, 1)
    await shortcut('D', true)
    await wait('[aria-label="编辑断点 story.Ksn:2:12"]')
    await wait('[aria-label="编辑断点 story.Ksn:2"]')
    await f(5)
    await shown('.kag-stack[aria-current=true]', '2:1')
    await f(5)
    await shown('.kag-stack[aria-current=true]', '2:12')
    await shown('[data-expression="f.x"]', '2')
    await wait('.stage-tick [data-cue][aria-current=true][title$="第 12 列"]')
    assert.equal(await evaluate('document.querySelectorAll(".stage-tick [data-break][aria-pressed=true]").length'), 2)
    await capture('inline-second-command')
    await click('.stage-tick [data-cue][title$="第 1 列"]')
    await shown('.studio-status', '行 2，列 1')
    await shown('.kag-stack[aria-current=true]', '2:12')
    await f(5, 8)
    await wait('[data-action="debug"][aria-label="启动调试"]')
    await click('[aria-label="移除断点 story.Ksn:2"]')
    await click('[aria-label="移除断点 story.Ksn:2:12"]')
    await until(() => evaluate('!document.querySelector(".kag-breakpoint")'), 'inline points cleaned')
    console.log('Two breakpoints on one KAG line stopped at distinct command columns with the correct value.')
  })
}

async function setupRepository(project) {
  // The harness created a new evidence directory and a new project above.
  // Limit all Git actions (including identity settings) to that directory.
  const folder = path.join(project, '.git')
  await assert.rejects(stat(folder), { code: 'ENOENT' })
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)))
  env.GIT_CONFIG_NOSYSTEM = '1'
  env.GIT_CONFIG_GLOBAL = process.platform === 'win32' ? 'NUL' : '/dev/null'
  const git = async (...args) => {
    if (args[0] !== 'init') assert.ok((await stat(folder)).isDirectory())
    return (await exec('git', ['-C', project, ...args], { windowsHide: true, env })).stdout.trim()
  }
  await git('init', '--quiet', '--template=', '--initial-branch=studio-trial')
  await git('config', '--local', 'user.name', 'Studio Fixture')
  await git('config', '--local', 'user.email', 'fixture@example.invalid')
  await git('config', '--local', 'core.autocrlf', 'false')
  return git
}

export async function verifyAuthoring({ project, filename, evidenceDirectory, withStudio, until }) {
  const before = '\uFEFF*start\r\n[ch text="🎬 一封旧信。"]\n[end]\r\n'
  const closed = '*start\n[ch text="另一封旧信。"]\r\n[return]\n'
  const chapter = 'assets/script/夏天.Ksn'
  const target = path.join(project, chapter)
  const message = 'feat: 更新夏日来信'
  const updated = source => source.replace('旧信', '明信片 🌙')
  await writeFile(filename, before)
  const git = await setupRepository(project)
  await withStudio('authoring', async ui => {
    const { evaluate } = ui
    const { wait, click, field, shown, key, shortcut, terminal, capture } = studioUI(ui, until, evidenceDirectory)
    const openNew = async () => {
      await shortcut('N')
      await field('[aria-label="新剧本文件名"]', '夏天')
      await key('Enter', 'Enter', 13)
    }
    await openNew()
    await shown('.studio-status', chapter)
    await shown('.studio-editor', '新的章节。')
    const original = await readFile(target, 'utf8')
    assert.match(original, /新的章节。/)
    await openNew()
    await shown('.studio-dialog [role=alert]', '同名')
    assert.equal(await readFile(target, 'utf8'), original)
    await click('.studio-dialog-actions button[type=button]')
    await click('[aria-label="关闭 ' + chapter + '"]')
    await shown('.studio-status', 'story.Ksn')
    await writeFile(target, closed)
    await shortcut('H', true)
    await field('[aria-label="搜索文字"]', '旧信')
    await field('[aria-label="替换为"]', '明信片 🌙')
    await until(() => evaluate('document.querySelectorAll(".studio-search-result").length === 2'), 'closed chapter and open tab')
    await click('.studio-search-form > button')
    await wait('.studio-replace-dialog')
    await capture('authoring-review')
    await click('.studio-replace-dialog .studio-primary')
    await until(() => evaluate('document.querySelectorAll(".studio-tab [aria-label=未保存]").length === 2'), 'two unsaved tabs')
    assert.equal(await readFile(target, 'utf8'), closed)
    assert.equal(await readFile(filename, 'utf8'), before)
    // The replacement can open a previously closed chapter while its draft
    // is being written. Verify each model's own undo stack before saving.
    await wait('.studio-tab [title="关闭标签"]:enabled')
    for (const [file, marker] of [[chapter, '另一封'], ['story.Ksn', '🎬']]) {
      const active = '.studio-tab[data-active="true"] [title="' + file + '"]'
      await click('.studio-tab [title="' + file + '"]')
      await wait(active)
      await shown('.studio-status', file)
      await shown('.studio-editor', marker)
      await shown('.studio-editor', '明信片')
      await click('.studio-editor .view-line')
      await wait('.studio-editor .monaco-editor:focus-within')
      await shortcut('Z')
      await shown('.studio-editor', '旧信')
      await until(() => evaluate('document.querySelectorAll(".studio-tab [aria-label=未保存]").length === 1 && ' +
        '!document.querySelector(".studio-tab[data-active=true] [aria-label=未保存]")'), 'only the other tab is dirty after undo in ' + file)
      await shortcut('Z', true)
      await shown('.studio-editor', '明信片')
      await until(() => evaluate('document.querySelectorAll(".studio-tab [aria-label=未保存]").length === 2'), 'redo in ' + file)
      assert.equal(await readFile(target, 'utf8'), closed)
      assert.equal(await readFile(filename, 'utf8'), before)
      console.log('Verified independent undo and redo before Save All:', file)
    }
    await shortcut('S', true)
    await until(async () => (await readFile(target, 'utf8')) === updated(closed) &&
      (await readFile(filename, 'utf8')) === updated(before), 'both exact saved buffers')
    await until(() => evaluate('!document.querySelector(".studio-tab [aria-label=未保存]")'), 'saved markers')
    await shortcut('G', true)
    await click('[aria-label="暂存 story.Ksn"]')
    await click('[aria-label="查看已暂存差异 story.Ksn"]')
    await shown('.scm-patch', '明信片')
    await capture('authoring-diff')
    await click('.scm-inspection header button')
    await click('[aria-label="取消暂存 story.Ksn"]')
    await wait('[aria-label="暂存 story.Ksn"]')
    assert.equal(await git('ls-files'), '')
    await click('[aria-label="暂存 story.Ksn"]')
    await wait('[aria-label="取消暂存 story.Ksn"]')
    await click('[aria-label="暂存 ' + chapter + '"]')
    await wait('[aria-label="取消暂存 ' + chapter + '"]')
    await field('[aria-label="提交说明"]', message)
    await click('.scm-compose .studio-primary')
    await shown('.scm-review-message', message)
    await shown('.scm-files', chapter)
    await capture('authoring-commit')
    await click('.scm-inspection .studio-primary')
    await shown('.studio-scm', '已提交到本地分支')
    assert.equal(await git('log', '-1', '--format=%s'), message)
    assert.equal(await git('show', 'HEAD:story.Ksn'), updated(before).trim())
    assert.equal(await git('show', 'HEAD:' + chapter), updated(closed).trim())
    await terminal()
    await shown('.studio-terminal', '新建终端')
    assert.equal(await evaluate('!!document.querySelector(".studio-terminal .xterm")'), false)
    await terminal()
    await wait('.studio-bottom[hidden]')
    console.log('Studio created a chapter, refused a collision, reviewed and undid a cross-file edit, preserved mixed EOLs, staged and committed two scripts in a temporary repository.')
  })
}
