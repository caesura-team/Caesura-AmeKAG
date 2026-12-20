const {createHash}=require('node:crypto')
const {studioError}=require('./workspace.cjs')
const {assetInfo}=require('./asset-preview.cjs')

const invalid=()=>studioError('INVALID_HANDOFF','交接清单包含未核实的数据或超出 2 MiB，请重新核对。')
const changed=()=>studioError('STALE_SOURCE','交接清单生成后工程已变化，请刷新并重新核对。')
const text=(s,n=4096)=>typeof s==='string' && s.length<=n && s.isWellFormed() && !/[\x00-\x1f\x7f]/.test(s)
const relative=s=>text(s) && !/[\\:]/.test(s) && s.split('/').every(part=>part && part!=='.' && part!=='..')
const keys=(row,names)=>row && typeof row==='object' && !Array.isArray(row) && Object.keys(row).every(key=>names.includes(key))
const sha=s=>typeof s==='string' && /^[0-9a-f]{64}$/.test(s)

async function hashAsset(projects,id,file) {
  const hash=createHash('sha256')
  let size,revision,offset=0
  do {
    const length=256*1024
    const row=await projects.readAsset(id,file,{offset,length,...(revision && {expectedRevision:revision})})
    if (!Number.isSafeInteger(row.size) || row.size<=0 || row.size>64*1024*1024 ||
      (revision && (row.revision!==revision || row.size!==size)) || !row.revision) throw changed()
    size=row.size;revision=row.revision
    const bytes=Buffer.from(row.bytes,'base64')
    if (bytes.length!==Math.min(size-offset,length) || bytes.toString('base64')!==row.bytes) throw changed()
    hash.update(bytes)
    offset+=bytes.length
  } while(offset<size)
  return hash.digest('hex')
}

async function reviewHandoff(projects,id,report) {
  if (!keys(report,['schema','entry','head','source','status','documents','assets','issues']) ||
      report.schema!==1 || report.source!=='saved-project' || !relative(report.entry) ||
      !['needs-review','inventory-complete'].includes(report.status) ||
      (report.head!==null && (typeof report.head!=='string' || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(report.head))) ||
      ![report.documents,report.assets,report.issues].every(rows=>Array.isArray(rows)&&rows.length<=16384)) throw invalid()
  const complete=report.status==='inventory-complete'
  const checked=new Set()
  for (const row of report.documents) {
    if (!keys(row,['path','sha256']) || !relative(row.path) || !sha(row.sha256) || checked.has(row.path)) throw invalid()
    checked.add(row.path)
  }
  if (!checked.has(report.entry) || (complete && report.issues.length)) throw invalid()
  for (const row of report.assets) {
    if (!keys(row,['path','sha256','references','origin','credit','license']) || !relative(row.path) ||
        checked.has(row.path) || !text(row.credit,1024) || !text(row.license,1024) ||
        !Number.isSafeInteger(row.references) || row.references<0 || !['unreviewed','original','external'].includes(row.origin) ||
        (row.sha256!==null && !sha(row.sha256)) ||
        (complete && (row.origin==='unreviewed' || !row.sha256 || !row.license.trim()))) throw invalid()
    checked.add(row.path)
  }
  if (report.issues.some(i=>!keys(i,['code','path']) || !text(i.code,96) || (i.path!==undefined && !relative(i.path)))) throw invalid()
  const data=JSON.stringify(report,null,2)+'\n'
  if (Buffer.byteLength(data)>2097152) throw invalid()
  const {workspace}=await projects.writable(id)
  if (report.entry!==workspace.entry) throw changed()
  const files = new Set(workspace.documents)
  for (const row of report.documents) {
    if (!files.has(row.path) || (await projects.read(id,row.path)).revision!==row.sha256) throw changed()
  }
  for (const row of report.assets) {
    if (row.sha256 && (!assetInfo(row.path) || await hashAsset(projects,id,row.path)!==row.sha256)) throw changed()
  }
  await projects.writable(id)
  return data
}

module.exports={reviewHandoff}
