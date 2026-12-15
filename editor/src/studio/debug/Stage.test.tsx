// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Stage } from './Stage'
import type { DebugVisual, StageAction } from './stageTypes'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const actor = {
  key: 'a0', layer: '3', name: '夏音', file: 'assets/fg/夏音.png', source: 'story.ks',
  line: 4, column: 1, x: 480, y: 270, z: 3, w: 840, h: 980, opacity: 255, visible: true, editable: true,
}
const paused: DebugVisual = {
  revision: 12, file: 'story.ks', width: 1920, height: 1080, waiting: false, running: false, reason: 'breakpoint',
  current: { key: 'current', label: '*start', cmd: 'csl', line: 9 },
  nodes: [{ key: 'n1', label: '*start', line: 2, current: true }, { key: 'n2', label: '*arrival', line: 11, current: false }],
  edges: [
    { key: 'e1', from: 'n1', to: 'n2', target: '*arrival', kind: 'call', line: 5 },
    { key: 'e2', from: 'n2', target: 'next.ks', kind: 'jump', external: true },
  ],
  cues: [
    { key: 'c3', cmd: 'csp', layer: '3', line: 4, column: 1, current: false, breakpoint: true },
    { key: 'c4', cmd: 'playse', detail: 'bell.ogg', line: 4, column: 22, current: false, breakpoint: false },
    { key: 'c9', cmd: 'csl', layer: '3', detail: '夏音', line: 9, column: 1, current: true, breakpoint: false },
    { key: 'c10', cmd: 'ch', detail: '<script>bad()</script>', line: 10, current: false, breakpoint: false },
  ],
  actors: [actor],
}

function fixture(initial = paused) {
  const onAction = vi.fn<(action: StageAction) => void>()
  const show = (visual?: DebugVisual, busy = false) => <Stage visual={visual} png={png} busy={busy} onAction={onAction} />
  const view = render(show(initial))
  const find = (selector: string) => {
    const element = view.container.querySelector<HTMLElement>(selector)
    if (!element) throw new Error('Missing ' + selector)
    return element
  }
  function imageLoaded() {
    const img = find('.studio-stage-frame img')
    vi.spyOn(img, 'getBoundingClientRect').mockReturnValue(new DOMRect(80, 40, 640, 360))
    fireEvent.load(img)
    return img
  }
  return { onAction, find, imageLoaded, refresh: (visual?: DebugVisual, busy?: boolean) => view.rerender(show(visual, busy)) }
}

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('keeps the live scene distinct from a browsed cue and sends only anchored navigation actions', () => {
  const { onAction, find } = fixture({ ...paused, selected: 'c10' })
  expect(find('[data-node="n1"]').getAttribute('aria-current')).toBe('true')
  expect(find('[data-cue="c9"]').getAttribute('aria-current')).toBe('true')
  expect(find('[data-cue="c10"]').getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByText('<script>bad()</script>')).toBeTruthy()
  expect(document.querySelector('script')).toBeNull()
  expect(find('[data-break="c3"]').getAttribute('aria-pressed')).toBe('true')
  expect(find('[data-break="c4"]').getAttribute('aria-pressed')).toBe('false')
  for (const [selector, key] of [['[data-node="n2"]', 'n2'], ['[data-cue="c4"]', 'c4'], ['[data-edge="e2"]', 'e2']]) {
    fireEvent.click(find(selector))
    expect(onAction).toHaveBeenLastCalledWith({ action: 'reveal', revision: 12, key })
  }
  fireEvent.click(find('[data-break="c4"]'))
  expect(onAction).toHaveBeenLastCalledWith({ action: 'breakpoint', revision: 12, key: 'c4' })
})

