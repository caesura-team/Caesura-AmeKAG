import { luaLiteralValue } from './lua-value.js'
// G5 path-B web player — wasmoon bridge.
// Loads the pure-Lua KAG stack + the REAL kag command table, wires the
// AdapterCore as the binding surface, and runs KAG Neo scenes.
import { Lua } from 'wasmoon'
import { AdapterCore, LAYER_TYPE } from './adapter-core.js'
import { DomRenderer } from './dom-renderer.js'
import { AudioEngine } from './audio-engine.js'
import { installLayerBridge } from './layer-bridge.js'
import { installRunnerBridge } from './runner-bridge.js'
import { installUiTheme } from './ui-theme.js'
import { createBacklogReader } from './backlog-transfer.js'
import { createAssetRestore } from './restore-assets.js'
import { installSaveValueBridge } from './save-value-bridge.js'
import { createFontRestore } from './restore-font.js'
import { createAudioRestore } from './restore-audio.js'
import { catalogSha256 } from './capability-catalog.js'
import { gameStoragePrefix } from './game-identity.js'
import { makePlayerStorage } from './player-storage.js'

export function manualSlot(value) {
  // Keep decimal strings accepted by the Lua bridge and form controls.
  // Number(null), Number(false) and Number('') would all select slot 0.
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value)
  return Number.isInteger(value) && value >= 0 && value <= 99 ? value : null
}

// modules whose Lua source lives in scripts/ (NOT bindings)
// layers/audio/etc are C++-binding modules stubbed in JS below (the real
// scripts/layers.lua pulls rtt/view_id/RTT pools — too heavy for the web
// adapter; the stub honors its Type enum and node contract).
const BINDING_MODULES = new Set([
  'backend', 'layers', 'audio', 'transform',
  'flow', 'replay', 'pool', 'config', 'system',
  'settings', 'gallery', 'music_room', 'title_menu', 'saveload_menu',
  'chapter_select', 'dev_hud', 'history_ui', 'toast', 'ks_i18n',
  'fileutil', 'sandbox',
])

/* Derive the assets/lang URL from the scripts URL: both live at the same
 * site root, so a scripts base like '/scripts/' or 'http://local/scripts/'
 * maps to '/assets/lang/' / 'http://local/assets/lang/'. Callers may pin
 * langBase explicitly (tests) to override this default. */
const langBaseFromScripts = (sb) => (typeof sb === 'string' && sb.length > 0
  ? String(sb).replace(/scripts\/?$/, '') + 'assets/lang/'
  : undefined)

