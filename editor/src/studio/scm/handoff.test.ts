import {expect,it} from 'vitest'
import {sampleView,station} from '../graph/sample'
import {credits,creditsEdit,inventory,manifest, type RecordCredit} from './handoff'

const full = 'a'.repeat(64)
const background:RecordCredit = {path:'assets/bg/white.png',sha256:full,
  origin:'external',credit:'示例画师',license:'仅限此测试工程'}

it('roundtrips explicit credits as a comment without shifting the story or previous metadata',async () => {
  const entry=(await sampleView()).files.get(station)!
  const edit=creditsEdit(entry,[background])
  expect(edit.start).toBe(entry.bytes)
  expect(edit.end).toBe(entry.bytes)
  expect(edit.text).toMatch(/^; @caesura-credits-v1 /)
  const source=entry.source+edit.text
  const updated={...entry,source,raw:source,bytes:new TextEncoder().encode(source).length}
  expect(credits(updated)).toEqual([background])
  const replacement=creditsEdit(updated,[{...background,credit:'新署名'}])
  expect(replacement.start).toBe(entry.bytes)
  expect(replacement.expected).toBe(edit.text.trimEnd())
  expect(() => creditsEdit(entry,[background,background])).toThrow()
  expect(() => creditsEdit(entry,[{...background,path:'../../outside.png'}])).toThrow()
  expect(() => creditsEdit(entry,[{...background,credit:'C:\\Users\\author'}])).toThrow()
  expect(() => credits({...updated,data:{...updated.data,tokens:[{start:0,end:updated.bytes,cmd:'iscript',token:1}]}})).toThrow()
})

it('never infers a license for a copy or a same-name replacement and emits no script text',async () => {
  const view=await sampleView()
  const file=view.files.get(station)!
  const media = {...file.data.definitions[0],path:background.path,field:'storage',cmd:'bg',mode:'static' as const}
  file.data.assets.push(media)
  const scanned=inventory(view,[background.path,'assets/fg/twin.png'],[background])
  const docs=[{path:station,sha256:'b'.repeat(64)}]
  const hashes=new Map([[background.path,full],['assets/fg/twin.png',full]])
  const report=manifest(station,null,docs,scanned,hashes,[background])
  expect(report.status).toBe('needs-review')
  expect(report.assets[0]).toEqual({...background,references:1})
  expect(report.assets[1]).toMatchObject({origin:'unreviewed',credit:'',license:''})
  expect(JSON.stringify(report)).not.toContain('看海')
  const changed=manifest(station,null,docs,scanned,new Map([[background.path,'f'.repeat(64)]]),[background])
  expect(changed.issues.some(i => i.code === 'ASSET_CHANGED')).toBe(true)
  expect(changed.assets[0].origin).toBe('unreviewed')
  const ready=manifest(station,'e'.repeat(40),docs,scanned,hashes,[background,
    {...background,path:'assets/fg/twin.png',origin:'original',license:'自制'}])
  expect(ready.status).toBe('inventory-complete')
  file.data.assets.push({...media,mode:'dynamic',path:'$f.img'})
  const unresolved=inventory(view,[],[])
  expect(unresolved.issues.some(i => i.code === 'DYNAMIC_REFERENCE')).toBe(true)
  expect(unresolved.references.has('$f.img')).toBe(false)
})
