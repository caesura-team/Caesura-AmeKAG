// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { bootEntryPage, entryKey } from './test-support/main-entry-page.js'

it('boots and plays with site storage blocked, reports failures, and recovers without a reload', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const el = id => document.getElementById(id)
  let close
  try {
    close = await bootEntryPage({
      sceneSources:{[entryKey]:'[ch text="STILL_PLAYABLE"]\n[p]\n[end]'},
      beforeBoot() {
        localStorage.setItem('caesura.player-settings', JSON.stringify({language:'ja',volumes:{bgm:0.25}}))
        Object.defineProperty(globalThis, 'localStorage', {configurable:true, get() {
          throw new DOMException('Site data disabled', 'SecurityError')
        }})
      },
    })
    await vi.waitFor(() => expect(el('stage').textContent).toContain('STILL_PLAYABLE'))
    expect(el('saves').textContent).toMatch(/storage/i)
    el('save-slot').value = '7'
    el('save-now').click()
    await vi.waitFor(() => expect(el('save-result').textContent).toMatch(/save failed/i))
    expect(el('saves-count').textContent).toBe('0')
    el('settings-speed').value = '37'
    el('settings-speed').dispatchEvent(new Event('input'))
    expect(el('settings-speed').value).toBe('37')
    expect(el('settings-result').textContent).toMatch(/session/i)
    Object.defineProperty(globalThis, 'localStorage', original)
    expect(localStorage.length).toBe(1)
    expect(localStorage.getItem('caesura.save.7')).toBeNull()
    el('refresh-slots').click()
    el('save-now').click()
    await vi.waitFor(() => expect(el('saves-count').textContent).toBe('1'))
    expect(JSON.parse(localStorage.getItem('caesura.save.7')).scene).toBe(entryKey)
    el('settings-speed').value = '43'
    el('settings-speed').dispatchEvent(new Event('input'))
    expect(el('settings-result').textContent).toBe('')
    expect(JSON.parse(localStorage.getItem('caesura.player-settings'))).toMatchObject({
      textSpeed:43, language:'ja', volumes:{bgm:0.25},
    })
    el('settings-reset').click()
    expect(JSON.parse(localStorage.getItem('caesura.player-settings'))).toMatchObject({
      textSpeed:20, language:'en', volumes:{bgm:1},
    })
    expect(window.__caesuraErrors).toEqual([])
  } finally {
    Object.defineProperty(globalThis, 'localStorage', original)
    close?.()
  }
})
