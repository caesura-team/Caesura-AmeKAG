// @vitest-environment jsdom
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { bootEntryPage, entryKey } from './test-support/main-entry-page.js'

const gameId = '9e82fab3-f8e8-4cce-8ac7-74272f52290a'
const prefix = 'caesura.game.' + gameId + '.'
const get = id => document.getElementById(id)
const source = '[ch text="PREVIOUS_RUN"]\n[p]\n[ch text="NEXT_WAIT"]\n[end]'
const previousLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
let cleanup
beforeAll(async () => {
  document.head.innerHTML = '<meta name="caesura-game-id" content="' + gameId + '">' +
    '<meta name="caesura-game-name" content="Rain &amp; &lt;Snow&gt;">' +
    '<meta name="caesura-game-version" content="2.0">'
  Object.defineProperty(navigator, 'locks', {configurable:true, value:{request:async (_, task) => task()}})
  cleanup = await bootEntryPage({savedSlot:63, sceneSources:{[entryKey]:source}})
})
afterAll(() => {
  cleanup?.()
  if (previousLocks) Object.defineProperty(navigator, 'locks', previousLocks)
  else delete navigator.locks
})

function choose(item) {
  const select = get('legacy-source')
  select.value = item
  select.dispatchEvent(new Event('change'))
  expect(get('legacy-import').disabled).toBe(true)
  get('legacy-confirm').click()
  expect(get('legacy-import').disabled).toBe(false)
}

it('keeps an unassigned slot hidden until confirmed, restores it, and leaves it alone after deletion', async () => {
  await vi.waitFor(() => expect(get('status').textContent).toMatch(/^parked: WAIT:/))
  const original = localStorage.getItem('caesura.save.63')
  expect(JSON.parse(original).scene).toBe(entryKey)
  expect(get('saves-count').textContent).toBe('0')
  expect(localStorage.getItem(prefix + 'save.63')).toBeNull()
  expect(get('legacy-review').hidden).toBe(false)
  get('legacy-review').click()
  expect(get('legacy-target').textContent).toContain('Rain & <Snow>')
  expect(get('legacy-target').textContent).toContain(gameId)
  expect(get('legacy-source').textContent).toContain(entryKey)
  choose('save.63')
  get('legacy-cancel').click()
  expect(get('legacy-panel').hidden).toBe(true)
  expect(localStorage.length).toBe(1)
  get('legacy-review').click()
  expect(get('legacy-confirm').checked).toBe(false)
  choose('save.63')
  get('legacy-import').click()
  await vi.waitFor(() => expect(get('saves-count').textContent).toBe('1'))
  expect(localStorage.getItem(prefix + 'save.63')).toBe(original)
  const button = text => [...document.querySelectorAll('#saves button')].find(node => node.textContent === text)
  button('Load').click()
  await vi.waitFor(() => expect(get('status').textContent).toMatch(/^load: WAIT:/))
  expect(get('stage').textContent).toContain('PREVIOUS_RUN')
  button('Delete').click()
  expect(get('saves-count').textContent).toBe('0')
  expect(localStorage.getItem('caesura.save.63')).toBe(original)
  get('legacy-review').click()
  expect(get('legacy-source').querySelector('[value="save.63"]').disabled).toBe(true)
  get('legacy-cancel').click()
  expect(window.__caesuraErrors).toEqual([])
})

it('updates the live player settings after explicit import and never writes the old settings again', async () => {
  const original = JSON.stringify({textSpeed:42, volumes:{bgm:0.25}})
  localStorage.setItem('caesura.player-settings', original)
  get('legacy-review').click()
  choose('player-settings')
  get('legacy-import').click()
  await vi.waitFor(() => expect(get('settings-speed').value).toBe('42'))
  expect(get('settings-bgm').value).toBe('0.25')
  get('settings-speed').value = '33'
  get('settings-speed').dispatchEvent(new Event('input'))
  expect(JSON.parse(localStorage.getItem(prefix + 'player-settings')).textSpeed).toBe(33)
  expect(localStorage.getItem('caesura.player-settings')).toBe(original)
  expect(window.__caesuraErrors).toEqual([])
})
