import { useLayoutEffect, useRef, useState } from 'react'
import { request, type StudioBridge, type UpdateComparison, type UpdateFile,
  type UpdateRequest, type UpdateResult, type UpdateRole } from './bridge'

const modes = {
  build:{name:'生成差分',action:'生成差分包',roles:['base','target'],
    detail:'选择同一作品、平台和架构的两版原生 ZIP。新版必须使用更高的数字版本。'},
  apply:{name:'验签重建',action:'验签并重建新版',roles:['base','patch','authority','signature'],
    detail:'用完整旧版和差分包重建新版 ZIP。签名或内容不符时停止。'},
  rollback:{name:'完整回退',action:'验签并另存旧版',roles:['base','target','manifest','authority','signature'],
    detail:'用完整旧版、新版和独立的 manifest.json 核对版本。策略允许回退时另存旧版 ZIP，无需差分包。'},
  snapshot:{name:'交接快照',action:'另存交接快照',roles:['target'],
    detail:'仅在本机另存原生游戏 ZIP，不上传文件。包内可能含可读剧本和素材，交接前请核实授权。'},
} as const
type Mode = keyof typeof modes
const labels = {base:'旧版 ZIP',target:'新版 ZIP',patch:'差分包',authority:'公钥策略',signature:'外部签名',manifest:'独立清单'}
const phases = {plan:'planned',build:'awaiting_signature',apply:'rebuilt',rollback:'rolled_back',snapshot:'local_snapshot'}
const size = (bytes:number) => bytes < 1024 ? bytes+' B' : bytes < 1048576
  ? (bytes/1024).toFixed(1)+' KiB' : (bytes/1048576).toFixed(2)+' MiB'
interface Props {
  session:string
  gameId:string
  bridge:StudioBridge
  busy:boolean
  onBusy:(busy:boolean)=>void
}

