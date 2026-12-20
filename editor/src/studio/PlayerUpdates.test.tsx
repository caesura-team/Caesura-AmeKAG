// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BuildCenter } from './BuildCenter'
import type { StudioBridge } from './bridge'

afterEach(cleanup)
const project = {projectId:'p',sessionId:'s',name:'海岸',entry:'story.ks',root:'/project',documents:['story.ks']}
const gameId = '39e0132f-e97b-44a2-a6dc-fbe1d2b6e064'
const ok = <T,>(value:T) => ({ok:true,value} as const)
const button = (name:string) => screen.getByRole('button',{name}) as HTMLButtonElement
const hashes:Record<string,string> = {base:'a',target:'b',patch:'c',authority:'d',signature:'e',manifest:'f'}
const selected = (role:string) => ({token:'token-'+role,name:role+'.selected',size:5300,sha256:hashes[role].repeat(64)})
const manifestSha256 = hashes.manifest.repeat(64)
const receipt = {gameId,sent:false,token:'receipt',folderName:'Caesura-output',manifestSha256,
  artifacts:[{name:'player.zip',size:4400,sha256:hashes.target.repeat(64)}]}
const planned = {gameId,manifestSha256,phase:'planned',sent:false,signed:false,artifacts:[],
  base:{name:'海岸',version:'1.0',sha256:selected('base').sha256},target:{name:'海岸',version:'1.1',sha256:selected('target').sha256},
  changeCounts:{added:2,modified:3,removed:1},examples:{added:['assets/c.png'],modified:[],removed:[]},reusedBytes:1234}

async function setup() {
  const bridge = {
    authorPlatform:'win32', readIdentity:vi.fn(async () => ok({gameId,name:'海岸',version:'1.1'})),
    chooseUpdateInput:vi.fn(async (_session:string,role:string) => ok(selected(role))),
    runPlayerUpdate:vi.fn(async (_session:string,{action}:{action:string}) => {
      if (action==='plan') return ok(planned)
      if (action==='build') return ok({...planned,...receipt,phase:'awaiting_signature',artifacts:[
        {name:'update.patch',size:540,sha256:selected('patch').sha256},
        {name:'manifest.json',size:500,sha256:manifestSha256},
        {name:'signing-request.json',size:140,sha256:'1'.repeat(64)}]})
      if (action==='snapshot') return ok({...receipt,phase:'local_snapshot'})
      return ok({...receipt,phase:action==='rollback'?'rolled_back':'rebuilt',version:'1.1',signer:'2'.repeat(64)})
    }),
    showPlayerUpdate:vi.fn(async () => ok(null)),
  }
  const props = {project,bridge:bridge as unknown as StudioBridge,
    tools:{checking:false,failed:false,report:undefined,inspect:vi.fn(),available:()=>true},
    dirty:0,busy:false,onSave:vi.fn(),onBuild:vi.fn(),onClose:vi.fn(),onInspect:vi.fn(),onNavigate:vi.fn(),onRefresh:vi.fn()}
  const {rerender}=render(<BuildCenter {...props}/>)
  await screen.findByText(gameId)
  fireEvent.click(await screen.findByText('离线更新与回退'))
  const pick = async (label:string,role:string) => {
    fireEvent.click(button(label))
    await screen.findByText(role+'.selected')
    expect(bridge.chooseUpdateInput).toHaveBeenLastCalledWith('s',role)
  }
  return {props,bridge,rerender,pick}
}

it('compares two saved native ZIPs before building and identifies the unsigned handoff',async () => {
  const {bridge,pick} = await setup()
  await pick('选择旧版 ZIP…','base')
  await pick('选择新版 ZIP…','target')
  expect(button('生成差分包').disabled).toBe(true)
  fireEvent.click(button('比较版本'))
  await screen.findByText(/新增 2.*修改 3.*移除 1/)
  expect(screen.getByText(/assets\/c.png/)).toBeTruthy()
  expect(button('生成差分包').disabled).toBe(false)
  fireEvent.click(button('生成差分包'))
  await screen.findByText(/等待外部签名/)
  expect(bridge.runPlayerUpdate).toHaveBeenLastCalledWith('s',{gameId,action:'build',planSha256:manifestSha256,
    files:{base:'token-base',target:'token-target'}})
  fireEvent.click(button('显示更新文件'))
  await waitFor(()=>expect(bridge.showPlayerUpdate).toHaveBeenCalledWith('s','receipt'))
  await waitFor(()=>expect(button('选择旧版 ZIP…').disabled).toBe(false))
  fireEvent.click(button('选择旧版 ZIP…'))
  await waitFor(()=>expect(button('比较版本').disabled).toBe(false))
  expect(button('生成差分包').disabled).toBe(true)
  expect(screen.queryByText(/等待外部签名/)).toBeNull()
})

