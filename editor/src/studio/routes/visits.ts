import { isKagFile } from '../../lib/kagFiles'
import { useEffect, useMemo, useState } from 'react'
import type { IndexView } from '../../../professional/semantic-index.mjs'
import { request, type StudioBridge, type StudioWorkspace } from '../bridge'
import type { Visit } from '../cast/model'
import type { RouteReport } from './types'

// Keep only the distinct scene identities, never the full trace or choices.
export interface RouteVisits {
  session:string
  project:string
  entry:string
  revisions:Readonly<Record<string,string>>
  visited:readonly Visit[]
  partial:boolean
}

export function summarizeVisits(project:StudioWorkspace,report:RouteReport):RouteVisits|undefined {
  if (report.mode!=='explore' || report.entry!==project.entry) return
  const scenes=new Map<string,Visit>()
  for (const {path,label} of report.nodes) {
    if (!Object.hasOwn(report.revisions,path) || (label && !label.startsWith('*'))) return
    const name=label ? label.slice(1) : null
    scenes.set(JSON.stringify([path,name]),{file:path,name})
  }
  return {session:project.sessionId,project:project.projectId,entry:report.entry,revisions:report.revisions,
    partial:report.status!=='complete' || !!report.omitted || !!report.unparsed.length,visited:[...scenes.values()]}
}

export function matchesIndex(view:IndexView,project:StudioWorkspace,report:RouteVisits) {
  const paths=project.documents.filter(path=>isKagFile(path))
  return !view.errors.size && new Set(paths).size===paths.length && paths.includes(project.entry) &&
    paths.length===view.files.size && paths.length===Object.keys(report.revisions).length &&
    paths.every(path=>{
      const file=view.files.get(path)
      return file && !file.dirty && Object.hasOwn(report.revisions,path) && file.revision===report.revisions[path]
    })
}

// A closed chapter can change outside Studio without an open buffer event.
// On entry to the panel check all revisions, with bounded concurrent reads.
export function useVerifiedVisits(bridge:StudioBridge,project:StudioWorkspace,view?:IndexView,run?:RouteVisits) {
  const report=run && run.session===project.sessionId && run.project===project.projectId && run.entry===project.entry
    ? run : undefined
  const check=useMemo(()=>report && view ? {report,view,project,bridge} : undefined,[report,view,project,bridge])
  const [checked,record]=useState<{check:typeof check;valid:boolean}>()
  useEffect(()=>{
    if (!check) return
    const {report,view,project,bridge}=check
    let stopped=false
    const chapters=[...view.files.values()]
    let next=0,valid=matchesIndex(view,project,report)
    async function verify() {
      while (!stopped && valid && next<chapters.length) {
        const file=chapters[next++]
        const answer=await request(()=>bridge.readDocument(project.sessionId,file.file))
        if (!answer.ok || answer.value.path!==file.file || answer.value.revision!==file.revision ||
            answer.value.text!==file.raw) valid=false
      }
    }
    void Promise.all(Array.from({length:Math.min(4,chapters.length)},verify)).then(()=>{
      if (!stopped) record({check,valid})
    })
    return ()=>{ stopped=true }
  },[check])
  if (!check) return {hint:'未采集'}
  if (checked?.check!==check) return {hint:'正在核对已保存剧本'}
  if (!checked.valid) return {hint:'剧本已变化，请重新探索'}
  return {visited:check.report.visited,partial:check.report.partial}
}
