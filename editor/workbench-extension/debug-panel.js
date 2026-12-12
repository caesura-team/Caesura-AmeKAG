// Runs inside the nonce-protected preview. Source locations are opaque keys.
// Only the extension can resolve a key to a local project file.
const byId = id => document.getElementById(id)
const element = (tag, text) => {
  const el = document.createElement(tag)
  if (text !== undefined) el.textContent = text
  return el
}
const labels = { bg: '背景', csp: '登场', csl: '移动', csd: '离场', ch: '对白', text: '旁白',
  call: '调用', return: '返回', jump: '跳转', goto: '跳转', select: '选择', p: '翻页', end: '结束',
  playbgm: '音乐', playse: '音效', playvoice: '语音', trans: '转场', wait: '等待', label: '场景' }
const reasons = { step: '单步', entry: '入口', breakpoint: '断点', 'data breakpoint': '数据断点',
  pause: '暂停', exception: '异常' }
let state, chosenLayer, selected, drag
const button = (text, title, click) => {
  const el = element('button', text)
  el.title = title
  el.setAttribute('aria-label', title)
  el.onclick = click
  return el
}
function sendAction(action, key, changes) {
  if (state) vscode.postMessage({ type: 'visual', revision: state.revision, action, key, changes })
}
function suspend() {
  state = drag = null
  byId('state').textContent = '运行中'
  document.body.classList.add('inactive')
  byId('pins').replaceChildren()
}
function reveal(key) { sendAction('reveal', key) }
byId('source').onclick = () => reveal('current')

function center(scroll, item) {
  if (!item) return
  const x = item.offsetLeft
  if (x < scroll.scrollLeft || x + item.offsetWidth > scroll.scrollLeft + scroll.clientWidth) {
    scroll.scrollLeft = Math.max(0, x - (scroll.clientWidth - item.offsetWidth) / 2)
  }
}

function drawGraph() {
  const graph = byId('graph')
  graph.replaceChildren()
  if (!state.nodes.length) {
    graph.append(element('small', '当前剧本没有可定位的场景'))
    return
  }
  const row = element('div')
  row.className = 'nodes'
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const step = 103
  svg.setAttribute('width', state.nodes.length * step)
  svg.setAttribute('height', 24)
  svg.setAttribute('aria-hidden', 'true')
  const indexes = new Map(state.nodes.map((n, i) => [n.key, i]))
  const links = element('div')
  links.className = 'links'
  for (const edge of state.edges) {
    const from = indexes.get(edge.from), to = indexes.get(edge.to)
    if (from === undefined) continue
    if (to === undefined) {
      const target = edge.target || '动态目标'
      const link = button('↗ ' + target, '定位 ' + target, () => reveal(edge.key))
      link.disabled = !edge.line && !edge.external
      links.append(link)
      continue
    }
    const x = from * step + 47, y = to * step + 47
    const h = Math.max(1, 14 - 5 * Math.abs(from - to))
    const arc = document.createElementNS(svg.namespaceURI, 'path')
    const d = x === y ? 'M' + (x-11) + ' 23 q0 -23 11 -19 q11 0 11 19' :
      'M' + x + ' 23 C' + x + ' ' + h + ' ' + y + ' ' + h + ' ' + y + ' 23'
    arc.setAttribute('d', d + ' m-3 -4 l3 4 3 -4')
    arc.setAttribute('class', (state.nodes[from].current ? 'live ' : '') + edge.kind)
    const title = document.createElementNS(svg.namespaceURI, 'title')
    title.textContent = (labels[edge.kind] || edge.kind) + ' → ' + edge.target
    arc.append(title)
    svg.append(arc)
  }
  graph.append(svg, row)
  let focus
  for (const node of state.nodes) {
    const el = button(node.label, node.label + ' · 第 ' + node.line + ' 行', () => reveal(node.key))
    el.dataset.node = node.key
    el.setAttribute('aria-current', String(node.current))
    el.classList.toggle('selected', selected === node.key)
    if (selected === node.key || (!focus && node.current)) focus = el
    row.append(el)
  }
  row.append(links)
  center(graph, focus)
}

function drawTracks() {
  const scroll = byId('tracks')
  scroll.replaceChildren()
  const groups = ['剧情', '画面', '声音']
  const title = element('div')
  title.className = 'legend'
  title.append(element('span', '行'), ...groups.map(text => element('span', text)))
  const track = element('div')
  track.className = 'track'
  scroll.append(track)
  track.append(title)
  let focus
  for (const cue of state.cues) {
    const lane = /bgm|voice|se$/.test(cue.cmd) ? 2 : /^(bg|csp|csd|csl|trans|fg)$/.test(cue.cmd) ? 1 : 0
    const col = element('div')
    col.className = 'tick' + (cue.current ? ' live' : '')
    const point = button((cue.breakpoint ? '● ' : '') + cue.line,
      (cue.breakpoint ? '移除断点' : '添加断点') + ' · 第 ' + cue.line + ' 行',
      () => sendAction('breakpoint', cue.key))
    point.dataset.break = cue.key
    point.setAttribute('aria-pressed', String(cue.breakpoint))
    const el = button(labels[cue.cmd] || cue.cmd, '[' + cue.cmd + '] ' + (cue.detail || '') + ' · 第 ' + cue.line + ' 行', () => reveal(cue.key))
    el.dataset.cue = cue.key
    el.dataset.lane = String(lane)
    el.style.gridRow = String(lane + 2)
    el.setAttribute('aria-current', String(cue.current))
    el.classList.toggle('selected', selected === cue.key)
    if (selected === cue.key || (!focus && cue.current)) focus = col
    col.append(point, el)
    track.append(col)
  }
  center(scroll, focus)
}