// Engine audio paths are repo-relative ('assets/bgm/x.wav'); the web
// player serves them under the site root, so normalize to '/<path>' when
// the path already carries the 'assets/' prefix (W0 image/audio P0 fix:
// the previous '/assets/' + p produced '/assets/assets/...' = 404 and
// silently kept WebAudio silent while the core state machine reported it).
// W7: resolve against the page base (subpath hosting); lazily computed so
// node/jsdom test environments without a document keep functioning.
const pageBase = () => {
  try {
    if (typeof document !== 'undefined' && document && document.baseURI) {
      return String(document.baseURI).split(/[?#]/)[0].replace(/[^/]*$/, '')
    }
  } catch { /* noop */ }
  return ''
}
const defaultAudioAssetUrl = (p) => {
  const s = String(p)
  if (/^(https?:|\/)/.test(s)) return s
  if (s.startsWith('assets/')) return pageBase() + s
  return pageBase() + 'assets/' + s
}

// Display history spans multiple runScene calls. Retain its FIFO order and
// re-localize only entries with a proven identity. Reuse the same dictionary,
// source guards and markup handling as the running Lua player.
async function refreshTranslatedHistory(lua, core) {
  const rows = core.backlog.filter(row => typeof row.src === 'string' && typeof row.line_id === 'string')
  if (!rows.length) return
  const localized = new Map()
  for (let i = 0; i < rows.length; i += 32) {
    const batch = rows.slice(i,i+32)
    lua.global.set('__WEB_HISTORY_REQUEST', JSON.stringify(batch.map(({src,scene,line_id}) => ({src,scene,line_id}))))
    const output = await lua.doString([
      "local json=require('capability_json')",
      "local rows=json.decode(__WEB_HISTORY_REQUEST)",
      "__WEB_HISTORY_REQUEST=nil",
      "if not rows then return end",
      "local i18n,layout=require('i18n'),require('kag.text_layout')",
      "local out=json.array()",
      "for i,row in ipairs(rows) do",
      "  local text=i18n.localize(row.src,row.scene,row.line_id)",
      "  if text:find('{',1,true) then text=layout.parse_markup(text).plain end",
      "  out[i]=text",
      "end",
      "return (json.encode(out))",
    ].join('\n'))
    if (!output) continue
    const values = JSON.parse(output)
    batch.forEach((row,index) => {
      const text = (row.name ? '[' + row.name + ']' : '') + values[index]
      localized.set(row,{...row,text,draws:[{t:text}]})
    })
  }
  core.backlog = core.backlog.map(row => localized.get(row) ?? row)
  core._lastBacklog = core.backlog.at(-1)?.text ?? ''
}

function syncRestoredHistory(lua, core) {
  const saved = lua.global.get('__RESTORED_WEB_BACKLOG')
  if (saved == null) return
  const entries = JSON.parse(JSON.stringify(saved))
  core.backlog = (Array.isArray(entries) ? entries : []).map((entry) => {
    const text = (entry.name ? '[' + entry.name + ']' : '') + (entry.text ?? '')
    return { ...entry, text, draws: [{ t: text }] }
  })
  core._lastBacklog = core.backlog.at(-1)?.text ?? ''
  core.endings = []
  core._endingKeys.clear()
  lua.global.set('__RESTORED_WEB_BACKLOG', null)
}

export async function createPlayer({ scriptsBase, sceneStage, fetchImpl = fetch, wasmFile, audioContext, audioAssetUrl = defaultAudioAssetUrl, assetUrl = defaultAudioAssetUrl, decodeImage, storageBackend, gameId, capabilities, langBase = langBaseFromScripts(scriptsBase), langs = ['en', 'zh', 'ja'] }) {
  const savePrefix = gameStoragePrefix(gameId) + 'save.'
  if (capabilities !== undefined && (!capabilities || typeof capabilities !== 'object' || Array.isArray(capabilities))) {
    throw new TypeError('Project capabilities must be a JSON object')
  }
  const projectCapabilityJson = JSON.stringify(capabilities === undefined ? {} : {capabilities})
  const factory = await Lua.load(wasmFile ? { wasmFile } : undefined)
  const lua = factory.createState()
  const core = new AdapterCore()
  const renderer = sceneStage ? new DomRenderer(core, sceneStage, {textureUrl: assetUrl}) : null
  const audio = new AudioEngine({ctx:audioContext,fetchImpl})
  lua.global.set('__CAESURA_CAPABILITY_PROFILE_JSON', () => JSON.stringify({
    schema: 1, target: 'web', platform: 'browser', scope: 'runtime', catalog_sha256: catalogSha256,
    compiled: {}, available: { audio: audio.isPlaybackAvailable(), scene_blur: core._scenePresenter?.supportsSceneBlur === true,
      layer_quad: core._scenePresenter?.supportsLayerTransform === true },
  }))
  const audioRestore = createAudioRestore({audio,fetchImpl,assetUrl:audioAssetUrl})
  const imageRestore = createAssetRestore({core, fetchImpl, assetUrl, decodeImage})
  const fontRestore = typeof globalThis.FontFace === 'function' && globalThis.document?.fonts
    ? createFontRestore({core, fetchImpl, assetUrl}) : null
  function solidTexture(...rgba) {
    const key = rgba.join(',')
    for (const [id, texture] of core.textures) if (texture.ordinaryColor === key) return id
    const id = imageRestore.materialize_image(imageRestore.prepare_color(...rgba))
    core.textures.get(id).ordinaryColor = key
    return id
  }
  function setCssPalette(handle, intensity, size) {
    const id = Number(handle ?? 0)
    if (id === 0) { core.setPalette(null, 0, 0); return true }
    if (!Number.isSafeInteger(id) || !core.textures.has(id) || !Number.isFinite(Number(intensity))) return false
    core.setPalette(id, Math.max(0, Math.min(1, Number(intensity))), Number(size) || 0)
    return true
  }
  function setSceneBlur(radius, peak) {
    if (!Number.isFinite(radius) || radius < 0 || radius > 255) return false
    const presenter = core._scenePresenter
    if (radius > 0 && !presenter?.supportsSceneBlur) return false
    if (radius === 0) {
      core.sceneBlur = 0
      presenter?.refreshSceneFilter()
      return true
    }
    return presentSceneBlur(presenter, radius, peak === true)
  }
  async function presentSceneBlur(presenter, radius, peak) {
    try {
      if (core.sceneBlur === 0) await presenter.prepareSceneBlur()
      if (core._scenePresenter !== presenter) return false
      core.sceneBlur = radius
      await core.presentScene()
      // A rAF callback commits DOM before paint. Keep the final filter in
      // place until the following rAF so coroutine cleanup cannot erase it first.
      if (peak) await core.presentScene()
      return true
    } catch {
      return false
    }
  }
  function clearPostFx() {
    setCssPalette(0, 0, 0)
    return setSceneBlur(0)
  }

  // ---- lang dictionaries (round 91 i18n web parity) ------------------
  // The REAL scripts/i18n.lua loads assets/lang/<code>.lua through
  // io.open. Under wasmoon/browser that filesystem cannot reach served
  // assets, so i18n.load has always degraded to the built-in dictionary
  // stubs on web — losing the genuine dictionaries (plural `items` keys,
  // per-lang lines, fallback dict). We fetch each dictionary from
  // langBase (e.g. assets/lang/) and mount it into wasmoon's virtual FS,
  // so the unchanged i18n.load/set_language code resolves the REAL files:
  // unit strings, plural variant tables, full zh->en->raw fallback chain,
  // and graceful degradation to built-ins when a file is absent (a missing
  // lang file must still return the built-in table, not throw).
  if (langBase) {
    const base = String(langBase).replace(/[\/\s]*$/, '/')
    for (const code of langs) {
      if (!/^[A-Za-z0-9-]{1,16}$/.test(String(code))) continue
      try {
        const resp = await fetchImpl(base + code + '.lua')
        const text = await resp.text()
        if (text && text.trim().length > 0) {
          factory.mountFile('assets/lang/' + code + '.lua', text)
        }
      } catch {
        // File absent/unreadable: i18n.load falls back to built-ins.
      }
    }
  }

  // ---- save storage backend (round 46) ----
  // Desktop engine persists saves through C++ SaveManager; the web player
  // bridges [save]/[load] to a KV store. Default: browser localStorage;
  // tests inject an in-memory backend (jsdom lacks a shared origin).
  const storage = storageBackend ?? makePlayerStorage()
  const saveKey = (slot) => savePrefix + String(slot)
  // Keep bytes private and only as long as a displayed row is alive. The
  // same scene, token and timestamp may describe different game states.
  const listedSaves = new WeakMap()
  let pendingSave
  let reviewedLoad
  function matchesListing(slot, expected, raw) {
    if (storage.readable === false) return false
    if (expected === undefined) return true // script or ordinary API call
    if (expected === null) return raw == null // empty at the last refresh
    const listed = listedSaves.get(expected)
    return listed?.slot === slot && listed.raw === raw
  }

  // ---- collect scripts/*.lua via HTTP ----
  const entries = await (await fetchImpl(scriptsBase + 'index.json')).json()
  const preloads = {}
  for (const name of Object.keys(entries)) {
    if (BINDING_MODULES.has(name)) continue
    let src = await (await fetchImpl(scriptsBase + name.replaceAll('.', '/') + '.lua')).text()
    if (src.charCodeAt(0) === 0xfeff) src = src.slice(1)
    preloads[name] = src
  }
  lua.global.set('__PRELOAD_MAP', Object.keys(preloads))
  for (const [name, src] of Object.entries(preloads)) {
    lua.global.set('__PRELOAD_' + name.replaceAll('.', '_'), src)
  }
  await lua.doString(`
    for _, name in ipairs(__PRELOAD_MAP) do
      local safe = name:gsub('%.', '_')
      package.preload[name] = function()
        local src = _G['__PRELOAD_' .. safe]
        return assert(load(src, '@' .. name .. '.lua', 't', _ENV))()
      end
    end
  `)

  // ---- JS binding adapter (backend.* + layers.*) ----
  // Type enum mirrors scripts/layers.lua (LAYER_BASE=1 ... LAYER_MESSAGE=6).
  const jsLayers = {
    Type: { LAYER_BASE: 1, LAYER_LAYER0: 2, LAYER_LAYER1: 3, LAYER_FORE: 4, LAYER_UI: 5, LAYER_MESSAGE: 6, LAYER_EFFECT: 7 },
    get: (id) => core.getLayer(id) ?? null,
    find: (id) => core.getLayer(id) ?? null,
    // Engine contract: Layers.ensure(ctx, name, z) - command handlers call
    // layers.ensure(ctx, "_textbox", 2). The real layers.lua ignores ctx
    // and creates/fetches the layer named `name` at z-order `z`. The web
    // stub must mirror that (and set tag=name like Layers.add_layer does,
    // so Layers.find(name) tag-matching + DomRenderer tag heuristics work).
    // (Round 74: previously (id, opts) - the Lua handlers passed (ctx,
    // _textbox, 2) which silently created a layer named after the ctx
    // table, so [textbox]/[nameplate]/[nvl] never found their layers.)
    ensure: (ctx, name, z) =>
      core.ensureLayer(String(name == null ? '' : name), {
        z: typeof z === 'number' ? z : (typeof z === 'string' ? Number(z) : undefined),
        tag: String(name == null ? '' : name),
      }),
    get_root: () => 0,
    add_layer: (parent, opts) => {
      const name = (opts && opts.name) || ('layer' + (core._seq + 1))
      return core.ensureLayer(name, opts)
    },
    bg: (name) => core.ensureLayer(name ?? 'bg', { layer_type: 1, z: 0 }),
    fg: (name) => core.ensureLayer(name ?? 'fg', { layer_type: 4, z: 1 }),
    set_layer_image: (node, tex) => core.setLayerImage(node, tex),
    set_layer_visible: (node, v) => core.setLayerVisible(node, v),
    set_layer_opacity: (node, v) => core.setLayerOpacity(node, v),
    set_z: (node, z) => core.setLayerZ(node, z),
    move_layer: (node, x, y) => core.moveLayer(node, x, y),
    set_layer_blend: () => {}, set_position: (n, x, y) => core._log('layer.position', { name: String(n), x, y }), set_options: () => {},
    fade_to: () => {}, mark_dirty: () => {}, get_layer: (id) => core.getLayer(id) ?? null,
  }

  // ---- KAG binding surface (C++ bindings in the native engine) ----
  // Browser storage supplies the save and load operations used by Lua.
  const jsKAG = {
    // Serialize the engine state table (Lua -> JS object, JSON-safe) into
    // the storage backend. Returns truthy on success (engine sets
    // tf.save_result = "ok"), falsy on failure ("error").
    save_game: (slot, state, sceneName, tokenIdx, thumbnail) => {
      try {
        // Slot contract: integer 0..99 (engine SaveManager manual range);
        // anything else is an invalid slot -> honest error result.
        const sv = manualSlot(slot)
        if (sv === null) {
          core._log('save.error', { slot: null, error: 'invalid slot' })
          return null
        }
        // Keep logical scene identities intact, including caller frames and
        // localization keys. Restore is limited to the host's trusted map.
        const st = state && typeof state === 'object' ? { ...state } : {}
        const scene = String(sceneName ?? '')
        const payload = JSON.stringify({
          state: st,
          scene,
          token: Number(tokenIdx) || 1,
          thumbnail: String(thumbnail ?? ''),
          savedAt: Date.now(),
        })
        const key = saveKey(sv)
        const ok = (pendingSave === undefined || matchesListing(sv, pendingSave, storage.get(key))) &&
          storage.set(key, payload)
        core._log('save.write', { slot: sv, ok: !!ok })
        return ok
      } catch (e) {
        core._log('save.error', { slot: Number(slot), error: String(e) })
        return null
      }
    },
    // Raw read used by the Lua-side load_game wrapper. Returns the
    // stored state as a Lua literal string (the wrapper parses it with
    // load('return ' .. s) into a real table).
    _load_raw: (slot) => {
      const sv = manualSlot(slot)
      if (sv === null) return null
      // Consume the verified snapshot once. A later scripted load is a
      // separate request and must read the live slot again.
      const raw = reviewedLoad?.slot === sv ? reviewedLoad.raw : storage.get(saveKey(sv))
      reviewedLoad = undefined
      core._log('save.read', { slot: sv, found: raw != null })
      if (raw == null) return null
      try {
        const payload = JSON.parse(raw)
        return luaLiteralValue(payload.state ?? {})
      } catch {
        return null
      }
    },
    capture_thumbnail: () => null,
  }
  // Publish playback only after a real source starts. Failed or cancelled
  // preparation must not replace the current source's UI identity.
  async function playAudio(kind, file, opts) {
    const receipt = await audio.playWithReceipt(kind, file, { ...opts, assetUrl: audioAssetUrl })
    if (receipt.played && audio.isCurrentPlayback(kind, receipt.owner)) core.audioPlay(kind, file, opts.volume)
    else if (!audio.isPlaying(kind) && core.audioBus[kind]?.playing) core.audioEnded(kind)
    return receipt.played
  }
  const jsBackend = {
    capture_scene: initial => core.captureScene(initial === true),
    destroy_viewport: id => core.destroySceneSnapshot(id),
    cancel_transition: () => core.cancelTransition(),
    submit_transition: async (view,from,to,rule,method,progress) => {
      if(method===1){
        const texture=core.textures.get(rule)
        if(!texture) return false
        if(!texture.prepared){
          const revision=core._transitionRevision
          let ticket
          try {
            ticket=await imageRestore.prepare_image(texture.path)
            if(core.textures.get(rule)!==texture || revision!==core._transitionRevision){imageRestore.discard_image(ticket);return false}
            const temporary=imageRestore.materialize_image(ticket)
            const decoded=core.textures.get(temporary)
            // Transfer decoded ownership to the rule's original numeric ID.
            // Destroying that original texture releases its pixels once.
            core.textures.delete(temporary)
            Object.assign(texture,decoded)
          } catch {if(ticket)imageRestore.discard_image(ticket);return false}
        }
      }
      return core.submitTransition(view,from,to,rule,method,progress)
    },
    // Emscripten's errno domain: ENOENT=44, EACCES=2. Do not use native
    // libc numbers or localized messages for transactional locale reads.
    is_file_missing_error: (errno) => errno === 44,
    // Logical resolution for the Lua layout stack (scripts/viewport.lua):
    // Use the untransformed stage size for background, text and input. The
    // standard player mounts a 1920x1080 surface. Custom hosts can supply
    // another size, with the classic 1280x720 fallback for headless runs.
    get_resolution: () => {
      // NOTE: wasmoon marshals a JS ARRAY return as a single opaque value
      // (neither string nor indexable table). Return a STRING in the
      // engine's "<w>x<h>" shape; the Lua wrapper in the bootstrap parses
      // it back into two numeric returns for viewport.lua / rtt.lua.
      try {
        const el = sceneStage ?? document.getElementById('stage')
        if (el) {
          const w = el.clientWidth, h = el.clientHeight
          if (w > 0 && h > 0) {
            if (typeof window !== 'undefined') window.__caesuraLayoutRes = [w, h]
            return String(w + 'x' + h)
          }
        }
      } catch { /* jsdom / pre-DOM */ }
      if (typeof window !== 'undefined') window.__caesuraLayoutRes = [1280, 720]
      return '1280x720'
    },
    audio_play: (kind, file, opts) => {
      const k = String(kind)
      return playAudio(k, String(file), { volume: opts && opts.volume, loop: opts?.loop ?? k === 'bgm', fadein: opts?.fadein ?? 0 })
    },
    audio_stop: (kind, opts) => {
      const k = String(kind)
      const stopped = audio.stop(k, {fadeout:opts?.fadeout ?? 0})
      if (!audio.isPlaying(k)) core.audioStop(k)
      return stopped
    },
    audio_xfade: async (kind, file, seconds) => {
      if (kind !== 'bgm' || !Number.isFinite(seconds) || seconds < 0) return false
      return playAudio(kind, String(file), { loop: true, fadein: seconds, crossfade: true })
    },
    audio_is_playing: (kind) => {
      const key=String(kind),playing=audio.isPlaying(key)
      if (!playing && core.audioBus[key]?.playing) core.audioEnded(key)
      return playing
    },
    audio_set_bus_volume: (kind, v) => { core.audioSetBusVolume(String(kind), v); audio.setBusVolume(String(kind), v) },
    audio_fade_volume: (kind, value, seconds) => {
      const k = String(kind)
      const applied = audio.fadeVolume(k, value, seconds)
      if (applied) core.audioSetBusVolume(k, value)
      return applied
    },
    load_texture: (f) => {
      // resolve via mods.resolve-like identity; fetch metadata in browser
      const id = core.loadTexture(f)
      return id
    },
    load_texture_async: (f) => core.loadTexture(f),
    create_solid_texture: solidTexture, destroy_texture: (id) => core.destroyTexture(id),
    // -- palette / LUT bridge (round 77) -------------------------------
    // scripts/palette.lua drives LUT color grading through these four
    // backend.* entries (load_image / is_valid / set_palette /
    // destroy_texture). Earlier load_image+set_palette were missing, so
    // [palette effect=night] crashed at palette.lua:39 (field load_image)
    // once lut_available() returned true. Web grading is a fixed CSS
    // approximation: the LUT pixels are not sampled by the DOM renderer.
    load_image: (f) => core.loadTexture(String(f ?? '')),
    is_valid: (h) => core.textures.has(Number(h)),
    is_valid_handle: (type, h) => core.textures.has(Number(h)), // t214: real-name alias (palette.lua); HandleType::TEXTURE=0
    set_palette: setCssPalette,
    font_render_text: () => 1, font_clear: () => {}, line_height: () => 22,
    // Lua contract: render_text(text, x, y, r, g, b, a) — the text is the
    // first arg; x/y/r/g/b/a are render coordinates we ignore in the DOM
    // overlay (TextScene/add_wrapped_spans drive the real layout).
    render_text: (...args) => { const t = args[0]; if (typeof t === 'string') core.appendText(t); return 1 }, clear_text: () => core.clearText(),
    text_render_ruby: () => {}, text_set_font: () => {}, text_reset_state: () => {},
    create_lut_texture: () => 0, render_frame: () => {},
    set_screen_offset: (x, y) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return false
      const width = sceneStage?.clientWidth || 1280, height = sceneStage?.clientHeight || 720
      core.screenOffset = {
        x:Math.max(0, Math.min(width - 1, Math.round(x))),
        y:Math.max(0, Math.min(height - 1, Math.round(y))),
      }
      return true
    },
    is_postfx_supported: (kind) => kind === 'lut3d',
    // The Lua boundary additionally requires the author to accept this
    // approximate grade, and returns its status alongside the legacy ACK.
    set_postfx: (kind, pf) => {
      if (kind === 'lut3d') {
        return setCssPalette(pf?.lutId ?? 0, pf?.intensity ?? pf?.strength ?? 1, pf?.lutSize ?? 0)
      }
      return false
    },
    destroy_postfx: kind => kind === 'lut3d' ? setCssPalette(0, 0, 0) : false,
    clear_postfx: clearPostFx,
    set_scene_blur: setSceneBlur,
    particles_create_emitter: () => -1, particles_emit: () => false, particles_destroy_emitter: () => false, clear_particles: () => {},
    video_stop: () => {}, video_play: () => 0, video_is_playing: () => false,
    ai_available: () => false, ai_query_async: () => {}, ai_cancel: () => {},
  }
  const jsStubs = {
    audio: { lua: () => {} },
    transform: { lua: () => {} }, vfx: { lua: () => {} },
    flow: { scene_cache: () => {}, load_scene: () => {} },
    pool: {}, config: { ai: () => {} }, system: { lua: () => {} },
    settings: {},
    // System-UI modules: the desktop engine opens overlay screens; the web
    // player has no overlay runtime, so every entry point is a safe no-op
    // (engine handlers call show(ctx)/_hideAll(ctx) — nil would crash).
    gallery: { show: () => {}, _hideAll: () => {} },
    music_room: { show: () => {}, _hideAll: () => {} },
    history_ui: { show: () => {}, _hideAll: () => {} },
    title_menu: { show: () => {}, _hideAll: () => {} },
    saveload_menu: { show: () => {}, _hideAll: () => {} },
    chapter_select: { show: () => {}, _hideAll: () => {} },
    dev_hud: { show: () => {}, _hideAll: () => {} },
    toast: { show: () => {}, _hideAll: () => {} },
    ks_i18n: {}, fileutil: {}, sandbox: {},
    mods: { resolve: (p) => p, register: () => {}, list: () => ({}) },
    // i18n is intentionally NOT stubbed: scripts/i18n.lua is the real
    // pure-Lua module and is loaded through wasmoon (round 77 web parity),
    // so the [i18n language=] handler sees a genuine Lua table with
    // set_language and records ctx.settingsValues.language.
  }
  for (const [k, v] of Object.entries(jsStubs)) lua.global.set(k, v)
  lua.global.set('backend', jsBackend)
  lua.global.set('layers', jsLayers)
  lua.global.set('KAG', jsKAG)
  lua.global.set('__IS_WEB_PROMISE', (value) => value instanceof Promise)
  lua.global.set('__PUBLISH_TRANSITION_DRAWS', draws => {
    core.setDraws(draws ? JSON.parse(JSON.stringify(draws)) : [])
  })
  await lua.doString(`
    local is_promise = __IS_WEB_PROMISE
    function __copy_web_scenes(scenes)
      local result = {}
      for key, value in pairs(scenes or {}) do result[key] = value end
      return result
    end
    function __find_web_scene(scenes, name)
      if not scenes or type(name) ~= 'string' then return nil end
      if scenes[name] ~= nil then return scenes[name] end
      for _, prefix in ipairs({'assets/script/', 'assets/scripts/', 'demo/'}) do
        if name:sub(1, #prefix) == prefix then return scenes[name:sub(#prefix + 1)] end
      end
    end
    function __resume_web_scene(co, ...)
      local result = table.pack(coroutine.resume(co, ...))
      -- Ordinary frame waits yield no value. Nil cannot be a JS Promise;
      -- retain the original classifier for every non-nil value.
      while result[1] and coroutine.status(co) ~= 'dead' and result[2] ~= nil
        and is_promise(result[2]) do
        -- Pass the child :await() yield to Wasmoon's async outer thread.
        -- Its continuation owns the result; a frame dt is not a reply.
        coroutine.yield(result[2])
        result = table.pack(coroutine.resume(co))
      end
      return table.unpack(result, 1, result.n)
    end
    backend = _G['backend']
    layers = _G['layers']
    -- Replay is disabled on this host. Keep the same no-op contract local
    -- to this VM so polling it on every tick/click never calls out to JS.
    local function noop() end
    _G.replay = {get_mode=function() return 'off' end, event_count=function() return 0 end,
      save=noop, load=noop, set_mode=noop}
    -- Round 77: wasmoon marshals a JS binding object as userdata, but
    -- scripts/palette.lua gates every LUT op on a type(backend) == table
    -- (lut_available). Copy the JS backend fields into a real Lua table so
    -- [palette] sees a wired backend instead of degrading to a no-op.
    do
      local jsb = _G.backend
      local t = {}
      for k, v in pairs(jsb) do t[k] = v end
      -- wasmoon marshals a JS-array return as ONE value (observed: a
      -- "1280,720" string), but the engine contract (DevCore.get_resolution,
      -- scripts/viewport.lua / rtt.lua) is TWO numeric returns. Wrap the
      -- JS call in real Lua so the layout uses the logical stage size.
      local _jsRes = t.get_resolution
      local play_audio,crossfade_audio=t.audio_play,t.audio_xfade
      t.audio_play=function(...) return play_audio(...):await() end
      t.audio_xfade=function(...) return crossfade_audio(...):await() end
      local capture_scene,submit_transition=t.capture_scene,t.submit_transition
      local publish_draws=__PUBLISH_TRANSITION_DRAWS
      __PUBLISH_TRANSITION_DRAWS=nil
      local function present_text()
        local runner=package.loaded['kag_runner']
        if not runner or not runner.get_ctx() then return end
        local publish=rawget(_G,'__PUBLISH_WEB_TEXT')
        if type(publish)=='function' then publish();publish_draws(__SCENE_DRAWS_TABLE) end
      end
      t.capture_scene=function()
        local runner=package.loaded['kag_runner']
        local ctx=runner and runner.get_ctx()
        present_text()
        local result=capture_scene(ctx and ctx._pending_transition~=nil or false):await()
        if type(result)~='string' then return 0,0 end
        local id,frame=result:match('^(%d+):(%d+)$')
        return tonumber(id) or 0,tonumber(frame) or 0
      end
      t.submit_transition=function(...)
        present_text()
        return submit_transition(...):await()
      end
      local scene_blur=t.set_scene_blur
      t.set_scene_blur=function(radius, peak)
        if radius > 0 then present_text() end
        local result=scene_blur(radius, peak)
        if is_promise(result) then return result:await() end
        return result
      end
      if _jsRes ~= nil then
        t.get_resolution = function()
          local ok, r = pcall(_jsRes)
          if ok and type(r) == 'string' then
            local w, h = r:match('^(%d+)x(%d+)$')
            if w and h then return tonumber(w), tonumber(h) end
          end
          return nil
        end
      end
      _G.backend = t
    end
    do
      local original = _G.flow
      local prepared_flow = {}
      for key, value in pairs(original) do prepared_flow[key] = value end
      function prepared_flow.prepare_scene(path)
        local loader = rawget(_G, '__PREPARE_SCENE_TOKENS')
        if type(path) ~= 'string' or type(loader) ~= 'function' then
          return nil, 'No trusted scene provider'
        end
        local loaded, tokens = pcall(loader, path)
        if not loaded then return nil, tostring(tokens) end
        if type(tokens) ~= 'table' then return nil, 'Scene is unavailable: ' .. path end
        local compiled, reason = pcall(require('kag.compiler').compile, tokens)
        if not compiled then return nil, tostring(reason) end
        return {tokens=tokens, labels=tokens._compiled and tokens._compiled.labels or {}, path=path}
      end
      function prepared_flow.is_restore_scene(path)
        if not require('kag.compiler').is_scene_path(path) or #path > 4096 then return false end
        local available = rawget(_G, '__HAS_RESTORE_SCENE')
        return type(available) == 'function' and available(path) == true
      end
      prepared_flow.load_scene = prepared_flow.prepare_scene
      _G.flow = prepared_flow
    end
    for _, name in ipairs({'backend','layers','audio','transform','flow','replay','pool','config','system','settings','gallery','music_room','title_menu','saveload_menu','chapter_select','dev_hud','history_ui','toast','ks_i18n','fileutil','sandbox','mods'}) do
      package.loaded[name] = _G[name]
    end
    -- Web parity (round 77): load the REAL pure-Lua i18n module (scripts/
    -- i18n.lua has set_language; a JS-object stub would report a non-table
    -- type and the [i18n language=] handler would degrade before recording
    -- ctx.settingsValues.language). Headless-safe: i18n.load pcall's the
    -- io.open of assets/lang/*.lua and falls back to built-in dictionaries.
    pcall(function() _G.i18n = require('i18n') end)
  `)

  // Policy is instance-local and checked before author commands can run.
  // Rejected boot configuration releases the resources already acquired here.
  lua.global.set('__CAESURA_PROJECT_CAPABILITY_JSON', projectCapabilityJson)
  try {
    await lua.doString(`
      local runtime = require('capability_runtime')
      local ok, reason, detail = runtime.configure_project_json(__CAESURA_PROJECT_CAPABILITY_JSON)
      __CAESURA_PROJECT_CAPABILITY_JSON = nil
      if not ok then error('Project capability configuration rejected: ' .. (detail and runtime.message(detail) or reason), 0) end
      require('capability_backend').install(backend)
    `)
  } catch (error) {
    for (const cleanup of [()=>renderer?.destroy(),()=>imageRestore.dispose(),()=>fontRestore?.dispose(),()=>audioRestore.dispose(),()=>audio.destroy(),()=>lua.global.close()]) {
      try { cleanup() } catch { /* Preserve the original configuration error. */ }
    }
    throw error
  }

  // ---- load the real kag command table ----
  await installLayerBridge(lua, core)
  lua.global.set('__TRANSIENT_RESTORE', {
    capture:()=>({videos:0,models:0,particles:0,emitters:0,postfx:core.palette.handle!=null||core.sceneBlur>0?1:0}),
    stop:()=>core.palette.handle!=null||core.sceneBlur>0 ? clearPostFx() : true,
  })
  lua.global.set('__IMAGE_RESTORE', imageRestore)
  await lua.doString(`
    -- vfx.lua captures its layer module at load time. Install it only
    -- after the live layer proxies exist so offsets reach the renderer.
    local web_vfx = {}
    for name, binding in pairs(_G.vfx) do web_vfx[name] = binding end
    local effects = require('vfx')
    web_vfx.blur, web_vfx.quake, web_vfx.shake = effects.blur, effects.quake, effects.shake
    web_vfx.flash, web_vfx.stop_all = effects.flash, effects.stop_all
    _G.vfx, package.loaded.vfx = web_vfx, web_vfx

    local image = __IMAGE_RESTORE
    local transient = __TRANSIENT_RESTORE
    Restore = Restore or {}
    Restore.capture_transients=function()
      local result={}
      for key,value in pairs(transient.capture()) do result[key]=value end
      return result
    end
    Restore.stop_transients=transient.stop
    Restore.prepare_image = function(path) return image.prepare_image(path):await() end
    Restore.prepare_color = image.prepare_color
    Restore.materialize_image = image.materialize_image
    Restore.discard_image = image.discard_image
    Restore.image_info = function(ticket)
      local size = image.image_info(ticket)
      return size[1], size[2]
    end
    Restore.describe_texture = function(id)
      local source = image.describe_texture(id)
      if source == nil then return nil end
      local value = {}
      for key, item in pairs(source) do value[key] = item end
      return value
    end
    __IMAGE_RESTORE = nil
    __TRANSIENT_RESTORE = nil
    local kag = require('kag')
  `)
  await installRunnerBridge(lua, () => audio.currentTime, async (draws,from,to,epoch,creditAfter) => {
    core.setDraws(draws ? JSON.parse(JSON.stringify(draws)) : [])
    if (Number.isFinite(creditAfter)) {
      const timing={after:creditAfter<0?null:creditAfter}
      const frame=await core.presentScene(null,timing)
      return {frame,resumed:timing.after===null,skip:core.skip_mode===true}
    }
    const completedTransition=Number.isSafeInteger(from)&&from>0&&Number.isSafeInteger(to)&&to>0
      &&Number.isSafeInteger(epoch)&&epoch>0 ? {from,to,epoch} : null
    return core.presentScene(completedTransition)
  })
  await installUiTheme(lua, core)



  // ---- web save/load bridge (round 46) ----
  // [save] already works through jsKAG.save_game. [load] needs a real
  // Lua table back, but wasmoon returns JS objects as userdata proxies
  // (type(v) ~= 'table'), which the engine's load handler rejects. So
  // wrap load_game in Lua: read the raw JSON via the JS stub, then
  // parse the literal produced by luaLiteralValue into a real table.
  // This mirrors ks_bake's encode_lua_literal round-trip.
  await lua.doString([
    // Wrap KAG in a pure-Lua table: kag_binding reads _G.KAG[name], and a
    // function stored on the JS proxy would have its return values marshaled
    // back through the bridge as userdata (type ~= 'table' breaks load).
    // A Lua-side table holding the JS functions + our load_game wrapper
    // keeps the load_game return value a genuine Lua table.
    'local _kag_js = _G.KAG',
    'local _kag_json_to_table = function(s)',
    "  local f, err = load('return ' .. s, '@save.json', 't', {})",
    '  if not f then return nil, err end',
    '  local ok, t = pcall(f)',
    "  if not ok or type(t) ~= 'table' then return nil, 'corrupt save' end",
    '  return t',
    'end',
    'local _kag = {}',
    'for k, v in pairs(_kag_js) do _kag[k] = v end',
    '_kag.load_game = function(slot)',
    '  local raw = _kag._load_raw(slot)',
    "  if raw == nil then return nil, 'no save in slot' end",
    "  if type(raw) ~= 'string' then return nil, 'bad payload' end",
    '  local t, err = _kag_json_to_table(raw)',
    "  if not t then return nil, err or 'corrupt' end",
    "  return t, 'ok'",
    'end',
    '_G.KAG = _kag',
  ].join(String.fromCharCode(10)))
  await installSaveValueBridge(lua, jsKAG.save_game)
  lua.global.set('__AUDIO_RESTORE', {
    ...audioRestore,
    stop_audio: () => {
      const result=audioRestore.stop_audio()
      for (const kind of ['bgm','se','voice']) core.audioStop(kind)
      return result
    },
    apply_audio: ticket => {
      const result=audioRestore.apply_audio(ticket)
      for (const kind of ['bgm','se','voice']) core.audioStop(kind)
      const {bgm}=audioRestore.capture_audio()
      if (bgm!==false) core.audioPlay('bgm',bgm.path,bgm.gain)
      return result
    },
  })
  await lua.doString(`
    local audio=__AUDIO_RESTORE
    Restore.capture_audio=function()
      local source=audio.capture_audio()
      local value={version=source.version,bgm=false}
      if source.bgm~=false then
        value.bgm={}
        for key,item in pairs(source.bgm) do value.bgm[key]=item end
      end
      return value
    end
    Restore.prepare_audio=function(state) return audio.prepare_audio(state):await() end
    Restore.apply_audio=audio.apply_audio
    Restore.discard_audio=audio.discard_audio
    Restore.stop_audio=audio.stop_audio
    __AUDIO_RESTORE=nil
  `)
  if (fontRestore) {
    try {
      fontRestore.apply_font(await fontRestore.prepare_font(fontRestore.default_font()))
      lua.global.set('__FONT_RESTORE', fontRestore)
      await lua.doString(`
        local font=__FONT_RESTORE
        local function value(description)
          local result={}
          for key,item in pairs(description) do result[key]=item end
          return result
        end
        Restore.capture_font=function() return value(font.capture_font()) end
        Restore.default_font=function() return value(font.default_font()) end
        Restore.prepare_font=function(state) return font.prepare_font(state):await() end
        Restore.apply_font=font.apply_font
        Restore.discard_font=font.discard_font
        Restore.clear_font=font.clear_font
        backend.resize_default_font=function(size) return font.resize_default(size) end
        backend.text_set_font=function(face,size) return font.select_font(face or 'default',size or 24):await() end
        KAG.set_font=function(id)
          if id~=0 and id~=1 then return false end
          local ticket=font.prepare_font({version=1,active=true,font=id,path='',size=id==0 and 16 or 32}):await()
          return font.apply_font(ticket)
        end
        __FONT_RESTORE=nil
      `)
    } catch (error) {
      fontRestore.dispose()
      imageRestore.dispose()
      lua.global.close()
      throw error
    }
  }

  const readBacklog = await createBacklogReader(lua)

  let driving = false
  let disposed = false
  let audioWaiting = false
  let audioWaitOptions = {}
  async function drive(player, mode, name, opts, sources, bundle) {
    if (disposed) return 'ERR:player-closed'
    if (driving) return 'ERR:player-busy'
    driving = true
    try {
      lua.global.set('__WEB_REQUEST', luaLiteralValue({mode, name, opts, sources, bundle}))
      const out = await lua.doString(`
        local request = assert(load('return '..__WEB_REQUEST, '@web.request', 't', {}))()
        __WEB_REQUEST = nil
        return __DRIVE_WEB_RUNNER(request.mode, request.name, request.opts, request.sources, request.bundle)
      `)
      const draws = lua.global.get('__SCENE_DRAWS_TABLE')
      core.setDraws(draws ? JSON.parse(JSON.stringify(draws)) : [])
      if (lua.global.get('__WEB_NEW_SESSION') === true) core._lastBacklog = ''
      lua.global.set('__WEB_NEW_SESSION', null)
      syncRestoredHistory(lua, core)
      const {pages,encoded} = readBacklog()
      const identities = lua.global.get('__WEB_LINE_IDENTITIES')
      if (Array.isArray(pages)) {
        for (const [index,page] of pages.entries()) {
          if (!Array.isArray(page) || !page.length) continue
          const identity = identities?.['page' + (index+1)]
          if (identity && identity.line_id !== core.backlog.at(-1)?.line_id) core._lastBacklog = ''
          const length = core.backlog.length
          core.pushBacklog(encoded ? page : JSON.parse(JSON.stringify(page)))
          if (identity && core.backlog.length > length) {
            const {src,scene,line_id,name} = identity
            Object.assign(core.backlog.at(-1),{src,scene,line_id,name})
          }
        }
      }
      lua.global.set('__WEB_LINE_IDENTITIES', null)
      const endings = lua.global.get('__SCENE_ENDINGS')
      if (Array.isArray(endings)) core.recordEndings(JSON.parse(JSON.stringify(endings)))
      lua.global.set('__SCENE_BACKLOG', null)
      player._ctx = lua.global.get('__CTXREF')
      player._co = await lua.doString("return __CO and coroutine.status(__CO) or 'nil'")
      audioWaiting = typeof out === 'string' && out.startsWith('WAIT_AUDIO:')
      if (mode !== 'audio-tick') {
        audioWaitOptions = {}
        for (const key of ['autoClick', 'maxFrames', 'maxScriptFrames', 'textSpeed', 'skip', 'choiceIndex', 'choiceX', 'choiceY', 'realtime']) {
          if (opts[key] !== undefined) audioWaitOptions[key] = opts[key]
        }
      }
      return out
    } finally { driving = false }
  }

  return {
    lua,
    core,
    audio,
    renderer,
    async dispose() {
      if (disposed) return true
      if (driving) return false
      disposed=true
      const errors=[]
      try {await lua.doString("local ok,err=require('kag_runner').stop(); if not ok then error(err) end")} catch(error) {errors.push(error)}
      for (const cleanup of [()=>renderer?.destroy(),()=>core.clearSceneSnapshots(),()=>imageRestore.dispose(),()=>fontRestore?.dispose(),()=>audioRestore.dispose(),()=>audio.destroy(),
        ...[...core.textures.keys()].map(id=>()=>core.destroyTexture(id)),()=>lua.global.close()]) {
        try {cleanup()} catch(error) {errors.push(error)}
      }
      return errors.length===0
    },
    /** Set the active UI/story language via the real pure-Lua i18n module
     *  (loaded at boot). Falls back silently when i18n is unavailable.
     *  @param {string} lang BCP-47-ish code, e.g. 'en', 'zh', 'ja-JP'. */
    async setLanguage(lang) {
      if (driving || disposed) return false
      const s = String(lang ?? '').replace(/[^A-Za-z0-9-]/g, '')
      if (!s) return false
      try {
        const cur = await lua.doString([
          "local i18n = require('i18n')",
          "if type(i18n) ~= 'table' then return false end",
          "if i18n.set_language then i18n.set_language('" + s + "') end",
          // Desktop parity (round 91): the settings menu drives the SAME
          // relocalize path as [i18n language=] — the already-displayed
          // page, backlog, active choices and cc re-localize with the new
          // dictionary. Use the live scene ctx when one is parked.
          "local okR, errR = pcall(function()",
          "  local kt = require('kag.commands.text')",
          "  local ctx = _G.__CTXREF",
          "  if type(kt) == 'table' and kt.relocalize_page and type(ctx) == 'table' then",
          "    kt.relocalize_page(ctx)",
          "  end",
          "end)",
          "if not okR then print('[setLanguage] relocalize degraded: ' .. tostring(errR)) end",
          // Publish through the runner's TextScene renderer so opacity,
          // reveal clipping, ruby and inline styles match every scene run.
          "__PUBLISH_WEB_TEXT()",
          "return i18n.current",
        ].join(String.fromCharCode(10)))
        const drawsTable = lua.global.get('__SCENE_DRAWS_TABLE')
        core.setDraws(drawsTable ? JSON.parse(JSON.stringify(drawsTable)) : [])
        await refreshTranslatedHistory(lua,core)
        return cur
      } catch { return false }
    },
    /** Current scene coroutine state (persisted across advances). */
    _co: null,
    _ctx: null,
    /** Start a scene; resolves DONE:n/m or WAIT:idx (parked at [p]). */
    /** Source and bundle entry points share the native runner lifecycle. */
    async runScene(ksSrc, sceneName = 'scene.Ksn', opts = {}) {
      return drive(this, 'source', sceneName, opts, { ...opts.sceneSources, [sceneName]: ksSrc })
    },
    async runFromBundle(bundle, sceneKey, opts = {}) {
      if (bundle?.version !== 1) return 'ERR:bundle-format-mismatch'
      if (!bundle?.scenes?.[sceneKey]) return 'ERR:scene-not-in-bundle:' + String(sceneKey)
      const entry = typeof bundle.entry === 'string' && Object.hasOwn(bundle.scenes,bundle.entry)
        ? bundle.entry : sceneKey
      return drive(this, 'bundle', sceneKey, { ...opts, projectEntry: entry, scenePaths: bundle.scene_paths },
        opts.sceneSources ?? {}, bundle.scenes)
    },
    get isDriving() { return driving },
    get isWaitingForAudio() { return audioWaiting && !disposed },
    /** Advance only an existing audio wait, without a click or a new session. */
    async tickAudio() {
      if (disposed || driving || !audioWaiting) return null
      return drive(this, 'audio-tick', '', { ...audioWaitOptions, audioTick: true })
    },
    /** Raise the click signal for the next runScene. */
    async click() { lua.global.set('__CLICK', true) },

    // -- save-slot management (round 49) ----------------------------------
    // Storage is the same backend [save]/[load] use (localStorage default).
    get savesReadable() { return storage.readable !== false },
    /** List saved slots with metadata: [{ slot, scene, token, savedAt }]. */
    listSlots({includeDamaged = false} = {}) {
      const out = []
      // storage keys are opaque; scan a sane range like the engine's
      // SaveManager (slots 0..99 are manual slots).
      for (let s = 0; s < 100; s++) {
        const raw = storage.get(saveKey(s))
        if (storage.readable === false) return []
        if (raw == null) continue
        let row
        try {
          const payload = JSON.parse(raw)
          row = {
            slot: s,
            scene: String(payload.scene ?? ''),
            token: Number(payload.token) || 1,
            savedAt: Number(payload.savedAt) || 0,
          }
          if (includeDamaged && (!payload.state || typeof payload.state !== 'object' || Array.isArray(payload.state))) {
            row.damaged = true
          }
        } catch {
          if (!includeDamaged) continue
          row = {slot:s, damaged:true}
        }
        listedSaves.set(row, {slot:s, raw})
        out.push(row)
      }
      return out
    },

    /** Storage pressure summary for the UI: { slots, bytesUsed }.
     *  Scans the manual slot range (0..99) like listSlots, summing the
     *  stored payload bytes so the player can warn before quota limits
     *  (W2: quota failure must be observable, not silent). */
    storageStats() {
      let slots = 0
      let bytesUsed = 0
      for (let sl = 0; sl < 100; sl++) {
        const raw = storage.get(saveKey(sl))
        if (raw == null) continue
        slots++
        bytesUsed += String(raw).length
      }
      return { slots, bytesUsed }
    },

    /** Delete a slot only if it still matches the optional displayed row. */
    deleteSlot(slot, expected) {
      const sv = manualSlot(slot)
      if (sv === null || disposed) return false
      const key = saveKey(sv)
      try {
        const raw = storage.get(key)
        const ok = raw != null && matchesListing(sv, expected, raw) && storage.del(key) !== false &&
          storage.get(key) == null && storage.readable !== false
        core._log('save.delete', {slot:sv, existed:raw != null, ok})
        return ok
      } catch (error) {
        core._log('save.error', {slot:sv, error:String(error)})
        return false
      }
    },

    /** Save the CURRENT scene position (last run's ctx) into a slot.
     *  Drives the engine's own SaveCommands.save so f/sf/unlocks/backlog
     *  all persist exactly as [save slot=N] would in a running scene. */
    async saveCurrent(slot, expected) {
      if (driving || disposed) return false
      const sv = manualSlot(slot)
      if (sv === null) return false
      const ctx = lua.global.get('__CTXREF')
      if (!ctx) return false
      driving = true
      pendingSave = expected
      try {
        const ok = await lua.doString([
          "local Save = require('kag.commands.save')",
          "local c = require('kag_runner').get_ctx()",
          "if type(c) ~= 'table' then return false end",
          'Save.save(c, { slot = ' + sv + ' })',
          // Success/failure is reported via ctx.tf.save_result ('ok'/'error').
          "return not not (c.tf and c.tf.save_result == 'ok')",
        ].join(String.fromCharCode(10)))
        return !!ok
      } catch (e) {
        // Lua-side failure must degrade to an honest false, never throw into
        // the UI (W2: quota/error observability at the call surface).
        core._log('save.error', { slot: sv, error: String(e) })
        return false
      } finally {
        pendingSave = undefined
        driving = false
      }
    },

    /** Prepare a slot before retiring the current session. */
    async loadSlot(slot, opts = {}, expected) {
      const number = manualSlot(slot)
      if (number === null) return 'ERR:invalid-slot'
      if (disposed) return 'ERR:player-closed'
      if (driving) return 'ERR:player-busy'
      if (expected !== undefined) {
        const raw = storage.get(saveKey(number))
        if (raw == null || !matchesListing(number, expected, raw)) return 'ERR:slot-changed'
        reviewedLoad = {slot:number, raw}
      }
      try {
        const { bundle, sceneSources, ...settings } = opts
        // A direct load may have no live owner or still own a legacy session.
        // Only the delivered bundle may select the new project's entry.
        const projectEntry = typeof bundle?.entry === 'string' && Object.hasOwn(bundle.scenes ?? {}, bundle.entry)
          ? bundle.entry : undefined
        return await drive(this, 'load', '', { ...settings, projectEntry, scenePaths: bundle?.scene_paths,
          slot: number, autoClick: opts.autoClick ?? true },
          sceneSources, bundle?.scenes)
      } finally { reviewedLoad = undefined }
    },
    /** Snapshot the real Lua layer tree (Layers.snapshot) for rendering. */
    async snapshotLayers() {
      const out = await lua.doString(`
        local layers = require('layers')
        local snaps = layers.snapshot()
        local out = {}
        for i, s in ipairs(snaps) do
            out[i] = { id = s.id, name = s.name, tag = s.tag, x = s.x, y = s.y, w = s.w, h = s.h, visible = s.visible, opacity = s.opacity, z = s.z, texture = s.texture, character_image = s.character_image }
        end
        return out
      `)
      return out
    },
    /** Pre-resolve texture ids to URLs (browser: asset URLs). */
    async linkTextures(assetUrl) {
      for (const [id, t] of core.textures) {
        if (t.prepared) continue
        const u = assetUrl(t.path)
        core.textures.set(id, { ...t, url: u })
      }
    },
    LAYER_TYPE,
  }
}
