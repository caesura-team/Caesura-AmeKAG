const assert = require('node:assert/strict')
const test = require('node:test')
const { windowSize, rememberWorkspaces } = require('./appearance.cjs')

test('the welcome window is compact and respects small displays', () => {
  assert.deepEqual(windowSize(false, { width: 1920, height: 1080 }), { width: 916, height: 598 })
  assert.deepEqual(windowSize(true, { width: 1920, height: 1080 }), { width: 1440, height: 900 })
  assert.deepEqual(windowSize(false, { width: 720, height: 490 }), { width: 720, height: 490 })
})

test('window transitions remember both layouts, stay on the current screen and never restore a maximized window', () => {
  let max = false
  let rectangle = { x: -1200, y: 100, width: 800, height: 500 }
  const display = { x: -1600, y: 0, width: 1600, height: 860 }
  const appWindow = {
    isDestroyed: () => false, isMinimized: () => false, isMaximized: () => max, isFullScreen: () => false,
    getBounds: () => rectangle, setBounds: bounds => { rectangle = bounds },
  }
  const reflect = rememberWorkspaces(appWindow, () => display, false)
  reflect(true)
  assert.deepEqual(rectangle, { x: -1520, y: 0, width: 1440, height: 860 })
  rectangle = { x: -1420, y: 30, width: 1200, height: 790 }
  reflect(true)
  assert.equal(rectangle.width, 1200)
  reflect(false)
  assert.deepEqual(rectangle, { x: -1200, y: 100, width: 800, height: 500 })
  reflect(true)
  assert.deepEqual(rectangle, { x: -1420, y: 30, width: 1200, height: 790 })
  display.x = 0
  reflect(false)
  assert.equal(rectangle.x, 0)
  max = true
  reflect(true)
  assert.equal(rectangle.width, 800)
})
