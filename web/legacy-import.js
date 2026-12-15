import { gameStoragePrefix } from './game-identity.js'

const ITEMS = ['player-settings', ...Array.from({length:100}, (_, slot) => 'save.' + slot)]
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const messages = {
  invalid:'Invalid old data. The original was kept.',
  changed:'Old data changed since review or backup. Both versions were kept.',
  conflict:'This game already has data here. The destination exists and was kept.',
  claimed:'This item was assigned to another game.',
  damaged:'Unable to verify the previous backup. Both copies were kept.',
  'already-imported':'Already imported.',
}

function metadata(item, raw) {
  let value
  try { value = JSON.parse(raw) } catch { return null }
  if (!record(value)) return null
  if (item === 'player-settings') {
    return ['language', 'textSpeed', 'autoClick', 'skipMode', 'volumes'].some(key => Object.hasOwn(value, key))
      ? {} : null
  }
  if (!record(value.state) || typeof value.scene !== 'string' || !Number.isSafeInteger(value.token)) return null
  return {scene:value.scene, savedAt:Number(value.savedAt) || 0}
}

// The backup is also the origin-wide claim. A failed write can leave a
// verified pending copy. The same game can resume without overwriting a slot
// or making a second backup. A completed claim survives deletion of its slot.
function inspect(storage, gameId, row) {
  if (storage.getItem(row.source) !== row.raw) return 'changed'
  if (!row.info) return 'invalid'
  const copy = storage.getItem(row.backup)
  const current = storage.getItem(row.target)
  if (copy === null) return current === null ? 'ready' : 'conflict'
  let backup
  try { backup = JSON.parse(copy) } catch { return 'damaged' }
  if (backup?.schema !== 1 || !['pending', 'done'].includes(backup.state)) return 'damaged'
  if (backup.raw !== row.raw) return 'changed'
  if (backup.gameId !== gameId) return 'claimed'
  if (backup.state === 'done') return 'already-imported'
  return current === null || current === row.raw ? 'pending' : 'conflict'
}

function verifiedWrite(storage, key, data) {
  storage.setItem(key, data)
  if (storage.getItem(key) !== data) throw new Error('Could not verify saved data. The original was kept.')
}

export function prepareLegacyImport(gameId, {storage = globalThis.localStorage, locks = globalThis.navigator?.locks} = {}) {
  if (gameId === undefined) throw new TypeError('Choose a gameId before import')
  const prefix = gameStoragePrefix(gameId)
  const rows = new Map(), items = []
  for (const item of ITEMS) {
    const source = 'caesura.' + item
    const raw = storage.getItem(source)
    if (raw === null) continue
    const row = {source, raw, info:metadata(item, raw), target:prefix + item, backup:'caesura.legacy-import.v1.' + item}
    rows.set(item, row)
    const status = inspect(storage, gameId, row)
    items.push({item, ...row.info, status, reason:messages[status]})
  }

  async function commit({item, targetGameId, confirmed}) {
    if (confirmed !== true) return 'cancelled'
    if (targetGameId !== gameId) throw new Error('Choose this game as the import target.')
    const row = rows.get(item)
    if (!row) throw new Error('Choose a reviewed item.')
    if (!locks?.request) throw new Error('Import requires a browser with Web Locks on HTTPS or localhost.')
    return locks.request('caesura.legacy-import.' + item, () => {
      const status = inspect(storage, gameId, row)
      if (status === 'already-imported') return status
      if (messages[status]) throw new Error(messages[status])
      const backup = state => JSON.stringify({schema:1, gameId, raw:row.raw, state})
      if (status === 'ready') verifiedWrite(storage, row.backup, backup('pending'))
      if (inspect(storage, gameId, row) !== 'pending') throw new Error(messages.changed)
      if (storage.getItem(row.target) === null) verifiedWrite(storage, row.target, row.raw)
      if (storage.getItem(row.target) !== row.raw || inspect(storage, gameId, row) !== 'pending') {
        throw new Error('Could not verify the import. The original and backup were kept.')
      }
      verifiedWrite(storage, row.backup, backup('done'))
      return 'imported'
    })
  }
  return { gameId, items, commit }
}
