import { isKagFile } from '../../lib/kagFiles'
import { useEffect, useState } from 'react'
import type { IndexView, Target } from '../../../professional/semantic-index.mjs'
import type { useStudioWorkspace } from '../workspace'
import type { useSourceEditor } from '../sourceEditor'
import { coordinates, stateText, symbolAt } from './catalog'
import { compileProposal, type Preview, type Propose } from './proposal'
import type { EditRequest } from './EditReview'
import type { StoryIndex } from './useStoryIndex'

export type ProjectEdits = ReturnType<typeof useProjectEdits>
export function useProjectEdits(index:StoryIndex,workspace:ReturnType<typeof useStudioWorkspace>,
  editor:ReturnType<typeof useSourceEditor>, blocked:boolean,lookup:(target:Target) => void) {
  const [review,setReview] = useState<EditRequest>()
  const [error,notify] = useState('')
  const {project,history} = workspace.state
  const session = project?.sessionId
  const view = index.view
  const disabled = blocked || !!project?.recovery?.blocked
  const undo = history?.past.at(-1)
  const redo = history?.future.at(-1)
  const [deferred,setDeferred] = useState<{path:string;version?:number;session:string;line:number;column:number;key:string;shift:boolean}>()
  const selected = history && (history.latest ?? undo ?? redo)
  const needsIndex = '正在索引剧本，请稍后再试。'

  const propose:Propose = (title,changes,review=[]) => {
    if (disabled) throw new Error('请先处理当前操作或恢复冲突。')
    if (!view) throw new Error(needsIndex)
    if (changes.some(row => view.files.get(row.path)?.source !== row.source)) throw new Error('剧本已改变，请重新采样。')
    setReview({view,preview:{title,changes,review}})
  }

  function rename(target:Target) {
    if (disabled || !view) { notify(disabled ? '当前不能改写剧本。' : needsIndex);return }
    if (target.state !== 'resolved' || !target.name) { notify('此位置不能自动改名 · ' + stateText[target.state]);return }
    setReview({view,target})
  }

  async function apply(preview:Preview) {
    if (!session || disabled || !review || !index.current(review.view)) throw new Error('工程已变化，请重新打开预览。')
    const group = await compileProposal(session,review.view,preview)
    if (!index.current(review.view)) throw new Error('开始修改前文稿已更新。')
    await workspace.runGroup(group,'apply',editor.commitBatch)
    setReview(undefined)
    notify('')
  }

  function replay(direction:'undo'|'redo') {
    const group = direction === 'undo' ? undo : redo
    if (!group || disabled) return
    void workspace.runGroup(group,direction,editor.commitBatch).catch(() => {
      // The workspace exposes the paths that diverged. Keep the history.
    })
  }

  function requiresProject(view:IndexView,path:string,target:Target,rename:boolean) {
    if (target.file !== path || target.state !== 'resolved' || !target.name) return true
    if (view.incoming(path,target.name).some(ref => ref.file !== path || !!ref.edge.path)) return true
    return rename && (view.errors.size > 0 || [...view.files.values()].some(f => !f.data.complete))
  }
  function find(path:string,line:number,column:number) {
    const file = view?.files.get(path)
    if (!file || !view) return
    try { return symbolAt(view,path,coordinates(file).offset(line,column)) }
    catch { return }
  }
  // Also guard context-menu Rename. A single-model provider must never
  // silently rename only the first chapter of a project-wide operation.
  function allowLocalRename(path:string,line:number,column:number) {
    if (!index.supported) return true
    const target = find(path,line,column)
    return !!view && !!target && !disabled && !requiresProject(view,path,target,true)
  }
  function handleKey(event:KeyboardEvent) {
    if (!index.supported || !session || event.altKey || event.isComposing) return false
    const key = event.key.toLowerCase()
    if (deferred) setDeferred(undefined)
    const path = workspace.live.current.active
    const control = event.ctrlKey || event.metaKey
    if (!path || !editor.hasFocus()) return false
    if (control && (key === 'z' || key === 'y')) {
      const direction = key === 'y' || event.shiftKey ? 'redo' : 'undo'
      const group = direction === 'undo' ? undo : redo
      const document = workspace.live.current.files.find(file => file.saved.path === path)
      const plan = group?.files.find(item => item.path === path)
      if (!plan || !document || document.text !== (direction === 'undo' ? plan.after : plan.before)) return false
      if (!event.repeat) replay(direction)
      return true
    }
    if (control || (key !== 'f2' && key !== 'f12') || !isKagFile(path)) return false
    const pos = editor.position()
    if (!pos) return false
    if (!view) {
      if (index.error) notify(index.error)
      else setDeferred({path,version:workspace.active?.version,session,line:pos.lineNumber,column:pos.column,key,shift:event.shiftKey})
      return true
    }
    return resolveKey(path,pos.lineNumber,pos.column,key,event.shiftKey)
  }
  function resolveKey(path:string,line:number,column:number,key:string,shift:boolean) {
    if (!view) return false
    const target = find(path,line,column)
    if (!target || !requiresProject(view,path,target,key === 'f2')) return false
    if (key === 'f2') rename(target)
    else if (shift) lookup(target)
    else if (target.state !== 'resolved' || !target.file) notify('无法跳转 · ' + stateText[target.state])
    else {
      const file = target.file
      void index.check(view,file).then(doc => {
        if (index.current(view)) return editor.navigate(file,doc.source,target.start ?? 0)
      }).catch(reason => notify(reason.message))
    }
    return true
  }
  useEffect(() => {
    if (!deferred) return
    const pos = editor.position()
    if (!editor.hasFocus() || disabled || deferred.session !== session || deferred.path !== workspace.state.active ||
        deferred.version !== workspace.active?.version || pos?.lineNumber !== deferred.line || pos.column !== deferred.column) {
      setDeferred(undefined)
      return
    }
    if (!view && !index.error) return
    setDeferred(undefined)
    if (index.error) { notify(index.error);return }
    const {path,line,column,key,shift} = deferred
    if (!resolveKey(path,line,column,key,shift)) {
      void editor.runAction(key === 'f2' ? 'editor.action.rename' :
        shift ? 'editor.action.goToReferences' : 'editor.action.revealDefinition')
    }
  })
  return {review,apply,propose,rename,handleKey,allowLocalRename,error,notify,pending:deferred?.key,
    close:() => setReview(undefined),undo,redo,selected,replay,disabled}
}
