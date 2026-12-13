const path = require('node:path')
const fs = require('node:fs')
const core = fs.existsSync(path.join(__dirname, 'professional')) ? './professional/' : '../professional/'

function navigation(vscode) {
  return {
    points(filename) {
      return vscode.debug.breakpoints.filter(point => point instanceof vscode.SourceBreakpoint &&
        !path.relative(filename, point.location.uri.fsPath)).map(point => ({
        line: point.location.range.start.line + 1, column: point.location.range.start.character + 1,
        enabled: point.enabled, condition: point.condition, hitCondition: point.hitCondition,
        logMessage: point.logMessage, original: point,
      }))
    },
    addPoint(filename, line, column) {
      const pos = new vscode.Position(line - 1, column - 1)
      vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(vscode.Uri.file(filename), pos))])
    },
    removePoint(point) {
      vscode.debug.removeBreakpoints([point.original])
    },
    async reveal(filename, line, column) {
      const pos = new vscode.Position(line - 1, column - 1)
      const viewColumn = vscode.window.visibleTextEditors.find(e => e.document.uri.fsPath === filename)?.viewColumn
        ?? vscode.ViewColumn.One
      await vscode.window.showTextDocument(vscode.Uri.file(filename), { viewColumn, preserveFocus: true,
        preview: false, selection: new vscode.Range(pos, pos) })
    },
  }
}

module.exports = { core, navigation }
