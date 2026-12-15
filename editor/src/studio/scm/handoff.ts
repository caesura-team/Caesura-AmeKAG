import type { IndexedFile, IndexView } from '../../../professional/semantic-index.mjs'
import { readDirectory } from '../cast/profile'
import { declaration } from '../skin/theme'
import type { PositionedEdit } from '../positionedEdits'

export type Origin = 'unreviewed'|'original'|'external'
export interface Credit { origin:Origin; credit:string; license:string }
export type RecordCredit = Credit & {path:string;sha256:string}
export type HandoffReport = {
  schema:1; entry:string; head:string|null; source:'saved-project'; status:'needs-review'|'inventory-complete'
  documents:{path:string;sha256:string}[]
  assets:({path:string;sha256:string|null;references:number} & Credit)[]
  issues:{code:string;path?:string}[]
}

type Issue = HandoffReport['issues'][number]
const marker = '; @caesura-credits-v1 '
const digest = /^[a-f0-9]{64}$/
const bad = () => new Error('署名记录无效，请核对来源、许可、相对路径和内容摘要。')
const bounded = (text:string) => typeof text === 'string' && text.length<=1024 &&
  !/[\0-\x1f\x7f\ud800-\udfff\\]|(?:^|\s)(?:[a-z]:)?\/|:\/\/[^/\s]*@/iu.test(text)
const relative = (path:string) => typeof path === 'string' && path.length<=4096 &&
  path.split('/').every(part => part && part!=='.' && part!=='..' && !/[\\:\0-\x1f\x7f\ud800-\udfff]/u.test(part))
const length = (text:string) => new TextEncoder().encode(text).length
const compare = (a:{path:string},b:{path:string}) => a.path<b.path ? -1 : a.path>b.path ? 1 : 0

function checked(rows:RecordCredit[]) {
  if (!Array.isArray(rows) || rows.length>16384) throw bad()
  const used = new Set<string>()
  for (const row of rows) {
    if (!row || Object.keys(row).sort().join(',') !== 'credit,license,origin,path,sha256' ||
        !relative(row.path) || !row.path.startsWith('assets/') || !digest.test(row.sha256) ||
        !['original','external'].includes(row.origin) || !bounded(row.credit) || !row.credit.trim() ||
        !bounded(row.license) || !row.license.trim() || used.has(row.path)) throw bad()
    used.add(row.path)
  }
  return [...rows].sort(compare)
}

function existing(file:IndexedFile) {
  const matches=[...file.source.matchAll(/^; @caesura-credits-v[^\n]*/gm)]
  if (!matches.length) return
  const [line]=matches[0]
  if (matches.length!==1 || !line.startsWith(marker) || length(line)>512*1024) throw bad()
  const start=length(file.source.slice(0,matches[0].index!)),end=start+length(line)
  // In a long literal, script or command this is the author's content.
  if (file.data.tokens.some(token => token.start<end && token.end>start)) throw bad()
  let rows:RecordCredit[]
  try { rows=JSON.parse(line.slice(marker.length)) } catch { throw bad() }
  return {rows:checked(rows),span:{start,end,expected:line}}
}

export function credits(file:IndexedFile) {
  return existing(file)?.rows ?? []
}

export function creditsEdit(file:IndexedFile,rows:RecordCredit[]):PositionedEdit {
  const previous=existing(file)
  if (file.data.issues.some(issue => issue.kind==='syntax' || issue.kind==='limit')) throw bad()
  const text=rows.length ? marker+JSON.stringify(checked(rows)) : ''
  if (length(text)>512*1024) throw new Error('署名记录超过 512 KiB，请分开整理许可条款。')
  if (previous) return {...previous.span,text}
  return {start:file.bytes,end:file.bytes,expected:'',text:(file.source && !file.source.endsWith('\n') ? '\n':'') + text + '\n'}
}

export function inventory(view:IndexView,known:readonly string[],recorded:RecordCredit[]) {
  const references = new Map<string,number>()
  const issues:Issue[] = []
  function add(path:string,reference:boolean) {
    if (!relative(path) || !path.startsWith('assets/')) { issues.push({code:'INVALID_REFERENCE'});return }
    references.set(path,(references.get(path) ?? 0) + Number(reference))
  }
  for (const path of known) add(path,false)
  for (const item of recorded) add(item.path,false)
  for (const [path,file] of view.files) {
    for (const asset of file.data.assets) if (asset.mode==='static') add(asset.path,true)
    if (file.data.assets.some(asset => asset.mode!=='static') ||
        file.data.issues.some(issue => ['macro','lua','dynamic','unknown','invalid'].includes(issue.kind))) {
      issues.push({code:'DYNAMIC_REFERENCE',path})
    }
    if (file.data.issues.some(issue => ['limit','syntax','duplicate'].includes(issue.kind))) {
      issues.push({code:'INCOMPLETE_INDEX',path})
    }
    try {
      const image=declaration(file.source)?.theme.components.find(item => item.id==='image')?.asset
      if (image) add(image,true)
      for (const asset of readDirectory(file.source).assets) add(asset.path,true)
    } catch { issues.push({code:'UNKNOWN_METADATA',path}) }
  }
  for (const path of view.errors.keys()) issues.push({code:'INCOMPLETE_INDEX',path})
  return {references,issues}
}

export function manifest(entry:string,head:string|null,documents:HandoffReport['documents'],scan:ReturnType<typeof inventory>,
  hashes:ReadonlyMap<string,string>,recorded:RecordCredit[],extra:readonly Issue[]=[]):HandoffReport {
  const known = new Map(checked(recorded).map(row=>[row.path,row]))
  const issues=[...scan.issues,...extra]
  const assets:HandoffReport['assets']=[]
  for (const [path,references] of scan.references) {
    const row=known.get(path)
    const sha256=hashes.get(path) ?? null
    if (!sha256) issues.push({code:'MISSING_ASSET',path})
    else if (row && row.sha256!==sha256) issues.push({code:'ASSET_CHANGED',path})
    else if (!row) issues.push({code:'UNREVIEWED_CREDIT',path})
    // Neither the filename nor equal bytes at a different path grant a
    // license. Carry a declaration only for this exact file and revision.
    if (row && row.sha256===sha256) assets.push({...row,references})
    else assets.push({path,sha256,references,origin:'unreviewed',credit:'',license:''})
  }
  const result:HandoffReport={schema:1,entry,head,source:'saved-project',
    status:issues.length ? 'needs-review':'inventory-complete',documents:[...documents].sort(compare),
    assets:assets.sort(compare),issues}
  if (length(JSON.stringify(result,null,2)+'\n') > 2*1024*1024) throw new Error('交接清单超过 2 MiB。')
  return result
}
