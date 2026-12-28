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
      if (theme.systemMenu !== undefined && typeof theme.systemMenu !== 'boolean') return
      if (theme.opening !== undefined && typeof theme.opening !== 'boolean') return
      if (theme.endings !== undefined && (!Array.isArray(theme.endings) || theme.endings.length > 256 ||
          theme.endings.some(item => typeof item?.name !== 'string' || typeof item.scene !== 'string'))) return
      if (theme.options.some((item,i) => !item || typeof item.text !== 'string' || item.index !== i + 1 ||
        ![item.x,item.y,item.w,item.h].every(n => Number.isFinite(n) && n >= 0 && n <= 65536))) return
      if (![theme.panel, theme.foreground, theme.accent, theme.muted].every(color =>
        typeof color === 'string' && /^#[\da-f]{6}$/i.test(color))) return
      core.uiTheme = theme
    } catch { /* A missing or damaged skin uses the ordinary controls. */ }
  })
}

const labels = {
  en: ['Title','New game','Settings','History','Save / Load','CG','Music','Chapters','Close','Cancel','Delete','Continue',
    'Quick menu','Endings','Back','Cannot load this slot. Choose another.','Load','Save Current','Refresh',
    'Language','Auto','Text speed','Music','Effects','Voice','Reset','No saves yet','Resume'],
  zh: ['标题','开始游戏','设置','历史','存读档','鉴赏','音乐','章节','关闭','取消','删除','继续',
    '快捷菜单','结局回忆','返回','无法读取此存档，请另选。','读档','保存当前进度','刷新',
    '语言','自动','文字速度','音乐','音效','语音','重置','暂无存档','继续阅读'],
  ja: ['タイトル','最初から','設定','履歴','セーブ・ロード','鑑賞','音楽','章','閉じる','キャンセル','削除','続ける',
    'クイックメニュー','回想','戻る','読み込めません。別のデータを選んでください。','ロード','現在の進行を保存','更新',
    '言語','自動','文字速度','音楽','効果音','音声','リセット','セーブデータなし','ゲームに戻る'],
}
const surfaces = ['title','start','settings','history','saves','cg','music','chapters','close','cancel','delete','continue','quick','endings']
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
  '.story-theme dialog[data-theme-page=title] {width:min(80vw,28em)}',
  '.story-theme dialog[data-theme-page=title] img {max-height:26vh;margin:auto}',
  '.story-theme dialog button {min-height:2.4em;white-space:normal}',
  '.story-theme dialog :is(.backlog-title,.slot-meta,.backlog-entry,.bl-line,.slot-num){color:inherit}',
  '.story-theme dialog :is(.backlog-entry,.save-entry,.settings-bar){background:transparent}',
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

