import { useState } from 'react'
import { request, type StudioBridge, type StudioResult, type StudioWorkspace } from './bridge'

export type RunAction = 'preview' | 'export-windows' | 'export-web'
export type RecoveryAction = 'open' | 'import' | 'create' | 'duplicate' | 'refresh' | RunAction
type Failure = Extract<StudioResult<never>, { ok: false }>['error']
export type OperationIssue = Failure & { action: RecoveryAction; location?: string }

const labels: Record<RecoveryAction, [string, string]> = {
  open: ['无法打开工程', '重新选择工程'],
  import: ['未能导入 .ks 剧本', '重新选择剧本'],
  refresh: ['工程暂时无法运行', '重新检查工程'],
  create: ['未能新建工程', '重新选择模板'],
  duplicate: ['未能复制工程', '重试复制'],
  preview: ['预览未能启动', '重试预览'],
  'export-windows': ['桌面游戏导出失败', '重新选择导出目录'],
  'export-web': ['Web 游戏导出失败', '重新选择导出目录'],
}

function explanation({ code, message, action }: OperationIssue) {
  const exporting = action === 'export-web' || action === 'export-windows'
  if (message.includes('Unfinished Studio asset transaction:')) {
    return '发现上次素材导入的恢复文件。请先备份工程和恢复文件，核对原素材后再导出。'
  }
  switch (code) {
    case 'KSN_INVALID':
      return '无法安全转换这个剧本。请核对编码和目录结构。多章节作品请使用“打开工程”选择整个目录。'
    case 'KSN_CONFLICT':
      return '转换后有同名剧本。原件已保留，请先区分这些文件名并核对章节引用。'
    case 'TEXT_RECOVERY_REQUIRED':
      return '旧工程有未完成的保存操作。请先用原版本和原用户配置恢复文稿，再打开工程。'
    case 'LOCATION_CHANGED':
      return '保存位置已变化，请核对原件和副本目录后重试。'
    case 'PROJECT_EXISTS':
      if (action === 'import' || action === 'open') return '同级的 -Ksn 副本目录被占用。没有覆盖文件，请先核对该目录。'
      break
    case 'PROJECT_CHANGED':
      if (action === 'import') return '原稿或导入位置已变化。请先检查现有副本，再重新选择剧本。'
      if (action === 'open') return '工程位置或剧本内容与原记录不一致。请先核对目录和原稿。'
      return '磁盘上的工程入口已经改变。请重新读取工程清单并确认入口。'
    case 'DRAFT_EXISTS':
      return '这里已有其他工程或旧版本的草稿，已保留原件。请核对原工程位置，或给新工程选择其他目录。'
    case 'PROFILE_READ_FAILED':
      return '无法读取本机记录或草稿。请先备份 Studio 用户目录，核对 drafts 和 recent-projects.json。'
    case 'INVALID_MANIFEST':
      return '工程清单 caesura.project.json 格式有误。请修正为有效的 JSON 对象，或选择包含正确清单的工程文件夹。'
    case 'INVALID_ENTRY':
      return '工程清单 caesura.project.json 指定的入口不可用。请检查 entry 与工程内的剧本路径是否一致。'
    case 'PROJECT_OPEN_FAILED':
    case 'NOT_FOUND':
      return '找不到原工程或无法读取。请检查目录是否已移动，重新选择包含剧本的文件夹。'
    case 'ENGINE_NOT_FOUND':
      return '找不到 Studio 随附的引擎。请检查安装目录中的 engine 文件夹，恢复完整安装后重试。'
    case 'TOOLS_NOT_FOUND':
      return '缺少随附的创作工具。请检查安装目录中的 toolchain 和 engine 文件夹，恢复完整安装后重试。'
    case 'INVALID_PROJECT':
      return '请先在工程中创建 .Ksn 剧本，或打开包含入口剧本的工程。'
    case 'INVALID_OUTPUT':
      return '请选择工程和 Studio 安装目录之外的可写文件夹。'
    case 'OUTPUT_NOT_WRITABLE':
      return '无法写入这个目录。请选择有写入权限的文件夹，或检查已有游戏包是否正被其他程序使用。'
    case 'INPUT_CHANGED':
      return '导出期间工程或工具发生了变化。请确认磁盘上的文件已保存，再重新导出。'
    case 'PROFILE_WRITE_FAILED':
      return '无法保存最近工程记录。请检查 Studio 用户目录的剩余空间和写入权限。'
    case 'CONNECTION_LOST':
      return '无法连接 Studio 服务。请先保留当前文稿，再重试。'
  }
  if (/^(EACCES|EPERM|EROFS)$/.test(code) ||
      /\[(?:WinError 5|Errno (?:13|30))\]|\b(?:EACCES|EPERM|EROFS)\b/i.test(message)) {
    if (exporting) return '文件访问被拒绝。请检查素材的读取权限，并选择有写入权限的导出目录。'
    return '文件访问被拒绝。请检查文件的读取权限和目标目录的写入权限。'
  }
  if (exporting) return '请展开错误详情，检查工程入口、素材和输出目录后再试。'
  if (action === 'preview') return '请检查入口剧本与引用的素材。可从「问题检查」定位出错的文件。'
  if (action === 'open') return '请检查工程目录和随附引擎能否正常读取，再重新选择工程。'
  if (action === 'import') return '请检查剧本能否读取，以及是否可以在同一目录创建 .Ksn 工程。'
  return '请检查模板和写入权限，选择一个尚不存在的工程目录。'
}

export function ImportNotice({ project, bridge }: { project: StudioWorkspace; bridge: StudioBridge }) {
  const [hidden, setHidden] = useState(false)
  const [error, setError] = useState('')
  if (hidden || !project.imported) return null
  const { source, draftCount, draftRemainder } = project.imported
  async function reveal() {
    const result = await request(() => bridge.revealOriginalDrafts!(project.sessionId))
    if (!result.ok) setError('无法打开草稿目录，请核对 Studio 用户配置。')
  }
  return <div className="studio-message studio-import-notice" role="status">
    <span title={source}>已打开 .Ksn 工程副本，原件已保留。{draftCount > 0 && '原工程另有 ' + draftCount + ' 份草稿未带入。'}
      {draftRemainder && '原工程内还有未完成的草稿文件。'}</span>
    {(draftCount > 0 || draftRemainder) && bridge.revealOriginalDrafts &&
      <button type="button" onClick={() => void reveal()}>查看原工程草稿</button>}
    {error && <span role="alert">{error}</span>}
    <button type="button" onClick={() => setHidden(true)}>关闭提示</button>
  </div>
}

export function RecoveryNotice({ issue, disabled, onRetry, onDismiss }: {
  issue: OperationIssue
  disabled: boolean
  onRetry: () => void
  onDismiss?: () => void
}) {
  const [title, retry] = labels[issue.action]
  return <section className="studio-recovery" role="alert">
    <div>
      <strong>{title}</strong>{' '}
      <span>{explanation(issue)}</span>
      {issue.location && <code>{issue.location}</code>}
      <details><summary>错误详情</summary><pre>{issue.code}{'\n'}{issue.message}</pre></details>
    </div>
    <div className="studio-recovery-actions">
      <button type="button" disabled={disabled} onClick={onRetry}>{retry}</button>
      {onDismiss && <button type="button" onClick={onDismiss}>关闭提示</button>}
    </div>
  </section>
}
