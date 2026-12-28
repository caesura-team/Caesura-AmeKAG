// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { bootEntryPage } from './test-support/main-entry-page.js'

it('starts story.Ksn before legacy or insertion-order defaults when a bundle has no entry', async () => {
  const close = await bootEntryPage({ legacy: true, sceneSources: {
    '0': '[ch text="FIRST"]\n[end]',
    'story.ks': '[ch text="LEGACY"]\n[end]',
    'story.Ksn': '[ch text="KAG_NEO"]\n[end]',
  } })
  try {
    await vi.waitFor(() => expect(document.getElementById('status').textContent).toMatch(/^parked: WAIT:/))
    expect(document.getElementById('scene').value).toBe('story.Ksn')
    expect(document.getElementById('stage').textContent).toContain('KAG_NEO')
    expect(window.__caesuraErrors).toEqual([])
  } finally { close() }
})
