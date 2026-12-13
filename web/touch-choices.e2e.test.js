// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { bootEntryPage } from './test-support/main-entry-page.js'

let cleanup
afterEach(() => {
  cleanup?.()
  vi.unstubAllGlobals()
})

it('uses current choice labels on touch screens and consumes a single tap only once', async () => {
  const media = { matches: true }
  vi.stubGlobal('matchMedia', query => query === '(pointer: coarse)' ? media : {matches:false})
  cleanup = await bootEntryPage({ entry:'menu.ks', sceneSources:{'menu.ks':[
    '[select]', '[sel target="*a" text="NORTH"]', '[sel target="*b" text="SOUTH"]',
    '[endselect]', '[end]', '*a', '[ch text="WRONG_BRANCH"]', '[end]',
    '*b', '[ch text="SOUTH_PAGE"]', '[ch text="NEXT_PAGE"]', '[end]',
  ].join('\n')} })
  const stage = document.getElementById('stage')
  const buttons = () => [...document.querySelectorAll('.touch-choices button')]
  await vi.waitFor(() => expect(buttons().map(b => b.textContent)).toEqual(['1. NORTH', '2. SOUTH']))
  const stale = buttons()[0]
  // The unscaled menu is the only active touch surface while visible.
  stage.getBoundingClientRect = () => ({left:0, top:0, width:1280, height:720})
  stage.dispatchEvent(new MouseEvent('click', {button:0,clientX:60,clientY:460}))
  await new Promise(resolve => setTimeout(resolve,50))
  expect(buttons()[0]).toBe(stale)
  media.matches = false
  await vi.waitFor(() => expect(buttons()).toHaveLength(0))
  media.matches = true
  await vi.waitFor(() => expect(buttons()).toHaveLength(2))
  stale.click()
  const keep = buttons()[1]
  keep.click()
  keep.click()
  await vi.waitFor(() => expect(stage.textContent).toContain('SOUTH_PAGE'))
  await vi.waitFor(() => expect(buttons()).toHaveLength(0))
  expect(stage.textContent).not.toContain('NEXT_PAGE')
  expect(stage.textContent).not.toContain('WRONG_BRANCH')
  expect(window.__caesuraErrors).toEqual([])
})
