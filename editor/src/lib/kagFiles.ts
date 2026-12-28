/** The writer uses the canonical spelling. Readers also recognize legacy imports. */
export const kagExtension = '.Ksn'

export function isKagFile(path: string | null | undefined): boolean {
  return !!path && /\.ksn?$/i.test(path)
}

export function documentStem(input: string): string {
  return input.trim().replace(/(?:\.(?:ksn?|lua))+$/i, '')
}
