// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { bootEntryPage, entryKey } from './test-support/main-entry-page.js'

it('refreshes the title menu when another page replaces the latest save before Continue', async () => {
  const story = ['[ch text="NEW_SESSION"]','[p]','[end]','; @caesura-ui-v1',
    '[ui_theme data=[=[{"schema":1,"title":"Station","systemMenu":true}]=]]'].join('\n')
  const close = await bootEntryPage({savedSlot:12, sceneSources:{[entryKey]:story}})
  const el = selector => document.querySelector(selector)
  try {
    await vi.waitFor(() => expect(el('dialog [data-theme-action=continue]')).toBeTruthy())
    const saved = JSON.parse(localStorage.getItem('caesura.save.12'))
    saved.state.newer = true
    localStorage.setItem('caesura.save.12', JSON.stringify(saved))
    el('dialog [data-theme-action=continue]').click()
    await vi.waitFor(() => expect(el('dialog [data-load-slot="12"]')).toBeTruthy())
    expect(el('#stage').textContent).not.toContain('NEW_SESSION')
    expect(el('#save-result').hasAttribute('data-error')).toBe(true)
    el('dialog [data-load-slot="12"]').click()
    await vi.waitFor(() => expect(el('#stage').textContent).toContain('NEW_SESSION'))
    expect(el('dialog')).toBeNull()
    expect(el('#save-result').textContent).toBe('')
    expect(el('#save-result').hasAttribute('data-error')).toBe(false)
  } finally { close() }
})
