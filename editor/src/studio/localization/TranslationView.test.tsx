// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TranslationView } from '../TranslationView'
import { asset,voiced } from './sample'
import type { StudioBridge } from '../bridge'
import type { StoryIndex } from '../navigation/useStoryIndex'
import type { SourceProposal } from '../navigation/proposal'

afterEach(() => { cleanup();vi.unstubAllGlobals() })
const click = (name:string) => fireEvent.click(screen.getByRole('button',{name}))
async function setup(duplicate=false) {
  const view=await voiced(duplicate ? ['ln_a','ln_a'] : ['ln_b','ln_a','ln_missing','ln_foreign'])
  const project={sessionId:'session',projectId:'test',name:'Game',root:'test',entry:'story.ks',documents:['story.ks']}
  const check=vi.fn(async () => view.files.get('story.ks')!)
  const index:StoryIndex={view,supported:true,current:() => true,refresh:vi.fn(),check,progress:undefined,error:undefined}
  const onPropose=vi.fn<(title:string,changes:readonly SourceProposal[]) => void>()
  const bridge={
    localizeLint:async () => ({ok:true,value:{schema:1,entries:[],issues:[],language:'en',terms:[{source:'旅人',translation:'Traveler'}]}}),
    listAssets:async () => ({ok:true,value:{assets:['en/ln_b.wav','ln_a.en.wav','ja/ln_foreign.wav'].map(asset)}}),
    assetPreviewUrl:async (_session:string,path:string) => ({
      ok:true,value:'caesura://studio/project-assets/session/' + 'a'.repeat(64) + '/' + path,
    }),
  } as unknown as StudioBridge
  render(<TranslationView bridge={bridge} project={project} index={index} sessionId={project.sessionId}
    onPropose={onPropose} onNavigate={vi.fn()} onClose={vi.fn()} />)
  await screen.findByText('旅人 · Traveler')
  click('台词标识与配音')
  return {view,onPropose}
}
it('offers only verified files, exposes the waveform, and groups the selected assignments', async () => {
  vi.stubGlobal('OfflineAudioContext',class {
    async decodeAudioData() { return { duration:1.25,length:4,numberOfChannels:1,getChannelData:() => Float32Array.from([1,0,.5,0]) } }
  })
  vi.stubGlobal('fetch',async () => new Response('wave',{headers:{'Content-Length':'4'}}))
  const {onPropose}=await setup()
  click('检查配音文件')
  await screen.findByText('仅有其他语种')
  expect(screen.getByText('缺少文件')).toBeTruthy()
  expect(screen.getAllByRole('img',{name:/音频波形/})).toHaveLength(2)
  expect(onPropose).not.toHaveBeenCalled()
  click('选择唯一匹配项')
  click('预览配音绑定')
  await waitFor(() => expect(onPropose).toHaveBeenCalledTimes(1))
  expect(onPropose.mock.calls[0][1][0].edits.map(edit => edit.text)).toEqual([
    ' voice_en="assets/voice/en/ln_b.wav"', ' voice_en="assets/voice/ln_a.en.wav"',
  ])
})
it('requires a choice of the original for copied lines and never silently rewrites the owner', async () => {
  const {onPropose,view}=await setup(true)
  expect((screen.getByRole('button',{name:'检查配音文件'}) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getAllByRole('button',{name:'这句保留原标识'})[1])
  await waitFor(() => expect(onPropose).toHaveBeenCalledTimes(1))
  expect(onPropose.mock.calls[0][1][0].edits[0].start).toBe(view.files.get('story.ks')!.data.cast![0].lineId!.start)
})
