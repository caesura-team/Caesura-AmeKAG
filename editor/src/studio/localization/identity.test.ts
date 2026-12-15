import { expect, it } from 'vitest'
import { SemanticIndex, type Semantics } from '../../../professional/semantic-index.mjs'
import { planSourceEdits } from '../positionedEdits'
import { sampleView, station } from '../graph/sample'
import { collectLines, identify, splitCopies, chapterBatches } from './identity'

async function repeat(id?:string) {
  const source = id ? '[ch name=Rain line_id=' + id + ' text=Wait]' : '[ch name=Rain text=Wait]'
  return new SemanticIndex().sync({
    paths:['a.ks','b.ks'],buffers:new Map(),read:async () => ({text:source,revision:'1'}),
    parse:async () => {
      const row = {token:1,cmd:'ch',start:0,end:source.length}
      const param = (field:string,expected:string) => {
        const start=source.indexOf(expected)
        return {field,expected,start,end:start+expected.length}
      }
      const data:Semantics = {schema:1,bytes:source.length,complete:true,definitions:[],exits:[],assets:[],
        tokens:[row],edges:[],issues:[],cast:[{...row,from:null,speaker:param('name','Rain'),text:param('text','Wait'),
          lineId:id ? param('line_id',id) : undefined}]}
      return data
    },
  })
}

it('mints an independent identifier per occurrence through one grouped proposal', async () => {
  const view = await repeat()
  const {rows} = collectLines(view)
  const changes = identify(view,rows)
  expect(changes).toHaveLength(2)
  const first = changes[0].edits[0], second = changes[1].edits[0]
  expect(first.text).toMatch(/^ line_id="ln_[a-f0-9]{32}"$/)
  expect(first.text).not.toBe(second.text)
  expect(first.expected).toBe('')
  expect(first.start).toBe(changes[0].source.length-1)
  expect(view.files.get('a.ks')!.source).not.toContain('line_id')
  expect(() => identify(view,[{...rows[0],file:{...rows[0].file}}])).toThrow()
})

it('requires explicit ownership of a copied ID and leaves the chosen original unchanged', async () => {
  const view=await repeat('ln_duplicate')
  const result=collectLines(view)
  expect(result.duplicates.get('ln_duplicate')).toHaveLength(2)
  expect(() => identify(view,result.rows)).toThrow()
  const changes=splitCopies(view,result.rows[1])
  expect(changes).toHaveLength(1)
  expect(changes[0].path).toBe('a.ks')
  expect(changes[0].edits[0].expected).toBe('ln_duplicate')
  expect(changes[0].edits[0].text).toMatch(/^ln_[a-f0-9]{32}$/)
})

it('includes option captions in byte-based migration without shifting surrounding content', async () => {
  const view = await sampleView()
  for (const file of view.files.values()) file.data.cast=[]
  const lines = collectLines(view).rows
  expect(lines.map(row => row.text)).toEqual(['看海','回家'])
  const [patch] = identify(view,lines)
  expect(patch.path).toBe(station)
  const changes = planSourceEdits(patch.source,patch.edits)
  expect(changes.map(change => patch.source[change.rangeOffset])).toEqual([']',']'])
})

it('splits a 100-chapter migration at document boundaries without losing repeated lines', () => {
  const paths = Array.from({length:100},(_,i) => 'chapter' + i + '.ks')
  const source = [...paths,...paths.slice().reverse()].map((path,i) => ({path,i}))
  const batches = chapterBatches(source,item => item.path)
  expect(batches.map(items => new Set(items.map(item => item.path)).size)).toEqual([50,50])
  expect(batches.map(items => items.length)).toEqual([100,100])
  expect(batches.flat().sort((a,b) => a.i - b.i)).toEqual(source)
})
