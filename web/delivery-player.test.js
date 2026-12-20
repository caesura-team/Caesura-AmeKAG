// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { bootEntryPage } from './test-support/main-entry-page.js'
import { createPlayerSettings, makeMemoryStorage } from './player-settings.js'

const gameId = 'add8dcad-bab4-4f0b-8686-667adc876cb4'

it('loads the authored language for a new game without replacing a player preference', () => {
  const storage = makeMemoryStorage()
  const open = () => createPlayerSettings({ storage, gameId, defaultLanguage:'zh' })
  const first = open()
  expect(first.load().language).toBe('zh')
  expect(first.set('language', 'ja')).toBe(true)
  const second = open()
  expect(second.load().language).toBe('ja')
  expect(second.reset().language).toBe('zh')
  expect(createPlayerSettings({ storage }).load().language).toBe('en')
  expect(createPlayerSettings({ gameId, defaultLanguage:'unavailable' }).load().language).toBe('en')
})

it('presents a packaged title and gives the menu the original settings and save controls', async () => {
  document.head.innerHTML = '<meta name="caesura-game-id" content="' + gameId + '">' +
    '<meta name="caesura-game-language" content="zh">'
  const story = ['*start','[ch text="开场"]','[p]','[end]','; @caesura-ui-v1',
    '[ui_theme data=[=[{"schema":1,"title":"雨","systemMenu":true}]=]]'].join('\n')
  const close = await bootEntryPage({entry:'story.ks',sceneSources:{'story.ks':story}})
  const el = selector => document.querySelector(selector)
  try {
    await vi.waitFor(() => expect(el('[data-theme-page=title]')).toBeTruthy(), {timeout:4500})
    expect(el('[data-theme-action=start]').textContent).toBe('开始游戏')
    expect(document.body.classList.contains('story-player')).toBe(true)
    const lang = el('#settings-lang'), slot = el('#save-slot')
    expect(lang.value).toBe('zh')
    el('dialog [data-theme-action=settings]').click()
    expect(el('dialog #settings-lang')).toBe(lang)
    el('[data-theme-close]').click()
    el('dialog [data-theme-action=start]').click()
    await vi.waitFor(() => expect(el('#stage').textContent).toContain('开场'), {timeout:4500})
    el('[data-theme-action=quick]').click()
    el('dialog [data-theme-action=saves]').click()
    expect(el('dialog #save-slot')).toBe(slot)
    expect(el('dialog #save-now').disabled).toBe(false)
    slot.value = '121'
    el('#save-now').click()
    expect(el('#save-result')?.textContent).toContain('0')
    expect(el('#legacy-review').textContent).toContain('导入')
    el('#legacy-review').click()
    expect(el('#legacy-source').textContent).toContain('未找到旧数据')
    el('#legacy-cancel').click()
    slot.value = ''
    el('#save-now').click()
    expect(el('#save-result').hasAttribute('data-error')).toBe(true)
    expect(localStorage.getItem('caesura.game.' + gameId + '.save.0')).toBeNull()
    slot.value = '7'
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('storage full', 'QuotaExceededError')
    })
    el('#save-now').click()
    await vi.waitFor(() => expect(el('#save-result')?.textContent).toContain('保存失败'))
    expect(el('#saves-count').textContent).toBe('0')
    full.mockRestore()
    el('#save-now').click()
    await vi.waitFor(() => expect(el('#saves-count').textContent).toBe('1'))
    expect(el('#save-result').hasAttribute('data-error')).toBe(false)
    expect(el('#save-result').textContent).toContain('7')
    el('[data-theme-close]').click()
    el('[data-theme-close]').click()
    // One physical selection can be followed by Enter while the scene loads.
    // Do not dispatch a second advance or replace the first result with busy.
    el('#advance').click()
    document.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))
    await vi.waitFor(() => expect(el('#status').textContent).toMatch(/^advance: WAIT/))
    expect(el('#log').textContent).not.toContain('ERR:player-busy')
  } finally {
    vi.restoreAllMocks()
    close()
    document.head.innerHTML = ''
  }
})
