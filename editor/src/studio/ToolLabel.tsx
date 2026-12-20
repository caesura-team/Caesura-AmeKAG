// Every action keeps one native button and a stable accessible name. The
// toolbar's container decides whether the icon or the text is visible.
const tools: Record<string, [string, string]> = {
  save: ['primary', 'M4 3h12l5 5v12H3V3z M8 3v6h8V3 M8 20v-7h8v7'],
  'save-all': ['compact', 'M7 3h10l4 4v10H7z M11 3v5h5V3 M3 7v14h14'],
  'project-symbols': ['navigation','M4 20V4h4 M4 9h6m-6 6h6 M12 3h8v4h-8z M10 13h11v7H10z'],
  graph: ['primary','M3 3h7v6H3z M14 3h7v6h-7z M8 16h8v5H8z M6.5 9v3.5h11V9 M12 12.5V16'],
  cast: ['details','M13.5 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M2.5 20a7 6 0 0 1 14 0 M17 5a3.5 3.5 0 0 1 0 6.5 M18 15a6 6 0 0 1 3.5 5'],
  skin: ['details','M3 4h18v16H3z M3 9h18 M8 9v11 M12 13h5m-5 3h3'],
  translation: ['details','M2 5h12 M8 2v3 M12 5Q10 13 3 17 M5 9q2 4 6 6 M12 21l5-12 5 12 M14 17h6'],
  problems: ['navigation','M12 3 22 20H2z M12 9v5 M12 17v.2'],
  routes: ['details','M7 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0z M22 6a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0z M7 18h10a3 3 0 0 0 0-6H7a3 3 0 0 1 0-6h10'],
  inspections: ['compact','M8 3v5m8-5v5 M5 8h14v3a7 7 0 0 1-14 0z M12 18v4'],
  preview: ['primary','M3 4h18v13H3z M10 8l5 2.5-5 2.5z M8 21h8m-4-4v4'],
  'stop-preview': ['primary','M4 4h16v16H4z M9 9h6v6H9z'],
  frame: ['compact','M3 9V4h5m8 0h5v5M3 15v5h5m8 0h5v-5 M6 12q6-8 12 0-6 8-12 0z M13 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0'],
  'build-center': ['primary','M12 2 3 7v10l9 5 9-5V7z M3 7l9 5 9-5 M12 12v10 M7.5 4.5l9 5'],
  'export-native': ['compact','M10 4H3v13h18v-5 M7 21h10m-5-4v4 M14 3h7v7 M21 3l-9 9'],
  'export-web': ['compact','M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M3 12h18 M12 3q-8 9 0 18 8-9 0-18z'],
  duplicate: ['compact','M9 9h12v12H9z M5 15H3V3h12v2 M12 15h6m-3-3v6'],
  close: ['compact','M10 4H4v16h6 M9 12h12m-5-5 5 5-5 5'],
}

export function ToolLabel({id, label}: {id:string; label:string}) {
  const tool = tools[id]
  if (!tool) return <>{label}</>
  return <span className="studio-tool-label" data-label={tool[0]}>
    <svg aria-hidden="true" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.7"
      viewBox="0 0 24 24" strokeLinecap="round" strokeLinejoin="round"><path d={tool[1]} /></svg>
    <span>{label}</span>
  </span>
}
