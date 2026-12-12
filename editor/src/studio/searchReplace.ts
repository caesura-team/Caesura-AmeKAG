import { request, type StudioBridge } from './bridge'
import { displaySource, type SourceChange } from './sourceText'

export interface SearchHit {
  offset: number
  line: number
  column: number
  before: string
  text: string
  after: string
}

export interface SearchGroup {
  path: string
  revision?: string
  matches: SearchHit[]
}

export interface ReplacementFile {
  path: string
  source: string
  revision?: string
  edits: SourceChange[]
}

export const MAX_REPLACE_FILES = 32
export const MAX_REPLACEMENT_LENGTH = 1024
const MAX_REPLACE_BYTES = 8 * 1024 * 1024

function stale(path: string) {
  return new Error(path + ' 已变更，请重新搜索后再替换。')
}

// The search retains only short excerpts, original UTF-16 offsets and disk
// revisions. Rehydrate selected files one at a time, never the whole project.
// Nothing is edited until every requested file has passed these checks.
export async function prepareReplacements(
  bridge: Pick<StudioBridge, 'readDocument'>,
  sessionId: string,
  buffers: ReadonlyMap<string, string>,
  groups: readonly SearchGroup[],
  replacement: string,
  current: () => boolean,
): Promise<ReplacementFile[]> {
  if (groups.length > MAX_REPLACE_FILES) throw new Error('每次最多替换 32 个文件，请减少选择。')
  if (replacement.length > MAX_REPLACEMENT_LENGTH || /[\u0000\uD800-\uDFFF]/u.test(replacement)) {
    throw new Error('替换文字无效或过长。')
  }
  const encoder = new TextEncoder()
  const text = replacement.replace(/\r\n?/g, '\n')
  const bytes = encoder.encode(text).length
  const prepared: ReplacementFile[] = []
  const seen = new Set<string>()
  let budget = MAX_REPLACE_BYTES
  const tooLarge = () => new Error('每次替换的剧本总量不得超过 8 MiB，请减少选择。')

  for (const { path, revision, matches } of groups) {
    if (!current()) return []
    if (seen.has(path)) throw stale(path)
    seen.add(path)
    let source = buffers.get(path)
    if (revision !== undefined) {
      if (source !== undefined) throw stale(path)
      const result = await request(() => bridge.readDocument(sessionId, path))
      if (!current()) return []
      if (!result.ok) throw new Error(path + ' · ' + result.error.message)
      if (!revision || result.value.path !== path || result.value.revision !== revision) throw stale(path)
      source = displaySource(result.value.text)
    }
    if (source === undefined) throw stale(path)
    if (source.length > budget) throw tooLarge()
    const edits: SourceChange[] = []
    let end = 0, growth = 0
    for (const match of matches) {
      const offset = match.offset
      if (!Number.isSafeInteger(offset) || offset < end || !match.text || !source.startsWith(match.text, offset)) {
        throw stale(path)
      }
      end = offset + match.text.length
      if (match.text === text) continue
      growth += bytes - encoder.encode(match.text).length
      edits.push({ rangeOffset: offset, rangeLength: match.text.length, text })
    }
    if (!edits.length) continue
    budget -= encoder.encode(source).length + Math.max(growth, 0)
    if (budget < 0) throw tooLarge()
    prepared.push({ path, source, ...(revision === undefined ? {} : { revision }), edits })
  }
  return prepared
}
