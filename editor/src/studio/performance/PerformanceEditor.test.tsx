// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { SceneComposer } from '../SceneComposer'
import type { StudioBridge, StudioSceneOutline } from '../bridge'
import type { PerformanceClip, PerformanceSequence } from './types'

const command = '[tween target=hero attr=x from=0 to=300 dur=1000 wait=false]'
const actor = '[csp name=Rain layer=hero x=0 y=40]'
const clock = '[wait ms=30000]'
const source = [actor,command,clock,'[p]'].join('\n')
function clip(cmd:string, raw:string, track:PerformanceClip['track'], duration=0):PerformanceClip {
  const start = source.indexOf(raw)
  const fields:PerformanceClip['fields'] = {}
  for (const match of raw.matchAll(/ (\w+)=([^ \]]+)/g)) {
    const end = start + match.index! + match[0].length
    fields[match[1]] = {value:match[2],start:end-match[2].length,end}
  }
  return {cmd,track,start,end:start+raw.length,duration,delay:0,at:0,target:track === 'clock' ? track : 'hero',
    fields,blocking:track==='clock',timeKey:track==='clock'?'ms':cmd==='tween'?'dur':undefined}
}
const sequence:PerformanceSequence = {label:null,start:0,end:source.indexOf('\n[p]'),duration:30000,
  barrier:{kind:'input',cmd:'p',start:source.indexOf('[p]')}, clips:[
    clip('csp',actor,'character'),clip('tween',command,'character',1000),clip('wait',clock,'clock',30000),
  ]}
async function open(performanceBlocked?:string) {
  const data:StudioSceneOutline = {scenes:[{label:null,offset:source.length}],labels:[],appendOffset:source.length,
    timeline:[],performance:[sequence]}
  const bridge = {sceneBoundaries:async()=>({ok:true,value:data})} as unknown as StudioBridge
  const propose = vi.fn(), change = vi.fn()
  const builder = (blocked?:string) => <SceneComposer bridge={bridge} sessionId="s1" path="story.ks" source={source} disabled={false}
    onPropose={propose} performanceBlocked={blocked} onChangeSource={change} onInsert={vi.fn()} onNavigate={vi.fn()} />
  const view = render(builder(performanceBlocked))
  fireEvent.click(await screen.findByRole('button',{name:'多轨演出'}))
  return {propose,change,view,refresh:(message?:string)=>view.rerender(builder(message))}
}
afterEach(cleanup)

it('keeps the current playhead while the project index reloads after group undo', async () => {
  const {propose,refresh} = await open('正在索引剧本，完成后可预览修改。')
  const head = screen.getByLabelText('播放头')
  fireEvent.change(head,{target:{value:'15000'}})
  fireEvent.click(screen.getByRole('button',{name:'镜头'}))
  const action = screen.getByRole('button',{name:'预览插入镜头'}) as HTMLButtonElement
  expect(action.disabled).toBe(true)
  expect(screen.getByText(/正在索引剧本/)).toBeTruthy()
  refresh()
  expect(action.disabled).toBe(false)
  expect(screen.queryByText(/正在索引剧本/)).toBeNull()
  fireEvent.click(action)
  expect(propose).toHaveBeenCalledTimes(1)
  expect(propose.mock.calls[0][1][0].edits[0].text).toContain('[wait ms=15000]')
})

it('opens a real 30 second fragment, scrubs, honors lock and submits one checked edit through Studio review', async () => {
  const {propose,change} = await open()
  expect(screen.getByRole('dialog',{name:'多轨演出'})).toBeTruthy()
  const head = screen.getByLabelText('播放头') as HTMLInputElement
  expect(head.max).toBe('30000')
  fireEvent.change(head,{target:{value:'500'}})
  expect(screen.getByText(/X 150.*Y 40/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'锁定动作'}))
  expect((screen.getByLabelText('开始（毫秒）') as HTMLInputElement).disabled).toBe(true)
  fireEvent.click(screen.getByRole('button',{name:'解锁动作'}))
  fireEvent.change(screen.getByLabelText('开始（毫秒）'),{target:{value:'600'}})
  fireEvent.change(screen.getByLabelText('时长（毫秒）'),{target:{value:'700'}})
  fireEvent.change(screen.getByLabelText('运动曲线'),{target:{value:'cubic_bezier'}})
  fireEvent.change(screen.getByLabelText('X1'),{target:{value:'0.42'}})
  fireEvent.click(screen.getByRole('button',{name:'预览修改'}))
  expect(propose).toHaveBeenCalledTimes(1)
  expect(change).not.toHaveBeenCalled()
  const changes = propose.mock.calls[0][1]
  expect(changes).toHaveLength(1)
  expect(changes[0]).toMatchObject({path:'story.ks',source})
  const [{text,expected}] = changes[0].edits
  expect(expected).toBe(command)
  expect(text).toContain('delay=600')
  expect(text).toContain('dur=700')
  expect(text).toContain('ease=cubic_bezier')
  expect(text).toContain('x1=0.42')
})

it('cancels a pointer drag and refuses a clip extending beyond the next input', async () => {
  const {propose} = await open()
  const marker = document.querySelector('[data-performance-clip="1"]') as HTMLButtonElement
  marker.setPointerCapture = vi.fn()
  const lane = marker.parentElement!
  vi.spyOn(lane,'getBoundingClientRect').mockReturnValue(new DOMRect(100,0,900,30))
  const start = {button:0,pointerId:3,clientX:120}
  fireEvent.pointerDown(marker,start)
  fireEvent.pointerMove(marker,{...start,clientX:210})
  fireEvent.keyDown(marker,{key:'Escape'})
  fireEvent.pointerUp(marker,{...start,clientX:210})
  expect(propose).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('开始（毫秒）'),{target:{value:'29950'}})
  fireEvent.click(screen.getByRole('button',{name:'预览修改'}))
  expect(screen.getByRole('alert').textContent).toContain('边界')
  expect(propose).not.toHaveBeenCalled()
})

it('snaps a mouse move or handle trim only on release, leaving the next input untouched', async () => {
  const {propose} = await open()
  const marker = document.querySelector('[data-performance-clip="1"]') as HTMLButtonElement
  marker.setPointerCapture = vi.fn()
  vi.spyOn(marker.parentElement!,'getBoundingClientRect').mockReturnValue(new DOMRect(100,0,900,30))
  const start = {button:0,pointerId:4,clientX:120}
  fireEvent.pointerDown(marker,start)
  fireEvent.pointerMove(marker,{...start,clientX:209})
  expect(propose).not.toHaveBeenCalled()
  fireEvent.pointerUp(marker,{...start,clientX:209})
  expect(propose).toHaveBeenCalledTimes(1)
  expect(propose.mock.calls[0][1][0].edits[0].text).toContain('delay=3000')
})
