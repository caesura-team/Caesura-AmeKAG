import { PAGE_BREAK_LINE, isBlankDialogue } from '../lib/sceneBuilder'

export const assetActions = {
  bg: '背景',
  fg: '人物立绘',
  bgm: '背景音乐',
  se: '音效',
  voice: '语音',
} as const

export const actionNames = {
  dialogue: '角色台词',
  page: '等待翻页',
  ...assetActions,
  transition: '场景转场',
  choice: '二选一分支',
  label: '新建场景标签',
  jump: '跳转到场景',
  save: '自动存档',
  end: '结束剧情',
} as const

export type SceneAction = keyof typeof actionNames

export function quoted(value: string) {
  if (!/["\r\n]/.test(value) && !value.endsWith('\\')) return '"' + value + '"'
  if (!/['\r\n]/.test(value) && !value.endsWith('\\')) return "'" + value + "'"
  // Match the runtime tokenizer's named long value, choosing a delimiter
  // absent from the author's input. Both quote styles remain visible in-game.
  // The first closing bracket can also complete a suffix like "]=".
  const used = new Set([...(value + ']').matchAll(/\](?=(=+)\])/g)].map((match) => match[1].length))
  let length = 1
  while (used.has(length)) length++
  const separator = '='.repeat(length)
  return '[' + separator + '[' + value + ']' + separator + ']'
}

export function composeAction(
  action: SceneAction,
  fields: Record<string, string>,
  labels: readonly string[],
): string {
  function required(field: string, message: string) {
    const text = fields[field] ?? ''
    if (isBlankDialogue(text)) throw new Error(message)
    return text
  }
  function target(field: string) {
    const name = fields[field]
    if (!name || !labels.includes(name)) throw new Error('目标场景不存在。')
    return name
  }
  function boundedInteger(field: string, min: number, max: number) {
    const raw = fields[field]
    const value = Number(raw)
    if (!raw?.trim() || !Number.isInteger(value) || value < min || value > max) {
      throw new Error(`请输入 ${min} 到 ${max} 之间的整数。`)
    }
    return value
  }
  function storage() {
    return quoted(required('asset', '请先选择或导入素材。'))
  }

  switch (action) {
    case 'dialogue': {
      const parts = ['[ch']
      if (fields.name?.trim()) parts.push('name=' + quoted(fields.name))
      parts.push('text=' + quoted(required('text', '请输入台词。')))
      if (fields.voice) parts.push('voice=' + quoted(fields.voice))
      return parts.join(' ') + ']' + (fields.page === 'yes' ? '\n' + PAGE_BREAK_LINE : '')
    }
    case 'page': return PAGE_BREAK_LINE
    case 'bg': return '[bg storage=' + storage() + ']'
    case 'fg': {
      const name = quoted(required('name', '请输入角色名称。'))
      const x = boundedInteger('x', -32768, 32767)
      const y = boundedInteger('y', -32768, 32767)
      const layer = fields.layer?.trim() ? ' layer=' + quoted(fields.layer.trim()) : ''
      const z = fields.z?.trim() ? ' z=' + boundedInteger('z', -1024, 1024) : ''
      return `[csp name=${name} storage=${storage()} x=${x} y=${y}${layer}${z}]`
    }
    case 'bgm': return '[playbgm storage=' + storage() + ']'
    case 'se': return '[playse storage=' + storage() + ']'
    case 'voice': return '[playvoice storage=' + storage() + ']'
    case 'label': {
      const name = (fields.label ?? '').trim().replace(/^\*/, '')
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error('场景标识需要以英文字母或下划线开头。')
      if (labels.includes('*' + name)) throw new Error('场景名称已存在。')
      return '*' + name + '\n[end]'
    }
    case 'choice': {
      const first = target('target1')
      const second = target('target2')
      if (first === second) throw new Error('请为两个选项选择不同的目标场景。')
      const a = quoted(required('first', '请输入第一个选项。'))
      const b = quoted(required('second', '请输入第二个选项。'))
      return `[select]\n[sel target=${first} text=${a}]\n[sel target=${second} text=${b}]\n[endselect]`
    }
    case 'jump': return '[jump target=' + target('target') + ']'
    case 'transition': {
      const time = boundedInteger('time', 0, 30000)
      const method = fields.method === 'dissolve' ? 'dissolve' : 'crossfade'
      return `[trans time=${time} method=${method}]`
    }
    case 'save': return '[save slot=' + boundedInteger('slot', 1, 8) + ']'
    case 'end': return '[end]'
  }
}

export function sceneInsertion(source: string, byteOffset: number, statement: string) {
  const bytes = new TextEncoder().encode(source)
  if (!Number.isInteger(byteOffset) || byteOffset < 0 || byteOffset > bytes.length) {
    throw new Error('剧本位置已变化，请重试。')
  }

  // The parser's offsets count UTF-8 bytes. Monaco's model uses UTF-16.
  const previous = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, byteOffset))
  const position = previous.length
  const left = previous && !previous.endsWith('\n') ? '\n' : ''
  return { position, text: left + statement + '\n' }
}
