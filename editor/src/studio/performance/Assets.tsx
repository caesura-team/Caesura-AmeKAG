import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { request, type StudioBridge } from '../bridge'
import type { Layer } from './model'

export interface ProjectMedia { bridge:StudioBridge; sessionId:string }
function useMedia({bridge,sessionId}:ProjectMedia, path?:string) {
  const [source,setSource] = useState<{sessionId:string;path:string;url?:string;failed?:boolean}>()
  useEffect(() => {
    if (!path) return
    let active = true
    void request(() => bridge.assetPreviewUrl!(sessionId,path)).then(result => {
      if (!active) return
      // A script's storage field is never an unrestricted image or audio URL.
      const url = result.ok && result.value.startsWith('caesura://studio/project-assets/' + sessionId + '/')
        ? result.value : undefined
      setSource({sessionId,path,url,failed:!url})
    })
    return () => { active=false }
  },[bridge,sessionId,path])
  return source?.sessionId === sessionId && source.path === path ? source : undefined
}

function VisualLayer({media,layer}:{media:ProjectMedia;layer:Layer}) {
  const file = useMedia(media,layer.asset)
  const {x,y,z,rotation,scale_x,scale_y,anchor_x,anchor_y,alpha,clip_x,clip_y,clip_w,clip_h} = layer
  const background = layer.target === 'bg'
  const crop = clip_w > 0 && clip_h > 0
    ? 'inset(' + clip_y + 'px calc(100% - ' + (clip_x+clip_w) + 'px) calc(100% - ' + (clip_y+clip_h) + 'px) ' + clip_x + 'px)'
    : undefined
  const style = {left:x,top:y,zIndex:z,opacity:alpha/255,transformOrigin:anchor_x + 'px ' + anchor_y + 'px',
    transform:'rotate(' + rotation + 'deg) scale(' + scale_x + ',' + scale_y + ')',clipPath:crop}
  return file?.url ? <img data-performance-layer={layer.target} draggable={false} alt={layer.name} src={file.url}
    style={{...style,width:background?'100%':undefined,height:background?'100%':undefined}} />
    : <span style={style}>{layer.name} · {file?.failed || !layer.asset ? '无工程预览' : '加载中'}</span>
}

export function Preview({media,layers,camera,safe}:{media:ProjectMedia;layers:Map<string,Layer>;camera:{x:number;y:number};safe:boolean}) {
  const box = useRef<HTMLDivElement>(null)
  const [scale,setScale] = useState(1)
  useLayoutEffect(() => {
    const viewport = box.current
    if (!viewport) return
    const resize = () => setScale(viewport.getBoundingClientRect().width/1920)
    resize()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(resize)
    observer.observe(viewport)
    return () => observer.disconnect()
  },[])
  return <div className="performance-preview" ref={box} aria-label="片段位置预览">
    <div style={{transform:'scale(' + scale + ') translate(' + camera.x + 'px,' + camera.y + 'px)'}}>
      {[...layers.values()].filter(layer => layer.visible).map(layer =>
        <VisualLayer key={layer.target} layer={layer} media={media}/>)}
    </div>
    {safe && <div className="performance-safe" aria-label="画面安全区"/>}
    {!layers.size && <p>当前片段没有独立的图层声明</p>}
  </div>
}

export function peaks(audio:Pick<AudioBuffer,'length'|'getChannelData'|'numberOfChannels'>, columns=180) {
  const values = new Float32Array(columns)
  for (let ch=0; ch<audio.numberOfChannels; ch++) {
    const samples = audio.getChannelData(ch)
    for (let i=0; i<samples.length; i++) {
      const index = Math.floor(i*columns/audio.length)
      values[index] = Math.max(values[index],Math.min(1,Math.abs(samples[i])))
    }
  }
  return values
}

export function AudioWaveform({media,path,offset,seek}:{media:ProjectMedia;path:string;offset:number;seek:number}) {
  const source = useMedia(media,path)
  const audio = useRef<HTMLAudioElement>(null)
  const [wave,setWave] = useState<{url:string;duration?:number;path?:string;failure?:boolean}>()
  const url = source?.url
  useEffect(() => {
    if (!url) return
    const controller = new AbortController()
    const {signal} = controller
    void (async () => {
      const response = await fetch(url,{signal})
      const bytes = Number(response.headers.get('content-length'))
      if (!response.ok || !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > 64*1024*1024) throw new Error()
      const buffer = await response.arrayBuffer()
      if (signal.aborted || buffer.byteLength !== bytes) return
      const decoder = new OfflineAudioContext(1,1,16000)
      const decoded = await decoder.decodeAudioData(buffer)
      if (signal.aborted) return
      const lines = [...peaks(decoded)].map((peak,i) => 'M'+i+' '+(24-peak*23)+'V'+(24+peak*23)).join('')
      setWave({url,duration:Math.round(decoded.duration*1000),path:lines})
    })().catch(() => { if (!signal.aborted) setWave({url,failure:true}) })
    return () => controller.abort()
  },[url])
  const current = wave?.url === url ? wave : undefined
  // Scrubbing moves the audition cursor and never starts or duplicates a sound.
  const position = () => {
    const player = audio.current
    if (!player) return
    player.pause()
    if (Number.isFinite(player.duration)) player.currentTime = Math.max(0,Math.min(player.duration,offset/1000))
  }
  useEffect(() => {
    const player = audio.current
    position()
    return () => { player?.pause() }
    // Seek changes only on a manual jump, not on every playback frame.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[url,seek])
  return <div className="performance-audio">
    <span title={path}>{path.split('/').at(-1)}{current?.duration ? ' · '+current.duration+' ms' : ''}</span>
    {current?.path && <svg aria-label="音频波形" viewBox="0 0 180 48" preserveAspectRatio="none">
      <path d={current.path} stroke="currentColor" strokeWidth=".7"/>
      <path d={'M'+Math.min(180,Math.max(0,offset*180/(current.duration || 1)))+' 0v48'} stroke="var(--warning)"/>
    </svg>}
    {url && <audio key={url} controls preload="metadata" aria-label="单独试听" ref={audio} onLoadedMetadata={position} src={url}/>}
    {source?.failed || current?.failure ? <span>无法读取波形，请检查工程中的声音文件。</span> : !current && <span>读取波形中…</span>}
  </div>
}
