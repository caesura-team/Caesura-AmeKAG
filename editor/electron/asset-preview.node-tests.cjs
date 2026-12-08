const assert = require('node:assert/strict')
const test = require('node:test')
const { mintAssetPreview, serveAssetPreview } = require('./asset-preview.cjs')

const session = '12345678-1234-4123-9123-123456789abc'
const asset = 'assets/bgm/冒険 #1.wav'
const revision = 'a'.repeat(64)
const data = Buffer.alloc(950_000, 76)
data.write('RIFF', 0)
data.write('WAVE', 8)

function source() {
  const requests = []
  const read = async (id, path, options) => {
    requests.push({ id, path, ...options })
    assert.equal(id, session)
    assert.equal(path, asset)
    if (options.expectedRevision) assert.equal(options.expectedRevision, revision)
    return {
      kind: 'bgm',
      path,
      revision,
      size: data.length,
      bytes: data.subarray(options.offset, options.offset + options.length).toString('base64'),
    }
  }
  return { requests, read }
}

test('audio range uses a revision-pinned stream of bounded reads', async () => {
  const { read, requests } = source()
  const url = await mintAssetPreview(session, asset, read)
  assert.match(url, /%E5%86%92%E9%99%BA%20%231\.wav$/u)
  const range = new Request(url, { headers: { Range: 'bytes=123-733456' } })
  const response = await serveAssetPreview(range, read)
  assert.equal(response.status, 206)
  assert.equal(response.headers.get('content-type'), 'audio/wav')
  assert.equal(response.headers.get('content-range'), 'bytes 123-733456/950000')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), data.subarray(123, 733457))
  const streaming = requests.filter(request => request.offset > 0)
  assert.equal(streaming.length, 3)
  assert.ok(streaming.every(request => request.length <= 256 * 1024 && request.expectedRevision === revision))
})

test('invalid scope and active document formats never invoke the project reader', async () => {
  const { read, requests } = source()
  for (const invalid of [
    'assets/bg/%2e%2e%2fprivate.png', 'assets/bg/a%5cb.png',
    'assets/bg/C%3a.png', 'assets/bg/%00.png', 'assets/bg/content.svg',
    'assets/bgm/looks-like-image.png', 'assets/bg/style.html', 'scripts/story.ks',
  ]) {
    const url = 'caesura://studio/project-assets/' + session + '/' + revision + '/' + invalid
    assert.equal((await serveAssetPreview(new Request(url), read)).status, 404)
  }
  const url = 'caesura://elsewhere/project-assets/' + session + '/' + revision + '/assets/bg/picture.png'
  assert.equal((await serveAssetPreview(new Request(url), read)).status, 404)
  assert.equal(requests.length, 0)
})

test('stale session and changed file stop the resource; invalid range yields 416', async () => {
  const { read } = source()
  const url = await mintAssetPreview(session, asset, read)
  const bad = await serveAssetPreview(new Request(url, { headers: { Range: 'bytes=950000-' } }), read)
  assert.equal(bad.status, 416)
  assert.equal(bad.headers.get('content-range'), 'bytes */950000')
  const suffix = await serveAssetPreview(new Request(url, { headers: { Range: 'bytes=-3' } }), read)
  assert.equal(suffix.status, 206)
  assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), data.subarray(-3))
  for (const code of ['STALE_SESSION', 'ASSET_CHANGED']) {
    const unavailable = await serveAssetPreview(new Request(url), async () => {
      throw Object.assign(new Error('project changed'), { code })
    })
    assert.equal(unavailable.status, code === 'ASSET_CHANGED' ? 409 : 404)
  }
  const midStream = await serveAssetPreview(new Request(url), async (id, path, options) => {
    if (options.length > 16) throw Object.assign(new Error('file changed'), { code: 'ASSET_CHANGED' })
    return read(id, path, options)
  })
  await assert.rejects(midStream.arrayBuffer(), { code: 'ASSET_CHANGED' })
})

test('thumbnail media URL refuses mislabeled image files', async () => {
  const bytes = Buffer.from('<html>not PNG</html>')
  const read = async () => ({
    path: 'assets/bg/wallpaper.png',
    kind: 'bg',
    size: bytes.length,
    bytes: bytes.subarray(0, 16).toString('base64'),
    revision,
  })
  await assert.rejects(mintAssetPreview(session, 'assets/bg/wallpaper.png', read), {
    code: 'INVALID_ASSET',
  })
})
