import assert from 'node:assert/strict'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

// Drive the installed Studio window through visible editor operations. No
// VS Code host, extension test driver or direct debug bridge requests here.
export async function verifyIntegrated({ project, filename, evidenceDirectory, withStudio, until, saveDocument }) {
  const lines = [
    '; 同窗调试 🎬', '*start', '[bg storage="assets/bg/classroom.png"]',
    '[csp name="夏音" layer=front x=250 y=40 z=3 storage="assets/fg/girl_uniform.png"] ; 保留注释',
    '[set f.score 1]', '[call target=*arrival]', '[jump target=*finish]', '*arrival',
    '[set lf.local 42]', '[inc var=f.score by=1]', '[return]', '*finish',
    '[ch name="夏音" text="下一站，去海边。"]', '[assert exp="f.score == 9" msg="积分不符"]', '[end]',
  ]
  const text = '\uFEFF' + lines.map((line, i) => line + (i % 3 ? '\r\n' : '\n')).join('')
  await writeFile(filename, text)
  await writeFile(path.join(project, 'caesura.project.json'), JSON.stringify({ name: '夏日来信', entry: 'story.Ksn' }))
  for (const asset of ['bg/classroom.png', 'fg/girl_uniform.png']) {
    await mkdir(path.join(project, 'assets', path.dirname(asset)), { recursive: true })
    await copyFile(new URL('../../assets/' + asset, import.meta.url), path.join(project, 'assets', asset))
  }

  await withStudio('integrated', async ({ call, evaluate }) => {
    const ctrl = process.platform === 'darwin' ? 4 : 2
    const press = async (key, keyCode, modifiers = 0, code = key) => {
      for (const type of ['keyDown', 'keyUp']) await call('Input.dispatchKeyEvent',
        { type, key, code, windowsVirtualKeyCode: keyCode, modifiers,
          ...(key === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}) })
    }
    const f = (number, modifiers = 0) => press('F' + number, 111 + number, modifiers)
    const enter = () => press('Enter', 13)
    const get = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
    const exists = selector => evaluate('Boolean(' + get(selector) + ')')
    const wait = (selector, what) => until(() => exists(selector), what || selector)
    const loaded = line => wait('.studio-stage[data-line="' + line + '"] [data-mode]:not([data-mode=running]):not([data-mode=waiting])', 'stop at ' + line)
    async function capture(name) {
      const { data } = await call('Page.captureScreenshot', { format: 'png' })
      await writeFile(path.join(evidenceDirectory, name + '.png'), Buffer.from(data, 'base64'))
    }
    async function coords(selector) {
      return until(() => evaluate(`(() => {
        const el = ${get(selector)}
        if (!el || el.disabled) return
        el.scrollIntoView({block:'nearest',inline:'nearest'})
        const r = el.getBoundingClientRect()
        if (r.width && r.height) return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })()`), 'visible ' + selector)
    }
    async function pointer(type, point) {
      await call('Input.dispatchMouseEvent', { type, ...point, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 })
    }
    async function click(selector) {
      const point = await coords(selector)
      await pointer('mousePressed', point)
      await pointer('mouseReleased', point)
    }
    async function field(selector, value, submit = true) {
      await click(selector)
      await press('a', 65, ctrl, 'KeyA')
      await call('Input.insertText', { text: value })
      if (submit) await enter()
    }
    async function go(line, column = 1) {
      await press('g', 71, ctrl, 'KeyG')
      await wait('.studio-quick-field input')
      await call('Input.insertText', { text: line + ':' + column })
      await enter()
      await until(() => evaluate(`!document.querySelector('.studio-quick') && document.querySelector('.studio-status')?.innerText.includes('行 ${line}，')`), 'source line ' + line)
    }
    const textShown = (selector, value) => until(() => evaluate(get(selector) + '?.innerText.includes(' + JSON.stringify(value) + ')'), selector + ' shows ' + value)

    await wait('[data-action=debug]')
    await go(6)
    await f(9)
    await wait('.monaco-editor .kag-point')
    await f(5)
    await loaded(6)
    await wait('.studio-stage [data-actor]')
    await wait('.kag-stack[aria-current=true]')
    await wait('.monaco-editor .kag-current-line')
    await field('[aria-label="监视表达式"]', 'f.score + 3')
    await textShown('[data-expression="f.score"]', '1')
    await textShown('[aria-label="监视"]', '4')
    await field('[aria-label="调试表达式"]', 'f.score * 5')
    await textShown('.kag-output [data-type=result]', '5')
    await capture('integrated-breakpoint')
    await click('[data-node][title^="*arrival"]')
    await textShown('.studio-status', '行 8，')
    await click('[data-cue][title^="[csp]"]')
    await textShown('.studio-status', '行 4，')
    await f(11)
    await loaded(9)
    await until(() => evaluate('document.querySelectorAll(".kag-stack").length === 2'), 'nested call stack')
    await f(10)
    await loaded(10)
    await textShown('[data-expression="lf.local"]', '42')
    await field('[aria-label="监视表达式"]', 'lf.local')
    await click('[aria-label="值改变时中断 f.score"]')
    await wait('[aria-label="移除数据断点 f.score"]')
    await f(5)
    await loaded(11)
    await wait('[data-mode="data breakpoint"]')
    await textShown('[data-expression="f.score"]', '2')
    await capture('integrated-data')
    await click('[aria-label="移除数据断点 f.score"]')
    await until(async () => !await exists('[aria-label="移除数据断点 f.score"]'), 'data breakpoint removed')
    await f(10, 1)
    await loaded(10)
    await textShown('[data-expression="f.score"]', '1')
    await f(11, 8)
    await loaded(7)
    await f(5)
    await wait('.stage-screen[aria-disabled=false]')
    await capture('integrated-dialogue')
    await click('.stage-screen')
    await loaded(14)
    await wait('[data-mode=exception]')
    await textShown('.kag-output', '积分不符')
    await capture('integrated-exception')
    await f(10, 1)
    await wait('[data-mode=step]')
    await click('.kag-variable[data-expression="f.score"] .kag-binding')
    await field('[aria-label="新值 score"]', '9')
    await textShown('[data-expression="f.score"]', '9')
    await f(5)
    await wait('.studio-app[data-debug=idle]')
    assert.equal(await readFile(filename, 'utf8'), text)
    console.log('Studio native controls executed breakpoints, stack inspection, watch, console, reverse and exception repair.')

    await f(5)
    await loaded(6)
    const pin = await coords('[data-actor]')
    await pointer('mousePressed', pin)
    const moved = { x: pin.x + 56, y: pin.y + 6 }
    await pointer('mouseMoved', moved)
    await pointer('mouseReleased', moved)
    await wait('.studio-stage-apply:enabled')
    const x = await evaluate('document.querySelector(".stage-fields [name=x]").valueAsNumber')
    const y = await evaluate('document.querySelector(".stage-fields [name=y]").valueAsNumber')
    assert.ok(x > 250 && y > 40)
    await click('.studio-stage-apply')
    await wait('.debug-review')
    await capture('integrated-review')
    await click('.debug-review button.studio-primary')
    await wait('.studio-app[data-debug=idle] .studio-tab [aria-label=未保存]')
    assert.equal(await readFile(filename, 'utf8'), text)
    await go(4)
    await press('z', 90, ctrl, 'KeyZ')
    await until(async () => !await exists('.studio-tab [aria-label=未保存]'), 'one undo restores the original')
    await press('z', 90, ctrl | 8, 'KeyZ')
    await wait('.studio-tab [aria-label=未保存]')
    await saveDocument(evaluate, text.replace('x=250 y=40', 'x=' + x + ' y=' + y))
    await capture('integrated-saved')
    console.log('A native stage drag produced one reviewed, undoable source edit and preserved original bytes elsewhere.')
  })
}

