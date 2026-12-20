import type { Curve, Easing } from './types'

export const curveNames: Record<Easing, string> = {
  linear:'线性', ease_in:'缓入', ease_out:'缓出', ease_in_out:'缓入缓出', back_out:'回弹', cubic_bezier:'三次贝塞尔',
}
export const defaultCurve: Curve = {x1:0.25,y1:0.1,x2:0.25,y2:1}
export function validateCurve(curve: Curve) {
  if (![curve.x1,curve.x2].every(n => Number.isFinite(n) && n >= 0 && n <= 1) ||
      ![curve.y1,curve.y2].every(n => Number.isFinite(n) && Math.abs(n) <= 4)) {
    throw new Error('控制点的时间必须在 0 至 1 之间，数值必须在 −4 至 4 之间。')
  }
}
const cubic = (p:number, q:number, t:number) => 3*(1-t)*(1-t)*t*p + 3*(1-t)*t*t*q + t*t*t

// Same bisection and endpoint rules as transition.Bezier.solve_y. The first
// coordinate of each handle controls time, so evaluating Y at t alone is wrong.
export function easing(name:Easing, x:number, curve:Curve=defaultCurve):number {
  if (x <= 0 || x >= 1) return x <= 0 ? 0 : 1
  switch (name) {
    case 'linear': return x
    case 'ease_in': return x*x
    case 'ease_out': return x*(2-x)
    case 'ease_in_out': return x < 0.5 ? 2*x*x : 1 - 2*(x-1)*(x-1)
    case 'back_out': return 1 + 2.70158*(x-1)**3 + 1.70158*(x-1)**2
    case 'cubic_bezier': {
      validateCurve(curve)
      let low=0, high=1
      for (let i=0; i<32; i++) {
        const t = (low+high)*0.5
        const bx = cubic(curve.x1,curve.x2,t)
        if (bx === x) return cubic(curve.y1,curve.y2,t)
        if (bx < x) low=t
        else high=t
      }
      return cubic(curve.y1,curve.y2,(low+high)*0.5)
    }
  }
}
