import { request, type StudioBridge, type StudioWorkspace } from '../bridge'
import type { ReplacementFile } from '../searchReplace'
import { displaySource } from '../sourceText'
import type { OpenDocument } from '../workspace'
import { historyConflicts, verifyFile, type Group, type Direction } from './proposal'

export async function prepareGroup(bridge:StudioBridge,project:StudioWorkspace,buffers:readonly OpenDocument[],group:Group,direction:Direction) {
  if (group.sessionId !== project.sessionId || !group.files.length || group.files.length > 50 ||
      new Set(group.files.map(plan => plan.path)).size !== group.files.length) throw new Error('工程或操作组已变化。')
  if (direction !== 'apply') {
    const changed = historyConflicts(group,buffers,direction)
    if (changed.length) throw new Error('整组操作已暂停。请核对后来修改或关闭的文稿：' + changed.join('、'))
  }
  const models:ReplacementFile[] = []
  const updated = new Map<string,OpenDocument>()
  const errors:string[] = []
  const documents = new Set(project.documents)
  for (const plan of group.files) {
    const path = plan.path
    const open = buffers.find(file => file.saved.path === path)
    if (!documents.has(path) || open?.conflict || open?.draft || open?.saving || open?.checkingDisk) {
      errors.push(path)
      continue
    }
    const disk = await request(() => bridge.readDocument(project.sessionId,path))
    if (!disk.ok || disk.value.path !== path || disk.value.revision !== (open?.saved.revision ?? plan.revision) ||
        (open && disk.value.text !== open.saved.text)) { errors.push(path);continue }
    if (!open) {
      const draft = await request(() => bridge.loadDraft(project.sessionId,path))
      if (!draft.ok || (draft.value && draft.value.text !== disk.value.text)) { errors.push(path);continue }
    }
    const raw = open?.text ?? disk.value.text
    const source = displaySource(raw)
    const text = direction === 'undo' ? plan.before : plan.after
    if (direction === 'apply') {
      const verified = verifyFile(project.sessionId,plan,raw,disk.value.revision,open?.version ?? 0)
      models.push({path,source,edits:verified.changes})
    } else {
      // Restoring the confirmed raw string also restores mixed line endings.
      // Monaco only sees the normalized projection.
      models.push({path,source,edits:[{rangeOffset:0,rangeLength:source.length,text:displaySource(text)}]})
    }
    updated.set(path,{saved:open?.saved ?? disk.value,text,saving:false})
  }
  if (errors.length) throw new Error('未修改任何文稿。请核对磁盘版本和草稿：' + errors.join('、'))
  return {models,updated}
}
