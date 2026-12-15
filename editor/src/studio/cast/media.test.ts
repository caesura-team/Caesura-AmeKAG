import { expect, it, vi } from 'vitest'
import { media } from './sample'
import type { StudioAsset } from '../bridge'
import { checkDuplicates, previewPath, ThumbnailCache } from './media'

const revision = 'a'.repeat(64)
const url = async (asset:StudioAsset) =>
  'caesura://studio/project-assets/session/' + revision + '/' + asset.path.split('/').map(encodeURIComponent).join('/')

it('keeps preview authority bound to the session, revision and exact project-relative asset', async () => {
  const address = await url(media[1])
  expect(previewPath('session',media[1],address)).toBe(address)
  for (const bad of [address.replace('session','wrong'),address.replace(revision,'bad'),address+'?x',
    'file:///assets/fg/day.png',address.replace('caesura:','https:'),await url(media[0])]) {
    expect(() => previewPath('session',media[1],bad)).toThrow()
  }
})

it('compares raw bytes for equal sizes, keeps separate uses and tolerates missing media', async () => {
  const extra = {path:'assets/bg/noon.png',kind:'bg' as const,name:'noon.png'}
  const files = [...media,extra]
  const contents = new Map(await Promise.all(files.map(async (asset,i) =>
    [await url(asset),['sample','sample','different','error!','sample'][i]] as const)))
  const fetched:string[] = []
  const read:typeof fetch = async (path,options) => {
    const body = contents.get(String(path))!
    if (body === 'error!') return new Response(null,{status:409})
    if (options?.method !== 'HEAD') fetched.push(body)
    return new Response(body,{headers:{'Content-Length':String(body.length)}})
  }
  const scan = await checkDuplicates(files,url,new AbortController().signal,vi.fn(),read)
  expect(scan.groups).toEqual([[media[0],media[1],extra]])
  expect(scan.failed).toEqual([media[3].path])
  expect(fetched).toEqual(['sample','sample','sample'])
  expect(files).toHaveLength(5)
  const abort = new AbortController()
  abort.abort()
  await expect(checkDuplicates(files,url,abort.signal,vi.fn(),read)).rejects.toThrow()
})

it('bounds the thumbnail cache by revision and forgets failed or stale decodes', async () => {
  const cache = new ThumbnailCache(2)
  const decode = vi.fn(async (path:string) => 'image:' + path)
  expect(await cache.get('v1',decode)).toBe('image:v1')
  expect(await cache.get('v1',decode)).toBe('image:v1')
  await cache.get('v2',decode)
  await cache.get('v3',decode)
  await cache.get('v1',decode)
  expect(decode).toHaveBeenCalledTimes(4)
  await expect(cache.get('failed',async () => { throw new Error('bad') })).rejects.toThrow('bad')
  expect(await cache.get('failed',decode)).toBe('image:failed')
})
