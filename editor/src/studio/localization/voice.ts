import type { IndexView } from '../../../professional/semantic-index.mjs'
import type { StudioAsset } from '../bridge'
import { usable } from '../cast/profile'
import { replace } from '../graph/author'
import { addValue, plans, validId, type collectLines, type Line } from './identity'

type Samples = Pick<AudioBuffer,'duration'|'length'|'numberOfChannels'|'getChannelData'>
export interface Wave {duration:number; peaks:number[]; url?:string}
export type Language = 'zh'|'en'|'ja'
export const states = {
  ready:'唯一匹配',assigned:'已绑定',occupied:'已有其他配音',missing:'缺少文件',
  wrong:'仅有其他语种',duplicate:'多份同名文件',invalid:'无法解码',locked:'请先检查台词标识',
}
export type Match = {
  row:Line; language:Language; status:keyof typeof states
  candidates:StudioAsset[]; clip?:Wave; delta?:number; timingUnknown?:boolean
}
type Read = (file:StudioAsset) => Promise<Wave>
const selected = {zh:'voiceZh',en:'voiceEn',ja:'voiceJa'} as const
const broken = () => new Error('音频数据无效、过长或超出检查容量。')

export function waveform(track:Samples,bins=96):Wave {
  if (!Number.isFinite(track.duration) || track.duration<=0 || track.duration>600 || track.length<=0 ||
      !Number.isInteger(bins) || bins<=0 || bins>1024 || track.numberOfChannels<1 || track.numberOfChannels>8) throw broken()
  const peaks = Array<number>(Math.min(bins,track.length)).fill(0)
  for (let channel=0;channel<track.numberOfChannels;channel++) {
    const samples = track.getChannelData(channel)
    if (samples.length !== track.length) throw broken()
    for (let i=0;i<samples.length;i++) {
      const value = Math.abs(samples[i])
      if (!Number.isFinite(value)) throw broken()
      const index = Math.floor(i * peaks.length / samples.length)
      if (value>peaks[index]) peaks[index] = value
    }
  }
  return {duration:track.duration,peaks}
}

export function audioReader(preview:(file:StudioAsset)=>Promise<string>,signal:AbortSignal): Read {
  // This context only decodes samples. Playback requires the author's own
  // gesture on a selected clip. Never keep decoded buffers in the index.
  const context = new OfflineAudioContext(1,1,24000)
  return async file => {
    const url = await preview(file)
    const response = await fetch(url,{signal,redirect:'error'})
    const length = Number(response.headers.get('Content-Length'))
    if (!response.ok || !Number.isInteger(length) || length < 1 || length > 16*1024*1024) {
      await response.body?.cancel()
      throw broken()
    }
    const bytes = await response.arrayBuffer()
    if (bytes.byteLength !== length) throw broken()
    signal.throwIfAborted()
    const track = await context.decodeAudioData(bytes)
    signal.throwIfAborted()
    return {...waveform(track),url}
  }
}

function identifyFile(file:StudioAsset) {
  if (file.kind !== 'voice' || !usable(file)) return
  const name = file.path.replace(/\.(wav|ogg|mp3|flac)$/i,'')
  if (name === file.path) return
  const directory = /^assets\/voice\/(en|ja|zh)\/([A-Za-z][\w-]{0,63})$/.exec(name)
  if (directory) return {language:directory[1],id:directory[2]}
  const flat = /^assets\/voice\/([A-Za-z][\w-]{0,63})\.(en|ja|zh)$/.exec(name)
  if (flat) return {language:flat[2],id:flat[1]}
}

export async function analyze(catalog:ReturnType<typeof collectLines>,language:Language,assets:readonly StudioAsset[],
  decode:Read, signal:AbortSignal, progress?:(done:number,total:number)=>void) {
  const same = new Map<string,StudioAsset[]>(), other = new Map<string,StudioAsset[]>()
  const files = new Map<string,StudioAsset>()
  for (const file of assets) {
    if (file.kind !== 'voice' || !usable(file)) continue
    files.set(file.path,file)
    const identity = identifyFile(file)
    if (!identity) continue
    const bucket = identity.language === language ? same : other
    if (!bucket.has(identity.id)) bucket.set(identity.id,[])
    bucket.get(identity.id)!.push(file)
  }
  const data = new Map<string,Promise<Wave>>()
  function load(asset:StudioAsset) {
    if (!data.has(asset.path)) data.set(asset.path,decode(asset))
    return data.get(asset.path)!
  }
  const rows = catalog.rows.filter(row => row.span.cmd === 'ch')
  const results:Match[] = []
  for (const row of rows) {
    signal.throwIfAborted()
    const id = row.id?.expected ?? ''
    const candidates = same.get(id) ?? []
    const current = row.cast?.[selected[language]]?.expected
    const match:Match = {row,language,status:'locked',candidates}
    results.push(match)
    if (validId(id) && !row.locked && !catalog.duplicates.has(id)) {
      if (!candidates.length) {
        match.candidates = other.get(id) ?? []
        match.status = current ? 'occupied' : match.candidates.length ? 'wrong' : 'missing'
      } else if (candidates.length > 1) match.status = 'duplicate'
      else {
        const file = candidates[0]
        try {
          match.clip = await load(file)
          match.status = current === file.path ? 'assigned' : current ? 'occupied' : 'ready'
          const before = current || row.cast?.voice?.expected
          if (before && before !== file.path) {
            const previous = files.get(before)
            try {
              if (!previous) throw broken()
              match.delta = match.clip.duration - (await load(previous)).duration
            } catch { signal.throwIfAborted(); match.timingUnknown = true }
          }
        } catch { signal.throwIfAborted(); match.status = 'invalid' }
      }
    }
    progress?.(results.length,rows.length)
  }
  return results
}

export function bindVoices(view:IndexView,language:Language,items:readonly Match[]) {
  return plans(view,items.map(item => {
    const {row,candidates} = item
    const target = candidates[0], field = row.cast?.[selected[language]]
    const identity = target && identifyFile(target)
    if (item.status !== 'ready' || !item.clip || candidates.length !== 1 || language !== item.language ||
        !identity || identity.language !== language || identity.id !== row.id?.expected || field?.expected) {
      throw new Error('请选择当前语种已完成解码且唯一匹配的未配音台词。')
    }
    const edit = field ? replace(row.file,field,target.path) : addValue(row,'voice_' + language,target.path)
    return {row,edit}
  }))
}
