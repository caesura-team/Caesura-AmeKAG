import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { request, type StudioAsset, type StudioAssetKind, type StudioAssetReferenceReport, type StudioBridge, type StudioResult, type StudioSceneOutline } from './bridge'
import { AuthorTimeline } from './AuthorTimeline'
import { AssetReferencesView } from './AssetReferencesView'
import type { PositionedEdit } from './positionedEdits'
import { actionNames, assetActions, composeAction, type SceneAction } from './sceneActions'

interface Props {
  bridge: StudioBridge
  sessionId: string
  path: string
  source: string
  disabled: boolean
  projectDocuments?: readonly string[]
  savedForAssetChange?: boolean
  onNavigateReference?: (path: string, line: number, column?: number) => void
  renameAsset?: (asset: string, leaf: string, revision: string) => Promise<StudioResult<StudioAssetReferenceReport>>
  onNavigate?: (path: string, source: string, offset: number) => void
  onChangeSource?: (path: string, source: string, edits: readonly PositionedEdit[]) => void
  onInsert: (path: string, source: string, byteOffset: number, statement: string) => void
}

function isAssetAction(action: SceneAction): action is StudioAssetKind {
  return Object.hasOwn(assetActions, action)
}

export function SceneComposer({ bridge, sessionId, path, source, disabled, onInsert, onChangeSource, onNavigate, projectDocuments, savedForAssetChange, onNavigateReference, renameAsset }: Props) {
  const [choice, setChoice] = useState<SceneAction>('dialogue')
  const [scene, setScene] = useState<string>()
  const [assetPath, setAssetPath] = useState('')
  const [referenceAsset, setReferenceAsset] = useState<StudioAsset>()
  const [assets, setAssets] = useState<StudioAsset[]>([])
  const [assetError, setAssetError] = useState<string>()
  const [assetMedia, setAssetMedia] = useState<{ asset: StudioAsset; result: Awaited<ReturnType<NonNullable<StudioBridge['assetPreviewUrl']>>> }>()
  const [importing, setImporting] = useState(false)
  const [analysis, setAnalysis] = useState<{ path: string; source: string; data?: StudioSceneOutline; error?: string }>()
  const [editError, setEditError] = useState<string>()
  const assetEpoch = useRef(0)

  const refreshAssets = useCallback(async () => {
    if (!bridge.listAssets) return
    const epoch = ++assetEpoch.current
    const result = await request(() => bridge.listAssets!(sessionId))
    if (epoch !== assetEpoch.current) return
    if (result.ok) {
      setAssets(result.value.assets)
      setAssetError(undefined)
    } else setAssetError(result.error.message)
  }, [bridge, sessionId])

  useEffect(() => {
    void refreshAssets()
    window.addEventListener('focus', refreshAssets)
    return () => {
      assetEpoch.current++
      window.removeEventListener('focus', refreshAssets)
    }
  }, [refreshAssets])

  useEffect(() => {
    if (!bridge.sceneBoundaries) return
    let superseded = false
    const timer = window.setTimeout(async () => {
      const outline = await request(() => bridge.sceneBoundaries!(sessionId, { path, text: source }))
      if (superseded) return
      setAnalysis(outline.ok ? { path, source, data: outline.value } : { path, source, error: outline.error.message })
    }, 150)
    return () => {
      superseded = true
      window.clearTimeout(timer)
    }
  }, [bridge, sessionId, path, source])

  const current = analysis?.path === path && analysis.source === source ? analysis : undefined
  const outline = current?.data
  const displayOutline = outline ?? (analysis?.path === path ? analysis.data : undefined)
  const defaultScene = displayOutline?.scenes.find((item) => item.label !== null) ?? displayOutline?.scenes[0]
  const sceneKey = scene !== undefined && displayOutline?.scenes.some((item) => (item.label ?? '') === scene)
    ? scene : defaultScene?.label ?? ''
  const kind = isAssetAction(choice) ? choice : choice === 'dialogue' ? 'voice' : undefined
  const available = kind ? assets.filter((item) => item.kind === kind) : []
  const selectedAsset = available.find((item) => item.path === assetPath)
  const selected = selectedAsset?.path ?? ''

  useEffect(() => {
    if (!selectedAsset || !bridge.assetPreviewUrl) return
    let superseded = false
    void request(() => bridge.assetPreviewUrl!(sessionId, selectedAsset.path)).then((result) => {
      if (!superseded) setAssetMedia({ asset: selectedAsset, result })
    })
    return () => { superseded = true }
  }, [bridge, sessionId, selectedAsset])

  async function importAsset() {
    if (!bridge.importAsset || !kind) return
    assetEpoch.current++
    setImporting(true)
    setAssetError(undefined)
    const result = await request(() => bridge.importAsset!(sessionId, kind))
    setImporting(false)
    if (!result.ok) {
      setAssetError(result.error.message)
    } else if (result.value) {
      assetEpoch.current++
      const imported = result.value
      setAssets((currentAssets) => [
        ...currentAssets.filter((item) => item.path !== imported.path), imported,
      ].sort((a, b) => a.path.localeCompare(b.path)))
      setAssetPath(imported.path)
    }
  }

  function insert(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!outline || disabled) return
    const fields = Object.fromEntries([...new FormData(event.currentTarget)].map(([name, value]) => [name, String(value)]))
    try {
      const statement = composeAction(choice, fields, outline.labels)
      const offset = choice === 'label' ? outline.appendOffset
        : outline.scenes.find((item) => (item.label ?? '') === sceneKey)?.offset
      if (offset === undefined) throw new Error('请选择要编辑的场景。')
      onInsert(path, source, offset, statement)
      setEditError(undefined)
    } catch (error) {
      setEditError(error instanceof Error ? error.message : '无法插入此动作。')
    }
  }

  const mediaResult = selectedAsset && assetMedia?.asset === selectedAsset ? assetMedia.result : undefined
  const preview = mediaResult?.ok ? mediaResult.value : undefined
  const timeline = displayOutline?.timeline?.filter((cue) => (cue.label ?? '') === sceneKey) ?? []
  return (
    <aside className="studio-composer" aria-label="剧情制作">
      <h2>剧情制作</h2>
      <label>动作
        <select value={choice} onChange={(event) => {
          setChoice(event.target.value as SceneAction)
          setEditError(undefined)
        }}>
          {Object.entries(actionNames).map(([action, display]) => <option key={action} value={action}>{display}</option>)}
        </select>
      </label>
      <form key={choice} onSubmit={insert}>
        {choice !== 'label' && (
          <label>插入场景
            <select value={sceneKey} onChange={(event) => setScene(event.target.value)}>
              {(outline?.scenes ?? []).map((item) => (
                <option key={item.label ?? ''} value={item.label ?? ''}>{item.label ?? '剧本开头'}</option>
              ))}
            </select>
          </label>
        )}

        {choice === 'dialogue' && (
          <>
            <label>说话人<input name="name" /></label>
            <label>台词<textarea name="text" required rows={3} /></label>
            <label className="studio-check"><input name="page" type="checkbox" value="yes" defaultChecked /> 等待翻页</label>
          </>
        )}

        {kind && (
          <>
            <label>{choice === 'dialogue' ? '配音（可选）' : '选择素材'}
              <select name={choice === 'dialogue' ? 'voice' : 'asset'} value={selected}
                required={choice !== 'dialogue'} onChange={(event) => setAssetPath(event.target.value)}>
                <option value="">{choice === 'dialogue' ? '无' : '选择工程内素材'}</option>
                {available.map((item) => <option key={item.path} value={item.path}>{item.name}</option>)}
              </select>
            </label>
            {bridge.importAsset && (
              <button type="button" disabled={disabled || importing} onClick={() => void importAsset()}>导入{assetActions[kind]}</button>
            )}
            {selectedAsset && bridge.assetReferences && (
              <button type="button" disabled={disabled || !savedForAssetChange}
                title={!savedForAssetChange ? '先保存工程修改' : undefined}
                onClick={() => setReferenceAsset(selectedAsset)}>素材引用</button>
            )}
            {assetError && <p className="studio-error" role="alert">{assetError}</p>}
            {mediaResult && !mediaResult.ok && <p className="studio-error" role="status">{mediaResult.error.message}</p>}
            {preview && (kind === 'bg' || kind === 'fg'
              ? <img src={preview} alt="素材预览" className="studio-asset-preview" />
              : <audio key={preview} controls preload="none" src={preview} aria-label="试听素材" />)}
          </>
        )}

        {choice === 'fg' && (
          <>
            <label>角色名称<input name="name" required /></label>
            <label>图层名称<input name="layer" placeholder="例如 主角" /></label>
            <div className="studio-position">
              <label>横向位置<input name="x" type="number" defaultValue={0} required /></label>
              <label>纵向位置<input name="y" type="number" defaultValue={0} required /></label>
              <label>层级<input name="z" type="number" min={-1024} max={1024} defaultValue={1} /></label>
            </div>
          </>
        )}
        {choice === 'transition' && (
          <>
            <label>过渡效果 <select name="method"><option value="crossfade">淡入淡出</option><option value="dissolve">溶解</option></select></label>
            <label>时长（毫秒）<input name="time" type="number" min={0} max={30000} defaultValue={400} required /></label>
          </>
        )}
        {choice === 'label' && <label>场景标识<input name="label" placeholder="forest" required /></label>}
        {choice === 'jump' && <Target name="target" label="跳转目标" labels={outline?.labels ?? []} />}
        {choice === 'choice' && (
          <>
            <label>第一个选项<input name="first" required /></label>
            <Target name="target1" label="第一个目标" labels={outline?.labels ?? []} />
            <label>第二个选项<input name="second" required /></label>
            <Target name="target2" label="第二个目标" labels={outline?.labels ?? []} />
          </>
        )}
        {choice === 'save' && <label>存档槽位<input name="slot" type="number" min={1} max={8} defaultValue={1} required /></label>}
        {(!current || current.error || editError) && (
          <p className={current?.error || editError ? 'studio-error' : undefined} role="status">
            {current?.error || editError || '正在分析剧本…'}
          </p>
        )}
        <button className="studio-primary" type="submit" disabled={!outline || disabled || importing}>
          {choice === 'label' ? '添加场景' : '插入动作'}
        </button>
      </form>
      {onChangeSource && outline?.properties?.filter((item) => (item.label ?? '') === sceneKey).map((item) => (
        <PositionFields key={item.offset + ':' + item.x?.expected + ':' + item.y?.expected + ':' + item.z?.expected}
          item={item} disabled={disabled} onChange={(edits) => onChangeSource(path, source, edits)} />
      ))}
      {onChangeSource && onNavigate && timeline.length > 0 && (
        <AuthorTimeline cues={timeline} disabled={disabled || !outline}
          apply={(edits) => onChangeSource(path, source, edits)}
          navigate={(offset) => onNavigate(path, source, offset)} />
      )}
      {referenceAsset && bridge.assetReferences && (
        <AssetReferencesView bridge={bridge} sessionId={sessionId} asset={referenceAsset}
          documents={projectDocuments ?? []} disabled={!savedForAssetChange || disabled}
          onClose={() => setReferenceAsset(undefined)} onNavigate={onNavigateReference} renameAsset={renameAsset}
          onApplied={(path) => { setAssetPath(path); void refreshAssets() }} />
      )}
    </aside>
  )
}

