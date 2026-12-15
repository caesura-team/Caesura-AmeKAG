// @vitest-environment node
import { expect, it } from 'vitest'
import { createRequire } from 'node:module'
const {startupSurface}=createRequire(import.meta.url)('../scripts/web_package_probe.mjs')

const ordinary={ready:'complete',scene:'story.ks',status:'parked: WAIT:2',titles:0,startButtons:0,
  errors:[],coreErrors:[],stageText:'First line'}
const title={...ordinary,status:'parked: TITLE',titles:1,startButtons:1,stageText:''}

it('requires a unique enabled title action, then a live scene rather than a second title',()=>{
  expect(startupSurface(title,false)).toBe('title')
  expect(startupSurface(title,true,true)).toBeUndefined()
  expect(startupSurface(ordinary,false)).toBeUndefined()
  expect(startupSurface(ordinary,true)).toBe('scene')
  expect(startupSurface(ordinary,true,true)).toBe('scene')
  for (const change of [{titles:0},{titles:2},{startButtons:0},{startButtons:2},{scene:''},{ready:'loading'}]) {
    expect(startupSurface({...title,...change},true)).toBeUndefined()
  }
  expect(startupSurface({...ordinary,titles:1},true,true)).toBeUndefined()
  for (const change of [{status:'parked: ERR:bad'},{errors:['fatal']},{coreErrors:['bad']},{errors:null}]) {
    expect(()=>startupSurface({...title,...change},false)).toThrow()
  }
})
