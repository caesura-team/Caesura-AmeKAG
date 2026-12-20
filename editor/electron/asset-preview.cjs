const { studioError } = require('./workspace.cjs')

const assetPrefix = '/project-assets/'
const origin = 'caesura://studio'
const maxChunk = 256 * 1024
const maxSize = 64 * 1024 * 1024
const sessionPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u
const revisionPattern = /^[0-9a-f]{64}$/u

const imageFormats = new Map([
  ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'],
])
const audioFormats = new Map([
  ['wav', 'audio/wav'], ['ogg', 'audio/ogg'], ['mp3', 'audio/mpeg'], ['flac', 'audio/flac'],
])
const kinds = new Map([
  ['bg', imageFormats], ['fg', imageFormats],
  ['bgm', audioFormats], ['se', audioFormats], ['voice', audioFormats],
])

function assetDialogFilters(kind) {
  const formats = kinds.get(kind)
  if (!formats) throw studioError('INVALID_ASSET', 'Choose a supported asset type.')
  return [{ name: formats === imageFormats ? 'Images' : 'Audio', extensions: [...formats.keys()] }]
}

function safePart(part) {
  return part && part !== '.' && part !== '..' && !/[\/\\:\u0000-\u001f]/u.test(part)
}

function assetInfo(relative) {
  if (typeof relative !== 'string' || relative.length > 4096) return null
  const parts = relative.split('/')
  if (parts.length < 3 || parts[0] !== 'assets' || !parts.every(safePart)) return null
  const kind = parts[1]
  const name = parts.at(-1)
  const extension = /\.([^.]+)$/u.exec(name)?.[1].toLowerCase()
  const mime = kinds.get(kind)?.get(extension)
  return mime ? { path: relative, kind, mime } : null
}

function matchesSignature(bytes, mime) {
  const header = bytes.toString('latin1')
  switch (mime) {
    case 'image/png': return bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
    case 'image/jpeg': return bytes.subarray(0, 3).toString('hex') === 'ffd8ff'
    case 'audio/wav': return /^(RIFF|RIFX|RF64)/u.test(header) && header.slice(8, 12) === 'WAVE'
    case 'audio/ogg': return header.startsWith('OggS')
    case 'audio/flac': return header.startsWith('fLaC')
    case 'audio/mpeg': return header.startsWith('ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
    default: return false
  }
}

function verifyRead(result, asset, options) {
  if (result?.path !== asset.path || result.kind !== asset.kind ||
      !revisionPattern.test(result.revision) || !Number.isSafeInteger(result.size) ||
      result.size <= 0 || result.size > maxSize || result.size < options.offset ||
      (options.expectedRevision !== undefined && options.expectedRevision !== result.revision)) {
    throw studioError('WORKER_PROTOCOL', 'The project service returned invalid asset information.')
  }
  const length = Math.min(result.size - options.offset, options.length)
  if (typeof result.bytes !== 'string' || result.bytes.length !== Math.ceil(length / 3) * 4) {
    throw studioError('WORKER_PROTOCOL', 'The project service returned the wrong amount of asset data.')
  }
  const bytes = Buffer.from(result.bytes, 'base64')
  if (bytes.length !== length || bytes.toString('base64') !== result.bytes) {
    throw studioError('WORKER_PROTOCOL', 'The project service returned invalid asset data.')
  }
  return { revision: result.revision, size: result.size, bytes }
}

async function mintAssetPreview(session, relative, read) {
  const asset = assetInfo(relative)
  if (!asset || !sessionPattern.test(session)) {
    throw studioError('INVALID_ASSET', 'Select an image or sound in the current project.')
  }
  const options = { offset: 0, length: 16 }
  const media = verifyRead(await read(session, asset.path, options), asset, options)
  if (!matchesSignature(media.bytes, asset.mime)) {
    throw studioError('INVALID_ASSET', 'The file contents do not match its image or audio format.')
  }
  const encodedPath = asset.path.split('/').map(encodeURIComponent).join('/')
  return origin + assetPrefix + session + '/' + media.revision + '/' + encodedPath
}

function selectRange(header, size) {
  if (header === null) return { start: 0, end: size - 1 }
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header)
  if (!match || (!match[1] && !match[2])) return null
  const startValue = Number(match[1])
  const endValue = Number(match[2])
  if (!Number.isSafeInteger(startValue) || !Number.isSafeInteger(endValue)) return null
  if (!match[1]) return endValue > 0 ? { start: Math.max(0, size - endValue), end: size - 1 } : null

  const end = match[2] ? Math.min(size - 1, endValue) : size - 1
  return startValue <= end ? { start: startValue, end } : null
}

function parseAssetRequest(request, url) {
  if (url.protocol !== 'caesura:' || url.host !== 'studio' || url.username || url.password ||
      url.search || url.hash || (request.initiatorOrigin && request.initiatorOrigin !== origin)) return null
  try {
    const parts = url.pathname.slice(assetPrefix.length).split('/').map(decodeURIComponent)
    if (!parts.every(safePart)) return null
    const [session, revision, ...relative] = parts
    const asset = assetInfo(relative.join('/'))
    if (!asset || !sessionPattern.test(session) || !revisionPattern.test(revision)) return null
    return { session, revision, asset }
  } catch {
    return null
  }
}

function streamRange(readChunk, range, size) {
  let offset = range.start
  let cancelled = false
  return new ReadableStream({
    async pull(controller) {
      try {
        const block = await readChunk(offset, Math.min(maxChunk, range.end - offset + 1))
        if (cancelled) return
        if (block.size !== size) throw studioError('ASSET_CHANGED', 'The asset changed during playback.')
        controller.enqueue(block.bytes)
        offset += block.bytes.length
        if (offset > range.end) controller.close()
      } catch (error) {
        if (!cancelled) controller.error(error)
      }
    },
    cancel() { cancelled = true },
  })
}

async function serveAssetPreview(request, read) {
  const url = new URL(request.url)
  if (!url.pathname.startsWith(assetPrefix)) return null
  const target = parseAssetRequest(request, url)
  if (!target) return new Response(null, { status: 404 })
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
  }
  const { session, revision, asset } = target
  const readChunk = async (offset, length) => {
    const options = { offset, length, expectedRevision: revision }
    return verifyRead(await read(session, asset.path, options), asset, options)
  }

  let metadata
  try {
    metadata = await readChunk(0, 16)
    if (!matchesSignature(metadata.bytes, asset.mime)) return new Response(null, { status: 415 })
  } catch (error) {
    return new Response(null, { status: error.code === 'ASSET_CHANGED' ? 409 : 404 })
  }
  const size = metadata.size
  const headers = new Headers({
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Content-Type': asset.mime,
    'X-Content-Type-Options': 'nosniff',
  })
  const header = request.headers.get('Range')
  const range = selectRange(header, size)
  if (!range) {
    headers.set('Content-Range', 'bytes */' + size)
    return new Response(null, { status: 416, headers })
  }
  headers.set('Content-Length', String(range.end - range.start + 1))
  if (header !== null) headers.set('Content-Range', 'bytes ' + range.start + '-' + range.end + '/' + size)
  return new Response(request.method === 'HEAD' ? null : streamRange(readChunk, range, size), {
    status: header === null ? 200 : 206,
    headers,
  })
}

module.exports = { assetDialogFilters, assetInfo, mintAssetPreview, serveAssetPreview, verifyRead }
