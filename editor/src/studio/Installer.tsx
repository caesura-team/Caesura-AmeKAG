import { useEffect, useState } from 'react'
import { request,type StudioBridge,type InstallerOptions,type InstallerReceipt,type StudioExportJob,type MobileReceipt } from './bridge'

const platforms = {'windows-installer':'Windows 安装包','linux-appimage':'Linux AppImage','macos-dmg':'macOS DMG'}
interface Props {
  session:string
  job?:StudioExportJob
  bridge:StudioBridge
  busy:boolean
  onBusy?:(active:boolean) => void
}

export function Installer({session,job,bridge,busy,onBusy}:Props) {
  const [options,update] = useState<InstallerOptions|null>()
  const [working,wait] = useState(false)
  const [last,complete] = useState<{id:string;receipt:InstallerReceipt}>()
  const [build,setBuild] = useState('1')
  const [mobile,setMobile] = useState<Partial<Record<'android'|'ios',MobileReceipt>>>({})
  const [error,fail] = useState('')
  useEffect(() => {
    let current = true
    update(undefined)
    if (bridge.distributionOptions) void request(() => bridge.distributionOptions!(session)).then(reply => {
      if (!current) return
      if (reply.ok) update(reply.value)
      else fail(reply.error.message)
    })
    return () => {current = false}
  },[bridge,session])
  useEffect(() => {fail('');complete(undefined);setMobile({})},[job?.jobId])
  const receipt = job && job.jobId === last?.id ? last.receipt : undefined
  const source = job?.phase === 'succeeded' && job.target !== 'web' ? job.artifacts?.[0] : undefined
  const disabled = busy || working
  if (!options) return error ? <p role="alert">{error}</p> : null

  async function change(setting:'tools'|'icon'|'reset') {
    if (disabled) return
    fail('');wait(true)
    const reply = await request(() => setting === 'tools' ? bridge.chooseInstallerTools!(session)
      : bridge.chooseInstallerIcon!(session,setting === 'reset'))
    wait(false)
    if (!reply.ok) fail(reply.error.message)
    else if (reply.value) {update(reply.value);complete(undefined);setMobile({})}
  }
  async function make() {
    if (!options?.available || !job || !source || disabled || !bridge.buildInstaller) return
    wait(true)
    onBusy?.(true)
    fail('')
    try {
      const reply = await request(() => bridge.buildInstaller!(session,job.jobId))
      if (!reply.ok) fail(reply.error.message)
      else if (reply.value.sourceSha256 !== source.sha256 || reply.value.format !== options.format) {
        fail('安装包与本次导出不一致，请重新生成。')
      } else complete({id:job.jobId,receipt:reply.value})
    } finally {wait(false);onBusy?.(false)}
  }
  const validBuild = /^[1-9][0-9]{0,9}$/.test(build) && Number(build)<=2100000000
  async function createProject(platform:'android'|'ios') {
    if (!validBuild || !job || !source || disabled || !bridge.buildMobileProject) return
    wait(true);onBusy?.(true);fail('')
    try {
      const response=await request(()=>bridge.buildMobileProject!(session,job.jobId,platform,Number(build)))
      if (!response.ok) fail(response.error.message)
      else if (response.value.platform!==platform || response.value.sourceSha256!==source.sha256 ||
          response.value.buildNumber!==Number(build)) fail('移动工程与本次导出不一致。')
      else setMobile(current=>({...current,[platform]:response.value}))
    } finally {wait(false);onBusy?.(false)}
  }
  async function show(platform?:'android'|'ios') {
    if (!bridge.showInstaller || !job || !(platform ? mobile[platform] : receipt)) return
    const reply = await request(() => platform ? bridge.showInstaller!(session,job.jobId,platform)
      : bridge.showInstaller!(session,job.jobId))
    if (!reply.ok) fail(reply.error.message)
  }

  return <section className="build-installer" aria-label="玩家安装包">
    <h3>玩家安装包</h3>
    {source ? <p>输入 · {source.name}　{(source.size/1048576).toFixed(2)} MiB　<code>{source.sha256.slice(0,16)}</code></p> :
      <p>先完成本机 ZIP 导出。生成时会重新核对该 ZIP 的文件摘要。</p>}
    {!options.available && <p className="studio-warning">
      {options.format === 'windows-installer' ? '需要已核验的 NSIS 3.0.4.1 和对应的 StdUtils.dll。' :
        '需要安装工具目录中的 mksquashfs 和 AppImage runtime。'}
    </p>}
    <div className="studio-dialog-actions">
      {bridge.chooseInstallerTools && options.format !== 'macos-dmg' &&
        <button type="button" disabled={disabled} onClick={() => void change('tools')}>选择打包工具…</button>}
      {bridge.chooseInstallerIcon && <button type="button" disabled={disabled} onClick={() => void change('icon')}>
        {options.icon || '选择 PNG 图标…'}</button>}
      {options.icon && <button type="button" disabled={disabled} onClick={() => void change('reset')}>恢复默认图标</button>}
      {!receipt && <button type="button" className="studio-primary" onClick={() => void make()}
        disabled={!options.available || !source || disabled || !bridge.buildInstaller}>
        {working ? '正在核对并生成…' : '生成 ' + platforms[options.format]}
      </button>}
    </div>
    {error && <p role="alert" className="studio-error">{error}</p>}
    {receipt && <>
      <p role="status">{receipt.name} · {receipt.version} · {receipt.architecture} · 已核验 {receipt.checks.files} 个文件</p>
      {receipt.sizeGroups && <details><summary>解压后大小分析</summary>
        {Object.entries(receipt.sizeGroups).map(([name,bytes])=><p key={name}>{name} · {(bytes/1048576).toFixed(2)} MiB</p>)}
      </details>}
      {receipt.artifacts.map(item => <p key={item.name}>{item.name} · {(item.size/1048576).toFixed(2)} MiB · <code>{item.sha256}</code></p>)}
      <p>{receipt.checks.signature === 'ad_hoc_verified' ? '本机临时签名，未经 Apple 公证。' :
        receipt.checks.signature === 'unsigned' ? '未签名。' : '签名状态未验证。'} 尚未验证安装与首次启动。</p>
      {bridge.showInstaller && <button type="button" onClick={() => void show()}>显示安装包</button>}
    </>}
    {bridge.buildMobileProject && <details className="build-mobile"><summary>移动工程</summary>
      <p>沿用本次 ZIP 的作品 ID、入口和素材。Android 工程需另配原生运行库，iOS 工程需在 Mac 上使用 Xcode 与对应 SDK。</p>
      <div className="studio-dialog-actions"><label>构建号 <input aria-label="构建号" type="number" min="1" max="2100000000"
        value={build} disabled={disabled} onChange={e=>setBuild(e.target.value)}/></label>
        {(['android','ios'] as const).map(platform=>
          <button key={platform} type="button" disabled={disabled || !source || !validBuild}
            onClick={()=>void createProject(platform)}>生成 {platform==='android'?'Android':'iOS'} 工程</button>)}
      </div>
      {Object.values(mobile).map(item=>item && source?.sha256===item.sourceSha256 && <div key={item.platform}>
        <p>{item.applicationId} · 构建 {item.buildNumber} · {item.resourceCount} 项资源 · 未编译、未签名、未验证设备</p>
        {item.artifacts.map(file=><p key={file.name}>{file.name} · <code>{file.sha256}</code></p>)}
        {bridge.showInstaller && <button type="button" onClick={()=>void show(item.platform)}>显示 {item.platform==='android'?'Android':'iOS'} 工程</button>}
      </div>)}
    </details>}
  </section>
}
