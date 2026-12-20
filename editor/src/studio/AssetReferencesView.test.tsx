// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest'
import {cleanup,fireEvent,render,screen} from '@testing-library/react'
import type {StudioAssetReferenceReport,StudioBridge} from './bridge'
import {AssetReferencesView} from './AssetReferencesView'

afterEach(cleanup)

it('explains a stale review without claiming the material has zero references',async()=>{
  const path='assets/bg/海.png'
  const report:StudioAssetReferenceReport = {
    schema:1,oldPath:path,newPath:'assets/bg/夜.png',passed:true,applied:false,revision:'before',
    retainsOriginal:false,issues:[],references:[],unproven:[],
  }
  const bridge={assetReferences:vi.fn(async()=>({ok:true,value:report}))} as unknown as StudioBridge
  const renameAsset=vi.fn(async()=>({ok:true as const,value:{...report,passed:false,issues:[
    {severity:'error' as const,code:'STALE_ASSET_REVIEW',message:'The project changed. Review the rename again.'},
  ]}}))
  render(<AssetReferencesView bridge={bridge} sessionId="one" asset={{name:'海.png',path,kind:'bg'}}
    documents={['story.ks']} disabled={false} onClose={vi.fn()} renameAsset={renameAsset} onApplied={vi.fn()}/>)
  await screen.findByText('0 条静态引用 · 0 条待核实')
  fireEvent.change(screen.getByLabelText('新文件名'),{target:{value:'夜.png'}})
  fireEvent.click(screen.getByRole('button',{name:'预览重命名'}))
  await screen.findByText('0 条静态引用 · 0 条待核实')
  fireEvent.click(screen.getByRole('button',{name:'应用已审阅重命名'}))
  await screen.findByText('STALE_ASSET_REVIEW')
  expect(screen.getByText(/预览后工程或素材已变化/)).toBeTruthy()
  expect(screen.queryByText('0 条静态引用 · 0 条待核实')).toBeNull()
})

it('shows bounded pages for long inventories and resets the review when the rename target changes',async()=>{
  const path = 'assets/fg/雨.png'
  const report:StudioAssetReferenceReport = {
    schema:1,oldPath:path,newPath:null,passed:true,applied:false,revision:'review',
    retainsOriginal:true,issues:[],
    references:Array.from({length:125},(_,i)=>({path:'story.ks',line:i+1,column:3,command:'ch',kind:'rewrite',before:path})),
    unproven:Array.from({length:170},(_,i)=>({path:'story.ks',line:i+1,reason:'dynamic_media_path_unproven'})),
  }
  const bridge={assetReferences:vi.fn(async()=>({ok:true,value:report}))} as unknown as StudioBridge
  render(<AssetReferencesView bridge={bridge} sessionId="one" asset={{name:'雨.png',path,kind:'fg'}}
    documents={['story.ks']} disabled={false} onClose={vi.fn()} renameAsset={vi.fn()} onApplied={vi.fn()}/>)
  expect(await screen.findByText('125 条静态引用 · 170 条待核实')).toBeTruthy()
  const count=(name:string)=>screen.getByRole('list',{name}).childElementCount
  expect(count('静态引用')).toBe(100)
  expect(count('待核实引用')).toBe(100)
  fireEvent.click(screen.getByRole('button',{name:'更多静态引用'}))
  expect(count('静态引用')).toBe(125)
  expect(count('待核实引用')).toBe(100)
  fireEvent.click(screen.getByRole('button',{name:'更多待核实引用'}))
  expect(count('待核实引用')).toBe(170)
  fireEvent.change(screen.getByLabelText('新文件名'),{target:{value:'夜.png'}})
  fireEvent.click(screen.getByRole('button',{name:'预览重命名'}))
  expect(await screen.findByText('125 条静态引用 · 170 条待核实')).toBeTruthy()
  expect(count('静态引用')).toBe(100)
  expect(count('待核实引用')).toBe(100)
})
