import { expect, it, vi } from 'vitest'
import { asset, voiced } from './sample'
import { collectLines } from './identity'
import { analyze, bindVoices, waveform } from './voice'
import type { StudioAsset } from '../bridge'


it('matches by ID after reorder, rejects other languages, collisions and invalid files', async () => {
  const view = await voiced(['ln_B','ln_A','ln_bad','ln_duplicated','ln_unknown','ln_missing'])
  const audio = ['ja/ln_A.wav','ln_B.ja.ogg','ja/ln_bad.wav','ja/ln_duplicated.wav','ln_duplicated.ja.ogg',
    'en/ln_unknown.wav'].map(asset)
  const decode = vi.fn(async (file:StudioAsset) => {
    if (file.path.includes('bad')) throw new Error('bad codec')
    return {duration:1,peaks:[.3]}
  })
  const result = await analyze(collectLines(view),'ja',audio,decode,new AbortController().signal)
  expect(result.map(item => item.status)).toEqual(['ready','ready','invalid','duplicate','wrong','missing'])
  expect(decode).toHaveBeenCalledTimes(3)
  const proposal = bindVoices(view,'ja',result.slice(0,2))
  expect(proposal[0].edits.map(item => item.text)).toEqual([
    ' voice_ja="assets/voice/ln_B.ja.ogg"',' voice_ja="assets/voice/ja/ln_A.wav"',
  ])
  expect(() => bindVoices(view,'ja',result)).toThrow()
  expect(() => bindVoices(view,'en',result.slice(0,1))).toThrow()
})
it('never auto-overwrites explicit audio, shows measured duration changes and respects cancellation', async () => {
  const view = await voiced(['ln_a','ln_b'])
  const data = collectLines(view)
  data.rows[0].cast!.voiceJa = {start:5,end:8,field:'voice_ja',expected:'assets/voice/old.wav'}
  data.rows[1].cast!.voice = {start:5,end:8,field:'voice',expected:'assets/voice/old.wav'}
  const audio = ['old.wav','ja/ln_a.wav','ja/ln_b.wav'].map(asset)
  const decode = async (file:StudioAsset) => ({duration:file.name==='old.wav'?1:2,peaks:[.7]})
  const rows = await analyze(data,'ja',audio,decode,new AbortController().signal)
  expect(rows.map(x=>x.status)).toEqual(['occupied','ready'])
  expect(rows[1].delta).toBe(1)
  const cancel=new AbortController()
  cancel.abort()
  await expect(analyze(data,'ja',audio,decode,cancel.signal)).rejects.toThrow()
})
it('measures both channels and rejects invalid, empty and non-finite samples', () => {
  const track = {duration:2,length:4,numberOfChannels:2,getChannelData:(channel:number) =>
    Float32Array.from(channel ? [0,-.5,0,.25] : [0,0,1,0])}
  expect(waveform(track,2)).toEqual({duration:2,peaks:[.5,1]})
  expect(() => waveform({...track,length:0},2)).toThrow()
  expect(() => waveform({...track,duration:NaN},2)).toThrow()
  expect(() => waveform({...track,getChannelData:() => Float32Array.from([0,0,NaN,1])},2)).toThrow()
})
