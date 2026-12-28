import { isKagFile } from '../../lib/kagFiles'
import { useEffect, useRef, useState } from 'react'
import { request, type StudioBridge, type StudioWorkspace } from '../bridge'
import type { Change, Inspection, ScmRequest, ScmStatus } from './types'
import type { StoryIndex } from '../navigation/useStoryIndex'
import type { Propose } from '../navigation/proposal'
import { SceneReview } from './SceneReview'
import { Handoff } from './HandoffPanel'
import './source-control.css'

interface Props {
  bridge:Partial<Pick<StudioBridge,'sourceControl'|'languageQuery'|'listAssets'|'assetPreviewUrl'|'readDocument'|'saveHandoff'>>
  project: StudioWorkspace
  index?:StoryIndex
  onPropose?:Propose
  busy: boolean
  dirtyPaths: ReadonlySet<string>
  onNavigate: (path: string, line: number, column?: number) => void
}

const labels = new Map([['A', '新增'], ['D', '删除'], ['M', '修改'], ['?', '未跟踪'], ['T', '类型变化'], ['U','冲突']])

function Patch({ patch, navigate }: { patch: string; navigate?: (line: number) => void }) {
  const lines = patch.replace(/\n$/, '').split('\n')
  // Keep large reviews complete without creating tens of thousands of DOM nodes.
  if (lines.length > 5000) return <pre className="scm-patch">{patch}</pre>
  let before = 0, after = 0, inHunk = false
  return <div className="scm-patch" tabIndex={0} aria-label="差异内容">
    {lines.map((text, index) => {
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text)
      if (hunk) {
        before = Number(hunk[1])
        after = Number(hunk[2])
        inHunk = true
      }
      if (text.startsWith('diff --git ')) inHunk = false
      if (hunk || !inHunk || !/^[+\- ]/.test(text)) {
        return <div className="scm-hunk" key={index}>{text}</div>
      }
      const oldLine = text[0] === '+' ? 0 : before++
      const newLine = text[0] === '-' ? 0 : after++
      return <div className="scm-code-line" key={index} data-kind={text[0]}>
        <span>{oldLine || ''}</span>
        {navigate && newLine > 0 ? <button type="button" title="转到剧本" aria-label={'定位到第 ' + newLine + ' 行'}
          onClick={() => navigate(newLine)}>{newLine}</button> : <span>{newLine || ''}</span>}
        <code>{text}</code>
      </div>
    })}
  </div>
}

