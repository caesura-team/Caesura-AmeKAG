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

export function Installer(props:Props) {
  // A pending directory dialog or tool response belongs to just one project.
  return <InstallerForm key={props.session} {...props}/>
}

function InstallerForm({session,job,bridge,busy,onBusy}:Props) {
  const [options,update] = useState<InstallerOptions|null>()
  const [working,wait] = useState(false)
  const [last,complete] = useState<{id:string;receipt:InstallerReceipt}>()
  const [build,setBuild] = useState('1')
  const [reviewed,confirmRuntime] = useState('')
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
  useEffect(() => {fail('');complete(undefined);setMobile({});confirmRuntime('')},[job?.jobId])
  const receipt = job && job.jobId === last?.id ? last.receipt : undefined
  const source = job?.phase === 'succeeded' && job.target !== 'web' ? job.artifacts?.[0] : undefined
  const disabled = busy || working
  if (!options) return error ? <p role="alert">{error}</p> : null
  const runtime = options.androidRuntime
  const needsReview = !!runtime && runtime.sha256 !== reviewed

  async function selectRuntime(reset:boolean) {
    if (disabled || !bridge.chooseAndroidRuntime) return
    wait(true)
    fail('')
    confirmRuntime('')
    try {
      const selected = await request(() => bridge.chooseAndroidRuntime!(session,reset))
      if (!selected.ok) fail(selected.error.message)
      else if (selected.value) {
        update(selected.value)
        setMobile(current => current.ios ? {ios:current.ios} : {})
      }
    } finally {wait(false)}
  }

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
    if (platform==='android' && needsReview) return
    const expected = platform==='android' ? runtime?.sha256 : undefined
    wait(true);onBusy?.(true);fail('')
    try {
      const response=await request(()=>expected
        ? bridge.buildMobileProject!(session,job.jobId,platform,Number(build),expected)
        : bridge.buildMobileProject!(session,job.jobId,platform,Number(build)))
      if (!response.ok) {
        if (expected) confirmRuntime('')
        fail(response.error.message)
      }
      else if (response.value.platform!==platform || response.value.sourceSha256!==source.sha256 ||
          response.value.buildNumber!==Number(build) || response.value.runtimeReady!==!!expected ||
          response.value.runtimeSha256!==expected) fail('移动工程与本次导出不一致。')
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
      <p>沿用本次 ZIP 的作品 ID、入口和素材。iOS 工程需在 Mac 上使用 Xcode 与对应 SDK。</p>
      {bridge.chooseAndroidRuntime && <section className="android-runtime" aria-label="Android 运行库">
        <div className="studio-dialog-actions">
          <button type="button" disabled={disabled} onClick={()=>void selectRuntime(false)}>
            {runtime ? '更换 Android 运行库…' : '选择 Android 运行库…'}
          </button>
          {runtime && <button type="button" disabled={disabled} onClick={()=>void selectRuntime(true)}>只导出源码</button>}
        </div>
        {runtime ? <>
          <p>{runtime.name} · arm64-v8a</p>
          <dl>{Object.entries(runtime.files).map(([name,sha]) =>
            <div key={name}><dt>{name}</dt><dd><code>{sha}</code></dd></div>)}
            <div><dt>组合 SHA-256</dt><dd><code>{runtime.sha256}</code></dd></div>
          </dl>
          <p>这两份库将在玩家设备上运行。请对照可信发行方提供的摘要逐项核对。</p>
          <label><input type="checkbox" disabled={disabled} checked={!needsReview}
            onChange={e=>confirmRuntime(e.target.checked ? runtime.sha256 : '')}/>
            已核对来源与 SHA-256，允许将运行库加入本次 Android 工程
          </label>
        </> : <p>默认只导出源码和资源。选择含 libCaesuraAmeKAG.so 与 libSDL3.so 的 arm64-v8a 目录后，可一并导出运行库。</p>}
      </section>}
      <div className="studio-dialog-actions"><label>构建号 <input aria-label="构建号" type="number" min="1" max="2100000000"
        value={build} disabled={disabled} onChange={e=>setBuild(e.target.value)}/></label>
        {(['android','ios'] as const).map(platform=>
          <button key={platform} type="button" disabled={disabled || !source || !validBuild || (platform==='android' && needsReview)}
            onClick={()=>void createProject(platform)}>生成 {platform==='android'?'Android':'iOS'} 工程</button>)}
      </div>
      {Object.values(mobile).map(item=>item && source?.sha256===item.sourceSha256 && <div key={item.platform}>
        <p>{item.applicationId} · 构建 {item.buildNumber} · {item.resourceCount} 项资源 ·
          {item.platform==='android' && (item.runtimeReady ? ' 含 arm64-v8a 运行库 ·' : ' 仅源码和资源 ·')} 未编译、未签名、未验证设备</p>
        {item.artifacts.map(file=><p key={file.name}>{file.name} · <code>{file.sha256}</code></p>)}
        {bridge.showInstaller && <button type="button" onClick={()=>void show(item.platform)}>显示 {item.platform==='android'?'Android':'iOS'} 工程</button>}
      </div>)}
    </details>}
  </section>
}
