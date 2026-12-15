// Only display data is accepted from Lua. The browser owns all controls.
export async function installUiTheme(lua, core) {
  let previous
  lua.global.set('__CAESURA_UI_THEME', serialized => {
    if (serialized === previous) return
    previous = serialized
    core.uiTheme = null
    if (typeof serialized !== 'string' || serialized.length > 1024 * 1024) return
    try {
      const theme = JSON.parse(serialized)
      if (theme?.schema !== 1 || !Array.isArray(theme.options)) return
      if (typeof theme.title !== 'string' || !Number.isInteger(theme.scale) || theme.scale < 75 || theme.scale > 175) return
      if (![theme.music,theme.cg,theme.chapters].every(list =>
        Array.isArray(list) && list.length <= 256 && list.every(name => typeof name === 'string'))) return
      if (theme.options.some((item,i) => !item || typeof item.text !== 'string' || item.index !== i + 1 ||
        ![item.x,item.y,item.w,item.h].every(n => Number.isFinite(n) && n >= 0 && n <= 65536))) return
      if (![theme.panel, theme.foreground, theme.accent, theme.muted].every(color =>
        typeof color === 'string' && /^#[\da-f]{6}$/i.test(color))) return
      core.uiTheme = theme
    } catch { /* A missing or damaged skin uses the ordinary controls. */ }
  })
}

const labels = {
  en: ['Title','Story','Settings','History','Save / Load','CG','Music','Chapters','Close','Cancel','Delete','Continue'],
  zh: ['标题','开始游戏','设置','历史','存读档','鉴赏','音乐','章节','关闭','取消','删除','继续'],
  ja: ['タイトル','最初から','設定','履歴','セーブ・ロード','鑑賞','音楽','章','閉じる','キャンセル','削除','続ける'],
}
const surfaces = ['title','start','settings','history','saves','cg','music','chapters']
const sections = { settings:'.settings-bar', history:'.backlog-wrap', saves:'.saves-wrap' }
const sheet = [
  '.story-theme {display:flex; flex-wrap:wrap; align-items:center; gap:.5em; padding:.7em; border-radius:.7em; margin:.6em auto;',
  ' background:var(--story-panel);color:var(--story-text);max-width:1100px;font-size:var(--story-size)}',
  '.story-theme strong {margin-right:auto;overflow-wrap:anywhere}',
  '.story-theme button,.story-theme dialog {background:var(--story-panel);color:var(--story-text);font:inherit;',
  ' border:1px solid currentColor;border-radius:.55em;padding:.35em .7em}',
  '.story-theme button:is(:hover,:focus-visible):enabled {color:var(--story-accent);outline:2px solid currentColor}',
  '.story-theme button:disabled {opacity:.55;cursor:default}',
  '.story-theme dialog {max-width:min(90vw,850px);max-height:82vh;overflow:auto;padding:1em;overflow-wrap:anywhere}',
  '.story-theme dialog::backdrop {background:rgb(0 0 0/.65)}',
  '.story-theme dialog[open] {display:grid;grid-template-columns:minmax(0,1fr);gap:.65em}',
  '.story-theme dialog img,.story-theme dialog audio {max-width:100%;max-height:52vh}',
  '.story-theme [data-theme-choice-focus] {max-width:22em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--story-accent)}',
  '.story-theme .controls {display:flex;flex-wrap:wrap;gap:.8em}',
].join('')

// Build media URLs only below the packaged assets directory. Unlock records
// that are IDs rather than filenames remain visible as names, not requests.
function resource(doc, name, kind) {
  const pattern = kind === 'music' ? /^assets\/bgm\/.+\.(ogg|wav|mp3|flac)$/i : /^assets\/(bg|fg|cg)\/.+\.(png|jpe?g)$/i
  if (typeof name !== 'string' || !pattern.test(name) || /[:\\\u0000-\u001f]/.test(name) ||
      name.split('/').some(part => !part || part === '..' || part === '.')) return
  return new URL(name.split('/').map(encodeURIComponent).join('/'),doc.baseURI).href
}

// Keep touch and keyboard controls tied to the actual logical hit boxes.
// Wrapped lines are draws, not separate options. The identity of each list
// must remain stable between frames for createTouchChoices' stale-tap guard.
export function choiceSource(core) {
  let previous,draws,rows
  return { get draws() {
    const options = core.uiTheme?.options
    if (!options?.length) return core.draws
    if (previous !== options || draws !== core.draws) {
      draws = core.draws
      previous = options
      rows = options.map(item => ({choice:true,t:item.index + '. ' + item.text,
        x:item.x + item.w/2,y:item.y + item.h/2}))
    }
    return rows
  }}
}

export function attachUiTheme(stage,core,choose,assets = []) {
  const frame = stage?.parentElement, doc = stage?.ownerDocument
  if (frame?.id !== 'stage-frame' || !doc || typeof frame.before !== 'function') return
  const create = (tag,text) => {
    const element = doc.createElement(tag)
    if (text !== undefined) element.textContent = text
    return element
  }
  const language = () => labels[doc.getElementById('settings-lang')?.value?.split('-')[0]] ?? labels.en
  const controls = create('nav')
  controls.className = 'story-theme'
  const touch = choiceSource(core)
  let theme,words,focus,currentDialog,previousNode,pending = false,index = 0
  const makeButton = (caption,handler,disabled=false) => {
    const button = create('button',caption)
    button.type = 'button'
    button.disabled = disabled
    button.addEventListener('click',() => {
      if (button.isConnected && !button.disabled) handler()
    })
    return button
  }
  function dismiss() {
    if (!currentDialog) return
    const {dialog,restore,focusBefore} = currentDialog
    currentDialog = undefined
    restore?.()
    if (dialog.open && typeof dialog.close === 'function') dialog.close()
    dialog.remove()
    focusBefore?.focus?.()
  }
  function action(name) {
    const empty = ['cg','music','chapters'].includes(name) && !theme[name]?.length
    const button = makeButton(words[surfaces.indexOf(name)],() => open(name),empty)
    button.dataset.themeAction = name
    return button
  }
  function open(name) {
    dismiss()
    if (name === 'start') { doc.getElementById('run')?.click(); return }
    const dialog = create('dialog')
    dialog.dataset.themePage = name
    const close = makeButton(words[8],dismiss)
    close.dataset.themeClose = ''
    const heading = create('strong',name === 'title' && theme.title ? theme.title : words[surfaces.indexOf(name)])
    dialog.setAttribute('aria-label',heading.textContent)
    dialog.append(heading)
    currentDialog = {dialog,focusBefore:doc.activeElement}
    if (sections[name]) {
      // Move the original controls, including their player-owned listeners
      // and slot IDs. There is exactly one settings and save state.
      const host = doc.querySelector(sections[name])
      if (host) {
        const mark = doc.createComment(name)
        host.before(mark)
        dialog.append(host)
        currentDialog.restore = () => mark.replaceWith(host)
      }
    } else if (name === 'title') {
      const image = resource(doc,theme.image,'cg')
      if (image) { const art = create('img'); art.src = image; art.alt = ''; dialog.append(art) }
      dialog.append(makeButton(words[11],dismiss))
      for (const key of ['start','saves','settings','cg','music','chapters']) dialog.append(action(key))
    } else if (name === 'chapters') {
      const select = doc.getElementById('scene')
      for (const option of select?.options ?? []) {
        const key = option.value
        const available = theme.chapters.some(path => path === key || path === 'assets/script/' + key)
        dialog.append(makeButton(option.textContent,() => {
          if (!option.isConnected || !available) return
          select.value = key
          open('start')
        },!available))
      }
    } else {
      for (const value of theme[name] ?? []) {
        // Native unlock keys are usually filename stems. Never guess when
        // two files in the shipped bundle use the same key.
        const matching = Array.isArray(assets) ? assets.filter(path =>
          resource(doc,path,name) && path.split('/').at(-1).replace(/\.[^.]+$/,'') === value) : []
        const src = resource(doc,value,name) || (matching.length === 1 && resource(doc,matching[0],name))
        dialog.append(create('span',value))
        if (!src) continue
        const media = create(name === 'cg' ? 'img' : 'audio')
        if (name === 'cg') { media.alt = value; media.loading = 'lazy' }
        else { media.controls = true; media.preload = 'none' }
        media.src = src
        dialog.append(media)
      }
    }
    dialog.append(close)
    controls.append(dialog)
    dialog.addEventListener('cancel',event => { event.preventDefault(); dismiss() })
    if (typeof dialog.showModal === 'function') dialog.showModal()
    else dialog.setAttribute('open','')
    close.focus()
  }
  function highlight() {
    const selected = theme?.options[index]
    focus.textContent = selected ? selected.index + '. ' + selected.text : ''
    focus.hidden = !selected
    for (const line of stage.querySelectorAll('.caesura-choice')) {
      const y = parseFloat(line.style.top)
      line.style.outline = selected && y >= selected.y && y < selected.y + selected.h ?
        '2px solid ' + theme.accent : ''
    }
  }
  function keydown(event) {
    if (!theme || theme !== core.uiTheme || !frame.isConnected || currentDialog || event.defaultPrevented || event.repeat ||
        event.altKey || event.metaKey || event.ctrlKey || event.target?.closest?.('input,select,button,a,textarea,[contenteditable]')) return
    const n = theme.options.length
    if (!n || pending || !['ArrowUp','ArrowDown','Enter',' '].includes(event.key)) return
    event.preventDefault()
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      index = (index + n + (event.key === 'ArrowUp' ? -1 : 1)) % n
      highlight()
    } else {
      const point = touch.draws[index]
      pending = true
      Promise.resolve(choose({x:point.x,y:point.y})).finally(() => { pending = false })
    }
  }
  doc.addEventListener('keydown',keydown)
  return {
    touch,
    sync() {
      const next = core.uiTheme, translated = language()
      if (next !== theme || translated !== words) {
        if (currentDialog && next) return
        dismiss()
        theme = next; words = translated; index = 0
        controls.remove()
        if (!theme) return
        controls.style.setProperty('--story-panel',theme.panel)
        controls.style.setProperty('--story-text',theme.foreground)
        controls.style.setProperty('--story-accent',theme.accent)
        controls.style.setProperty('--story-size',String(theme.scale) + '%')
        const title = create('strong',theme.title || words[0])
        title.dataset.themeTitle = ''
        focus = create('span')
        focus.dataset.themeChoiceFocus = ''
        focus.setAttribute('aria-live','polite')
        controls.replaceChildren(create('style',sheet),title,focus)
        for (const name of ['title','settings','history','saves','cg','music','chapters']) controls.append(action(name))
        frame.before(controls)
        highlight()
      }
      const first = stage.querySelector?.('.caesura-choice')
      if (theme && first && first !== previousNode) { previousNode = first; highlight() }
    },
    destroy() {
      dismiss()
      controls.remove()
      doc.removeEventListener('keydown',keydown)
    },
  }
}

export function confirmSlotDelete(row,slot,player,refresh) {
  const doc = row.ownerDocument
  const words = labels[doc.getElementById('settings-lang')?.value?.split('-')[0]] ?? labels.en
  const identity = JSON.stringify(slot)
  if (row.querySelector('[data-theme-confirm-delete]')) return
  const panel = doc.createElement('div')
  panel.dataset.themeConfirmDelete = ''
  panel.setAttribute('role','alertdialog')
  const confirm = doc.createElement('button'), cancel = doc.createElement('button')
  confirm.type = cancel.type = 'button'
  confirm.textContent = words[10] + ' #' + slot.slot
  cancel.textContent = words[9]
  cancel.dataset.themeCancelDelete = ''
  cancel.onclick = () => panel.remove()
  confirm.onclick = () => {
    if (!panel.isConnected) return
    const current = player.listSlots().find(item => item.slot === slot.slot)
    if (current && JSON.stringify(current) === identity) player.deleteSlot(slot.slot)
    refresh()
  }
  panel.append(confirm,cancel)
  row.append(panel)
  cancel.focus()
}
