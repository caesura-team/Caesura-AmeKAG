import { exportFinished, type StudioExportJob } from './bridge'

const exportSteps: Record<StudioExportJob['phase'], string> = {
  checking: '正在检查工程…',
  building: '正在构建游戏包…',
  verifying: '正在验证产物…',
  publishing: '正在发布到输出目录…',
  cancelling: '正在取消导出…',
  succeeded: '导出完成',
  failed: '导出失败',
  cancelled: '导出已取消',
}

export function ExportProgress({ job, statusError, actionError, cancelling, onCancel, onShow }: {
  job: StudioExportJob
  statusError?: string
  actionError?: string
  cancelling: boolean
  onCancel?: () => void
  onShow?: () => void
}) {
  const complete = exportFinished(job)
  return (
    <section className="studio-message studio-export-progress" aria-label="导出任务">
      <div className="studio-export-heading">
        <span>{job.target === 'web' ? 'Web 游戏' : job.target === 'native' ? '桌面游戏' : 'Windows 游戏'}</span>
        <strong role="status">{exportSteps[job.phase]}</strong>
        {!complete && onCancel && (
          <button type="button" onClick={onCancel} disabled={!job.cancellable || cancelling}>取消导出</button>
        )}
      </div>
      {job.phase === 'succeeded' && (
        <div className="studio-export-heading">
          <p>游戏包已导出到 {job.output}</p>
          {onShow && <button type="button" onClick={onShow}>显示输出文件</button>}
        </div>
      )}
      {job.error && <p role="alert" className="studio-error">{job.error.message}</p>}
      {actionError && <p role="alert" className="studio-error">{actionError}</p>}
      {statusError && <p role="status" className="studio-warning">暂时无法获取导出进度，正在重试。{statusError}</p>}
      {!!job.artifacts?.length && (
        <details>
          <summary>输出文件及校验</summary>
          <ul>{job.artifacts.map((artifact) => (
            <li key={artifact.name}>{artifact.name} · {artifact.size} B · <code>{artifact.sha256}</code></li>
          ))}</ul>
        </details>
      )}
      {job.log && <details><summary>导出日志</summary><pre>{job.log}</pre></details>}
    </section>
  )
}
