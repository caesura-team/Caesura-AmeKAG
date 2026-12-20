import { useSyncExternalStore } from 'react'

export type Appearance = 'light' | 'dark'

const preference = '(prefers-color-scheme: dark)'

function observe(notify: () => void) {
  const query = window.matchMedia?.(preference)
  if (!query) return () => {}
  query.addEventListener('change', notify)
  return () => query.removeEventListener('change', notify)
}

function current(): Appearance {
  return window.matchMedia?.(preference).matches ? 'dark' : 'light'
}

// No stored override. The same running document follows the operating system.
export function useSystemAppearance() {
  return useSyncExternalStore(observe, current)
}

// xterm renders on a canvas, outside the ordinary CSS cascade.
export function terminalTheme(mode: Appearance) {
  return mode === 'light' ? {
    background: '#ffffff', foreground: '#1d1d1f', cursor: '#0066cc', cursorAccent: '#ffffff', selectionBackground: '#c5dffd',
    black: '#1c1c1e', red: '#b42326', green: '#167442', yellow: '#935600', blue: '#134ead', magenta: '#963a86',
    cyan: '#006a79', white: '#58585f', brightBlack: '#67676d', brightRed: '#be2026', brightGreen: '#0c7841',
    brightYellow: '#8c6200', brightBlue: '#0066cc', brightMagenta: '#a13087', brightCyan: '#006878', brightWhite: '#3c3c43',
  } : {
    background: '#19191b', foreground: '#f5f5f7', cursor: '#70b7ff', cursorAccent: '#19191b', selectionBackground: '#294e75',
    black: '#949499', red: '#ff8580', green: '#6ed99c', yellow: '#ffbf69', blue: '#70b7ff', magenta: '#f396e9',
    cyan: '#6bd6e7', white: '#e5e5ea', brightBlack: '#adadb4', brightRed: '#ff9b96', brightGreen: '#85e9aa',
    brightYellow: '#ffd589', brightBlue: '#98caff', brightMagenta: '#ffadf7', brightCyan: '#92e3f4', brightWhite: '#ffffff',
  }
}
