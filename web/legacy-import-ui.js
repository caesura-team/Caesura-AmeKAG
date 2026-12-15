import { prepareLegacyImport } from './legacy-import.js'

export function bindLegacyImport(identity, onImported) {
  const {gameId, name, version} = identity
  if (!gameId) return
  const get = id => document.getElementById('legacy-' + id)
  const review = get('review'), panel = get('panel'), select = get('source')
  const confirm = get('confirm'), submit = get('import'), cancel = get('cancel'), status = get('status')
  let plan
  review.hidden = false
  get('target').textContent = [name, version, gameId].filter(Boolean).join(' · ')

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
      message('Cannot read browser storage. Check site permissions and try again.', true)
      return
    }
    const placeholder = new Option(plan.items.length ? 'Choose a save or settings' : 'No old data found', '')
    select.replaceChildren(placeholder)
    for (const {item, scene, savedAt, reason} of plan.items) {
      const label = item === 'player-settings' ? 'Player settings' : 'Slot ' + item.slice(5)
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
      message(result === 'imported' ? 'Imported. The original and backup are still in this browser.' : 'Already imported.')
    } catch (error) {
      close()
      message(error.name === 'QuotaExceededError'
        ? 'Not enough browser storage. Free space and retry. The original was kept.'
        : error.message, true)
    } finally {
      cancel.disabled = select.disabled = false
    }
  })
}