export function PlayerUpdates({session,gameId,bridge,busy,onBusy}:Props) {
  const [mode,select] = useState<Mode>('build')
  const [files,setFiles] = useState<Partial<Record<UpdateRole,UpdateFile>>>({})
  const [pin,setPin] = useState('')
  const [confirmed,confirm] = useState(false)
  const [plan,compare] = useState<UpdateComparison>()
  const [delivery,publish] = useState<Exclude<UpdateResult,{phase:'planned'}>>()
  const [error,fail] = useState('')
  const [working,wait] = useState('')
  const actions = useRef<HTMLDivElement>(null)
  const feedback = useRef<HTMLDivElement>(null)
  const disabled = !!working || busy
  const active = modes[mode]
  const signed = mode==='apply' || mode==='rollback'
  const policy = pin.trim().toLowerCase()
  const complete = active.roles.every(role=>files[role])
  const canRun = !disabled && complete && (mode==='build' ? !!plan : signed ?
    files.authority?.sha256===policy : confirmed)

  // The dialog scrolls independently from the editor. A new result can be
  // entirely below the current viewport, especially after the native picker.
  useLayoutEffect(() => {
    if (working) return
    const row = delivery || error ? feedback.current : plan ? actions.current : null
    row?.scrollIntoView?.({block:'nearest'})
  },[delivery,error,plan,working])

  function reset() {
    setPin('');confirm(false);compare(undefined);publish(undefined);fail('')
  }
  async function perform(message:string,task:()=>Promise<void>) {
    if (disabled) return
    fail('');wait(message);onBusy(true)
    try { await task() }
    finally { wait('');onBusy(false) }
  }
  function pick(role:UpdateRole) {
    return perform('正在核对文件…',async () => {
      const reply = await request(()=>bridge.chooseUpdateInput!(session,role))
      if (reply.ok && !reply.value) return
      reset()
      setFiles({...files,[role]:reply.ok ? reply.value : undefined})
      if (!reply.ok) fail(reply.error.message)
    })
  }
  function run(action:UpdateRequest['action']) {
    if (!complete || (action!=='plan' && !canRun)) return
    const filesByRole = Object.fromEntries(active.roles.map(role=>[role,files[role]!.token]))
    const confirmation = action==='build' ? {action,planSha256:plan!.manifestSha256} as const
      : action==='snapshot' ? {action,confirmedSha256:files.target!.sha256} as const
      : action==='plan' ? {action} as const : {action,authoritySha256:policy} as const
    return perform(action==='plan' ? '正在比较内容…' : '正在核对并生成新文件…',async () => {
      if (action==='plan') compare(undefined)
      publish(undefined)
      const reply = await request(()=>bridge.runPlayerUpdate!(session,{gameId,files:filesByRole,...confirmation}))
      if (!reply.ok) {
        if (mode==='build') compare(undefined)
        fail(reply.error.message)
        return
      }
      const result=reply.value
      if (!result) return
      if (result.phase!==phases[action] || result.gameId!==gameId || result.sent!==false ||
          ((result.phase==='planned' || result.phase==='awaiting_signature') &&
            (result.signed!==false || result.base.sha256!==files.base?.sha256 || result.target.sha256!==files.target?.sha256)) ||
          (result.phase==='awaiting_signature' && result.manifestSha256!==plan?.manifestSha256) ||
          (result.phase==='local_snapshot' && result.artifacts[0]?.sha256!==files.target?.sha256) ||
          (result.phase==='rolled_back' && result.artifacts[0]?.sha256!==files.base?.sha256)) {
        compare(undefined);fail('更新结果与已核对的文件不一致，请重新检查。');return
      }
      if (result.phase==='planned') compare(result)
      else publish(result)
    })
  }
  function show() {
    if (!delivery) return
    return perform('正在检查输出…',async () => {
      const reply=await request(()=>bridge.showPlayerUpdate!(session,delivery.token))
      if (!reply.ok) {publish(undefined);fail(reply.error.message)}
    })
  }
  return <details className="build-updates">
    <summary>离线更新与回退</summary>
    <div className="build-targets" role="group" aria-label="更新方式">
      {(Object.keys(modes) as Mode[]).map(item=>
        <button key={item} type="button" disabled={disabled} aria-pressed={item===mode} onClick={()=>{
          if (item!==mode) {select(item);setFiles({});reset()}
        }}>{modes[item].name}</button>)}
    </div>
    <p>{active.detail}输出使用新文件夹，不替换安装或存档。</p>
    <div className="update-files">
      {active.roles.map(role=><div key={role}>
        <button type="button" disabled={disabled} onClick={()=>void pick(role)}>
          选择{role==='target' && mode==='snapshot' ? '游戏 ZIP' : labels[role]}…
        </button>
        {files[role] && <div>
          <span>{files[role].name}</span> · {size(files[role].size)}
          <code>{files[role].sha256}</code>
        </div>}
      </div>)}
    </div>
    {signed && <>
      <p>从独立可信的渠道获取发布者策略摘要。请勿选择私钥，或直接信任更新包附带的策略。</p>
      <label>可信策略 SHA-256
        <input type="text" autoComplete="off" spellCheck={false} disabled={disabled} value={pin}
          onChange={event=>{setPin(event.target.value);publish(undefined)}} placeholder="输入或粘贴 64 位摘要"/>
      </label>
      {policy && files.authority && policy!==files.authority.sha256 && <p className="studio-warning">摘要与所选公钥策略不一致。</p>}
    </>}
    {mode==='snapshot' && <label>
      <input type="checkbox" disabled={disabled || !complete} checked={confirmed}
        onChange={event=>confirm(event.target.checked)}/>已核对作品和文件摘要，允许另存这份 ZIP
    </label>}
    {plan && <div className="update-review">
      <strong>{plan.base.name} {plan.base.version} → {plan.target.name} {plan.target.version}</strong>
      <p>新增 {plan.changeCounts.added} · 修改 {plan.changeCounts.modified} · 移除 {plan.changeCounts.removed} · 复用 {size(plan.reusedBytes)}</p>
      <details><summary>查看文件变化（每类最多 8 项）</summary>
        {(['added','modified','removed'] as const).map((key,i)=>plan.examples[key].map((name,j)=>
          <code key={key+j}>{['新增','修改','移除'][i]}　{name}</code>))}
      </details>
      <p>清单 SHA-256</p><code>{plan.manifestSha256}</code>
    </div>}
    <div className="studio-dialog-actions" ref={actions}>
      {mode==='build' && <button type="button" disabled={disabled || !complete} onClick={()=>void run('plan')}>比较版本</button>}
      <button type="button" disabled={!canRun} className="studio-primary" onClick={()=>void run(mode)}>{active.action}</button>
      {delivery && bridge.showPlayerUpdate && <button type="button" disabled={disabled} onClick={()=>void show()}>显示更新文件</button>}
    </div>
    {error && <div ref={feedback} role="alert" className="studio-error">{error}</div>}
    {working && <p role="status">{working}</p>}
    {delivery && <div className="update-review" ref={feedback}>
      <p role="status">{delivery.phase==='awaiting_signature' ? '已生成差分包，等待外部签名。请保留独立清单，将清单和签名请求交给发布者。'
        : delivery.phase==='rebuilt' ? '验签通过，已重建新版 '+delivery.version+'。'
        : delivery.phase==='rolled_back' ? '验签通过，已另存完整旧版 '+delivery.version+'。'
        : '已另存交接快照，未上传。'}</p>
      {'signer' in delivery && <><p>签名密钥 ID</p><code>{delivery.signer}</code></>}
      <p>输出文件夹 · {delivery.folderName}</p>
      {delivery.artifacts.map(file=><div key={file.name}>
        <p>{file.name} · {size(file.size)}</p><code>{file.sha256}</code>
      </div>)}
    </div>}
  </details>
}
