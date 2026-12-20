import { useEffect, useMemo, useRef, useState } from 'react'
import type { IndexView } from '../../../professional/semantic-index.mjs'
import { request, type StudioBridge } from '../bridge'
import { mediaProvider } from '../cast/media'
import type { Propose, SourceProposal } from '../navigation/proposal'
import type { StoryIndex } from '../navigation/useStoryIndex'
import { chapterBatches, collectLines, identify, splitCopies, type Line } from './identity'
import { analyze, audioReader, bindVoices, states, type Match } from './voice'
import './dialogue.css'

interface Props {
  index:StoryIndex
  view:IndexView
  bridge:StudioBridge
  session:string
  language:string
  propose:Propose
  navigate:(path:string,source:string,start:number) => void
}

function Waveform({match}:{match:Match}) {
  const clip=match.clip
  if (!clip) return null
  const maximum=Math.max(...clip.peaks)
  return <div className="voice-waveform">
    <svg role="img" aria-label={'音频波形 · ' + match.row.id?.expected} viewBox={'0 0 ' + clip.peaks.length + ' 24'}
      preserveAspectRatio="none">
      {clip.peaks.map((peak,i) => {
        const half = Math.min(12,Math.max(.2,peak/Math.max(maximum,.001)*12))
        return <rect x={i} width=".76" y={12-half} height={2*half} key={i} />
      })}
    </svg>
    <span>{clip.duration.toFixed(2)} 秒</span>
    <span>{maximum ? '峰值 ' + (20*Math.log10(maximum)).toFixed(1) + ' dBFS' : '静音'}</span>
    {match.delta !== undefined && Math.abs(match.delta) >= .05 &&
      <span className="studio-warning">相对原配音 {match.delta > 0 ? '+' : ''}{match.delta.toFixed(2)} 秒</span>}
    {match.timingUnknown && <span className="studio-warning">原配音时长不可读</span>}
    {clip.url && <audio preload="none" controls src={clip.url} aria-label={'试听 · ' + match.row.id?.expected} />}
  </div>
}

