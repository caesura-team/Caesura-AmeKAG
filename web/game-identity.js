// Absence is the only legacy mode. A malformed identity must never route a
// new game into the shared save keys of an older player.
export function gameStoragePrefix(gameId) {
  if (gameId === undefined) return 'caesura.'
  if (typeof gameId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(gameId)) {
    throw new TypeError('Invalid gameId: expected a lowercase UUIDv4')
  }
  return 'caesura.game.' + gameId + '.'
}

export function readGameIdentity(page) {
  const read = field => {
    const tags = page.head.querySelectorAll('meta[name="caesura-game-' + field + '"]')
    if (tags.length > 1) throw new Error('Ambiguous gameId metadata')
    return tags[0]?.getAttribute('content')
  }
  const gameId = read('id')
  gameStoragePrefix(gameId)
  return Object.freeze({ gameId, name:read('name'), version:read('version'),
    language:gameId ? read('language') : undefined })
}