export function SourceControlView({ project, bridge, busy, dirtyPaths, onNavigate, index, onPropose }: Props) {
  const [handoff,setHandoff] = useState(false)
  const [repo, changeRepo] = useState<ScmStatus>()
  const [inspection, inspect] = useState<Inspection>()
  const [message, setMessage] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState<ScmRequest['action']>()
  const owner = useRef(0)
  const active = useRef(false)
  const locked = busy || !!pending
  const commitLocked = locked || !!dirtyPaths.size || !!repo?.readOnly || !!repo?.commitBlocked || !repo?.staged.length
  const { sourceControl } = bridge

  async function run(input: ScmRequest) {
    if (!sourceControl || active.current || busy) return
    if ((input.action === 'commit' || input.action === 'review') && commitLocked) return
    if ((input.action === 'stage' || input.action === 'unstage') && (repo?.readOnly || dirtyPaths.has(input.path))) return
    const epoch = ++owner.current
    active.current = true
    setError('')
    setNote('')
    setPending(input.action)
    const response = await request(() => sourceControl(project.sessionId, input))
    if (owner.current !== epoch) return
    active.current = false
    setPending(undefined)
    if (!response.ok) {
      inspect(undefined)
      setError(response.error.message)
      return
    }
    const data = response.value
    if (data.kind === 'diff' || data.kind === 'review' || data.kind === 'scenes') {
      inspect(data)
      return
    }
    inspect(undefined)
    if (data.kind === 'unavailable') {
      changeRepo(undefined)
      setNote(data.message)
      return
    }
    changeRepo(data)
    if (input.action === 'commit') {
      setMessage('')
      setNote('已提交到本地分支 ' + data.branch + '。')
    }
  }

  const dirtyKey = JSON.stringify([...dirtyPaths].sort())
  const lastRead = useRef('')
  const refreshKey = JSON.stringify([project.sessionId, project.documents, dirtyKey])
  useEffect(() => {
    lastRead.current = ''
    setMessage('')
    changeRepo(undefined)
    inspect(undefined)
    setPending(undefined)
    return () => { owner.current++; active.current = false }
  }, [project.sessionId])

  useEffect(() => {
    if (locked || inspection || lastRead.current === refreshKey) return
    lastRead.current = refreshKey
    void run({ action: 'status' })
    // Requests issued by a previous session cannot update this view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locked, inspection, refreshKey])

  function list(group: Change[], staged: boolean) {
    if (!repo) return
    const title = staged ? '已暂存' : '工作区'
    const action = staged ? '取消暂存' : '暂存'
    const { revision } = repo
    return <section className="scm-group" aria-label={title}>
      <h3>{title}<span>{group.length}</span></h3>
      {!group.length && <p>没有{title}变更</p>}
      {group.map(item => {
        const { path, status } = item
        const dirty = dirtyPaths.has(path)
        const name = path.split('/').at(-1)!
        return <div className="scm-row" key={path} data-state={status}>
          <button type="button" disabled={locked} className="scm-path" title={path}
            aria-label={'查看' + title + '差异 ' + path}
            onClick={() => void run({ action: 'diff', path, staged, revision })}>
            <span>{name}</span>
            {path !== name && <small>{path.slice(0, -name.length - 1)}</small>}
          </button>
          <span className="scm-flag" title={labels.get(status)}>{item.conflict ? '冲突' : status}</span>
          {bridge.languageQuery && isKagFile(path) && <button type="button" disabled={locked}
            aria-label={'按场景查看' + title + ' ' + path}
            onClick={() => void run({ action:'scenes',path,staged,revision })}>场景</button>}
          <button type="button" className="scm-add" aria-label={action + ' ' + path}
            title={dirty ? '请先保存当前文件' : repo.readOnly || action}
            disabled={locked || dirty || !!repo.readOnly}
            onClick={() => void run({ action: staged ? 'unstage' : 'stage', path, revision })}>
            {staged ? '−' : '＋'}
          </button>
        </div>
      })}
    </section>
  }

  const reviewing = inspection?.kind === 'review'
  const canNavigate = inspection?.kind === 'diff' && !locked && !dirtyPaths.has(inspection.path) &&
    project.documents.includes(inspection.path) && !(inspection.staged && repo?.working.some(item => item.path === inspection.path))
  const actionLabel = pending === 'commit' ? '正在提交…' : pending === 'stage' || pending === 'unstage' ? '正在更新暂存区…' : '正在读取 Git…'
  return <aside className="studio-scm" aria-label="源码管理" aria-busy={!!pending}>
    <header>
      <h2>源码管理</h2>
      <button type="button" aria-label="刷新版本状态" disabled={locked || !!inspection}
        onClick={() => void run({ action: 'status' })}>刷新</button>
    </header>
    {pending && <p role="status">{actionLabel}</p>}
    {error && <p role="alert">{error}</p>}
    {note && <p role="status">{note}</p>}
    {index?.supported && bridge.saveHandoff && <button className="scm-handoff-button" type="button"
      disabled={locked || !!dirtyPaths.size || !!inspection || !index.view}
      title={dirtyPaths.size ? '先保存文稿后检查交接内容' : '检查素材、署名和许可'} onClick={() => setHandoff(true)}>
      交接清单
    </button>}
    {repo && <>
      <div className="scm-branch" title={repo.branch || '分离的 HEAD'}>
        <span>{repo.branch || '分离的 HEAD'}</span>
        <code>{repo.head?.slice(0, 7) || '首次提交'}</code>
      </div>
      {repo.readOnly && <p>{repo.readOnly}</p>}
      {dirtyPaths.size > 0 && <p>只比较已保存的文件。提交前请先保存编辑器中的修改。</p>}
      {list(repo.staged, true)}
      {list(repo.working, false)}
      {(repo.hiddenWorking > 0 || repo.hiddenStaged > 0) &&
        <p>仅显示剧本。其他变更请用 Git 查看（工作区 {repo.hiddenWorking}，暂存区 {repo.hiddenStaged}）。</p>}
      <div className="scm-compose">
        <textarea rows={3} aria-label="提交说明" placeholder="说明这次修改" disabled={locked || !!repo.readOnly}
          value={message} maxLength={4096} onChange={event => setMessage(event.target.value)} />
        <button className="studio-primary" type="button" disabled={commitLocked || !message.trim()}
          onClick={() => void run({ action: 'review', message: message.trim(), revision: repo.revision })}>检查暂存内容</button>
        {repo.commitBlocked && <p>{repo.commitBlocked}</p>}
      </div>
    </>}
    {handoff && index?.view && <Handoff bridge={bridge} project={project} index={index} view={index.view}
      repo={repo} propose={onPropose} close={() => setHandoff(false)} blocked={locked || !!dirtyPaths.size} />}
    {inspection?.kind==='scenes' && bridge.languageQuery && <SceneReview project={project} snapshot={inspection}
      query={bridge.languageQuery} close={() => inspect(undefined)}
      navigate={locked || dirtyPaths.has(inspection.path) || !project.documents.includes(inspection.path) ||
        (inspection.staged && repo?.working.some(item => item.path === inspection.path)) ? undefined :
        line => { inspect(undefined);onNavigate(inspection.path,line) }} />}
    {inspection && inspection.kind!=='scenes' && <div className="studio-dialog-backdrop">
      <section className="studio-dialog scm-inspection" role="dialog" aria-modal="true" aria-labelledby="scm-inspect-title"
        onKeyDown={event => { if (!pending && event.key === 'Escape') inspect(undefined) }}>
        <header>
          <h2 id="scm-inspect-title">{reviewing ? '确认本地提交' : inspection.staged ? '已暂存差异' : '工作区差异'}</h2>
          <button type="button" autoFocus disabled={!!pending} onClick={() => inspect(undefined)}>
            {reviewing ? '取消' : '返回'}
          </button>
        </header>
        {reviewing ? <>
          <div className="scm-review-message">{inspection.message}</div>
          <div className="scm-files">{inspection.files.map(file => <code key={file}>{file}</code>)}</div>
        </> : <code className="scm-location">{inspection.path}</code>}
        <Patch patch={inspection.patch} navigate={canNavigate ? line => {
          if (inspection.kind !== 'diff') return
          inspect(undefined)
          onNavigate(inspection.path, line)
        } : undefined} />
        {reviewing && <div className="studio-dialog-actions">
          <span>仅提交到当前本地分支 {repo?.branch}，共 {inspection.files.length} 个文件。</span>
          <button type="button" className="studio-primary" disabled={commitLocked || inspection.revision !== repo?.revision}
            onClick={() => void run({ action: 'commit', ticket: inspection.ticket })}>
            {pending === 'commit' ? '正在提交…' : '确认提交到本地'}
          </button>
        </div>}
      </section>
    </div>}
  </aside>
}
