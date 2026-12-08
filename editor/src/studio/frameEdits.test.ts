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
})
