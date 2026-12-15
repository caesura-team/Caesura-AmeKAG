-- �T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T
--  Caesura (AmeKAG) �� config.lua
--  Engine configuration and backend selection.
--  Spec [0.4]: Uses BackendFactory to create unified backend proxy.
--  Spec [4.3]: Window settings + volume persistence via settings/ files.
--  Loaded BEFORE kag/init.lua and game_logic.lua.
-- �T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T

config = {}
config.dev_mode = true  -- true = dev mode (lax sandbox), false = Release (strict sandbox)
config.entry_script = "../demo/entry.lua"  -- Galgame demo (KAG+Lua hybrid) | was "test_demo/main.lua" | "game_logic.lua" for tests

-- �T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T
-- Backend Selection (spec [0.4] factory pattern)
-- �T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T
--
-- Render backends: "bgfx" (default)
-- Audio backends:  "soloud" (default)
-- Platform:        "sdl3" (default)
--
-- The C++ side already created concrete backends during Engine::init().
-- BackendFactory reads config and constructs the Lua-side proxy.

config.render_backend   = "bgfx"
config.audio_backend    = "soloud"
config.platform_backend = "sdl3"

-- �T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T
-- Window Settings (persisted across sessions)
-- �T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T

config.window_width   = 1920
config.window_height  = 1080
config.vsync          = true
config.texture_budget = "auto"  -- "auto" | 0|1|2|3|4|5: texture memory budget tier ([10.2.65])
config.adaptive_quality = true  -- Spec [10.2.40]: auto-detect GPU tier, scale effects/shadow/resolution
config.fullscreen     = false
config.window_title   = "Caesura"
config.thumbnail_quality = 90
config.thumbnail_format  = "png"

-- Accessibility (Neo-Genesis): cc_mode draws voiced dialogue as fixed
-- closed captions; high_contrast strengthens text/backing contrast;
-- text_scale multiplies the dialogue text size (1.0 = default).
config.accessibility = {
    cc_mode = false,
    high_contrast = false,
    text_scale = 1.0,
    -- color_filter = "none"|"deuteranopia"|"protanopia"|"tritanopia"|
    -- "grayscale"|"high_contrast" -- full-screen accessibility matrix.
    color_filter = "grayscale",
}

-- AI dialogue (Neo-Genesis): LLM-driven character lines. endpoint is an
-- OpenAI-compatible (/v1/...) or Ollama (default) HTTP service; format
-- auto-detected from the URL. ai_dialog degrades to fallback text when
-- the service is unreachable (connection timeout 2s + read timeout).
config.ai = {
    endpoint = "http://127.0.0.1:11434",  -- Ollama default; "" disables
    -- "" = auto: OpenAI-compatible endpoints use the service default;
    -- Ollama endpoints ask the server for its first available model
    -- (GET /api/tags), falling back to "llama3" only when unreachable.
    model = "",
    api_key = "",      -- optional Bearer token (OpenAI-compatible)
    system = "",       -- default persona/system prompt
    -- HTTP read timeout: 60s so a cold local model (first load) can
    -- respond; [ai_dialog] max_wait_ms still governs the in-game wait.
    timeout_ms = 60000,
}

-- Per-bus volume defaults (persisted across sessions)
config.bgm_volume   = 1.0
config.voice_volume = 1.0
config.se_volume    = 1.0

-- �T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T
-- CARC validation ([10.2.30])
config.carc_verify_on_startup = true  -- Legacy/ignored: mounts always verify; publisher trust is host-selected before Lua startup.

-- Persistence file paths (relative to game root)
-- �T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T

config._VOLUME_FILE          = "settings/volume.lua"
config._WINDOW_SETTINGS_FILE = "settings/window.lua"
config._MAIN_CONFIG_FILE     = "settings/config.lua"

-- ���� Path safety ��������������������������������������������������������������������������������������������������������������������
-- All file I/O is confined to settings/ directory.

local SAFE_PREFIX = "settings/"
local load_player = _CAESURA_ENGINE and _CAESURA_ENGINE.loadPreference
local save_player = _CAESURA_ENGINE and _CAESURA_ENGINE.savePreference

-- Identified players use data-only preferences in their private profile.
-- Missing or damaged values must not fall through to installation Lua files.
local function read_settings(group, path)
    if load_player then return load_player(group) end
    local file = io.open(path, "r")
    if not file then return nil end
    local code = file:read("*a")
    file:close()
    local chunk, reason = load(code, path, "t", {})
    if not chunk then
        print("[config] Cannot parse " .. path .. ": " .. tostring(reason))
        return nil
    end
    local ok, data = pcall(chunk)
    if ok and type(data) == "table" then return data end
end

local function window_values()
    return {
        window_width = config.window_width, window_height = config.window_height,
        fullscreen = config.fullscreen, vsync = config.vsync,
        thumbnail_quality = config.thumbnail_quality, thumbnail_format = config.thumbnail_format,
        window_title = config.window_title or "Caesura",
    }
