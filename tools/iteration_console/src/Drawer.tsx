import { useEffect, useRef, useState } from 'react'
import { X, Check, AlertCircle, ArrowRight } from 'lucide-react'
import {
  dateText,
  names,
  roles,
  type Entry,
  type Item,
  type Details,
  type Data,
  type PickItem,
  type Status,
  type Save,
} from './model'
import { Status as StatusLabel } from './Work'

const taskStates: Status[] = ['todo', 'doing', 'review', 'blocked', 'waiting', 'deferred', 'done']
const checkStates: Status[] = ['pending', 'testing', 'pass', 'fail', 'blocked']
function values(t: Item): Details {
  return {
    status: t.status,
    owner: t.owner,
    reviewer: t.reviewer,
    percent: t.percent,
    note: t.note,
    evidence: t.evidence,
    next: t.next,
  }
}

export function Drawer({
  item: t,
  data,
  pick,
  close,
  save,
  saved,
}: {
  item: Item
  data: Data
  pick: PickItem
  close: () => void
  save: Save
  saved: () => void
}) {
  const box = useRef<HTMLDialogElement>(null)
  const [original, base] = useState({
    version: t.version,
    basis: t.basis,
    plan: data.planHash,
    fields: values(t),
  })
  const [fields, change] = useState(original.fields)
  const [problem, error] = useState('')
  const [busy, wait] = useState(false)
  const [history, events] = useState<Entry[]>([])
  const group = data.groups.find((g) => g.id === t.group)
  const dirty = JSON.stringify(original.fields) !== JSON.stringify(fields)
  const changed =
    original.version !== t.version || original.plan !== data.planHash || original.basis !== t.basis
  const task = t.kind === 'task'
  const complete = fields.status === 'done' || fields.status === 'pass'
  const reset = () => {
    const v = values(t)
    base({ version: t.version, basis: t.basis, plan: data.planHash, fields: v })
    change(v)
    error('')
  }
  const leave = () => !busy && (!dirty || window.confirm('放弃这次尚未保存的改动？'))
  const exit = () => {
    if (leave()) close()
  }
  useEffect(() => {
    const el = box.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    const c = new AbortController()
    fetch('/api/history/' + t.id, { signal: c.signal })
      .then((r) => (r.ok ? r.json() : []))
      .then(events)
      .catch(() => {})
    return () => c.abort()
  }, [t.id, t.version])
  function set(patch: Partial<Details>) {
    change((v) => ({ ...v, ...patch }))
    error('')
  }
  function setStatus(s: Status) {
    set({
      status: s,
      percent: s === 'done' || s === 'pass' ? 100 : s === 'todo' || !task ? 0 : Math.min(99, fields.percent),
    })
  }
  async function submit() {
    wait(true)
    try {
      const patch: Partial<Details> = { ...fields }
      if (!task) delete patch.percent
      await save(t.id, patch, original.version, original.plan, original.basis)
      saved()
    } catch (e) {
      error((e as Error).message || '保存失败，草稿已保留')
    } finally {
      wait(false)
    }
  }
  const links = (list: Item[]) => (
    <div className="related">
      {list.map((x) => (
        <button
          type="button"
          key={x.id}
          onClick={() => {
            if (leave()) pick(x.id)
          }}
        >
          <code>{x.id}</code>
          <span>{x.title}</span>
          <StatusLabel item={x} />
        </button>
      ))}
    </div>
  )
  const children = data.items.filter((x) => x.deps.includes(t.id))
  const commits = data.git.commits.filter((c) =>
    new RegExp('(^|[^a-zA-Z0-9])' + t.id + '(?![a-zA-Z0-9])', 'i').test(c.title),
  )
  return (
    <dialog
      ref={box}
      aria-label="更新进度"
      onCancel={(e) => {
        e.preventDefault()
        exit()
      }}
      onClick={(e) => {
        if (e.target === box.current) exit()
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <div className="drawerhead">
          <div>
            <div className="muted">
              <code>{t.id}</code>　
              {group?.milestone || (task ? '任务' : t.kind === 'test' ? '验收用例' : '外部条件')}　
              {t.role && roles[t.role]}　{t.effort}
            </div>
            <h2>{t.title}</h2>
          </div>
          <button type="button" className="icon" aria-label="关闭详情" onClick={exit}>
            <X />
          </button>
        </div>
        <div className="drawerbody">
          <p>{t.description}</p>
          <div className="criteria">
            <b>{task ? '验收与反例' : t.kind === 'gate' ? '准备时点' : '预期结果'}</b>
            {t.accept}
            {t.reference && (
              <>
                <b>{t.kind === 'gate' ? '缺少条件时' : '最小证据'}</b>
                {t.reference}
              </>
            )}
          </div>
          {changed && (
            <div className="warning">
              任务、计划或其前置已更新，尚未保存的内容已保留。
              <p>
                最新记录 · {names[t.status]} · {t.percent}%　{t.note}
              </p>
              <button type="button" className="link" onClick={reset}>
                放弃草稿并载入最新值
              </button>
            </div>
          )}
          {t.stale && <p className="warning">计划或前置记录有变动，需要重新复核。原记录暂不计入完成率。</p>}
          {t.unmet.length > 0 && (
            <p className="notice">
              <AlertCircle size={16} />
              前置未完成　{t.unmet.join('、')}。可登记准备进展，暂不能完成。
            </p>
          )}
          <fieldset disabled={busy || changed}>
            <label>
              状态
              <select value={fields.status} onChange={(e) => setStatus(e.target.value as Status)}>
                {(task ? taskStates : checkStates).map((s) => (
                  <option disabled={s === 'done' && !!t.unmet.length} key={s} value={s}>
                    {names[s]}
                  </option>
                ))}
              </select>
            </label>
            <div className="pair">
              <label>
                负责人
                <input
                  value={fields.owner}
                  maxLength={64}
                  placeholder="姓名或代号"
                  onChange={(e) => set({ owner: e.target.value })}
                />
              </label>
              <label>
                复核人
                <input
                  value={fields.reviewer}
                  maxLength={64}
                  placeholder="姓名或代号"
                  onChange={(e) => set({ reviewer: e.target.value })}
                />
              </label>
            </div>
            {task && (
              <label className="range">
                任务进度
                <span>
                  <input
                    aria-label="任务进度"
                    type="range"
                    min="0"
                    max={complete ? 100 : 99}
                    disabled={complete}
                    value={fields.percent}
                    onChange={(e) =>
                      set({
                        percent: +e.target.value,
                        status: fields.status === 'todo' ? 'doing' : fields.status,
                      })
                    }
                  />
                  <output>{fields.percent}%</output>
                </span>
              </label>
            )}
            <label>
              进展与阻塞
              <textarea
                value={fields.note}
                maxLength={1400}
                placeholder="完成了什么，或卡在哪里？"
                rows={3}
                onChange={(e) => set({ note: e.target.value })}
              />
            </label>
            <label>
              下一步
              <input
                placeholder="下一项操作或解除阻塞的条件"
                value={fields.next}
                maxLength={600}
                onChange={(e) => set({ next: e.target.value })}
              />
            </label>
            <label>
              验收证据{complete ? ' · 必填' : ''}
              <textarea
                rows={2}
                value={fields.evidence}
                maxLength={1200}
                placeholder="提交 SHA、报告路径或验收记录。不要填写凭据。"
                onChange={(e) => set({ evidence: e.target.value })}
              />
            </label>
          </fieldset>
          {!!t.deps.length && (
            <>
              <h3>前置任务</h3>
              {links(data.items.filter((x) => t.deps.includes(x.id)))}
            </>
          )}
          {!!children.length && (
            <>
              <h3>后续任务</h3>
              {links(children)}
            </>
          )}
          {!!commits.length && (
            <>
              <h3>关联提交</h3>
              {commits.map((c) => (
                <p className="info" key={c.sha}>
                  {c.sha.slice(0, 8)}　{c.title}
                </p>
              ))}
            </>
          )}
          <h3>
            变更历史 <small>最近 {history.length} 条</small>
          </h3>
          {!history.length && <small>尚未登记进度</small>}
          {history.map((e) => (
            <details key={e.seq} className="history">
              <summary>
                {dateText(e.at, true)}　{e.source === 'cli' ? '命令行' : '控制台'}　{names[e.after.status]}{' '}
                {task && e.after.percent + '%'}
              </summary>
              <p>
                {names[e.before.status]} <ArrowRight size={12} /> {names[e.after.status]}　
                {e.after.owner || '未指定'}
                {e.after.reviewer && ' · 复核 ' + e.after.reviewer}
              </p>
              {e.after.head && (
                <p>
                  登记时 HEAD　<code>{e.after.head}</code>
                </p>
              )}
              {e.after.note && <p>{e.after.note}</p>}
              {e.after.next && <p>下一步　{e.after.next}</p>}
              {e.after.evidence && <p>证据　{e.after.evidence}</p>}
            </details>
          ))}
        </div>
        <div className="drawerfoot">
          <small role="alert" className={problem ? 'red' : ''}>
            {problem || (changed ? '请载入最新值' : data.planError ? '修复计划后再试' : '仅保存到本地')}
          </small>
          <button className="soft" type="button" onClick={exit}>
            取消
          </button>
          <button
            className="primary"
            disabled={
              busy || changed || !!data.planError || (!dirty && !t.stale) || (complete && !!t.unmet.length)
            }
          >
            <Check size={16} />
            {busy ? '保存中' : t.stale && complete ? '复核并确认' : '保存更新'}
          </button>
        </div>
      </form>
    </dialog>
  )
}
