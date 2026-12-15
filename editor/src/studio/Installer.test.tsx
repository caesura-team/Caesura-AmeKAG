// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest'
import {cleanup,fireEvent,render,screen} from '@testing-library/react'
import type {StudioBridge,StudioExportJob} from './bridge'
import {Installer} from './Installer'
afterEach(cleanup)
const ok = <T,>(value:T) => ({ok:true,value} as const)
const zip = {name:'潮.zip',size:1000,sha256:'f'.repeat(64)}
const job:StudioExportJob = {phase:'succeeded',target:'windows',output:'project',log:'',jobId:'one',cancellable:false,artifacts:[zip]}
function setup(available=true) {
  const bridge={
    distributionOptions:async () => ok({format:'windows-installer',suffix:'.exe',available}),
    buildInstaller:vi.fn(async () => ok({format:'windows-installer',sourceSha256:zip.sha256,gameId:'id',
      architecture:'x64',version:'1.0',name:'潮',checks:{signature:'unsigned',runtime:'not_run',files:91},
      artifacts:[{name:'潮.exe',size:100,sha256:'a'.repeat(64)}]})),
    showInstaller:vi.fn(async () => ok(null)),
  }
  const props={session:'s',job,bridge:bridge as unknown as StudioBridge,busy:false}
  return {props,bridge}
}
it('shows package evidence without implying a successful installation or signature and drops stale results',async () => {
  const {props,bridge}=setup()
  const {rerender}=render(<Installer {...props} />)
  fireEvent.click(await screen.findByRole('button',{name:'生成 Windows 安装包'}))
  expect(await screen.findByText(/未签名/)).toBeTruthy()
  expect(screen.getByText(/尚未验证安装/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'显示安装包'}))
  expect(bridge.showInstaller).toHaveBeenCalledWith('s','one')
  rerender(<Installer {...props} job={{...job,jobId:'two',phase:'checking'}}/>)
  expect(screen.queryByText(/潮.exe/)).toBeNull()
})
it('does not offer an executable button when the installer tool is missing',async () => {
  const {props}=setup(false)
  render(<Installer {...props}/>)
  expect(((await screen.findByRole('button',{name:'生成 Windows 安装包'})) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByText(/NSIS/)).toBeTruthy()
})

it('allows a separate mobile project from the verified source ZIP even without a desktop installer compiler',async () => {
  const {props}=setup(false)
  props.bridge.buildMobileProject=vi.fn(async () => ok({platform:'android' as const,buildNumber:4,sourceSha256:zip.sha256,
    name:'潮',version:'1',gameId:'id',applicationId:'com.caesura.game.g123',projectSha256:'a'.repeat(64),runtimeReady:false,
    resourceCount:52,artifacts:[{name:'潮-android-4.zip',size:150,sha256:'c'.repeat(64)}]}))
  render(<Installer {...props}/>)
  fireEvent.click(await screen.findByText('移动工程'))
  fireEvent.change(screen.getByLabelText('构建号'),{target:{value:'4'}})
  fireEvent.click(screen.getByRole('button',{name:'生成 Android 工程'}))
  expect(await screen.findByText(/com.caesura.game.g123/)).toBeTruthy()
  expect(props.bridge.buildMobileProject).toHaveBeenCalledWith('s','one','android',4)
  expect(screen.getByText(/未编译/)).toBeTruthy()
})

const runtime = {name:'arm64-v8a',sha256:'3'.repeat(64),files:{
  'libCaesuraAmeKAG.so':'1'.repeat(64),'libSDL3.so':'2'.repeat(64),
}}
const options = {format:'windows-installer' as const,suffix:'.exe',available:false}
function mobileSetup() {
  const {props}=setup(false)
  props.bridge.chooseAndroidRuntime=vi.fn(async (_session:string,reset:boolean) =>
    ok(reset ? options : {...options,androidRuntime:runtime}))
  props.bridge.buildMobileProject=vi.fn(async (_session:string,_job:string,platform:'android'|'ios',buildNumber:number,sha?:string) =>
    ok({platform,buildNumber,sourceSha256:zip.sha256,name:'潮',version:'1',gameId:'id',
      applicationId:'com.caesura.game.g123',projectSha256:'a'.repeat(64),runtimeReady:!!sha,runtimeSha256:sha,
      resourceCount:52,artifacts:[{name:'潮-android-4.zip',size:150,sha256:'c'.repeat(64)}]}))
  return props
}

it('requires review of a selected pair and clears its receipt when returning to source-only export',async () => {
  const props=mobileSetup()
  render(<Installer {...props}/>)
  fireEvent.click(await screen.findByText('移动工程'))
  fireEvent.click(screen.getByRole('button',{name:'选择 Android 运行库…'}))
  expect(await screen.findByText('libSDL3.so')).toBeTruthy()
  expect(screen.getByText(runtime.files['libCaesuraAmeKAG.so'])).toBeTruthy()
  expect(screen.getByText(runtime.sha256)).toBeTruthy()
  const android = screen.getByRole('button',{name:'生成 Android 工程'}) as HTMLButtonElement
  expect(android.disabled).toBe(true)
  expect((screen.getByRole('button',{name:'生成 iOS 工程'}) as HTMLButtonElement).disabled).toBe(false)
  fireEvent.click(screen.getByRole('checkbox',{name:/已核对.*SHA-256/}))
  fireEvent.click(android)
  expect(await screen.findByText(/含 arm64-v8a 运行库/)).toBeTruthy()
  expect(props.bridge.buildMobileProject).toHaveBeenCalledWith('s','one','android',1,runtime.sha256)
  expect(screen.getByText(/未编译、未签名、未验证设备/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'只导出源码'}))
  expect(await screen.findByRole('button',{name:'选择 Android 运行库…'})).toBeTruthy()
  expect(screen.queryByText('libSDL3.so')).toBeNull()
  expect(screen.queryByText(/com.caesura.game.g123/)).toBeNull()
})

it('does not approve an earlier selection after changing sessions or accept a different runtime',async () => {
  const props=mobileSetup()
  props.bridge.distributionOptions=async () => ok({...options,androidRuntime:runtime})
  const {rerender}=render(<Installer {...props}/>)
  fireEvent.click(await screen.findByText('移动工程'))
  fireEvent.click(screen.getByRole('checkbox',{name:/已核对.*SHA-256/}))
  const real=props.bridge.buildMobileProject!
  props.bridge.buildMobileProject=async (...args) => {
    const result=await real(...args)
    return result.ok ? ok({...result.value,runtimeSha256:'0'.repeat(64)}) : result
  }
  fireEvent.click(screen.getByRole('button',{name:'生成 Android 工程'}))
  expect((await screen.findByRole('alert')).textContent).toMatch(/不一致/)
  expect(screen.queryByText(/com.caesura.game.g123/)).toBeNull()
  rerender(<Installer {...props} session="next"/>)
  const summary = await screen.findByText('移动工程')
  if (!summary.closest('details')?.open) fireEvent.click(summary)
  expect((screen.getByRole('checkbox',{name:/已核对.*SHA-256/}) as HTMLInputElement).checked).toBe(false)
})
