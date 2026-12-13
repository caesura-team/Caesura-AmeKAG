// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { fitPlayerStage } from './stage-layout.js'

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

it('leaves an embedded player with its own authored surface unchanged', () => {
  const custom = document.createElement('div')
  custom.style.width = '1280px'
  custom.style.height = '720px'
  document.body.appendChild(custom)
  const before = custom.outerHTML
  expect(fitPlayerStage(custom)).toBeUndefined()
  expect(custom.outerHTML).toBe(before)
})

it('fits before the first frame and releases the fallback resize handler', () => {
  vi.stubGlobal('ResizeObserver', undefined)
  document.body.innerHTML = '<div id="stage-frame"><div id="stage"></div></div>'
  const stage = document.getElementById('stage')
  let width = 960
  stage.parentElement.getBoundingClientRect = () => ({width})
  const dispose = fitPlayerStage(stage)
  expect(stage.style.transform).toBe('scale(0.5)')
  width = 480
  window.dispatchEvent(new Event('resize'))
  expect(stage.style.transform).toBe('scale(0.25)')
  dispose()
  width = 960
  window.dispatchEvent(new Event('resize'))
  expect(stage.style.transform).toBe('scale(0.25)')
})
