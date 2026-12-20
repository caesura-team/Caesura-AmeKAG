// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { EngineFrameView } from './EngineFrameView'
import type { StudioBridge, StudioDocument, StudioFrame, StudioResult, StudioSceneOutline } from './bridge'
import { planSourceEdits, type PositionedEdit } from './positionedEdits'

const text = '; 夜 🌙\n[csp name=甲 layer=1 x="240" y=100 z=4][csp name=乙 layer=2 x=600 y=350 z=5]\n[ch text="下一幕"]'
const source = { path:'story.ks', text, revision:'saved' }
const span = (raw:string) => {
  const start = new TextEncoder().encode(text.slice(0, text.indexOf(raw))).length
  return {start, end:start + raw.length, expected:raw, value:Number(raw.replaceAll('"', ''))}
}
const outline: StudioSceneOutline = {scenes:[], labels:[], appendOffset:text.length, properties:[
  { name:'甲', tokenIndex:1, label:null, offset:0, x:span('"240"'), y:span('100') },
  { name:'乙', tokenIndex:2, label:null, offset:40, x:span('600'), y:span('350') },
]}
const frame: StudioFrame = {
  frameId:'native-1', scene:'projects/demo/story.ks', tokenIndex:3, revision:source.revision, source:source.path,
  logicalWidth:1920, logicalHeight:1080, width:1280, height:720, png:'abc',
  anchors:[
    { tokenIndex:1, name:'甲', layer:'1', x:240, y:100, z:4, w:800, h:520 },
    { tokenIndex:2, name:'乙', layer:'2', x:600, y:350, z:5, w:540, h:680 },
  ],
}
const ok = <T,>(value:T):StudioResult<T> => ({ ok:true, value })
function scene() {
  const preview = vi.fn<NonNullable<StudioBridge['previewFrame']>>(async () => ok(frame))
  const read = vi.fn<StudioBridge['readDocument']>(async () => ok({...source, text:'\ufeff' + text.replaceAll('\n', '\r\n')}))
  const bridge = { previewFrame:preview, readDocument:read, sceneBoundaries:async () => ok(outline) } as unknown as StudioBridge
  const close = vi.fn(), change = vi.fn(), propose = vi.fn()
  const view = (doc = source) => <EngineFrameView sessionId="test" bridge={bridge} onClose={close}
    source={doc} onChangeSource={change} onPropose={propose} />
  const ui = render(view())
  async function ready() {
    const image = await screen.findByAltText('引擎当前画面')
    vi.spyOn(image, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 1000))
    fireEvent.load(image)
    return image
  }
  return { ui, view, ready, preview, read, close, change, propose }
}
const pin = (name:string) => screen.findByRole('button', { name:new RegExp('移动 ' + name) })
afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('turns a whole drag into one reviewed edit, preserving quotes and UTF-8 offsets on the same line', async () => {
  const { ready, propose, change, read } = scene()
  await ready()
  const first = await pin('甲')
  fireEvent.click(first)
  fireEvent.click(await pin('乙'), { shiftKey:true })
  const start = { button:0, pointerId:1, clientX:135, clientY:280 }
  const end = { ...start, clientX:185, clientY:305 }
  first.setPointerCapture = vi.fn()
  fireEvent.pointerDown(first, start)
  fireEvent.pointerMove(first, end)
  expect(propose).not.toHaveBeenCalled()
  fireEvent.pointerUp(first, end)
  await waitFor(() => expect(propose).toHaveBeenCalledTimes(1))
  expect(change).not.toHaveBeenCalled()
  expect(read).toHaveBeenCalledWith('test', source.path)
  const [, changes] = propose.mock.calls[0]
  expect(changes).toHaveLength(1)
  expect(changes[0]).toMatchObject({path:source.path,source:text})
  let result = text
  for (const part of planSourceEdits(text, changes[0].edits as PositionedEdit[]).reverse()) {
    result = result.slice(0, part.rangeOffset) + part.text + result.slice(part.rangeOffset + part.rangeLength)
  }
  expect(result).toBe(text.replace('"240"', '"336"').replace('100', '148').replace('600', '696').replace('350', '398'))
})

it('keeps a cancelled gesture local and ignores black-bar input before advancing the real frame', async () => {
  const { ready, propose, change, close, preview } = scene()
  const image = await ready()
  const first = await pin('甲')
  first.setPointerCapture = vi.fn()
  const start = { button:0, pointerId:4, clientX:135, clientY:280 }
  fireEvent.pointerDown(first, start)
  fireEvent.pointerMove(first, { ...start, clientX:190 })
  fireEvent.keyDown(first, { key:'Escape' })
  fireEvent.pointerUp(first, { ...start, clientX:190 })
  expect(close).not.toHaveBeenCalled()
  expect(change).not.toHaveBeenCalled()
  expect(propose).not.toHaveBeenCalled()
  fireEvent.click(image, {clientX:500, clientY:100})
  expect(preview).toHaveBeenCalledTimes(1)
  fireEvent.click(image, {clientX:500, clientY:500})
  await waitFor(() => expect(preview).toHaveBeenLastCalledWith('test', {frameId:frame.frameId, x:960, y:540}))
})

it('does not submit an old frame when the source changes while checking the disk revision', async () => {
  const { ui, view, ready, propose, change, read } = scene()
  let release!: (result:StudioResult<StudioDocument>) => void
  read.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
  await ready()
  fireEvent.keyDown(await pin('甲'), {key:'ArrowRight'})
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1))
  ui.rerender(view({...source, text:'updated', revision:'new'}))
  release(ok(source))
  await waitFor(() => expect(screen.queryByRole('button', {name:/移动 甲/})).toBeNull())
  expect(change).not.toHaveBeenCalled()
  expect(propose).not.toHaveBeenCalled()
})
