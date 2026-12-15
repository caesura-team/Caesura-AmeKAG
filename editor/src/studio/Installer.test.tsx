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
