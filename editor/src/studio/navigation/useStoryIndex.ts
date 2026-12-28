import { isKagFile } from '../../lib/kagFiles'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { SemanticIndex, type IndexView, type Stats } from '../../../professional/semantic-index.mjs'
import { request, type StudioBridge, type StudioWorkspace } from '../bridge'
import type { OpenDocument } from '../workspace'

type Job = { project:StudioWorkspace|null; stamp:string; refresh:number }
type Result = { job:Job; view?:IndexView; progress?:Stats; error?:string }

export type StoryIndex = ReturnType<typeof useStoryIndex>
export function useStoryIndex(bridge:StudioBridge, project:StudioWorkspace|null, files:readonly OpenDocument[], active?:string) {
  const session = project?.sessionId
  const supported = !!(bridge.cancelIndex && bridge.languageQuery)
  const index = useMemo(() => new SemanticIndex(), [bridge, session])
  const [refreshId, refresh] = useState(0)
  const stamp = JSON.stringify(files.filter(f => isKagFile(f.saved.path)).map(f =>
    [f.saved.path, f.version, !!f.draft, !!f.conflict, !!f.checkingDisk]))
  const job = useMemo(() => ({project,stamp,refresh:refreshId}), [project,stamp,refreshId])
  const last = useRef<Job>()
  const [result,setResult] = useState<Result>()
  const currentResult = result?.job === job ? result : undefined
  const view = currentResult?.view
  const latest = useRef({files,active,view})
  latest.current = {files,active,view}

  useEffect(() => {
    if (!supported || !project || !session) return
    const abort = new AbortController()
    const reload = last.current?.project !== project || last.current.refresh !== job.refresh
    const analyze = async () => {
      const buffers = new Map(latest.current.files.map(file => [file.saved.path, {
        text:file.text, revision:file.saved.revision, version:file.version, dirty:file.text !== file.saved.text,
      }]))
      try {
        const next = await index.sync({
          signal:abort.signal,paths:project.documents,active:latest.current.active,buffers,reload,
          async read(path) {
            const reply = await request(() => bridge.readDocument(session,path))
            if (!reply.ok) throw new Error(reply.error.message)
            if (reply.value.path !== path) throw new Error('读取的剧本路径不一致。')
            return reply.value
          },
          async parse(path,text) {
            const reply = await request(() => bridge.languageQuery!(session,{ method:'semantics',path,text }))
            if (!reply.ok) throw new Error(reply.error.message)
            if (reply.value.method !== 'semantics') throw new Error('语言服务版本不兼容。')
            return reply.value.data
          },
          progress:stats => {
            if (stats.completed === 1 || stats.completed % 5 === 0) setResult({job,progress:stats})
          },
        })
        if (!abort.signal.aborted) {
          last.current = job
          setResult({job,view:next,progress:next.stats})
        }
      } catch (error) {
        if (!abort.signal.aborted) setResult({job,error:error instanceof Error ? error.message : '无法建立工程索引。'})
      }
    }
    // Delay only successive edits. Opening a new project starts at the
    // current chapter before scheduling any of the background readers.
    const timer = window.setTimeout(analyze, reload && !index.view ? 0 : 140)
    return () => {
      window.clearTimeout(timer)
      abort.abort()
      index.cancel()
      if (last.current !== job) void request(() => bridge.cancelIndex!(session))
    }
  },[bridge,index,job,project,session,supported])

  const current = useCallback((snapshot:IndexView) => latest.current.view === snapshot,[])
  const check = useCallback(async (snapshot:IndexView,path:string) => {
    const doc = snapshot.files.get(path)
    const stale = () => new Error('剧本已变化，请刷新工程索引后重试。')
    if (!session || !doc || !current(snapshot)) throw stale()
    const open = latest.current.files.find(f => f.saved.path === path)
    if (open) {
      if (open.version !== doc.version || open.saved.revision !== doc.revision || open.text !== doc.raw) throw stale()
    } else {
      const disk = await request(() => bridge.readDocument(session,path))
      if (!disk.ok) throw new Error(disk.error.message)
      if (!current(snapshot) || disk.value.path !== path || disk.value.revision !== doc.revision ||
          disk.value.text !== doc.raw) throw stale()
    }
    return doc
  },[bridge,current,session])
  return { supported,view,current,check,refresh:useCallback(() => refresh(v => v + 1),[]),
    progress:currentResult?.progress,error:currentResult?.error }
}
