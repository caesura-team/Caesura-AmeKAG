import type { editor } from 'monaco-editor'
import type { StudioCommand } from './QuickAccess'

// Keep Monaco's English labels and original action IDs searchable alongside
// translations. An entry always comes from the focused local editor.
const titles = new Map<string, string>(Object.entries({
  'actions.find': '查找',
  'editor.action.startFindReplaceAction': '查找和替换',
  'editor.action.nextMatchFindAction': '查找下一个',
  'editor.action.previousMatchFindAction': '查找上一个',
  'editor.action.commentLine': '切换行注释',
  'editor.action.addCommentLine': '添加行注释',
  'editor.action.removeCommentLine': '删除行注释',
  'editor.action.blockComment': '切换块注释',
  'editor.action.copyLinesDownAction': '向下复制行',
  'editor.action.copyLinesUpAction': '向上复制行',
  'editor.action.moveLinesUpAction': '向上移动行',
  'editor.action.moveLinesDownAction': '向下移动行',
  'editor.action.deleteLines': '删除行',
  'editor.action.duplicateSelection': '复制选区',
  'editor.action.joinLines': '合并行',
  'editor.action.insertLineAfter': '在下方插入行',
  'editor.action.insertLineBefore': '在上方插入行',
  'editor.action.trimTrailingWhitespace': '删除行尾空白',
  'editor.action.sortLinesAscending': '按升序排列行',
  'editor.action.sortLinesDescending': '按降序排列行',
  'editor.action.removeDuplicateLines': '删除重复行',
  'editor.action.indentLines': '增加行缩进',
  'editor.action.outdentLines': '减少行缩进',
  'editor.action.insertCursorAbove': '在上方添加光标',
  'editor.action.insertCursorBelow': '在下方添加光标',
  'editor.action.insertCursorAtEndOfEachLineSelected': '在选中行的末尾添加光标',
  'editor.action.selectHighlights': '选择所有匹配项',
  'editor.action.addSelectionToNextFindMatch': '选中下一个匹配项',
  'editor.action.addSelectionToPreviousFindMatch': '选中上一个匹配项',
  'editor.action.changeAll': '更改所有匹配项',
  'editor.action.smartSelect.expand': '扩大选区',
  'editor.action.smartSelect.shrink': '缩小选区',
  'editor.action.transformToUppercase': '转换为大写',
  'editor.action.transformToLowercase': '转换为小写',
  'editor.action.jumpToBracket': '转到匹配括号',
  'editor.action.selectToBracket': '选中括号内的内容',
  'editor.action.revealDefinition': '转到定义',
  'editor.action.peekDefinition': '速览定义',
  'editor.action.goToReferences': '查找所有引用',
  'editor.action.rename': '重命名符号',
  'editor.action.triggerSuggest': '显示补全建议',
  'editor.action.showHover': '显示悬停信息',
  'editor.action.marker.next': '转到下一个问题',
  'editor.action.marker.prev': '转到上一个问题',
  'editor.fold': '折叠当前区域',
  'editor.unfold': '展开当前区域',
  'editor.foldAll': '全部折叠',
  'editor.unfoldAll': '全部展开',
  'editor.toggleFold': '切换折叠',
}))

export function sourceCommands(active: () => editor.IStandaloneCodeEditor | undefined, report: (error: string) => void): StudioCommand[] {
  const instance = active()
  const model = instance?.getModel()
  if (!instance || !model || model.isDisposed()) return []
  return instance.getSupportedActions()
    .filter(action => action.label && /^(?:editor\.|actions\.find)/.test(action.id) &&
      !/quickCommand|showCommands|showContextMenu|inspectTokens|openLink/i.test(action.id))
    .map(action => ({
      id: action.id, label: titles.get(action.id) ?? action.label,
      keywords: [action.label, action.alias].filter(Boolean), group: '源码',
      run: async () => {
        try {
          if (instance !== active() || model.isDisposed() || model !== instance.getModel()) {
            return report('当前编辑器已切换，请重新选择操作。')
          }
          instance.focus()
          if (!action.isSupported()) return report('这项操作当前不可用，请检查所选范围。')
          await action.run()
        } catch (error) { report(error instanceof Error ? error.message : '编辑操作未能完成。') }
      },
    }))
}
