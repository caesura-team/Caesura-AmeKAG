import { useEffect, useRef, useState } from 'react'
import { request, type StudioBridge, type StudioCreation, type StudioProjectFolder, type StudioTemplate } from '../bridge'
import { Glyph } from './Symbol'
import { composeIntro, example, validateProjectName, type Intro, type Opening } from './intro'
import './new-project.css'

type Submit = (template: StudioTemplate, input?: StudioCreation, opening?: Opening) => void

function Preview({ template, intro }: { template: StudioTemplate; intro: Intro }) {
  const basic = template === 'basic'
  const first = basic ? intro.line : template === 'blank' ? 'Your story begins here.'
    : 'Welcome to the Caesura showcase template. Pick a feature to explore.'
  return <section className="create-preview" aria-label="开场预览">
    <h3>开场预览</h3>
    <div className={'create-frame create-' + template}>
      <span dir="auto">{first}</span>
    </div>
    {basic ? <>
      <svg className="create-branch" viewBox="0 0 280 62" aria-hidden="true">
        <path d="M140 1v18q0 13-13 13H14Q2 32 2 44v16M140 19q0 13 13 13h113q12 0 12 12v16" />
      </svg>
      <div className="create-choices">
        {[intro.first, intro.second].map((text, i) => <span key={i}><Glyph name="sprout" /><bdi>{text}</bdi></span>)}
      </div>
    </> : <p>{template === 'blank' ? '单个场景，保留两句示例对白。' : '三条示例路线，演示排版、转场、翻译和存档。'}</p>}
  </section>
}

export function NewProject({ bridge, submit, close, busy, suspended, issue }: {
  bridge: StudioBridge; submit: Submit; close: () => void; busy: boolean; suspended: boolean; issue?: string
}) {
  const [template, setTemplate] = useState<StudioTemplate>('basic')
  const [name, setName] = useState('回声月台')
  const [intro, setIntro] = useState(example)
  const [folder, setFolder] = useState<StudioProjectFolder>()
  const [picking, setPicking] = useState(false)
  const [error, setError] = useState('')
  const [edited, setEdited] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const selecting = useRef(0)
  const composing = useRef(false)
  const granted = useRef<string>()
  const enhanced = !!bridge.chooseProjectFolder
  const locked = busy || picking

  useEffect(() => {
    const target = dialog.current!
    if (suspended) return
    const prior = document.activeElement
    if (target.showModal) target.showModal()
    else target.setAttribute('open', '')
    target.querySelector('input')?.select()
    return () => {
      target.close?.()
      target.removeAttribute('open')
      if (prior instanceof HTMLElement && prior.isConnected) prior.focus()
    }
  }, [suspended])
  useEffect(() => () => {
    ++selecting.current
    if (granted.current) void bridge.forgetProjectFolder?.(granted.current)
  }, [bridge])

  async function pick() {
    const id = ++selecting.current
    setError('')
    setPicking(true)
    const reply = await request(bridge.chooseProjectFolder!)
    if (id !== selecting.current) {
      if (reply.ok && reply.value) void bridge.forgetProjectFolder?.(reply.value.token)
      return
    }
    setPicking(false)
    if (!reply.ok) {
      if (granted.current) void bridge.forgetProjectFolder?.(granted.current)
      granted.current = undefined
      setFolder(undefined)
      setError(reply.error.message)
      return
    }
    if (reply.value) {
      granted.current = reply.value.token
      setFolder(reply.value)
      setEdited(true)
    }
    return reply.value
  }

  async function create() {
    if (locked || composing.current || suspended) return
    if (!enhanced) { submit(template); return }
    let opening: Opening | undefined
    try {
      validateProjectName(name)
      if (template === 'basic') opening = composeIntro(intro)
    } catch (e) {
      setError((e as Error).message)
      return
    }
    const target = folder ?? await pick()
    if (!target) return
    setEdited(false)
    setError('')
    submit(template, { name, token: target.token, ...(opening && { story: opening.story }) }, opening)
  }
  const message = error || (!edited && issue)
  function line(key: keyof Intro, label: string) {
    return <label>{label}<input value={intro[key]} onChange={e => setIntro({ ...intro, [key]: e.target.value })} /></label>
  }
  return <dialog className={'studio-create' + (enhanced ? '' : ' create-compact')} role="dialog"
    aria-modal="true" aria-labelledby="studio-create-title" ref={dialog}
    onCancel={e => { e.preventDefault(); if (!busy && !composing.current) close() }}
    onKeyDown={e => {
      if (e.key === 'Escape' && !e.nativeEvent.isComposing && !composing.current) {
        e.preventDefault()
        if (!busy) close()
      }
    }}>
    <form onSubmit={e => { e.preventDefault(); void create() }}
      onChange={() => { setEdited(true); setError('') }}
      onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}>
      <header>
        <Glyph name="create" size={40} />
        <h2 id="studio-create-title">新建工程</h2>
        <button type="button" aria-label="关闭新建工程" disabled={busy} onClick={close}><Glyph name="close" size={29} /></button>
      </header>
      <div className="create-body">
        <fieldset disabled={locked}>
          {enhanced && <label>工程名称<input value={name} onChange={e => setName(e.target.value)} /></label>}
          <label>选择模板
            <select value={template} onChange={e => setTemplate(e.target.value as StudioTemplate)}>
              <option value="basic">入门短篇</option>
              <option value="blank">空白工程</option>
              <option value="showcase">功能示例</option>
            </select>
          </label>
          {enhanced && template === 'basic' && <>
            {line('line', '首句台词')}
            {line('first', '选项一')}
            {line('second', '选项二')}
          </>}
        </fieldset>
        {enhanced && <Preview template={template} intro={intro} />}
      </div>
      {message && <p className="create-error" role="alert">{message}</p>}
      <footer>
        {enhanced && <div className="create-location">
          <span>保存位置</span>
          <button type="button" disabled={locked} onClick={() => void pick()}><Glyph name="folder" />选择文件夹</button>
          {folder && <output title={folder.root} dir="auto">{folder.root}</output>}
        </div>}
        <button type="button" disabled={busy} onClick={close}>取消</button>
        <button className="studio-primary" type="submit" disabled={locked}>
          {busy ? '正在创建…' : enhanced ? '创建工程' : '选择工程位置'}
        </button>
      </footer>
    </form>
  </dialog>
}
