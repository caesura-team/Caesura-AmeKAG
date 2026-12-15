// Use the OS frame and remember the author's preferred size for each view.
// Work areas are in logical pixels and may have a negative origin.
function windowSize(workspace, area) {
  return {
    width: Math.min(workspace ? 1440 : 916, area.width),
    height: Math.min(workspace ? 900 : 598, area.height),
  }
}

function rememberWorkspaces(win, workArea, editing) {
  const saved = new Map()
  return next => {
    if (win.isDestroyed() || editing === next) return
    const previous = editing
    editing = next
    if (win.isMaximized() || win.isFullScreen() || win.isMinimized()) return
    const current = win.getBounds()
    saved.set(previous, current)
    const area = workArea(current)
    const preferred = saved.get(next) ?? windowSize(next, area)
    const width = Math.min(preferred.width, area.width)
    const height = Math.min(preferred.height, area.height)
    const x = preferred.x ?? area.x + Math.round((area.width - width) / 2)
    const y = preferred.y ?? area.y + Math.round((area.height - height) / 2)
    win.setBounds({
      width, height,
      x: Math.max(area.x, Math.min(x, area.x + area.width - width)),
      y: Math.max(area.y, Math.min(y, area.y + area.height - height)),
    })
  }
}

module.exports = { windowSize, rememberWorkspaces }
