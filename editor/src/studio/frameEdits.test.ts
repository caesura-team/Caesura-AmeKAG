import { describe, expect, it } from 'vitest'
import { frameMarkers, markerEdits } from './frameEdits'

const outline = {
  scenes: [], labels: [], appendOffset: 0,
  properties: [{
    label: '*start', name: 'Aina', offset: 9, tokenIndex: 2,
    x: { start: 30, end: 33, expected: '210', value: 210 },
    y: { start: 36, end: 39, expected: '170', value: 170 },
  }],
}
const frame = {
  frameId: 'frame-1', scene: 'projects/example/story.ks', tokenIndex: 4,
  width: 1280, height: 720, png: '', source: 'story.ks', revision: 'saved',
  logicalWidth: 1920, logicalHeight: 1080,
  anchors: [{ tokenIndex: 2, x: 210, y: 170, z: 1 }],
}
const source = { path: 'story.ks', revision: 'saved', text: '' }

describe('engine frame editing', () => {
  it('maps pointer motion through displayed pixels to logical coordinates and edits two literals together', () => {
    const [marker] = frameMarkers(frame, source, outline)
    expect(markerEdits(marker, frame, { width: 640, height: 360 }, 10, -15)).toEqual([
      { start: 30, end: 33, expected: '210', text: '240' },
      { start: 36, end: 39, expected: '170', text: '125' },
    ])
  })

  it('rejects stale source and a layer positioned elsewhere at runtime', () => {
    expect(frameMarkers(frame, { ...source, revision: 'new' }, outline)).toEqual([])
    expect(frameMarkers({ ...frame, anchors: [{ ...frame.anchors[0], x: 100 }] }, source, outline)).toEqual([])
  })

  it('respects the real letterbox scale, whole-frame bounds and ignores non-finite pointer input', () => {
    const [marker] = frameMarkers(frame, source, outline)
    expect(markerEdits(marker, frame, {width:1000, height:1000}, 0, 50)).toEqual([
      {start:36, end:39, expected:'170', text:'266'},
    ])
    expect(markerEdits(marker, frame, {width:2160, height:540}, 1e6, 1e6).map(e => e.text)).toEqual(['1919', '1079'])
    expect(markerEdits(marker, frame, {width:1000, height:562.5}, NaN, 40)).toEqual([])
  })

  it('preserves literal quotes and rejects ambiguous, hidden, transformed or stale anchors', () => {
    const property = outline.properties[0]
    const quoted = { ...property, x: { start:29, end:34, expected:'"210"', value:210 } }
    const [marker] = frameMarkers(frame, source, {...outline, properties:[quoted]})
    expect(markerEdits(marker, frame, {width:1920, height:1080}, 1, 0)).toEqual([
      {start:30, end:33, expected:'210', text:'211'},
    ])
    for (const change of [{ name:'Other' }, { visible:false }, {opacity:0}, {blocked:'动态坐标'}, { mirrored:true }]) {
      expect(frameMarkers({...frame, anchors:[{...frame.anchors[0], ...change}]}, source, outline)).toEqual([])
    }
    expect(frameMarkers(frame, source, {...outline, properties:[property, property]})).toEqual([])
  })
})