it('accepts one logical click per loaded wait and ignores old loads and invalid coordinates', () => {
  const waiting = { ...paused, waiting: true }
  const { find, imageLoaded, refresh, onAction } = fixture(waiting)
  const original = find('.studio-stage-frame img')
  fireEvent.click(original, { clientX: 240, clientY: 130 })
  expect(onAction).not.toHaveBeenCalled()
  imageLoaded()
  fireEvent.click(original, { clientX: 40, clientY: 30 })
  expect(onAction).not.toHaveBeenCalled()
  fireEvent.click(original, { clientX: 240, clientY: 130 })
  fireEvent.click(original, { clientX: 450, clientY: 230 })
  expect(onAction).toHaveBeenCalledTimes(1)
  expect(onAction).toHaveBeenCalledWith({ action: 'input', revision: 12, x: 480, y: 270 })
  refresh({ ...waiting, revision: 13 })
  fireEvent.load(original)
  fireEvent.click(original, { clientX: 241, clientY: 131 })
  expect(onAction).toHaveBeenCalledTimes(1)
  imageLoaded()
  const target = find('.studio-stage-frame button')
  fireEvent.keyDown(target, { key: ' ', repeat: true })
  expect(onAction).toHaveBeenCalledTimes(1)
  fireEvent.keyDown(target, { key: 'Enter' })
  expect(onAction).toHaveBeenLastCalledWith({ action: 'input', revision: 13, x: 960, y: 540 })
})

it('moves the marker in logical pixels, cancels stale gestures, and suppresses the click after a drag', () => {
  const { find, imageLoaded, onAction, refresh } = fixture()
  imageLoaded()
  const pin = find('[data-actor="a0"]')
  pin.setPointerCapture = vi.fn()
  expect(pin.style.left).toBe('25%')
  const start = { pointerId: 1, clientX: 160, clientY: 80, button: 0 }
  const end = { ...start, clientX: 260, clientY: 100 }
  fireEvent.pointerDown(pin, start)
  fireEvent.pointerMove(pin, end)
  fireEvent.pointerUp(pin, end)
  fireEvent.click(pin)
  expect(onAction).toHaveBeenCalledTimes(1)
  expect(onAction).toHaveBeenCalledWith({ action: 'adjust', key: 'a0', revision: 12, changes: { x: 780, y: 330 } })
  fireEvent.pointerDown(pin, start)
  fireEvent.pointerMove(pin, end)
  refresh({ ...paused, revision: 13 })
  fireEvent.pointerUp(pin, end)
  expect(onAction).toHaveBeenCalledTimes(1)
})

