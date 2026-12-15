const strokes = {
  plus: 'M12 4v16M4 12h16',
  help: 'M21.5 12A9.5 9.5 0 1 1 2.5 12a9.5 9.5 0 1 1 19 0ZM9 9a3 3 0 1 1 4.2 2.75c-.9.4-1.2 1-1.2 2.25M12 17h.01',
  shortcut: 'M9 9H6a3 3 0 1 1 3-3v12a3 3 0 1 1-3-3h12a3 3 0 1 1-3 3V6a3 3 0 1 1 3 3H9Z',
  health: 'M5 3H2.5v5.5a5.5 5.5 0 0 0 11 0V3H11M8 14v1a5.5 5.5 0 0 0 11 0v-2M21.5 10.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z',
  sprout: 'M7 22C7 15 10 9 16 5m-2 3c.5-4 3-5.5 7-6-1 4-3 6-7 6ZM8 15C3 14 2 11 2 8c4 1 6 3 6 7Zm1 2c3-4 7-5 11-3-3 3.5-7 5-11 3Z',
  command: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm3 5 3 3-3 3m6 0h4',
  book: 'M12 6C9 3.5 5 3 2 4.5V20c3-1.5 7-1 10 1 3-2 7-2.5 10-1V4.5C19 3 15 3.5 12 6Zm0 0v15',
  create: 'M13.5 21h-8a2 2 0 0 1-2-2V4.5a2 2 0 0 1 2-2H14L20 8v3M14 3v6h6M18.5 14v8M14.5 18h8',
  folder: 'M3 6a2 2 0 0 1 2-2h4l2.3 2.5H20a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z',
  search: 'M17.5 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Zm-2 5L22 21.5',
  check: 'M21.5 12A9.5 9.5 0 1 1 2.5 12a9.5 9.5 0 1 1 19 0ZM7.5 12l3 3 6.5-6.5',
  warning: 'M10.4 4a1.8 1.8 0 0 1 3.2 0L22 18.5a1.7 1.7 0 0 1-1.5 2.5h-17A1.7 1.7 0 0 1 2 18.5ZM12 9v4.5M12 17h.01',
  tool: 'M14 3a6 6 0 0 0-5 8L2.9 17.1A2.83 2.83 0 0 0 7 21.2l6.1-6.1a6.6 6.6 0 0 0 8.1-8.6L17 10.7l-3.4-.4-.4-3.4 4.2-4.2A7 7 0 0 0 14 3Z',
  right: 'm9 5 7 7-7 7',
  down: 'm6 9 6 6 6-6',
  close: 'M5 5l14 14M19 5 5 19',
  download: 'M12 2v13m-5-5 5 5 5-5M3 15v5h18v-5',
  refresh: 'M21 10a9.2 9.2 0 0 0-15.5-4L3 8m0-6v6h6M3 14a9.2 9.2 0 0 0 15.5 4L21 16m0 6v-6h-6',
  copy: 'M8 8h11a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V10ZM3 16V4a2 2 0 0 1 2-2h11',
  unknown: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM8 12h8',
}

export function Glyph({ name, size = 20 }: { name: keyof typeof strokes | 'brand' | 'more'; size?: number }) {
  return <svg aria-hidden="true" className={'glyph-' + name} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    {name === 'brand' ? <path fill="currentColor" stroke="none" d="M1 22 11 2h3L4 22ZM10 22 20 2h3L13 22Z" />
      : name === 'more' ? [4, 12, 20].map(cx => <circle key={cx} cx={cx} cy="12" r="1.8" fill="currentColor" stroke="none" />)
      : <path d={strokes[name]} />}
  </svg>
}