export async function verifyLanguage({ project, filename, evidenceDirectory, withStudio, until, saveDocument }) {
  const directory = path.join(project, 'assets/script')
  await mkdir(directory, { recursive: true })
  await writeFile(path.join(directory, 'next.Ksn'), '*next\n[ch text="另一章"]\n[end]\n')
  const source = '\uFEFF; 同窗 🎬\r\n*start\n[set f.score 3]\r\n[call target=*reward]\n[call target=next.Ksn]\r\n[call target=*reward][end]\n*reward\r\n[ch text="奖励！"]\n[return]\r\n'
  await writeFile(filename, source)
  await withStudio('native-language', async ({ call, evaluate }) => {
    const ctrl = process.platform === 'darwin' ? 4 : 2
    const has = selector => evaluate('Boolean(document.querySelector(' + JSON.stringify(selector) + '))')
    async function key(key, code, windowsVirtualKeyCode, modifiers = 0) {
      for (const type of ['keyDown', 'keyUp']) await call('Input.dispatchKeyEvent', {
        type, key, code, windowsVirtualKeyCode, modifiers,
        ...(key === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}),
      })
    }
    const insert = text => call('Input.insertText', { text })
    async function go(line, column) {
      await key('g', 'KeyG', 71, ctrl)
      await until(() => has('.studio-quick-field input'), 'Go To Line input')
      await insert(line + ':' + column)
      await key('Enter', 'Enter', 13)
      await until(() => evaluate(`!document.querySelector('.studio-quick') && document.querySelector('.studio-status')?.innerText.includes('行 ${line}，列 ${column}')`), 'editor at ' + line + ':' + column)
    }
    const capture = async name => {
      const screenshot = await call('Page.captureScreenshot', { format: 'png' })
      await writeFile(path.join(evidenceDirectory, name + '.png'), Buffer.from(screenshot.data, 'base64'))
    }
    await go(4, 17)
    await key('F12', 'F12', 123)
    await until(() => evaluate(`document.querySelector('.studio-status')?.innerText.includes('行 7，')`), 'definition in the same file')
    await key('F2', 'F2', 113)
    await until(() => evaluate("document.activeElement.classList.contains('rename-input')"), 'rename input')
    await key('a', 'KeyA', 65, ctrl)
    await insert('bonus')
    await key('Enter', 'Enter', 13)
    await until(() => evaluate(`[...document.querySelectorAll('.view-line')].filter(line => line.textContent.includes('*bonus')).length >= 3`), 'declaration and both references updated')
    await saveDocument(evaluate, source.replaceAll('*reward', '*bonus'))
    await go(4, 16)
    await key('F12', 'F12', 123, 8)
    await until(() => has('.zone-widget-container .reference-zone-widget,.zone-widget .ref-tree,.zone-widget .monaco-list-row'), 'peek references')
    await capture('native-references')
    await key('Escape', 'Escape', 27)
    await go(10, 1)
    await insert('[c')
    await key(' ', 'Space', 32, 2)
    await until(() => evaluate(`[...document.querySelectorAll('.suggest-widget .monaco-list-row')].some(r => r.innerText.includes('ch'))`), 'KAG command completions')
    await capture('native-completion')
    await key('Escape', 'Escape', 27)
    await key('z', 'KeyZ', 90, ctrl)
    await until(async () => !await has('.studio-tab [aria-label=未保存]'), 'undo completion experiment')
    await go(10, 1)
    await insert('[eval exp="f.a = ("]')
    await until(() => has('[data-issues]:not([data-issues="0"])'), 'live syntax diagnostics')
    await key('M', 'KeyM', 77, ctrl | 8)
    await until(() => has('.kag-problems [data-severity=error]'), 'open marker in Problems')
    await capture('native-problems')
    // A composed input can use several undo stops. Select the invalid
    // final line explicitly and require the buffer to return to disk.
    await go(10, 1)
    await key('End', 'End', 35, 8)
    await key('Backspace', 'Backspace', 8)
    await until(async () => !await has('.studio-tab [aria-label=未保存]'), 'original clean source after repair')
    await until(() => has('[data-issues="0"]'), 'diagnostics cleared')
    await go(5, 16)
    await key('F12', 'F12', 123)
    await until(() => evaluate(`document.querySelector('.studio-status')?.innerText.includes('assets/script/next.Ksn') &&
      document.querySelector('.studio-editor')?.innerText.includes('另一章')`), 'cross-file definition opened in another tab')
    assert.equal(await readFile(filename, 'utf8'), source.replaceAll('*reward', '*bonus'))
    console.log('Studio completed native language navigation, rename, references, completions, diagnostics and Unicode save.')
  })
}
