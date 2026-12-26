// Headless callers can use volatile storage. A browser that denies site
// data must never report a successful save backed only by this page's RAM.
export function makeMemoryStorage() {
  const mem = new Map()
  return {
    get: key => mem.get(key) ?? null,
    set: (key, value) => { mem.set(key, String(value)); return true },
    del: key => mem.delete(key),
  }
}

export function makePlayerStorage() {
  if (typeof window === 'undefined') return makeMemoryStorage()
  // Accessing the property itself can throw. Resolve it again on each
  // operation so the player can retry after a site permission change.
  let readable = true
  return {
    get readable() { return readable },
    get(key) {
      try {
        const value = globalThis.localStorage.getItem(key)
        readable = true
        return value
      } catch {
        readable = false
        return null
      }
    },
    set(key, value) {
      try {
        const storage = globalThis.localStorage
        storage.setItem(key, value)
        return storage.getItem(key) === value
      } catch { return false }
    },
    del(key) {
      try {
        const storage = globalThis.localStorage
        storage.removeItem(key)
        return storage.getItem(key) === null
      } catch { return false }
    },
  }
}
