import { request, type StudioAsset, type StudioBridge } from '../bridge'

const maxSize = 64 * 1024 * 1024
export function previewPath(session:string,asset:StudioAsset,address:string) {
  const root = 'caesura://studio/project-assets/' + session + '/'
  const suffix = '/' + asset.path.split('/').map(encodeURIComponent).join('/')
  if (!address.startsWith(root) || !address.endsWith(suffix) ||
      !/^[0-9a-f]{64}$/.test(address.slice(root.length,-suffix.length))) {
    throw new Error('预览地址无效，请刷新素材。')
  }
  return address
}
export function mediaProvider(bridge:StudioBridge,session:string) {
  return async (asset:StudioAsset) => {
    if (!bridge.assetPreviewUrl) throw new Error('当前版本无法预览素材。')
    const result = await request(() => bridge.assetPreviewUrl!(session,asset.path))
    if (!result.ok) throw new Error(result.error.message)
    return previewPath(session,asset,result.value)
  }
}

function length(reply:Response) {
  const n = Number(reply.headers.get('Content-Length'))
  if (!reply.ok || !Number.isSafeInteger(n) || n <= 0 || n > maxSize) throw new Error('素材不可用或已变化。')
  return n
}

export class ThumbnailCache {
  private entries = new Map<string,Promise<string>>()
  constructor(private readonly limit=24) {}

  // A fresh preview URL includes the asset revision. Never keep failed
  // decodes, and never store visual data or full paths in localStorage.
  get(address:string, decode:(url:string) => Promise<string> = thumbnail) {
    const pending = this.entries.get(address) ?? decode(address)
    this.entries.delete(address)
    this.entries.set(address,pending)
    if (this.entries.size > this.limit) this.entries.delete(this.entries.keys().next().value!)
    pending.catch(() => {
      if (this.entries.get(address) === pending) this.entries.delete(address)
    })
    return pending
  }
}

async function thumbnail(address:string) {
  if (typeof createImageBitmap !== 'function') return address
  const reply = await fetch(address,{redirect:'error'})
  const size = length(reply)
  const blob = await reply.blob()
  if (blob.size !== size) throw new Error('素材内容已变化。')
  const bitmap = await createImageBitmap(blob)
  try {
    const scale = Math.min(1,320/Math.max(bitmap.width,bitmap.height))
    const surface = document.createElement('canvas')
    surface.width = Math.max(1,Math.round(bitmap.width*scale))
    surface.height = Math.max(1,Math.round(bitmap.height*scale))
    const ctx = surface.getContext('2d')
    if (!ctx) return address
    ctx.drawImage(bitmap,0,0,surface.width,surface.height)
    return surface.toDataURL('image/png')
  } finally { bitmap.close() }
}

export type DuplicateReport = {groups:StudioAsset[][]; failed:string[]}
export async function checkDuplicates(assets:readonly StudioAsset[], url:(asset:StudioAsset) => Promise<string>,
  signal:AbortSignal, progress:(done:number,total:number) => void, read:typeof fetch = fetch):Promise<DuplicateReport> {
  // File size is just a candidate filter. Only equal SHA-256 digests of
  // independently read payloads can group two uses. Never merge their IDs.
  type File = {asset:StudioAsset; url:string; size:number}
  const sizes = new Map<number,File[]>(), hashes = new Map<string,StudioAsset[]>()
  const failed:string[] = []
  let done = 0
  for (const asset of assets) {
    signal.throwIfAborted()
    try {
      const address = await url(asset)
      signal.throwIfAborted()
      const size = length(await read(address,{method:'HEAD',signal,redirect:'error'}))
      if (!sizes.has(size)) sizes.set(size,[])
      sizes.get(size)!.push({asset,url:address,size})
    } catch { signal.throwIfAborted(); failed.push(asset.path) }
    progress(++done,assets.length*2)
  }
  // Read one file at a time. The existing revision-bound media channel
  // rejects a file changed between HEAD and GET or while streaming.
  for (const files of sizes.values()) {
    for (const file of files) {
      signal.throwIfAborted()
      if (files.length > 1) {
        try {
          const payload = await read(file.url,{signal,redirect:'error'})
          if (length(payload) !== file.size) throw new Error()
          const data = await payload.arrayBuffer()
          if (data.byteLength !== file.size) throw new Error()
          const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256',data))
          const hash = Array.from(bytes,n => n.toString(16).padStart(2,'0')).join('')
          if (!hashes.has(hash)) hashes.set(hash,[])
          hashes.get(hash)!.push(file.asset)
        } catch { signal.throwIfAborted(); failed.push(file.asset.path) }
      }
      progress(++done,assets.length*2)
    }
  }
  signal.throwIfAborted()
  progress(assets.length*2,assets.length*2)
  return {groups:[...hashes.values()].filter(group => group.length > 1),failed}
}