export function attachUiTheme(stage,core,choose,assets = [],player = {}) {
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
  let theme,words,focus,currentDialog,previousNode,pending = false,index = 0,finished = false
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
    for (const media of dialog.querySelectorAll('audio')) {
      if (!media.paused) media.pause()
      media.removeAttribute('src')
    }
    restore?.()
    if (dialog.open && typeof dialog.close === 'function') dialog.close()
    dialog.remove()
    focusBefore?.focus?.()
  }
  function action(name) {
    const empty = ['cg','music','chapters','endings'].includes(name) && !theme[name]?.length
    const button = makeButton(words[surfaces.indexOf(name)],() => open(name,currentDialog?.name),empty)
    button.dataset.themeAction = name
    return button
  }
  function play(scene) {
    dismiss()
    finished=false
    if (player.start) void player.start(scene)
    else doc.getElementById('run')?.click()
  }
  function localize(dialog,name) {
    const set = (id,caption) => {
      const button=dialog.querySelector('#'+id)
      if (button) button.textContent=caption
    }
    if (name === 'settings') {
      for (const [i,label] of [...dialog.querySelectorAll('.settings-bar label')].entries()) {
        if (i<6 && label.firstChild?.nodeType===3) label.firstChild.textContent=words[19+i]+' '
      }
      set('settings-reset',words[25])
    } else if (name === 'saves') {
      set('save-now',words[17])
      set('refresh-slots',words[18])
      for (const button of dialog.querySelectorAll('[data-load-slot]')) {
        button.textContent=words[16]
        if (button.nextElementSibling) button.nextElementSibling.textContent=words[10]
      }
      const none = dialog.querySelector('.save-entry .slot-meta:only-child')
      if (none) none.textContent=words[26]
    }
    const count=dialog.querySelector('.backlog-title')
    if (count?.firstChild?.nodeType===3) count.firstChild.textContent=words[surfaces.indexOf(name)]+' ('
  }
  function open(name,parent) {
    dismiss()
    words=language()
    if (name === 'start') { play(); return }
    const dialog = create('dialog')
    dialog.dataset.themePage = name
    const atStart = (theme.opening || finished) && name==='title'
    const back=() => {
      if (parent) open(parent)
      else if (!atStart) dismiss()
    }
    const close = makeButton(parent ? words[14] : words[8],back)
    close.dataset.themeClose = ''
    const heading = create('strong',name === 'title' && theme.title ? theme.title : words[surfaces.indexOf(name)])
    dialog.setAttribute('aria-label',heading.textContent)
    dialog.append(heading)
    currentDialog = {dialog,name,parent,focusBefore:doc.activeElement}
    if (sections[name]) {
      // Move the original controls, including their player-owned listeners
      // and slot IDs. There is exactly one settings and save state.
      if (name === 'saves') player.refreshSlots?.()
      const host = doc.querySelector(sections[name])
      if (host) {
        const mark = doc.createComment(name)
        host.before(mark)
        dialog.append(host)
        const save = host.querySelector('#save-now')
        const wasDisabled=save?.disabled
        if (save && (theme.opening || finished || theme.options.length)) save.disabled=true
        currentDialog.restore = () => {
          if (save) save.disabled=wasDisabled
          mark.replaceWith(host)
        }
        localize(dialog,name)
      }
    } else if (name === 'title') {
      const image = resource(doc,theme.image,'cg')
      if (image) { const art = create('img'); art.src = image; art.alt = ''; dialog.append(art) }
      dialog.append(action('start'))
      if (atStart) {
        const latest=player.slots?.().sort((a,b) => b.savedAt-a.savedAt)[0]
        const resume=makeButton(words[11],async () => {
          if (!player.resume || await player.resume(latest) === 'ERR:slot-changed') {
            if (currentDialog?.dialog === dialog) open('saves','title')
          }
        },!latest)
        resume.dataset.themeAction='continue'
        dialog.append(resume)
      } else dialog.append(makeButton(words[27],dismiss))
      for (const key of ['saves','settings','endings','cg','music','chapters']) dialog.append(action(key))
    } else if (name === 'quick') {
      dialog.append(makeButton(words[27],dismiss))
      for (const key of ['history','saves','settings','endings','cg','music','chapters','title']) dialog.append(action(key))
    } else if (name === 'endings') {
      const options=[...(doc.getElementById('scene')?.options ?? [])]
      for (const ending of theme.endings ?? []) {
        const scene=options.find(o => o.value===ending.scene || 'assets/script/'+o.value===ending.scene)
        dialog.append(makeButton(ending.name,() => {
          if (scene?.isConnected) play(scene.value)
        },!scene))
      }
    } else if (name === 'chapters') {
      const select = doc.getElementById('scene')
      for (const option of select?.options ?? []) {
        const key = option.value
        const available = theme.chapters.some(path => path === key || path === 'assets/script/' + key)
        dialog.append(makeButton(option.textContent,() => {
          if (!option.isConnected || !available) return
          select.value = key
          play(key)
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
    if (!atStart) dialog.append(close)
    controls.append(dialog)
    dialog.addEventListener('cancel',event => { event.preventDefault(); back() })
    if (typeof dialog.showModal === 'function') dialog.showModal()
    else dialog.setAttribute('open','')
    const first=dialog.querySelector('button:not(:disabled)')
    if (atStart || name==='quick') first?.focus()
    else close.focus()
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
    if (theme?.systemMenu && !currentDialog && !event.defaultPrevented && !event.repeat &&
        !event.isComposing && !theme.opening && event.key==='Escape') {
      event.preventDefault()
      open('quick')
      return
    }
    if (!theme || theme !== core.uiTheme || !frame.isConnected || currentDialog || event.defaultPrevented || event.repeat ||
        event.altKey || event.metaKey || event.ctrlKey || event.target?.closest?.('input,select,button,a,textarea,[contenteditable]')) return
    const n = theme.options.length
    if (theme.systemMenu && !n && !pending && !event.isComposing && event.key==='Enter') {
      event.preventDefault()
      pending=true
      Promise.resolve(choose(null)).finally(() => { pending=false })
      return
    }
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
    get active() { return !!currentDialog },
    finished() {
      if (!core.uiTheme?.systemMenu) return
      finished=true
      this.sync()
      open('title')
    },
    slotsChanged() {
      if (currentDialog?.name==='saves') localize(currentDialog.dialog,'saves')
    },
    loaded(out) {
      if (!currentDialog) return
      if (!String(out).startsWith('ERR:')) { finished=false;dismiss();return }
      const dialog=currentDialog.dialog
      const error=dialog.querySelector('[role=alert]') ?? create('span')
      error.setAttribute('role','alert')
      error.textContent=words[15]
      dialog.prepend(error)
    },
    sync() {
      const next = core.uiTheme, translated = language()
      if (next !== theme || translated !== words) {
        if (currentDialog && next) {
          if (translated!==words) {
            const {name,parent}=currentDialog
            open(name,parent)
            for (const button of controls.querySelectorAll(':scope > [data-theme-action]')) {
              button.textContent=words[surfaces.indexOf(button.dataset.themeAction)]
            }
          }
          return
        }
        dismiss()
        theme = next; words = translated; index = 0
        controls.remove()
        if (player.packaged) doc.body.classList.toggle('story-player', Boolean(theme?.systemMenu))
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
        const links=theme.systemMenu ? ['quick','title','settings','history','saves','endings','cg','music','chapters']
          : ['title','settings','history','saves','cg','music','chapters']
        for (const name of links) controls.append(action(name))
        frame.before(controls)
        highlight()
        if (theme.opening) open('title')
      }
      const first = stage.querySelector?.('.caesura-choice')
      if (theme && first && first !== previousNode) { previousNode = first; highlight() }
    },
    destroy() {
      dismiss()
      controls.remove()
      if (player.packaged) doc.body.classList.remove('story-player')
      doc.removeEventListener('keydown',keydown)
    },
  }
}

export function confirmSlotDelete(row,slot,player,afterDelete) {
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
    const current = player.listSlots({includeDamaged:true}).find(item => item.slot === slot.slot)
    afterDelete(Boolean(current && JSON.stringify(current) === identity && player.deleteSlot(slot.slot, slot)))
  }
  panel.append(confirm,cancel)
  row.append(panel)
  cancel.focus()
}
