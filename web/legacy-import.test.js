// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { readGameIdentity } from './game-identity.js'
import { prepareLegacyImport } from './legacy-import.js'

const a = '9e82fab3-f8e8-4cce-8ac7-74272f52290a'
const b = '4a763df4-c5f7-4498-a9c1-0b50d38c668e'
const source = 'caesura.save.7'
const target = 'caesura.game.' + a + '.save.7'
const other = 'caesura.game.' + b + '.save.7'
const raw = JSON.stringify({state:{f:{value:'old'}}, scene:'story.ks', token:5, savedAt:1234})
const locks = { request:async (_, task) => task() }
const plan = (gameId = a, storage = localStorage) => prepareLegacyImport(gameId, {storage, locks})
const choice = { item:'save.7', targetGameId:a, confirmed:true }
const backupKey = () => Object.keys(localStorage).find(key => key !== source && key !== target)

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem(source, raw)
})

it('distinguishes absent, invalid and ambiguous identity metadata without consulting the URL', () => {
  const page = document.implementation.createHTMLDocument()
  expect(readGameIdentity(page).gameId).toBeUndefined()
  for (const invalid of ['<meta name="caesura-game-id">', '<meta name="caesura-game-id" content="">',
    '<meta name="caesura-game-id" content="a/b">',
    ('<meta name="caesura-game-id" content="' + a + '">').repeat(2)]) {
    page.head.innerHTML = invalid
    expect(() => readGameIdentity(page)).toThrow(/gameId/)
  }
  expect(() => prepareLegacyImport(undefined)).toThrow(/gameId/)
})

it('requires a reviewed item, the chosen game and an explicit confirmation, without exposing raw data', async () => {
  localStorage.setItem('caesura.save.100', raw)
  localStorage.setItem('unrelated', 'private')
  const review = plan()
  expect(review.items).toMatchObject([{item:'save.7', status:'ready', scene:'story.ks'}])
  expect(JSON.stringify(review)).not.toContain('old')
  expect(await review.commit({...choice, confirmed:false})).toBe('cancelled')
  expect(await review.commit({...choice, confirmed:1})).toBe('cancelled')
  await expect(review.commit({...choice, targetGameId:b})).rejects.toThrow(/target/)
  await expect(review.commit({...choice, item:'unrelated'})).rejects.toThrow(/item/)
  expect(localStorage.length).toBe(3)
  expect(localStorage.getItem(source)).toBe(raw)
})

it('backs up first and refuses replay into a second game, even after the first deletes its slot', async () => {
  const pendingOther = plan(b)
  const writes = []
  const storage = {getItem:key => localStorage.getItem(key), setItem(key, value) {
    if (key === target) expect(JSON.parse(localStorage.getItem(backupKey()))).toMatchObject({gameId:a, raw})
    writes.push(key)
    localStorage.setItem(key, value)
  }}
  const review = plan(a, storage)
  expect(await review.commit(choice)).toBe('imported')
  expect(localStorage.getItem(target)).toBe(raw)
  expect(localStorage.getItem(source)).toBe(raw)
  expect(JSON.parse(localStorage.getItem(backupKey()))).toMatchObject({gameId:a, raw})
  const count = writes.length
  expect(await review.commit(choice)).toBe('already-imported')
  expect(writes).toHaveLength(count)
  localStorage.removeItem(target)
  expect(await review.commit(choice)).toBe('already-imported')
  await expect(pendingOther.commit({...choice, targetGameId:b})).rejects.toThrow(/another game/)
  expect(localStorage.getItem(other)).toBeNull()
  expect(localStorage.getItem(target)).toBeNull()
  expect(localStorage.getItem(source)).toBe(raw)
})

it('checks source and destination again after acquiring the cross-tab lock', async () => {
  let release
  const wait = new Promise(resolve => { release = resolve })
  const review = prepareLegacyImport(a, {locks:{ request:async (_, task) => { await wait; return task() } }})
  const pending = review.commit(choice)
  localStorage.setItem(target, 'local save')
  release()
  await expect(pending).rejects.toThrow(/exists/)
  expect(localStorage.getItem(target)).toBe('local save')
  expect(localStorage.length).toBe(2)
  localStorage.removeItem(target)
  localStorage.setItem(source, raw + ' ')
  await expect(review.commit(choice)).rejects.toThrow(/changed/)
  expect(localStorage.length).toBe(1)
  expect(localStorage.getItem(source)).toBe(raw + ' ')
})

it.each(['backup', 'destination', 'receipt'])('leaves the old value and safely retries after quota failure at %s', async stage => {
  const storage = {getItem:key => localStorage.getItem(key), setItem:vi.fn((key, value) => {
    const part = key === target ? 'destination' : localStorage.getItem(key) === null ? 'backup' : 'receipt'
    if (part === stage) throw new DOMException('Quota exceeded', 'QuotaExceededError')
    localStorage.setItem(key, value)
  })}
  await expect(plan(a, storage).commit(choice)).rejects.toThrow(/storage|quota/i)
  expect(localStorage.getItem(source)).toBe(raw)
  if (stage !== 'receipt') expect(localStorage.getItem(target)).toBeNull()
  expect(await plan().commit(choice)).toBe('imported')
  expect(localStorage.getItem(target)).toBe(raw)
})

it.each(['backup', 'destination'])('reports a %s readback mismatch without deleting or rewriting foreign data', async stage => {
  const storage = {getItem:key => localStorage.getItem(key), setItem(key, value) {
    localStorage.setItem(key, (key === target) === (stage === 'destination') ? 'foreign' : value)
  }}
  await expect(plan(a, storage).commit(choice)).rejects.toThrow(/verify/)
  expect(localStorage.getItem(source)).toBe(raw)
  expect(localStorage.getItem(target)).toBe(stage === 'destination' ? 'foreign' : null)
  await expect(plan().commit(choice)).rejects.toThrow()
  expect(localStorage.getItem(source)).toBe(raw)
})

it('declines corrupt data and preserves both versions if a legacy player saves again', async () => {
  localStorage.setItem(source, '{')
  localStorage.setItem('caesura.player-settings', '{}')
  expect(plan().items.map(value => value.status)).toEqual(['invalid', 'invalid'])
  await expect(plan().commit(choice)).rejects.toThrow(/invalid/i)
  localStorage.removeItem('caesura.player-settings')
  localStorage.setItem(source, raw)
  await plan().commit(choice)
  localStorage.setItem(source, raw + ' ')
  await expect(plan().commit(choice)).rejects.toThrow(/changed/)
  expect(localStorage.getItem(target)).toBe(raw)
  expect(localStorage.getItem(source)).toBe(raw + ' ')
  expect(JSON.parse(localStorage.getItem(backupKey())).raw).toBe(raw)
})