function Target({ name, label, labels }: { name: string; label: string; labels: string[] }) {
  return (
    <label>{label}
      <select name={name} required>
        <option value="">{labels.length ? '选择场景' : '请先新建场景标签'}</option>
        {labels.map((label) => <option key={label} value={label}>{label}</option>)}
      </select>
    </label>
  )
}

function PositionFields({ item, disabled, onChange }: {
  item: NonNullable<StudioSceneOutline['properties']>[number]
  disabled: boolean
  onChange: (edits: PositionedEdit[]) => void
}) {
  const [error, setError] = useState<string>()
  return (
    <details className="studio-position-inspector">
      <summary>立绘位置 · {item.name}</summary>
      <form onSubmit={(event) => {
        event.preventDefault()
        try {
          const fields = new FormData(event.currentTarget)
          const edits: PositionedEdit[] = []
          for (const axis of ['x', 'y', 'z'] as const) {
            const original = item[axis]
            if (!original) continue
            const raw = fields.get(axis)
            const value = Number(raw)
            if (typeof raw !== 'string' || !raw.trim() || !Number.isFinite(value)) throw new Error('请输入有效的坐标。')
            if (value === original.value) continue
            const quote = original.expected.match(/^["']/)?.[0] ?? ''
            edits.push({ ...original, text: quote + value + quote })
          }
          if (edits.length) onChange(edits)
          setError(undefined)
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : '无法更新位置。')
        }
      }}>
        <div className="studio-position">
          {item.x && <label>横向坐标<input name="x" type="number" step="any" defaultValue={item.x.value} required /></label>}
          {item.y && <label>纵向坐标<input name="y" type="number" step="any" defaultValue={item.y.value} required /></label>}
          {item.z && <label>层级<input name="z" type="number" min={-1024} max={1024} step="any" defaultValue={item.z.value} required /></label>}
        </div>
        {error && <p className="studio-error" role="alert">{error}</p>}
        <button type="submit" disabled={disabled}>应用坐标</button>
      </form>
    </details>
  )
}
