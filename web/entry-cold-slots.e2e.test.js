// @vitest-environment jsdom
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { bootEntryPage, entryKey } from './test-support/main-entry-page.js'

let cleanup
beforeAll(async () => {
  cleanup = await bootEntryPage({savedSlot:63})
  await vi.waitFor(() => expect(document.getElementById('status').textContent).toMatch(/^parked: WAIT:/))
})
afterAll(() => cleanup?.())

it('a fresh real page lists and loads the previous player saved slot without a boot rejection', async () => {
  const saved = localStorage.getItem('caesura.save.63')
  expect(JSON.parse(saved).scene).toBe(entryKey)
  expect(document.getElementById('saves-count').textContent).toBe('1')
  expect(document.getElementById('saves-storage').textContent).toContain('1 slot')
  expect(document.getElementById('saves').textContent).toContain('scene ' + entryKey)
  expect(window.__caesuraErrors).toEqual([])
  const load = [...document.querySelectorAll('#saves button')].find(button => button.textContent === 'Load')
  expect(load).toBeDefined()
  load.click()
  await vi.waitFor(() => expect(document.getElementById('log').textContent).toMatch(/load result: (?:WAIT:|DONE)/))
  expect(localStorage.getItem('caesura.save.63')).toBe(saved)
  expect(window.__caesuraErrors).toEqual([])
})

it('protects a revised save even if the other tab preserved every displayed field', async () => {
  const key = 'caesura.save.62'
  const el = id => document.getElementById(id)
  const row = () => el('saves').querySelector('[data-load-slot="62"]').parentElement
  localStorage.setItem(key, localStorage.getItem('caesura.save.63'))
  const change = marker => {
    const saved = JSON.parse(localStorage.getItem(key))
    saved.state.otherTab = marker
    const revision = JSON.stringify(saved)
    localStorage.setItem(key, revision)
    return revision
  }
  el('refresh-slots').click()
  const revision = change('after listing')
  row().querySelector('button:last-child').click()
  expect(localStorage.getItem(key)).toBe(revision)
  expect(el('save-result').hasAttribute('data-error')).toBe(true)
  el('save-slot').value = '62'
  const newer = change('after refresh')
  el('save-now').click()
  await vi.waitFor(() => expect(el('save-result').textContent).toMatch(/save failed/i))
  expect(localStorage.getItem(key)).toBe(newer)
  row().querySelector('button:last-child').click()
  expect(localStorage.getItem(key)).toBeNull()
  expect(el('saves-count').textContent).toBe('1')
})

it('does not silently load a different revision from an old row or write an exponential slot number', async () => {
  const key = 'caesura.save.63'
  const el = id => document.getElementById(id)
  const bytes = localStorage.getItem(key)
  try {
    el('refresh-slots').click()
    const revised = JSON.parse(bytes)
    revised.state.otherTab = 'different progress'
    localStorage.setItem(key, JSON.stringify(revised))
    const before = el('stage').textContent
    el('saves').querySelector('[data-load-slot="63"]').click()
    await vi.waitFor(() => expect(el('status').textContent).toBe('load: ERR:slot-changed'))
    expect(el('stage').textContent).toBe(before)
    expect(el('save-result').hasAttribute('data-error')).toBe(true)
    el('save-slot').value = '1e0'
    el('save-now').click()
    expect(el('save-result').textContent).toMatch(/whole number/i)
    expect(localStorage.getItem('caesura.save.1')).toBeNull()
  } finally {
    localStorage.setItem(key, bytes)
    el('refresh-slots').click()
  }
})

it('requires confirmation before removing a damaged slot and rechecks the exact damaged bytes', () => {
  const key = 'caesura.save.42'
  const el = id => document.getElementById(id)
  const row = () => el('saves').querySelector('[data-load-slot="42"]')?.parentElement
  try {
    localStorage.setItem(key, '{damaged')
    el('refresh-slots').click()
    expect(row()?.textContent).toMatch(/damaged/i)
    expect(row().querySelector('[data-load-slot]').disabled).toBe(true)
    row().querySelector('button:last-child').click()
    expect(localStorage.getItem(key)).toBe('{damaged')
    localStorage.setItem(key, '{changed')
    row().querySelector('[role=alertdialog] button').click()
    expect(localStorage.getItem(key)).toBe('{changed')
    row().querySelector('button:last-child').click()
    row().querySelector('[role=alertdialog] button').click()
    expect(localStorage.getItem(key)).toBeNull()
    expect(row()).toBeUndefined()
  } finally {
    localStorage.removeItem(key)
    el('refresh-slots').click()
  }
})
