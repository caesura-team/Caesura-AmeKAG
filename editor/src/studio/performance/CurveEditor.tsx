import { useRef, type PointerEvent } from 'react'
import { curveNames, defaultCurve } from './curve'
import type { Curve, Easing } from './types'

type Handle = '1'|'2'
export function CurveEditor({ease,curve,disabled,change}:{
  ease:Easing; curve:Curve; disabled:boolean; change:(ease:Easing,curve:Curve) => void
}) {
  const drag = useRef<{id:number;point:Handle;initial:Curve}>()
  const left = 10, base = 88, width = 200, height = 64
  function position(event:PointerEvent<SVGCircleElement>) {
    const entry = drag.current
    if (!entry || entry.id !== event.pointerId || disabled) return
    const rect = event.currentTarget.ownerSVGElement?.getBoundingClientRect()
    if (!rect?.width || !rect.height) return
    const x = Math.min(1,Math.max(0,((event.clientX-rect.left)*220/rect.width-left)/width))
    const y = Math.min(4,Math.max(-4,(base-(event.clientY-rect.top)*112/rect.height)/height))
    change(ease,{...curve,['x'+entry.point]:Number(x.toFixed(3)),['y'+entry.point]:Number(y.toFixed(3))})
  }
  const handles = (['1','2'] as const).map(id => ({id,
    x:left+curve[('x'+id) as keyof Curve]*width,y:base-curve[('y'+id) as keyof Curve]*height}))
  return <>
    <label>运动曲线<select value={ease} disabled={disabled} onChange={event=>change(event.target.value as Easing,curve)}>
      {Object.entries(curveNames).map(([name,label])=><option key={name} value={name}>{label}</option>)}
    </select></label>
    {ease==='cubic_bezier' && <div className="performance-curve">
      <svg viewBox="0 0 220 112" preserveAspectRatio="none" aria-label="贝塞尔曲线控制柄">
        <path d="M10 24H210V88H10Z" stroke="var(--border)" fill="none"/>
        <path d={'M10 88C'+handles.map(h=>h.x+' '+h.y).join(' ')+' 210 24'} fill="none" stroke="var(--accent)" strokeWidth={2}/>
        {handles.map(({id,x,y})=><g key={id}>
          <path d={'M'+(id==='1'?'10 88':'210 24')+'L'+x+' '+y} stroke="var(--fg-dim)" strokeDasharray="3 2"/>
          <circle cx={x} cy={y} r={5} fill="var(--accent)" stroke="var(--bg)" data-handle={id}
            onPointerDown={event=>{
              if (disabled || event.button !== 0) return
              event.currentTarget.setPointerCapture?.(event.pointerId)
              drag.current={point:id,id:event.pointerId,initial:curve}
            }}
            onPointerMove={position}
            onPointerUp={event=>{position(event); drag.current=undefined}}
            onPointerCancel={()=>{if (drag.current) change(ease,drag.current.initial);drag.current=undefined}}
            onLostPointerCapture={()=>{drag.current=undefined}}/>
        </g>)}
      </svg>
      <div>
        {(Object.keys(defaultCurve) as (keyof Curve)[]).map(key=><label key={key}>{key.toUpperCase()}
          <input type="number" min={key[0]==='x'?0:-4} max={key[0]==='x'?1:4} step="0.001"
            value={Number.isFinite(curve[key]) ? curve[key] : ''} disabled={disabled}
            onChange={event=>change(ease,{...curve,[key]:event.target.valueAsNumber})}/>
        </label>)}
      </div>
    </div>}
  </>
}
