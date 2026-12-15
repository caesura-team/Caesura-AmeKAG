import { describe, expect, it } from 'vitest'
import { SemanticIndex, type Semantics } from '../../../professional/semantic-index.mjs'
import { compileProposal, rename, verifyFile, advanceHistory, historyConflicts } from './proposal'
import { displaySource } from '../sourceText'

const local = 'a.ks', remote = 'assets/script/side.ks'
async function setup(issue=false) {
  const source = '\ufeff; 你好🌙\r\n[jump target="side.ks::*start"]\n*start\r[end]'
  const view = await new SemanticIndex().sync({
    paths:[remote,local],active:local,buffers:new Map([[local,{text:source,version:4,revision:'first',dirty:true}]]),
    read:async () => ({text:'*start\r\n*busy\n[end]',revision:'second'}),
    parse:async (path,text) => {
      const offset = (index:number) => new TextEncoder().encode(text.slice(0,index)).length
      const span = (i:number,name='start') => ({token:i,cmd:'label',start:offset(i),end:offset(i)+name.length,expected:name,name})
      const data: Semantics = {schema:1,bytes:offset(text.length),complete:!issue || path !== local,tokens:[],definitions:[span(text.lastIndexOf('start'))],
        assets:[],issues:[],exits:[],edges:[]}
      if (path === local) {
        data.edges.push({...span(text.indexOf('start')),path:remote,kind:'jump',mode:'label',target:'side.ks::*start',from:null})
        if (issue) data.issues.push({...span(text.indexOf('start')),kind:'macro',from:null})
      } else data.definitions.push(span(text.indexOf('busy'),'busy'))
      return data
    },
  })
  return {source,view,target:{file:remote,name:'start',state:'resolved' as const}}
}

describe('reviewed multi-document operations',() => {
  it('renames only the resolved declaration and explicit callers, retaining unrelated bytes',async () => {
    const {view,source,target} = await setup(true)
    const preview = rename(view,target,'*side')
    expect(preview.review).toHaveLength(1)
    const plan = await compileProposal('a',view,preview)
    expect(plan.files.map(f => f.path).sort()).toEqual([local,remote].sort())
    const main = plan.files.find(f => f.path === local)!
    expect(main.after).toBe(source.replace('::*start','::*side'))
    expect(main.before).toBe(source)
    expect(view.files.get(local)?.raw).toBe(source)
    expect(verifyFile('a',main,source,'first',4).raw).toBe(main.after)
    expect(() => verifyFile('a',main,source,'second',4)).toThrow()
    expect(() => verifyFile('a',main,source,'first',5)).toThrow()
    expect(() => verifyFile('b',main,source,'first',4)).toThrow()
    expect(() => verifyFile('a',{...main,after:'forged'},source,'first',4)).toThrow()
    expect(() => rename(view,target,'busy')).toThrow(/同名/)
    expect(() => rename(view,target,'bad target')).toThrow()
    expect(() => rename(view,{...target,state:'ambiguous'},'new')).toThrow()
  })
  it('refuses unreadable or syntactically incomplete scopes, stale buffers and repeated positions',async () => {
    const {view,target,source} = await setup()
    expect(() => rename({...view,errors:new Map([['ghost.ks','读取失败']])},target,'new')).toThrow(/ghost.ks/)
    const changes = rename(view,target,'new')
    const part = changes.changes[0]
    await expect(compileProposal('a',view,{...changes,changes:[{...part,source:'stale'}]})).rejects.toThrow()
    const edit = {start:0,end:0,text:'; title\n',expected:''}
    await expect(compileProposal('a',view,{...changes,changes:[{path:local,source:displaySource(source),edits:[edit,edit]}]})).rejects.toThrow()
    const file = view.files.get(remote)!
    file.data.issues.push({cmd:'if',token:1,kind:'syntax',start:0,end:0,expected:'',from:null})
    expect(() => rename(view,target,'new')).toThrow(/side.ks/)
  })
  it('records one reversible group, rejects a divergent sibling, and clears redo only on a new edit',async () => {
    const {view,target} = await setup()
    const plan = await compileProposal('a',view,rename(view,target,'next'))
    const after = plan.files.map(file => ({saved:{path:file.path},text:file.after}))
    const first = advanceHistory(undefined,plan,'apply')
    expect(historyConflicts(plan,after,'undo')).toEqual([])
    expect(historyConflicts(plan,[{...after[0],text:'x'},after[1]],'undo')).toEqual([after[0].saved.path])
    const back = advanceHistory(first,plan,'undo')
    expect(back.future[0]).toBe(plan)
    expect(advanceHistory(back,plan,'redo').past[0]).toBe(plan)
    expect(advanceHistory(back,plan,'apply').future).toEqual([])
  })
})