it('requires valid scalar edits and a source association for script writeback', () => {
  const { find, imageLoaded, onAction, refresh } = fixture()
  imageLoaded()
  const field = find('input[name="opacity"]')
  fireEvent.change(field, { target: { value: '300' } })
  fireEvent.blur(field)
  expect(screen.getByRole('alert').textContent).toContain('255')
  expect(onAction).not.toHaveBeenCalled()
  field.focus()
  fireEvent.change(field, { target: { value: '175' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(onAction).toHaveBeenLastCalledWith({ action: 'adjust', key: 'a0', revision: 12, changes: { opacity: 175 } })
  fireEvent.click(find('.studio-stage-apply'))
  expect(onAction).toHaveBeenLastCalledWith({ action: 'apply', key: 'a0', revision: 12 })
  refresh({ ...paused, actors: [{ ...actor, source: undefined }], revision: 13 })
  imageLoaded()
  expect((find('.studio-stage-apply') as HTMLButtonElement).disabled).toBe(true)
})

it('does not send edits while running, waiting, busy or paused on an exception', () => {
  const { find, onAction, imageLoaded, refresh } = fixture()
  for (const state of [{ running: true }, { waiting: true }, { reason: 'exception' }, { busy: true }]) {
    refresh({ ...paused, ...state }, 'busy' in state && state.busy)
    imageLoaded()
    expect((find('input[name=x]') as HTMLInputElement).disabled).toBe(true)
    fireEvent.click(find('.studio-stage-apply'))
  }
  expect(onAction).not.toHaveBeenCalled()
  refresh(undefined)
  expect(document.querySelector('[data-actor]')).toBeNull()
})

it('writes only changed source-backed coordinates and explains temporary-only adjustments', () => {
  const { find, imageLoaded, onAction, refresh } = fixture()
  for (const placement of [
    { ...actor, changed: [] },
    { ...actor, changed: ['y'] as const, placementBlocked: true },
    { ...actor, changed: ['z'] as const, placementCommand: 'csl' },
  ]) {
    refresh({ ...paused, actors: [{ ...placement, changed: [...placement.changed] }] })
    imageLoaded()
    fireEvent.click(find('.studio-stage-apply'))
    expect(onAction).not.toHaveBeenCalled()
  }
  expect(screen.getByText(/Z 仅预览/)).toBeTruthy()
  refresh({ ...paused, actors: [{ ...actor, changed: ['x', 'z'], placementCommand: 'csl' }] })
  imageLoaded()
  fireEvent.click(find('.studio-stage-apply'))
  expect(onAction).toHaveBeenLastCalledWith({ action: 'apply', key: actor.key, revision: 12 })
})

it('cancels edits after image errors and blocks keyboard movement on an exception', () => {
  const { find, imageLoaded, onAction, refresh } = fixture({ ...paused, reason: 'exception' })
  imageLoaded()
  const pin = document.querySelector('[data-actor]')
  if (pin) fireEvent.keyDown(pin, { key: 'ArrowRight' })
  expect(onAction).not.toHaveBeenCalled()
  refresh({ ...paused, revision: 15 })
  fireEvent.error(find('.studio-stage-frame img'))
  expect(screen.getByText('无法显示引擎画面')).toBeTruthy()
  expect((find('input[name=x]') as HTMLInputElement).disabled).toBe(true)
  refresh({ ...paused, revision: 16 })
  imageLoaded()
  fireEvent.keyDown(find('[data-actor]'), { key: 'ArrowRight', shiftKey: true })
  expect(onAction).toHaveBeenLastCalledWith({ action: 'adjust', key: 'a0', revision: 16, changes: { x: 490, y: 270 } })
})

it('keeps the inspector aligned to a non-top layer and safely cancels pending changes', () => {
  const second = { ...actor, key: 'a1', name: '晓', layer: '4', visible: false, x: 50 }
  const { find, imageLoaded, onAction } = fixture({ ...paused, actors: [actor, second] })
  imageLoaded()
  expect(find('[data-layer="3"]').getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(find('[data-layer="4"]'))
  expect(onAction).toHaveBeenLastCalledWith({ action: 'reveal', key: 'a1', revision: 12 })
  expect(document.querySelector('[data-actor="a1"]')).toBeNull()
  const field = find('[name=x]') as HTMLInputElement
  expect(field.value).toBe('50')
  field.focus()
  fireEvent.change(field, { target: { value: '-70' } })
  fireEvent.keyDown(field, { key: 'Escape' })
  fireEvent.blur(field)
  expect(field.value).toBe('50')
  expect(onAction).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: '显示立绘' }))
  expect(onAction).toHaveBeenLastCalledWith({ action: 'adjust', key: 'a1', revision: 12, changes: { visible: true } })
})

it('bounds the DOM of a long chapter, follows the execution point and can browse back to a previous cue', () => {
  const cues = Array.from({ length: 1000 }, (_, i) => ({
    cmd: 'ch', current: i === 996, key: 'cue' + i, line: i + 1, column: 1, breakpoint: false,
  }))
  const nodes = cues.map(cue => ({ ...cue, key: 'node' + cue.line, label: '*chapter' + cue.line }))
  const view = { ...paused, nodes, cues, edges: [] }
  const { find, refresh, onAction } = fixture(view)
  expect(document.querySelectorAll('[data-cue]').length).toBeLessThan(100)
  expect(document.querySelectorAll('[data-node]').length).toBeLessThan(100)
  expect(find('[data-cue="cue996"]').getAttribute('aria-current')).toBe('true')
  expect(find('[data-node="node997"]').getAttribute('aria-current')).toBe('true')
  refresh({ ...view, selected: 'cue15' })
  fireEvent.click(find('[data-cue="cue15"]'))
  expect(onAction).toHaveBeenLastCalledWith({ action: 'reveal', revision: 12, key: 'cue15' })
  fireEvent.click(screen.getByRole('button', { name: '演出时间轴' }))
  expect(document.querySelector('[data-cue]')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '演出时间轴' }))
  expect(find('[data-cue="cue15"]').getAttribute('aria-pressed')).toBe('true')
})

