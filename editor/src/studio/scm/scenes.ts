import type { Semantics } from '../../../professional/semantic-index.mjs'
import { sourceCoordinates } from '../navigation/snapshot'

export type Part = {line:number;text:string}
type Sections = Map<string,Part>
export type SceneChange = {
  name:string; state:'added'|'removed'|'moved'|'modified'|'conflict'
  before?:Part; after?:Part; ours?:Part; theirs?:Part
}

// Both Git blobs and the live editor can use BOM/CRLF. Only the installed
// grammar decides what constitutes a label, never a line-prefix heuristic.
export function scenes(source:string, data:Semantics):Sections {
  const at = sourceCoordinates(source)
  const output:Sections = new Map()
  if (at.length !== data.bytes || data.issues.some(item => ['duplicate','limit','syntax'].includes(item.kind))) {
    throw new Error('存在重名标签或不完整的语法，请查看原始差异。')
  }
  let previous = '', start = 0
  const finish = (end:number) => {
    if (end<=start) return
    output.set(previous,{line:at.position(start).line,text:at.display.slice(at.units(start),at.units(end))})
  }
  for (const def of data.definitions) {
    const token=data.tokens[def.token-1]
    if (token?.cmd !== 'label' || token.start<start || !def.name ||
        at.display.slice(at.units(def.start),at.units(def.end)) !== def.name) {
      throw new Error('标签定位与提交内容不一致。')
    }
    finish(token.start)
    previous='*'+def.name
    if (output.has(previous)) throw new Error('同一文件含重名标签。')
    start=token.start
  }
  finish(data.bytes)
  return output
}

export function compareScenes(before:Sections,after:Sections,ours?:Sections,theirs?:Sections):SceneChange[] {
  const order = (a:Sections,b:Sections) => new Map([...a.keys()].filter(id => b.has(id)).map((id,i) => [id,i]))
  const oldOrder = order(before,after), newOrder = order(after,before)
  const result:SceneChange[] = []
  const names = new Set([...after.keys(),...before.keys(),...ours?.keys() ?? [],...theirs?.keys() ?? []])
  for (const name of names) {
    const base=before.get(name), current=after.get(name), local=ours?.get(name), other=theirs?.get(name)
    const divergent = ours && theirs && local?.text !== other?.text
    const moved = oldOrder.get(name) !== newOrder.get(name)
    if (!divergent && !moved && base?.text === current?.text) continue
    const both = divergent && base?.text !== local?.text && base?.text !== other?.text
    result.push({name,state:both ? 'conflict' : !base ? 'added' : !current ? 'removed' :
      current.text===base.text && moved ? 'moved' : 'modified',before:base,after:current,ours:local,theirs:other})
  }
  return result
}