end

local function safe_path(path)
    local norm = path:gsub("\\", "/")
    if norm:find("^" .. SAFE_PREFIX:gsub("/", "/")) and not norm:find("%.%.") then
        return norm
    end
    return nil
end

local function ensure_dir(path)
    local dir = safe_path(path)
    if not dir then return false end
    local ok, _ = os.rename(dir, dir)
    if ok then return true end
    local parent = dir:match("^(.-)[^/]+/$")
    if parent then ensure_dir(parent) end
    local probe = io.open(dir .. ".dir_probe", "w")
    if probe then probe:close(); os.remove(dir .. ".dir_probe"); return true end
    return false
end

-- �T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T
-- Volume Persistence �� Spec [4.3]
-- �T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T

-- Security: type whitelist for loaded config values
local VALID_TYPES = { number = true, string = true, boolean = true, ["nil"] = true }

local function validate_types(tbl, path)
    path = path or "config"
    for k, v in pairs(tbl) do
        local vt = type(v)
        if not VALID_TYPES[vt] then
            print(string.format("[config] Rejected key '%s.%s' with type '%s'", path, tostring(k), vt))
            return false
        end
    end
    return true
end
--- Load persisted bus volumes from settings/volume.lua
function config.load_volumes()
    local sp = safe_path(config._VOLUME_FILE)
    if not sp then return end
    local data = read_settings("volume", sp)
    if data then
        if not validate_types(data) then return end
        config.bgm_volume   = tonumber(data.bgm_volume)   or config.bgm_volume
        config.voice_volume = tonumber(data.voice_volume) or config.voice_volume
        config.se_volume    = tonumber(data.se_volume)    or config.se_volume
        print(string.format("[config] Loaded volumes: bgm=%.2f voice=%.2f se=%.2f",
            config.bgm_volume, config.voice_volume, config.se_volume))
    end
end

--- Save current bus volumes to settings/volume.lua
function config.save_volumes()
    local Audio = require("audio")
    local vol_bgm   = Audio.get_bgm_volume()
    local vol_voice = Audio.get_voice_volume()
    local vol_se    = Audio.get_se_volume()

    config.bgm_volume   = vol_bgm
    config.voice_volume = vol_voice
    config.se_volume    = vol_se

    if save_player then
        return save_player("volume", {bgm_volume = vol_bgm, voice_volume = vol_voice, se_volume = vol_se})
    end

    ensure_dir("settings/")
    local sp = safe_path(config._VOLUME_FILE)
    if not sp then return false end
    local f, err = io.open(sp, "w")
    if not f then
        print("[config] Cannot write volume file: " .. tostring(err))
        return false
    end
    f:write(string.format(
        "return { bgm_volume = %.2f, voice_volume = %.2f, se_volume = %.2f }\n",
        config.bgm_volume, config.voice_volume, config.se_volume
    ))
    f:close()
    print(string.format("[config] Saved volumes: bgm=%.2f voice=%.2f se=%.2f",
        config.bgm_volume, config.voice_volume, config.se_volume))
    return true
end

-- �T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T
-- Window Settings Persistence �� Spec [4.3]
-- �T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T

--- Load persisted window settings from settings/window.lua
function config.load_window_settings()
    local sp = safe_path(config._WINDOW_SETTINGS_FILE)
    if not sp then return end
    local data = read_settings("window", sp)
    if data then
        config.window_width  = tonumber(data.window_width)  or config.window_width
        config.window_height = tonumber(data.window_height) or config.window_height
        config.fullscreen    = data.fullscreen
        config.vsync         = data.vsync
        config.window_title  = data.window_title or config.window_title
        print(string.format("[config] Loaded window: %dx%d fullscreen=%s vsync=%s",
            config.window_width, config.window_height,
            tostring(config.fullscreen), tostring(config.vsync)))
    end
end

--- Save current window settings to settings/window.lua
function config.save_window_settings()
    if save_player then return save_player("window", window_values()) end
    ensure_dir("settings/")
    local sp = safe_path(config._WINDOW_SETTINGS_FILE)
    if not sp then return false end
    local f, err = io.open(sp, "w")
    if not f then
        print("[config] Cannot write window settings: " .. tostring(err))
        return false
    end
    f:write(string.format(
        "return {\n" ..
        "  window_width  = %d,\n" ..
        "  window_height = %d,\n" ..
        "  fullscreen    = %s,\n" ..
        "  vsync         = %s,\n" ..
        "  thumbnail_quality = %d,\n" ..
        "  thumbnail_format  = %q,\n" ..
        "  window_title  = %q,\n" ..
        "}\n",
        config.window_width, config.window_height,
        tostring(config.fullscreen), tostring(config.vsync),
        config.thumbnail_quality,
        config.thumbnail_format,
        config.window_title or "Caesura"
    ))
    f:close()
    print(string.format("[config] Saved window: %dx%d fullscreen=%s",
        config.window_width, config.window_height, tostring(config.fullscreen)))
    return true