it('keeps waiting inputs separate from inspector buttons and never sends movement after capture loss', () => {
  const { find, imageLoaded, refresh, onAction } = fixture()
  imageLoaded()
  const pin = find('[data-actor="a0"]')
  pin.setPointerCapture = vi.fn()
  const start = { pointerId: 21, clientX: 350, clientY: 160, button: 0 }
  const end = { ...start, clientX: 800, clientY: 500 }
  fireEvent.pointerDown(pin, start)
  fireEvent.pointerMove(pin, end)
  fireEvent.lostPointerCapture(pin, end)
  fireEvent.pointerUp(pin, end)
  expect(onAction).not.toHaveBeenCalled()
  refresh({ ...paused, revision: 21, waiting: true })
  imageLoaded()
  fireEvent.keyDown(find('[data-layer="3"]'), { key: ' ' })
  fireEvent.keyDown(find('.stage-screen'), { key: 'Enter', ctrlKey: true })
  expect(onAction).not.toHaveBeenCalled()
  fireEvent.keyDown(find('.stage-screen'), { key: ' ' })
  expect(onAction).toHaveBeenCalledWith({ action: 'input', revision: 21, x: 960, y: 540 })
})

it('maps a letterboxed frame once in CSS pixels and rejects the black bar before consuming a wait', () => {
  const { imageLoaded, onAction } = fixture({ ...paused, waiting: true })
  const image = imageLoaded()
  vi.mocked(image.getBoundingClientRect).mockReturnValue(new DOMRect(40, 80, 1000, 1000))
  fireEvent.click(image, { clientX: 540, clientY: 180 })
  expect(onAction).not.toHaveBeenCalled()
  fireEvent.click(image, { clientX: 540, clientY: 580 })
  expect(onAction).toHaveBeenCalledWith({ action: 'input', revision: 12, x: 960, y: 540 })
})

it('Escape cancels an in-flight drag and a different pointer cannot release it', () => {
  const { find, imageLoaded, onAction } = fixture()
  imageLoaded()
  const pin = find('[data-actor="a0"]')
  pin.setPointerCapture = vi.fn()
  const start = { button: 0, pointerId: 7, clientX: 216, clientY: 120 }
  fireEvent.pointerDown(pin, start)
  fireEvent.pointerMove(pin, { ...start, clientX: 250 })
  fireEvent.pointerUp(pin, { ...start, pointerId: 8, clientX: 260 })
  expect(onAction).not.toHaveBeenCalled()
  fireEvent.keyDown(pin, { key: 'Escape' })
  fireEvent.pointerUp(pin, { ...start, clientX: 260 })
  expect(onAction).not.toHaveBeenCalled()
})

