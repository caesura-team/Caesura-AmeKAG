// Studio writes layers and text boxes in the native player's logical pixels.
// Keep the same unscaled surface for Lua and input. Only its presentation fits
// the browser. A host embedding its own #stage can still choose its dimensions.
export function fitPlayerStage(stage) {
  const frame = stage?.parentElement
  if (frame?.id !== 'stage-frame') return
  const width = 1920, height = 1080
  stage.style.width = width + 'px'
  stage.style.height = height + 'px'

  function fit(displayWidth) {
    if (displayWidth > 0) stage.style.transform = 'scale(' + displayWidth / width + ')'
  }
  const measure = () => fit(frame.getBoundingClientRect().width)
  measure()
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(([entry]) => fit(entry.contentRect.width))
    observer.observe(frame)
    return () => observer.disconnect()
  }
  const view = stage.ownerDocument.defaultView
  view.addEventListener('resize', measure)
  return () => view.removeEventListener('resize', measure)
}

// A choice can be only a few display pixels high on a phone. Keep the touch
// buttons outside the scaled surface and let KAG hit-test the original row.
export function createTouchChoices(stage, core, select) {
  const frame = stage?.parentElement
  const coarse = stage?.ownerDocument.defaultView?.matchMedia?.('(pointer: coarse)')
  if (frame?.id !== 'stage-frame' || !coarse) return
  const menu = document.createElement('div')
  menu.className = 'touch-choices'
  frame.appendChild(menu)
  let previous, pending = false
  return {
    get active() { return pending || menu.childElementCount > 0 },
    sync() {
      const draws = coarse.matches ? core.draws : null
      if (draws === previous) return
      previous = draws
      menu.replaceChildren()
      for (const draw of draws ?? []) {
        if (!draw.choice) continue
        const button = document.createElement('button')
        button.type = 'button'
        button.textContent = draw.t
        button.addEventListener('click', async () => {
          if (pending || !coarse.matches || !button.isConnected || core.draws !== draws) return
          pending = true
          try {
            await select({ x: draw.x, y: draw.y })
          } finally {
            pending = false
          }
        })
        menu.appendChild(button)
      }
      frame.classList.toggle('has-touch-choices', menu.childElementCount > 0)
    },
  }
}