function positionPin(pin, x, y) {
  pin.style.left = (x * 100 / state.width) + '%'
  pin.style.top = (y * 100 / state.height) + '%'
}
function pinFor(actor, chosen) {
  const pin = button(actor.name, '定位 ' + actor.name + ' · 图层 ' + actor.layer, () => {
    if (drag?.moved) { drag = null; return }
    chosenLayer = actor.layer
    if (actor.line) reveal(actor.key)
    drawActors()
  })
  pin.dataset.actor = actor.key
  pin.setAttribute('aria-pressed', String(chosen))
  positionPin(pin, actor.x, actor.y)
  if (actor.editable) {
    pin.onpointerdown = event => {
      if (event.button !== 0) return
      pin.setPointerCapture(event.pointerId)
      drag = { id: event.pointerId, startX: event.clientX, startY: event.clientY, revision: state.revision }
    }
    pin.onpointermove = event => {
      if (drag?.id !== event.pointerId || drag.revision !== state?.revision) return
      const rect = image.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      const dx = event.clientX - drag.startX, dy = event.clientY - drag.startY
      if (!drag.moved && Math.hypot(dx, dy) < 3) return
      drag.moved = true
      drag.x = Math.round(Math.max(0, Math.min(state.width - 1, actor.x + dx * state.width / rect.width)))
      drag.y = Math.round(Math.max(0, Math.min(state.height - 1, actor.y + dy * state.height / rect.height)))
      positionPin(pin, drag.x, drag.y)
      status.textContent = actor.name + ' · X ' + drag.x + '   Y ' + drag.y
    }
    pin.onpointerup = event => {
      if (drag?.id !== event.pointerId || !drag.moved || drag.revision !== state?.revision) return
      chosenLayer = actor.layer
      sendAction('adjust', actor.key, { x: drag.x, y: drag.y })
    }
    pin.onpointercancel = () => { drag = null; positionPin(pin, actor.x, actor.y) }
  }
  return pin
}

function drawActors() {
  const pins = byId('pins'), list = byId('actors'), props = byId('properties')
  pins.replaceChildren()
  list.replaceChildren()
  props.replaceChildren()
  const chosen = state.actors.find(item => item.layer === chosenLayer) ?? state.actors.at(-1)
  if (!chosen) {
    list.append(element('small', '当前画面没有已加载的角色立绘'))
    return
  }
  chosenLayer = chosen.layer
  for (const actor of state.actors) {
    const tab = button(actor.name + ' · ' + actor.layer, '检查 ' + actor.name, () => {
      chosenLayer = actor.layer
      drawActors()
      if (actor.line) reveal(actor.key)
    })
    tab.setAttribute('aria-pressed', String(actor === chosen))
    list.append(tab)
    if (actor.visible && !state.waiting && actor.x >= 0 && actor.y >= 0 && actor.x < state.width && actor.y < state.height) {
      pins.append(pinFor(actor, actor === chosen))
    }
  }
  const info = button((chosen.line ? 'L' + chosen.line + '  ' : '') + (chosen.file || ''), '转到立绘来源', () => reveal(chosen.key))
  info.disabled = !chosen.line
  info.className = 'origin'
  list.append(info)
  const scope = byId('scope')
  const size = chosen.w && chosen.h ? chosen.w + ' × ' + chosen.h + ' · ' : ''
  scope.textContent = (chosen.naturalSize ? '调试补绘 ' : '') + size + (chosen.editable ? '仅本次调试' : '只读')
  scope.title = chosen.naturalSize ? '原图层尺寸为零，调试预览按素材尺寸显示。请在玩家端单独核对。' : ''
  const fields = [['x', 'X', -16384, 16384], ['y', 'Y', -16384, 16384], ['z', 'Z', -999, 999], ['opacity', '不透明度', 0, 255]]
  for (const [name, text, min, max] of fields) {
    const label = element('label', text)
    const input = element('input')
    Object.assign(input, { name, type: 'number', min, max, step: 1, required: true,
      value: chosen[name], disabled: !chosen.editable })
    input.onchange = () => {
      if (!input.checkValidity()) {
        input.value = chosen[name]
        status.textContent = text + ' 范围为 ' + min + ' 到 ' + max
        return
      }
      sendAction('adjust', chosen.key, { [name]: input.valueAsNumber })
    }
    input.onkeydown = e => { if (e.key === 'Enter') input.blur() }
    label.append(input)
    props.append(label)
  }
  const toggle = button(chosen.visible ? '隐藏' : '显示', '切换立绘可见性',
    () => sendAction('adjust', chosen.key, { visible: !chosen.visible }))
  toggle.disabled = !chosen.editable
  props.append(toggle)
}

function paint(visual) {
  if (!visual) return
  drag = null
  state = visual
  selected = state.selected
  document.body.classList.remove('inactive')
  const now = state.current
  byId('state').textContent = state.running ? '运行中' : state.waiting ? '等待输入' : reasons[state.reason] || '暂停'
  byId('source').textContent = (state.file || '未映射') + (now.line ? ' · L' + now.line : '')
  byId('source').disabled = !now.line
  byId('command').textContent = '[' + now.cmd + ']'
  byId('scene').textContent = now.label || '入口'
  byId('scope').textContent = state.actors.some(a => a.editable) ? '仅本次调试' : '只读'
  const cue = state.cues.find(item => item.key === selected) || state.cues.find(item => item.current)
  byId('cue').textContent = cue ? (cue.detail || '[' + cue.cmd + ']') : ''
  const pick = state.actors.find(a => a.key === selected) ?? state.actors.find(a => a.layer === cue?.layer)
  if (pick) chosenLayer = pick.layer
  drawGraph()
  drawTracks()
  drawActors()
}
