import { composeAction } from '../sceneActions'

export interface Intro { line: string; first: string; second: string }
export interface Opening { story: string; start: number; end: number }
export const example: Intro = {
  line: '这张车票，怎么印着明天的日期？', first: '交还车票', second: '保留车票',
}

export function validateProjectName(name: string) {
  if (!name.trim()) throw new Error('请填写工程名称。')
  if (name !== name.trim() || /[\\/:*?"<>|\u0000-\u001f\u007f-\u009f]|\.$/u.test(name) ||
      /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/iu.test(name)) {
    throw new Error('请更换工程名称，避开系统保留名称、路径符号、首尾空格和结尾的点。')
  }
  if (new TextEncoder().encode(name).length > 120) throw new Error('工程名称过长，请缩短到 120 字节以内。')
}

export function composeIntro({ line, first, second }: Intro): Opening {
  if (!line.trim()) throw new Error('请填写首句台词。')
  if (!first.trim() || !second.trim()) throw new Error('请填写两个选项。')
  if (first.trim() === second.trim()) throw new Error('请让两个选项有所区别。')
  for (const text of [line, first, second]) {
    if (/[\u0000-\u001f\u007f-\u009f]|\$\{|\$[a-z]+\.[a-z0-9_]+|%[a-z]+\.[a-z0-9_]+%/iu.test(text)) {
      throw new Error('请使用单行纯文字。创建后可以在剧本中加入变量。')
    }
  }
  const roots = ['*return_ticket', '*keep_ticket']
  const say = (text: string) => composeAction('dialogue', { text }, [])
  const dialogue = say(line)
  const head = [
    '*start', '[font face="default" size=24]',
    '[textbox dock_bottom=true h=210 color="20,24,32" opacity=210 visible=true]',
    composeAction('bg', { asset: 'assets/bg/station.png' }, []), '',
  ].join('\n')
  const story = [
    head + dialogue,
    composeAction('choice', { first, second, target1: roots[0], target2: roots[1] }, roots), '',
    roots[0], '[er]', say('结局一 · ' + first), '[end]', '',
    roots[1], '[er]', say('结局二 · ' + second), '[end]', '',
  ].join('\n')
  // Monaco consumes UTF-16 offsets. Keep the line separate from the KAG
  // quoting delimiter, including named long strings with nested quotes.
  const start = head.length + dialogue.indexOf(line, '[ch text='.length + 1)
  return { story, start, end: start + line.length }
}
