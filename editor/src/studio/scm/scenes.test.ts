import { expect, it } from 'vitest'
import type { Semantics } from '../../../professional/semantic-index.mjs'
import { scenes,compareScenes } from './scenes'

function model(text:string, labels:string[]) {
  const length = (value:string) => new TextEncoder().encode(value).length
  const data:Semantics = {schema:1,bytes:length(text),complete:true,tokens:[],definitions:[],edges:[],issues:[],assets:[],exits:[]}
  let cursor = 0
  for (const name of labels) {
    const index = text.indexOf('*' + name,cursor)
    cursor = index + name.length + 1
    const start = length(text.slice(0,index))
    const token = {start,end:start+1+name.length,token:data.tokens.length+1,cmd:'label'}
    data.tokens.push(token)
    data.definitions.push({...token,start:start+1,name,expected:name})
  }
  return scenes(text,data)
}

it('uses only tokenizer locations, including UTF-8, embedded lookalikes, add/remove and moves', () => {
  const top = '; 🚇\n*a\n[ch text="*fake"]\n'
  const before = model(top+'*old\n[end]\n*b\n[stop]\n',['a','old','b'])
  const after = model(top+'*new\n[test]\n*b\n[end]\n',['a','new','b'])
  const changes = compareScenes(before,after)
  expect(changes.map(row => [row.name,row.state])).toEqual([['*new','added'],['*b','modified'],['*old','removed']])
  expect(changes[1].after?.line).toBe(6)
  const ordered = model('*a\n[end]\n*b\n[end]\n',['a','b'])
  const moved = model('*b\n[end]\n*a\n[end]\n',['b','a'])
  expect(compareScenes(ordered,moved).map(row => row.state)).toEqual(['moved','moved'])
  expect(() => model('*bad\n*bad\n',['bad','bad'])).toThrow()
})

it('isolates conflict candidates while leaving untouched labels unmarked and all versions reviewable', () => {
  const parts = (line:string) => model('*a\n'+line+'\n*b\n[end]\n',['a','b'])
  const changes = compareScenes(parts('旧'),parts('<<<<<<< HEAD\n本地\n=======\n远端\n>>>>>>> other'),
    parts('本地'),parts('远端'))
  expect(changes).toHaveLength(1)
  expect(changes[0]).toMatchObject({name:'*a',state:'conflict',before:{text:'*a\n旧\n'},
    ours:{text:'*a\n本地\n'},theirs:{text:'*a\n远端\n'}})
})
