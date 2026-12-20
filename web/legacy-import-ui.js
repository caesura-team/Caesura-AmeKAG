import { prepareLegacyImport } from './legacy-import.js'

const copy = {
  en: {
    review:'Import old data…', title:'Import old saves and settings', target:'Check that the old data belongs to ',
    note:'We keep the original and a backup in this browser. Existing saves and settings stay unchanged. Each item can be imported once.',
    source:'Old data ', confirm:' I choose this game for the selected item.', submit:'Back up and import', cancel:'Cancel',
    choose:'Choose a save or settings', empty:'No old data found', settings:'Player settings', slot:'Slot ',
    storage:'Cannot read browser storage. Check site permissions and try again.',
    done:'Imported. The original and backup are still in this browser.', duplicate:'Already imported.',
    quota:'Not enough browser storage. Free space and retry. The original was kept.',
  },
  zh: {
    review:'导入旧数据…', title:'导入旧存档和设置', target:'请确认无作品标识的旧数据属于以下游戏。 ',
    note:'原件和备份会保留在当前浏览器中。每项只能导入一次，已有的存档和设置会保留。',
    source:'旧数据 ', confirm:' 确认将所选数据导入此游戏。', submit:'备份并导入', cancel:'取消',
    choose:'请选择存档或设置', empty:'未找到旧数据', settings:'玩家设置', slot:'存档位 ',
    storage:'无法读取浏览器存储，请检查站点权限后重试。',
    done:'已导入。原件和备份均保留在当前浏览器中。', duplicate:'已导入过此项。',
    quota:'浏览器存储空间不足，请腾出空间后重试。原件已保留。',
  },
  ja: {
    review:'旧データの取り込み…', title:'以前のセーブと設定の取り込み', target:'旧データがこの作品のものか確認してください。 ',
    note:'元のデータとバックアップはブラウザーに残ります。各項目は一度だけ取り込めます。既存のセーブと設定は保持されます。',
    source:'旧データ ', confirm:' 選択した項目をこの作品に取り込みます。', submit:'バックアップして取り込む', cancel:'キャンセル',
    choose:'セーブまたは設定を選択', empty:'旧データはありません', settings:'プレイヤー設定', slot:'スロット ',
    storage:'ブラウザーの保存領域を読み込めません。サイトの権限を確認してください。',
    done:'取り込みました。元のデータとバックアップはブラウザーに残ります。', duplicate:'取り込み済みです。',
    quota:'空き容量を増やしてからやり直してください。元のデータは保持されています。',
  },
}

export function bindLegacyImport(identity, onImported) {
  const {gameId, name, version} = identity
  if (!gameId) return
  const get = id => document.getElementById('legacy-' + id)
  const review = get('review'), panel = get('panel'), select = get('source')
  const confirm = get('confirm'), submit = get('import'), cancel = get('cancel'), status = get('status')
  let plan, words = copy.en
  review.hidden = false
  get('target').textContent = [name, version, gameId].filter(Boolean).join(' · ')

  function localize(language) {
    words = copy[language.split('-')[0]] ?? copy.en
    review.textContent = words.review
    panel.setAttribute('aria-label', words.title)
    const paragraphs = panel.querySelectorAll('p')
    paragraphs[0].replaceChildren(words.target, get('target'))
    paragraphs[1].textContent = words.note
    select.parentElement.firstChild.textContent = words.source
    confirm.nextSibling.textContent = words.confirm
    submit.textContent = words.submit
    cancel.textContent = words.cancel
  }

  function message(text, error = false) {
    status.toggleAttribute('data-error', error)
    status.textContent = text
  }
  function close() {
    plan = null
    panel.hidden = true
    review.disabled = false
    review.setAttribute('aria-expanded', 'false')
    review.focus()
  }
  function resetSelection() {
    confirm.checked = false
    confirm.disabled = !select.value
    submit.disabled = true
  }
  function show() {
    try { plan = prepareLegacyImport(gameId) }
    catch {
      message(words.storage, true)
      return
    }
    const placeholder = new Option(plan.items.length ? words.choose : words.empty, '')
    select.replaceChildren(placeholder)
    for (const {item, scene, savedAt, reason} of plan.items) {
      const label = item === 'player-settings' ? words.settings : words.slot + item.slice(5)
      const time = savedAt ? new Date(savedAt).toLocaleString() : ''
      const option = new Option([label, scene, time, reason].filter(Boolean).join(' · '), item)
      option.disabled = Boolean(reason)
      select.add(option)
    }
    resetSelection()
    review.disabled = true
    review.setAttribute('aria-expanded', 'true')
    panel.hidden = false
    select.focus()
  }
  review.addEventListener('click', () => { message(''); show() })
  select.addEventListener('change', resetSelection)
  confirm.addEventListener('change', () => { submit.disabled = !select.value || !confirm.checked })
  cancel.addEventListener('click', close)
  submit.addEventListener('click', async () => {
    const item = select.value
    if (!plan || !item || !confirm.checked || submit.disabled) return
    submit.disabled = cancel.disabled = confirm.disabled = select.disabled = true
    try {
      const result = await plan.commit({item, targetGameId:gameId, confirmed:true})
      close()
      if (result === 'imported') onImported(item)
      message(result === 'imported' ? words.done : words.duplicate)
    } catch (error) {
      close()
      message(error.name === 'QuotaExceededError'
        ? words.quota
        : error.message, true)
    } finally {
      cancel.disabled = select.disabled = false
    }
  })
  return localize
}
