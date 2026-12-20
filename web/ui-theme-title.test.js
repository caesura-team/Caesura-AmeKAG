// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { bootEntryPage } from './test-support/main-entry-page.js'

let close
afterEach(() => {
  close?.()
  vi.unstubAllGlobals()
})

it('parks the compiled story at an opt-in title before the first command, then exposes live player pages', async () => {
  const theme = {schema:1, title:'Departure', systemMenu:true}
  const body = [
    '[unlock type=cg id="assets/bg/shore.png"]','[unlock type=music id="assets/bgm/station.wav"]',
    '[ending id="shore" name="Station ending"]','[ch text="START_AFTER_TITLE"]','[p]','[end]',
    '; @caesura-ui-v1','[ui_theme data=[==['+JSON.stringify(theme)+']==]]',
  ].join('\n')
  close = await bootEntryPage({entry:'menu.ks',sceneSources:{'menu.ks':body}})
  const wait = callback => vi.waitFor(callback,{timeout:3500})
  const el = selector => document.querySelector(selector)
  const hit = key => el('[data-theme-page] [data-theme-action='+key+']').click()
  await wait(() => expect(el('[data-theme-page=title]')).toBeTruthy())
  expect(el('#stage').textContent).not.toContain('START_AFTER_TITLE')
  expect(el('#status').textContent).toBe('parked: TITLE')
  expect(el('[data-theme-page=title] [data-theme-action=cg]').disabled).toBe(true)
  hit('settings')
  expect(el('[data-theme-page=settings] #settings-speed')).toBeTruthy()
  el('[data-theme-close]').click()
  hit('start')
  await wait(() => expect(el('#stage').textContent).toContain('START_AFTER_TITLE'))
  expect(el('[data-theme-page=title]')).toBeFalsy()
  el('[data-theme-action=quick]').click()
  hit('cg')
  expect(el('[data-theme-page=cg] img').src).toContain('assets/bg/shore.png')
  el('[data-theme-close]').click()
  hit('music')
  expect(el('[data-theme-page=music] audio').src).toContain('assets/bgm/station.wav')
  el('[data-theme-close]').click()
  hit('endings')
  expect(el('[data-theme-page=endings]').textContent).toContain('Station ending')
  el('[data-theme-close]').click()
  el('[data-theme-close]').click()
  document.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))
  await wait(() => expect(el('#status').textContent).toMatch(/^advance: WAIT/))
  document.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))
  await wait(() => expect(el('[data-theme-page=title]')).toBeTruthy())
  expect(el('[data-theme-page=title] [data-theme-action=endings]').disabled).toBe(false)
  hit('endings')
  el('[data-theme-page=endings] button').click()
  await wait(() => expect(el('#status').textContent).toMatch(/^parked: WAIT/))
  expect(window.__caesuraErrors).toEqual([])
},15000)
