// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { bootEntryPage } from './test-support/main-entry-page.js'
import { choiceSource,confirmSlotDelete } from './ui-theme.js'

let close
afterEach(() => {
  close?.()
  vi.unstubAllGlobals()
})

it('invalidates a stale choice after repaint and never deletes a revised slot', () => {
  const core = {uiTheme:{options:[{x:3,y:4,w:120,h:26,index:1,text:'wait'}]},draws:[]}
  const source = choiceSource(core), first = source.draws
  expect(source.draws).toBe(first)
  core.draws = []
  expect(source.draws).not.toBe(first)
  const slot = {slot:2,scene:'story.ks',token:5,savedAt:1}
  const player = {listSlots:() => [{...slot,savedAt:2}],deleteSlot:vi.fn()}
  const row = document.createElement('div')
  document.body.append(row)
  confirmSlotDelete(row,slot,player,vi.fn())
  row.querySelector('button').click()
  expect(player.deleteSlot).not.toHaveBeenCalled()
  row.remove()
})

it('uses the baked declaration for long touch rows, keyboard focus, saved slots and real settings', async () => {
  const coarse = {matches:true}
  vi.stubGlobal('matchMedia', query => query === '(pointer: coarse)' ? coarse : {matches:false})
  const second = '沿着海边去车站'.repeat(22)
  const theme = {schema:1, title:'旅人',panel:'#123456',scale:125}
  const body = [
    '[select]','[sel target=*a text="NO"]','[sel target=*b text="' + second + '"]','[endselect]',
    '*a','[ch text="WRONG_PAGE"]','[end]','*b','[ch text="RIGHT_PAGE"]','[p]','[end]',
    '; @caesura-ui-v1','[ui_theme data=[==[' + JSON.stringify(theme) + ']==]]',
  ].join('\n')
  close = await bootEntryPage({entry:'menu.ks',sceneSources:{'menu.ks':body}})
  const choices = () => [...document.querySelectorAll('.touch-choices button')]
  const stage = document.getElementById('stage')
  const wait = callback => vi.waitFor(callback,{timeout:5000})
  await wait(() => expect(choices().map(x => x.textContent)).toEqual(['1. NO','2. ' + second]))
  expect(document.querySelector('[data-theme-title]').textContent).toBe('旅人')
  choices()[1].click()
  await wait(() => expect(stage.textContent).toContain('RIGHT_PAGE'))
  expect(stage.textContent).not.toContain('WRONG_PAGE')
  document.querySelector('[data-theme-action=settings]').click()
  const speed = document.querySelector('[data-theme-page=settings] #settings-speed')
  speed.value = '52'
  speed.dispatchEvent(new Event('input',{bubbles:true}))
  document.querySelector('[data-theme-close]').click()
  expect(document.querySelector('.settings-bar #settings-speed').value).toBe('52')
  document.getElementById('save-slot').value = '4'
  document.getElementById('save-now').click()
  await wait(() => expect(document.querySelector('#saves .slot-num')?.textContent).toBe('04'))
  document.querySelector('#saves .save-entry button:last-child').click()
  document.querySelector('[data-theme-cancel-delete]').click()
  expect(document.querySelector('#saves .slot-num').textContent).toBe('04')
  coarse.matches = false
  document.getElementById('run').click()
  await wait(() => expect(stage.textContent).toContain('1. NO'))
  const key = value => document.dispatchEvent(new KeyboardEvent('keydown',{key:value,bubbles:true}))
  key('ArrowDown')
  expect(document.querySelector('[data-theme-choice-focus]')?.textContent).toContain('2. ')
  key('Enter')
  await wait(() => expect(stage.textContent).toContain('RIGHT_PAGE'))
  expect(stage.textContent).not.toContain('WRONG_PAGE')
  expect(window.__caesuraErrors).toEqual([])
},15000)