it('proposes one whole selection on release instead of adjusting one live layer at a time', () => {
  const second = { ...actor, name: '晓', layer: '4', key: 'a1', x: 900, y: 330 }
  const { find, imageLoaded, onAction } = fixture({ ...paused, actors: [actor, second], selected: actor.key })
  imageLoaded()
  fireEvent.click(find('[data-layer="4"]'), { shiftKey: true })
  const pin = find('[data-actor="a0"]')
  pin.setPointerCapture = vi.fn()
  const start = { button: 0, pointerId: 1, clientX: 216, clientY: 120 }
  const end = { ...start, clientX: 226, clientY: 140 }
  fireEvent.pointerDown(pin, start)
  fireEvent.pointerMove(pin, end)
  expect(document.querySelector('[data-stage-guide]')).not.toBeNull()
  expect(onAction).not.toHaveBeenCalled()
  fireEvent.pointerUp(pin, end)
  expect(onAction).toHaveBeenCalledTimes(1)
  expect(onAction).toHaveBeenCalledWith({ action:'apply', revision:12, key:'a0',
    targets:[{key:'a0', x:510, y:330}, {key:'a1', x:930, y:390}] })
  expect(document.querySelector('[data-stage-guide]')).toBeNull()
})

it('refuses the entire group when one selected actor has a dynamic or locked source', () => {
  const second = { ...actor, name:'晓', layer:'4', key:'a1', x:900, y:340, placementBlocked:true }
  const { find, imageLoaded, onAction } = fixture({ ...paused, actors: [actor, second], selected: actor.key })
  imageLoaded()
  fireEvent.click(find('[data-layer="4"]'), { shiftKey: true })
  fireEvent.click(screen.getByRole('button', {name:'水平对齐'}))
  fireEvent.keyDown(find('[data-actor="a0"]'), {key:'ArrowRight'})
  expect(onAction).not.toHaveBeenCalled()
  expect(screen.getByRole('alert').textContent).toMatch(/晓.*来源/)
})

it('keeps properties and keyboard movement on the remaining selection after deselecting the first actor', () => {
  const second = { ...actor, name:'晓', layer:'4', key:'a1', x:900, y:340 }
  const { find, imageLoaded, onAction } = fixture({ ...paused, actors: [actor, second], selected: actor.key })
  imageLoaded()
  fireEvent.click(find('[data-layer="4"]'), {shiftKey:true})
  fireEvent.click(find('[data-layer="3"]'), {shiftKey:true})
  expect((find('.stage-fields input[name="x"]') as HTMLInputElement).value).toBe('900')
  expect(find('[data-layer="4"]').getAttribute('aria-pressed')).toBe('true')
  fireEvent.keyDown(find('[data-actor="a1"]'), {key:'ArrowUp'})
  expect(onAction).toHaveBeenLastCalledWith({action:'adjust', revision:12, key:'a1', changes:{x:900,y:339}})
})

it('aligns anchors and spaces the middle one while retaining both endpoints in the reviewed selection', () => {
  const actors = [actor, { ...actor, name:'晓', layer:'4', key:'a1', x:700, y:300 },
    { ...actor, name:'凛', layer:'5', key:'a2', x:1200, y:510 }]
  const { find, imageLoaded, onAction } = fixture({ ...paused, actors, selected: actor.key })
  imageLoaded()
  fireEvent.click(screen.getByRole('button', {name:'网格'}))
  expect(find('[data-grid]').getAttribute('data-grid')).toBe('true')
  fireEvent.click(screen.getByRole('button', {name:'多选'}))
  fireEvent.click(find('[data-layer="4"]'))
  expect((screen.getByRole('button', {name:'横向等距'}) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(find('[data-layer="5"]'))
  for (const [name, values] of [
    ['水平对齐', [[480,270],[700,270],[1200,270]]],
    ['垂直对齐', [[480,270],[480,300],[480,510]]],
    ['横向等距', [[480,270],[840,300],[1200,510]]],
    ['纵向等距', [[480,270],[700,390],[1200,510]]],
  ] as const) {
    fireEvent.click(screen.getByRole('button', {name}))
    expect(onAction).toHaveBeenLastCalledWith({action:'apply',revision:12,key:actor.key,
      targets:values.map(([x,y],i) => ({key:actors[i].key,x,y}))})
  }
})
