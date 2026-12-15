import { useRef, type CSSProperties, type PointerEvent } from 'react'
import { boxes, componentNames, contrast, textLines, type Id, type Node, type Rect, type Theme } from './theme'
import { buttonBoxes, previewContent, type Language, type Page } from './pages'

interface Props {
  page:Page
  language:Language
  theme:Theme
  width:number
  height:number
  selected:Id
  choose:(id:Id) => void
  move:(id:Id,point:Pick<Node,'x'|'y'>) => void
  example:string[]
  image?:string
  test:boolean
  state:'default'|'focus'|'disabled'
  activate:(name:string) => void
}

export function Canvas({page,theme,language,width,height,selected,choose,move,example,image,test,state,activate}:Props) {
  const palette = theme.contrast ? contrast : theme
  const layout = boxes(theme,width,height)
  const {nodes,font,line} = layout
  const preview = previewContent(page,language,theme.title,example)
  const rows = buttonBoxes(layout,page,preview.buttons)
  const options = page === 'options'
  const menu = page !== 'dialog' && !options
  const buttons = useRef<Array<HTMLButtonElement|null>>([])
  const surface = useRef<HTMLDivElement>(null)
  const dragging = useRef<{node:Node;left:number;top:number;scaleX:number;scaleY:number}>()
  const boxStyle = (rect:Rect):CSSProperties => ({
    left:rect.x/width*100 + '%',top:rect.y/height*100 + '%',
    width:rect.w/width*100 + '%',height:rect.h/height*100 + '%',
  })
  const panel = palette.panel + palette.opacity.toString(16).padStart(2,'0')
  const buttonId = options ? 'button' : 'command'
  const overflow:Id[] = []
  if (rows.some(row => row.overflow)) overflow.push(buttonId)
  if (page === 'dialog') {
    if (textLines(preview.message,nodes.body,layout).overflow) overflow.push('body')
    if (textLines(preview.speaker,nodes.speaker,layout).overflow) overflow.push('speaker')
  }
  if (menu && textLines(preview.heading,nodes.heading,layout).overflow) overflow.push('heading')
  function start(e:PointerEvent<HTMLElement>,id:Id) {
    if (test || e.button !== 0) return
    choose(id)
    const node = theme.components.find(row => row.id === id)!
    const parent = node.parent && nodes[node.parent]
    const rect = surface.current!.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    dragging.current = {node,left:e.clientX,top:e.clientY,
      scaleX:width/rect.width/(parent ? parent.w : width),scaleY:height/rect.height/(parent ? parent.h : height)}
    e.currentTarget.setPointerCapture?.(e.pointerId)
  }
  function drag(e:PointerEvent) {
    const point = dragging.current
    if (!point || test) return
    const clamp = (v:number) => Math.max(-100,Math.min(100,Math.round(v)))
    move(point.node.id,{x:clamp(point.node.x+(e.clientX-point.left)*point.scaleX*100),
      y:clamp(point.node.y+(e.clientY-point.top)*point.scaleY*100)})
  }
  const attrs = (id:Id) => ({
    'data-part':id,'data-selected':!test && id === selected,
    onPointerDown:(e:PointerEvent<HTMLElement>) => start(e,id),
  })
  const container = menu ? 'menu' : options ? 'options' : 'dialog'
  return <>
    <div className="skin-stage">
      <div className="skin-surface" ref={surface} data-testing={test} onPointerMove={drag}
        onPointerUp={() => { dragging.current=undefined }} onPointerCancel={() => { dragging.current=undefined }}
        style={{width:'min(100cqw, ' + heightRatio(width,height) + 'cqh)',aspectRatio:width + '/' + height}}>
        <div className="skin-logical" style={{fontSize:font/width*100+'cqw',lineHeight:line/font,color:palette.foreground}}>
          <div {...attrs(container)} style={{...boxStyle(nodes[container]),background:options?'transparent':panel}} />
          {page === 'title' && <div {...attrs('image')} style={boxStyle(nodes.image)}>
            {image && <img alt="" draggable={false} src={image} />}
          </div>}
          {page === 'dialog' && <>
            <div {...attrs('speaker')} style={{...boxStyle(nodes.speaker),color:palette.accent}}>{preview.speaker}</div>
            <div {...attrs('body')} style={boxStyle(nodes.body)}>{preview.message}</div>
          </>}
          {menu && <div {...attrs('heading')} style={{...boxStyle(nodes.heading),color:palette.accent}}>
            {preview.heading}
          </div>}
          {rows.map(({box,label,font:rowFont,line:rowLine},i) => {
            const disabled = test && (state === 'disabled' || (i === 2 && ['cg','music','saves'].includes(page)))
            const focused = state === 'focus' && i === 0
            return <button key={page+i} type="button" {...attrs(buttonId)} disabled={disabled}
              ref={el => { buttons.current[i]=el }}
              style={{...boxStyle(box),fontSize:rowFont/width*100+'cqw',lineHeight:rowLine/rowFont,background:panel,
                color:disabled ? palette.muted : focused ? palette.accent : palette.foreground,
                borderColor:focused ? palette.accent : 'transparent'}}
              onClick={() => test ? activate(preview.buttons[i]) : choose(buttonId)}
              onKeyDown={e => {
                if (!test || !['ArrowDown','ArrowUp'].includes(e.key)) return
                e.preventDefault()
                const direction = e.key === 'ArrowDown' ? 1 : -1
                for (let step=1;step<=rows.length;step++) {
                  const next = buttons.current[(i + step*direction + rows.length) % rows.length]
                  if (next && !next.disabled) { next.focus(); break }
                }
              }}>{label}</button>
          })}
        </div>
      </div>
    </div>
    <div className="skin-warnings">
      {overflow.map(id => <button type="button" key={id} onClick={() => choose(id)}>定位溢出 · {componentNames[id]}</button>)}
      <span>布局预览 · 最终换行以播放器为准</span>
    </div>
  </>
}

function heightRatio(width:number,height:number) {
  return Math.round(width/height*10000)/100
}