it('requires a separately supplied policy pin and forgets it on a changed operation',async () => {
  const {bridge,pick} = await setup()
  fireEvent.click(button('验签重建'))
  await pick('选择旧版 ZIP…','base')
  await pick('选择差分包…','patch')
  await pick('选择公钥策略…','authority')
  await pick('选择外部签名…','signature')
  expect(button('验签并重建新版').disabled).toBe(true)
  const pin = screen.getByLabelText('可信策略 SHA-256')
  fireEvent.change(pin,{target:{value:'0'.repeat(64)}})
  expect(button('验签并重建新版').disabled).toBe(true)
  fireEvent.change(pin,{target:{value:selected('authority').sha256.toUpperCase()}})
  fireEvent.click(button('验签并重建新版'))
  await screen.findByText(/验签通过.*已重建/)
  expect(bridge.runPlayerUpdate).toHaveBeenLastCalledWith('s',{gameId,action:'apply',
    authoritySha256:selected('authority').sha256,files:{base:'token-base',patch:'token-patch',
      authority:'token-authority',signature:'token-signature'}})
  fireEvent.click(button('完整回退'))
  expect(screen.queryByText(/验签通过/)).toBeNull()
  expect((screen.getByLabelText('可信策略 SHA-256') as HTMLInputElement).value).toBe('')
  expect(button('验签并另存旧版').disabled).toBe(true)
  expect(button('选择独立清单…')).toBeTruthy()
})

it('only prepares a local snapshot after review and never reuses one from a different project',async () => {
  const {props,bridge,rerender,pick} = await setup()
  fireEvent.click(button('交接快照'))
  await pick('选择游戏 ZIP…','target')
  expect(button('另存交接快照').disabled).toBe(true)
  fireEvent.click(screen.getByRole('checkbox',{name:/已核对作品和文件摘要/}))
  fireEvent.click(button('另存交接快照'))
  await screen.findByText(/已另存.*未上传/)
  expect(bridge.runPlayerUpdate).toHaveBeenLastCalledWith('s',{gameId,action:'snapshot',
    confirmedSha256:selected('target').sha256,files:{target:'token-target'}})
  rerender(<BuildCenter {...props} project={{...project,sessionId:'second'}}/>)
  await screen.findByText(gameId)
  expect(screen.queryByText('target.selected')).toBeNull()
  expect(screen.queryByText(/已另存.*未上传/)).toBeNull()
})

it('preserves a valid comparison on picker cancellation and drops it after a different response',async () => {
  const {props,pick}=await setup()
  await pick('选择旧版 ZIP…','base')
  await pick('选择新版 ZIP…','target')
  fireEvent.click(button('比较版本'))
  await screen.findByText(/新增 2/)
  props.bridge.chooseUpdateInput=async () => ok(null)
  fireEvent.click(button('选择新版 ZIP…'))
  await waitFor(()=>expect(button('生成差分包').disabled).toBe(false))
  props.bridge.runPlayerUpdate=async () => ok({...receipt,phase:'local_snapshot' as const,sent:false as const})
  fireEvent.click(button('生成差分包'))
  const alert=await screen.findByRole('alert')
  expect(alert.textContent).toMatch(/不一致/)
  expect(button('生成差分包').disabled).toBe(true)
  expect(screen.queryByText(/已另存.*未上传/)).toBeNull()
})

it('does not present the old handoff or reuse its approval after a replacement file fails validation',async () => {
  const {props,pick}=await setup()
  fireEvent.click(button('交接快照'))
  await pick('选择游戏 ZIP…','target')
  fireEvent.click(screen.getByRole('checkbox',{name:/已核对作品和文件摘要/}))
  fireEvent.click(button('另存交接快照'))
  await screen.findByText(/已另存.*未上传/)
  props.bridge.chooseUpdateInput=async () => ({ok:false,error:{code:'INVALID_PATH',message:'文件不是独立 ZIP。'}})
  fireEvent.click(button('选择游戏 ZIP…'))
  await screen.findByText('文件不是独立 ZIP。')
  expect(screen.queryByText(/已另存.*未上传/)).toBeNull()
  expect(screen.queryByText('target.selected')).toBeNull()
  expect(button('另存交接快照').disabled).toBe(true)
})
