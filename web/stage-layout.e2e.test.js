// @vitest-environment jsdom
// The stock Web page must use the same coordinates as the native player
// and the Studio inspector. Supply layout measurements only, run real Lua.
import { afterEach, expect, it, vi } from 'vitest'
import { bootEntryPage } from './test-support/main-entry-page.js'

let cleanup
afterEach(() => {
  cleanup?.()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps the authoring canvas and a docked text box stable when a resized choice is clicked', async () => {
  let resize, observed
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback) { resize = callback }
    observe(node) { observed = node }
    disconnect() { observed = null }
  })
  // jsdom has no layout. Simulate the untransformed client metrics for #stage.
  for (const [metric, axis] of [['clientWidth','width'], ['clientHeight','height']]) {
    vi.spyOn(Element.prototype, metric, 'get').mockImplementation(function () {
      return this.id === 'stage' ? Number.parseInt(this.style[axis], 10) || 0 : 0
    })
  }
  cleanup = await bootEntryPage({entry:'start.ks',sceneSources:{'start.ks':[
    '[textbox dock_bottom=true h=180 visible=true]',
    '[select]', '[sel target="*a" text="GO_NORTH"]', '[sel target="*b" text="GO_SOUTH"]',
    '[endselect]', '[end]', '*a', '[ch text="NORTH_STOP"]', '[end]', '*b', '[ch text="SOUTH_STOP"]', '[end]',
  ].join('\n')}})
  const stage = document.getElementById('stage')
  await vi.waitFor(() => expect(stage.textContent).toContain('GO_SOUTH'))
  expect([stage.clientWidth, stage.clientHeight]).toEqual([1920,1080])
  expect(window.__caesuraLayoutRes).toEqual([1920,1080])
  expect(window.__caesuraCore.getLayer('_textbox')).toMatchObject({x:0, y:900, w:1920, h:180})
  expect(observed).toBe(stage.parentElement)
  const sized = width => resize([{target:observed, contentRect:{width,height:width * 9 / 16}}])
  sized(1280)
  expect(stage.style.transform).toBe('scale(' + 1280 / 1920 + ')')
  sized(0)
  expect(stage.style.transform).toBe('scale(' + 1280 / 1920 + ')')
  sized(672)
  expect(stage.style.transform).toBe('scale(0.35)')
  const bounds = {left:85,top:7,width:672,height:378}
  stage.getBoundingClientRect = () => bounds
  const option = [...stage.querySelectorAll('.caesura-message span')].find(span => span.textContent.includes('GO_SOUTH'))
  stage.dispatchEvent(new MouseEvent('click',{bubbles:true,button:0,
    clientX:bounds.left + (parseFloat(option.style.left) + 16) * 0.35,
    clientY:bounds.top + (parseFloat(option.style.top) + parseFloat(option.style.fontSize)/2) * 0.35}))
  await vi.waitFor(() => expect(stage.textContent).toContain('SOUTH_STOP'))
  expect(stage.textContent).not.toContain('NORTH_STOP')
  expect(window.__caesuraCore.getLayer('_textbox')).toMatchObject({y:900, w:1920, h:180})
  expect(window.__caesuraErrors).toEqual([])
  window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted:true}))
  expect(observed).toBe(stage.parentElement)
  window.dispatchEvent(new PageTransitionEvent('pagehide'))
  expect(observed).toBeNull()
})
