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
  const project={sessionId:'session',projectId:'test',name:'Game',root:'test',entry:'story.Ksn',documents:['story.Ksn']}
  const check=vi.fn(async () => view.files.get('story.Ksn')!)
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
  expect(onPropose.mock.calls[0][1][0].edits[0].start).toBe(view.files.get('story.Ksn')!.data.cast![0].lineId!.start)
})

it('reports an already applied CSV without offering an empty write', async () => {
  const saved = {
    schema:1 as const,language:'en',targetPath:'assets/lang/en.lua',revision:'first',
    passed:true,applied:false,entries:[],issues:[],
  }
  const apply = vi.fn()
  const bridge = {
    localizeLint:async () => ({ok:true,value:saved}),
    localizePreview:async () => ({ok:true,value:{...saved,unchanged:true}}),
    localizeApply:apply,
  } as unknown as StudioBridge
  render(<TranslationView bridge={bridge} sessionId="project" onClose={vi.fn()} />)
  await screen.findByText('assets/lang/en.lua')
  click('选择 CSV 预览')
  await screen.findByText('CSV 与已保存译文一致，无需写入。')
  expect((screen.getByRole('button',{name:'应用已审阅翻译'}) as HTMLButtonElement).disabled).toBe(true)
  expect(apply).not.toHaveBeenCalled()
})

it('exposes a late blocking issue and locates a specific line across pages and filters', async () => {
  const entries = Array.from({length: 101}, (_, index) => ({
    key:'@line:ln_' + index, scene:'chapter' + index + '.ks', source:'原文第' + index + '句',
    translation:'', status:'missing' as const,
  }))
  const issues = entries.map(({scene,key}) => ({
    severity:'warning', code:'TRANSLATION_MISSING', message:'No translation', scene, key,
  }))
  const saved = {schema:1, language:'en', targetPath:'assets/lang/en.lua', revision:'first',
    passed:true, applied:false, entries, issues}
  const mismatch = {severity:'error', code:'PLACEHOLDER_MISMATCH', message:'请保留占位符',
    key:'@line:ln_100', scene:'chapter100.ks'}
  const invalid = [...entries.slice(0,-1), {...entries[100], rejected:'{extra}'}]
  const bridge = {
    localizeLint:async () => ({ok:true, value:saved}),
    localizePreview:async () => ({ok:true, value:{...saved, entries:invalid, passed:false, issues:[...issues, mismatch]}}),
    localizeApply:vi.fn(),
  } as unknown as StudioBridge
  render(<TranslationView bridge={bridge} sessionId="large" onClose={vi.fn()} />)
  await screen.findByText('缺译 101 条')
  expect(screen.queryAllByText(/No translation/)).toHaveLength(0)
  click('末页')
  expect(screen.getByText('3 / 3')).toBeTruthy()
  expect(screen.getByText('原文第100句')).toBeTruthy()
  fireEvent.change(screen.getByRole('searchbox', {name:'筛选译文'}), {target:{value:'chapter23.ks'}})
  expect(screen.getByText('原文第23句')).toBeTruthy()
  expect(screen.queryByText('原文第100句')).toBeNull()
  click('选择 CSV 预览')
  await screen.findByText('PLACEHOLDER_MISMATCH')
  click('定位台词')
  expect(screen.getByText('原文第100句')).toBeTruthy()
  expect(screen.getByText('{extra}')).toBeTruthy()
  expect(screen.getByText('待修正')).toBeTruthy()
  expect(screen.queryByText('原文第23句')).toBeNull()
  expect((screen.getByRole('button',{name:'应用已审阅翻译'}) as HTMLButtonElement).disabled).toBe(true)
})