end

-- �T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T
-- Unified Config �� Spec [4.3] full config persistence
-- �T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T

--- Load all persisted settings (volumes + window) from settings/config.lua
function config.load_all()
    local sp = safe_path(config._MAIN_CONFIG_FILE)
    if not sp then
        -- Fall back to individual files
        config.load_volumes()
        config.load_window_settings()
        return
    end
    local data = read_settings("config", sp)
    if not data then
        config.load_volumes()
        config.load_window_settings()
        return
    end
    if data then
        if not validate_types(data) then return end
        config.bgm_volume    = tonumber(data.bgm_volume)    or config.bgm_volume
        config.voice_volume  = tonumber(data.voice_volume)  or config.voice_volume
        config.se_volume     = tonumber(data.se_volume)     or config.se_volume
        config.thumbnail_quality = tonumber(data.thumbnail_quality) or config.thumbnail_quality
        config.thumbnail_format  = data.thumbnail_format or config.thumbnail_format
        config.window_width  = tonumber(data.window_width)  or config.window_width
        config.window_height = tonumber(data.window_height) or config.window_height
        config.fullscreen    = data.fullscreen
        config.vsync         = data.vsync
        config.window_title  = data.window_title or config.window_title
        print(string.format("[config] Loaded unified config: %dx%d, bgm=%.2f",
            config.window_width, config.window_height, config.bgm_volume))
    end
end

--- Save all settings to settings/config.lua
function config.save_all()
    if save_player then
        local values = window_values()
        values.bgm_volume = config.bgm_volume
        values.voice_volume = config.voice_volume
        values.se_volume = config.se_volume
        return save_player("config", values)
    end
    ensure_dir("settings/")
    local sp = safe_path(config._MAIN_CONFIG_FILE)
    if not sp then return false end
    local f, err = io.open(sp, "w")
    if not f then
        print("[config] Cannot write main config: " .. tostring(err))
        return false
    end
    f:write(string.format(
        "return {\n" ..
        "  bgm_volume    = %.2f,\n" ..
        "  voice_volume  = %.2f,\n" ..
        "  se_volume     = %.2f,\n" ..
        "  window_width  = %d,\n" ..
        "  window_height = %d,\n" ..
        "  fullscreen    = %s,\n" ..
        "  vsync         = %s,\n" ..
        "  thumbnail_quality = %d,\n" ..
        "  thumbnail_format  = %q,\n" ..
        "  window_title  = %q,\n" ..
        "}\n",
        config.bgm_volume, config.voice_volume, config.se_volume,
        config.window_width, config.window_height,
        tostring(config.fullscreen), tostring(config.vsync),
        config.thumbnail_quality,
        config.thumbnail_format,
        config.window_title or "Caesura"
    ))
    f:close()
    print("[config] Saved unified config.")
    return true
end

-- �T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T
-- Apply: create unified backend via factory, store in registry
-- �T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T�T

config._applied = false

local function apply()
    if config._applied then
        print("[config] Already applied, skipping.")
        return
    end
    local BackendFactory = require("backend_factory")

    local backend = BackendFactory.create({
        render   = config.render_backend,
        audio    = config.audio_backend,
        platform = config.platform_backend,
    })

    -- Validate
    local renderOk   = backend.render("ping")
    local audioOk    = backend.audio("ping")
    local platformOk = backend.platform("ping")

    if not (renderOk and audioOk and platformOk) then
        error("[config] Backend validation failed!")
    end

    -- Store validated backend as global singleton
    rawset(_G, "_CAESURA_BACKEND", backend)
    config._applied = true

    -- Load persisted settings from files, then apply
    config.load_all()
    backend.audio("set_bus_volume", "bgm",   config.bgm_volume)
    backend.audio("set_bus_volume", "voice", config.voice_volume)
    backend.audio("set_bus_volume", "se",    config.se_volume)

        -- Initialize particle system
    pcall(function()
        VFX.particles_init()
        print("[config] Particle system initialized.")
    end)

	print(string.format(
        "[config] Backends ready: render=%s audio=%s platform=%s",
        backend.render("name"), backend.audio("name"), backend.platform("name")
    ))

    -- Apply persisted window settings (post-init resize)
    if DevCore and DevCore.set_resolution then
        local ok = DevCore.set_resolution(config.window_width, config.window_height)
        if ok then
            print(string.format("[config] Resolution applied: %dx%d", config.window_width, config.window_height))
        end
    end
    if config.fullscreen and DevCore and DevCore.set_fullscreen then
        DevCore.set_fullscreen(config.fullscreen)
    end
end

apply()
return config