export function DialogueTools({view,index,bridge,session,language,propose,navigate}:Props) {
  const catalog = useMemo(() => collectLines(view),[view])
  const [matches,setMatches] = useState<Match[]>()
  const [chosen,setChosen] = useState(new Set<Match>())
  const [progress,setProgress] = useState('')
  const [error,setError] = useState('')
  const [filter,setFilter] = useState('')
  const [limit,setLimit] = useState(30)
  const [section,chooseSection] = useState(0)
  const [voiceSection,chooseVoiceSection] = useState(0)
  const batches = useMemo(() => chapterBatches(catalog.pending,row=>row.file.file),[catalog])
  const parts = useMemo(() => chapterBatches(matches ?? [],match=>match.row.file.file),[matches])
  const scoped = parts[voiceSection] ?? []
  const requestRef = useRef<AbortController>()
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current=false;requestRef.current?.abort() }
  },[])
  const canCheck = language==='zh' || language==='ja' || language==='en'
  const blocked = !!(catalog.incomplete.length || catalog.invalid.length || catalog.duplicates.size)
  const assigned = catalog.rows.filter(row => !!row.id)
  const ready = scoped.filter(row => row.status === 'ready')
  const visible = scoped.filter(row => !filter || row.status === filter)
  const preview = mediaProvider(bridge,session)
  const counts = new Map<string,number>()
  for (const match of scoped) counts.set(match.status,(counts.get(match.status) ?? 0)+1)

  function locate(row:Line) {
    void index.check(view,row.file.file).then(doc => {
      if (alive.current && index.current(view)) navigate(row.file.file,doc.source,row.span.start)
    }).catch(() => setError('台词已变化，请刷新索引。'))
  }
  async function review(title:string,make:() => readonly SourceProposal[],audio?:Match[]) {
    if (progress) return
    setProgress('正在核对文件…')
    setError('')
    try {
      const plan=make()
      for (const part of plan) {
        const file=await index.check(view,part.path)
        if (!alive.current) return
        if (part.source!==file.source || !index.current(view)) throw new Error('台词已变化，请重新检查。')
      }
      for (const match of audio ?? []) {
        if (await preview(match.candidates[0]) !== match.clip?.url) throw new Error('配音文件已变化，请重新检查。')
        if (!alive.current) return
      }
      if (!index.current(view)) throw new Error('台词已变化，请重新检查。')
      propose(title,plan)
    } catch (failure) {
      if (alive.current) setError(failure instanceof Error ? failure.message : '无法提交修改。')
    } finally { if (alive.current) setProgress('') }
  }
  async function scan() {
    if (!canCheck || !bridge.listAssets || progress) return
    const abort = new AbortController()
    requestRef.current = abort
    setProgress('正在读取语音素材…')
    setError('')
    setMatches(undefined)
    chooseVoiceSection(0)
    setFilter('')
    setLimit(30)
    setChosen(new Set())
    try {
      const reply = await request(() => bridge.listAssets!(session))
      abort.signal.throwIfAborted()
      if (!reply.ok) throw new Error(reply.error.message)
      const data = await analyze(catalog,language,reply.value.assets,audioReader(preview,abort.signal),abort.signal,
        (done,count) => { if (done%10===0 || done===count) setProgress('正在检查配音 · ' + done + ' / ' + count) })
      if (!index.current(view)) throw new Error('台词已变化，请重新检查。')
      setMatches(data)
    } catch (failure) {
      if (!abort.signal.aborted) setError(failure instanceof Error ? failure.message : '检查配音失败。')
    } finally {
      requestRef.current=undefined
      if (alive.current) setProgress('')
    }
  }

  return <div className="studio-lines">
    <h3>台词标识</h3>
    <p>已有 {assigned.length} 条标识，待生成 {catalog.pending.length} 条。宏、动态文本与不完整的剧本需在源码中核对。</p>
    <p>标识随台词移动。纯文本会转换为等价的单条 [ch] 指令，保存文稿后再导出翻译表。</p>
    {catalog.incomplete.length > 0 && <p className="studio-warning">请先检查 {catalog.incomplete.join('、')}</p>}
    {catalog.invalid.map(row => <button key={row.location + row.span.token} type="button" onClick={() => locate(row)}>
      无效标识 · {row.location}</button>)}
    {[...catalog.duplicates].map(([id,rows]) => <div className="voice-conflict" key={id}>
      <strong>重复标识 · {id}</strong>
      <p>选择一条保留原译文，其他副本将分配新标识。</p>
      {rows.map(row => <div key={row.location+row.span.token}>
        <button type="button" onClick={() => locate(row)}>{row.location} · {row.text}</button>
        <button type="button" disabled={!!progress || row.locked} onClick={() =>
          void review('分离台词副本',() => splitCopies(view,row))}>这句保留原标识</button>
      </div>)}
    </div>)}
    {batches.length>1 && <label>标识批次（每组最多 50 章）
      <select value={section} onChange={e => chooseSection(Number(e.target.value))}>
        {batches.map((batch,i) => <option key={i} value={i}>第 {i+1} 组 · {batch.length} 条 · {batch[0].file.file} 起</option>)}
      </select>
    </label>}
    <button type="button" disabled={!!progress || blocked || !batches[section]?.length}
      onClick={() => void review('生成台词标识',() => identify(view,batches[section]))}>预览生成标识</button>
    <h3>配音匹配</h3>
    <p>按文件名精确匹配 <code>assets/voice/{language}/台词标识.wav</code> 或 <code>台词标识.{language}.ogg</code>。
      支持 WAV、OGG、MP3、FLAC。单个文件最多 16 MiB、10 分钟。</p>
    {!canCheck && <p className="studio-warning">语音覆盖支持 zh、en 和 ja。</p>}
    <div className="studio-translation-toolbar">
      <button type="button" disabled={!!progress || !canCheck || blocked || !assigned.length ||
        !bridge.listAssets || !bridge.assetPreviewUrl} onClick={() => void scan()}>检查配音文件</button>
      {progress && <span role="status">{progress}</span>}
      {progress && requestRef.current && <button type="button" onClick={() => requestRef.current?.abort()}>取消检查</button>}
      {matches && <>
        {parts.length>1 && <select aria-label="配音批次" value={voiceSection} onChange={e => {
          chooseVoiceSection(Number(e.target.value)); setChosen(new Set()); setLimit(30); setFilter('')
        }}>
          {parts.map((part,i) => <option key={i} value={i}>第 {i+1} 组 · {part[0].row.file.file} 起</option>)}
        </select>}
        <select aria-label="配音状态" value={filter} onChange={e => { setFilter(e.target.value);setLimit(30) }}>
          <option value="">全部 · {scoped.length}</option>
          {Object.entries(states).map(([key,label]) => <option value={key} key={key}>{label} · {counts.get(key) ?? 0}</option>)}
        </select>
        <button type="button" disabled={!ready.length || !!progress} onClick={() =>
          setChosen(chosen.size === ready.length ? new Set() : new Set(ready))}>
          {ready.length && chosen.size===ready.length ? '取消全选':'选择唯一匹配项'}</button>
        <span>已选择 {chosen.size} 项</span>
        <button type="button" className="studio-primary" disabled={!chosen.size || !!progress}
          onClick={() => canCheck && void review('绑定配音 · ' + language,() => bindVoices(view,language,[...chosen]),[...chosen])}>
          预览配音绑定</button>
      </>}
    </div>
    {error && <p className="studio-error" role="alert">{error}</p>}
    {visible.slice(0,limit).map(match => <article className="voice-match" key={match.row.location+match.row.span.token}>
      <label><input type="checkbox" disabled={!!progress || match.status!=='ready'} checked={chosen.has(match)} onChange={() => {
        const next = new Set(chosen)
        if (next.has(match)) next.delete(match)
        else next.add(match)
        setChosen(next)
      }} />{states[match.status]}</label>
      <div>
        <button type="button" onClick={() => locate(match.row)}>{match.row.location}</button>
        <p>{match.row.cast?.speaker?.expected} · {match.row.text}</p>
        <code>{match.row.id?.expected}</code>
        {match.candidates.map(item => <small key={item.path}>{item.path}</small>)}
      </div>
      <Waveform match={match} />
    </article>)}
    {visible.length > limit && <button type="button" onClick={() => setLimit(n=>n+30)}>显示更多配音</button>}
  </div>
}
