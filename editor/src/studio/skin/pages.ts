import { textLines, type Rect, type boxes, type Id } from './theme'

export const pages = {
  dialog:['对话','Dialogue','会話'],options:['选项','Choices','選択肢'],title:['标题','Title','タイトル'],
  quick:['快捷菜单','Quick menu','クイックメニュー'],settings:['设置','Settings','設定'],
  history:['历史','History','履歴'],saves:['存读档','Save / Load','セーブ・ロード'],
  cg:['CG 鉴赏','Gallery','CG 鑑賞'],music:['音乐鉴赏','Music room','音楽鑑賞'],chapters:['章节选择','Chapters','章選択'],
  endings:['结局回忆','Endings','回想'],
}
export type Page = keyof typeof pages
export const languages = {zh:'简体中文',en:'English',ja:'日本語'}
export type Language = keyof typeof languages
export const anchorNames = {'top-left':'左上',top:'上方','top-right':'右上',center:'居中','bottom-left':'左下',bottom:'下方','bottom-right':'右下'}
const samples = {
  zh:['凛','雨停了。我们还赶得上最后一班列车吗？','去北站','沿着海边走'],
  en:['Rin','The rain stopped. Can we still catch the last train?','Head north','Walk along the sea'],
  ja:['凛','雨が上がったね。終電に間に合うかな？','北の駅へ','海沿いを歩く'],
}
const menus = {
  title:[['开始游戏','继续','读档','设置','结局回忆','CG 鉴赏','音乐鉴赏','章节选择'],
    ['New game','Continue','Load','Settings','Endings','Gallery','Music','Chapters'],
    ['最初から','続きから','ロード','設定','回想','CG 鑑賞','音楽鑑賞','章選択']],
  quick:[['继续阅读','历史','存档','读档','设置','标题'],['Resume','History','Save','Load','Settings','Title'],
    ['戻る','履歴','セーブ','ロード','設定','タイトル']],
  endings:[['黎明','重逢'],['Dawn','Reunion'],['夜明け','再会']],
  settings:[['语言','文字速度','背景音乐','语音','字幕'],['Language','Text speed','Music','Voice','Captions'],['言語','文字速度','音楽','音声','字幕']],
  history:[['雨停了。','赶得上末班车吗？'],['The rain stopped.','Can we catch the last train?'],['雨が上がった。','終電に間に合う？']],
  saves:[['01 · 月台','02 · 海边','03 · 空槽'],['01 · Station','02 · Seaside','03 · Empty'],['01 · 駅','02 · 海辺','03 · 空き']],
  cg:[['月台','海边','未解锁'],['Station','Seaside','Locked'],['駅','海辺','未開放']],
  music:[['夜行列车','潮声','未解锁'],['Night train','Waves','Locked'],['夜行列車','波音','未開放']],
  chapters:[['第一章 · 雨','第二章 · 海'],['Chapter 1 · Rain','Chapter 2 · Sea'],['第一章 · 雨','第二章 · 海']],
}

export function previewContent(page:Page,language:Language,title:string,custom:string[]) {
  const i = Object.keys(languages).indexOf(language)
  const [speaker,message,first,second] = samples[language]
  return { speaker, message:custom[0] ?? message,
    heading:page === 'title' && title ? title : pages[page][i],
    buttons:page === 'dialog' ? [] : page === 'options' ? [custom[1] ?? first,custom[2] ?? second] : menus[page][i] }
}
export function visibleParts(page:Page):Id[] {
  if (page === 'dialog') return ['dialog','speaker','body']
  if (page === 'options') return ['options','button']
  return page === 'title' ? ['menu','image','heading','command'] : ['menu','heading','command']
}

export function buttonBoxes(layout:ReturnType<typeof boxes>,page:Page,buttons:string[]) {
  if (page === 'dialog') return []
  const choices = page === 'options'
  const frame = choices ? layout.nodes.button : layout.nodes.command
  const gap = choices ? Math.min(10,Math.floor(frame.h / (buttons.length*5))) : 0
  const step = Math.max(1,Math.floor((frame.h - gap*(buttons.length-1))/buttons.length))
  const font = Math.min(layout.font,step), line = Math.min(layout.line,step)
  const rows = buttons.map((text,i) => {
    const label = choices ? (i+1) + '. ' + text : text
    const box:Rect = {...frame,h:step}
    const wrapped = textLines(label,{...box,w:Math.max(1,frame.w-16)},{font,line})
    box.h = choices ? Math.min(step,Math.max(44,wrapped.lines.length*line+10)) : Math.min(step,line+14)
    return {box,label,overflow:wrapped.overflow || (!choices && wrapped.lines.length>1),font,line}
  })
  let y = frame.y
  if (choices) y += Math.floor((frame.h - rows.reduce((sum,row) => sum+row.box.h,0) - gap*(rows.length-1))/2)
  for (const row of rows) { row.box.y = y; y += row.box.h + gap }
  return rows
}
