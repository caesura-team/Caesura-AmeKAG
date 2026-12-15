import { useEffect, useRef } from 'react'
import { X } from 'lucide-react'
import { type Data, type Item, type PickItem } from './model'
import { Status } from './Work'

export function Drawer({
  item: t,
  data,
  pick,
  close,
}: {
  item: Item
  data: Data
  pick: PickItem
  close: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  const group = data.groups.find((g) => g.id === t.group)
  const commits = data.git.commits.filter((c) =>
    new RegExp('(^|[^a-zA-Z0-9])' + t.id + '(?![a-zA-Z0-9])', 'i').test(c.title),
  )
  const links = (rows: Item[]) =>
    rows.length > 0 && (
      <div className="related">
        {rows.map((x) => (
          <button key={x.id} onClick={() => pick(x.id)}>
            <code>{x.id}</code>
            <span>{x.title}</span>
            <Status item={x} />
          </button>
        ))}
      </div>
    )
  const children = data.items.filter((x) => x.deps.includes(t.id))
  return (
    <dialog
      ref={ref}
      onCancel={close}
      aria-label="计划详情"
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <article>
        <div className="drawerhead">
          <div>
            <code>{t.id}</code>　{group?.milestone}
            <h2>{t.title}</h2>
          </div>
          <button className="icon" aria-label="关闭详情" onClick={close}>
            <X />
          </button>
        </div>
        <div className="drawerbody">
          <p>{t.description}</p>
          <div className="criteria">
            <b>验收条件</b>
            {t.accept}
            {t.reference && (
              <>
                <b>证据要求</b>
                {t.reference}
              </>
            )}
          </div>
          {t.note && <p>{t.note}</p>}
          {t.next && <p>下一步　{t.next}</p>}
          {t.evidence && <p>证据　{t.evidence}</p>}
          {t.deps.length > 0 && (
            <>
              <h3>前置任务</h3>
              {links(data.items.filter((x) => t.deps.includes(x.id)))}
            </>
          )}
          {children.length > 0 && (
            <>
              <h3>后续任务</h3>
              {links(children)}
            </>
          )}
          <h3>关联提交</h3>
          {commits.length ? (
            commits.map((c) => (
              <p className="info" key={c.sha}>
                {c.sha.slice(0, 8)}　{c.title}
              </p>
            ))
          ) : (
            <small>最近 25 个提交标题中未发现此任务编号。</small>
          )}
        </div>
      </article>
    </dialog>
  )
}
