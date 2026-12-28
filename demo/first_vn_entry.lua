-- Caesura (AmeKAG) — First-VN E2E Entry Point (kag_runner + full render loop)
local kag_runner = require("kag_runner")
local layers = require("layers")

local function file_exists(path)
    local f = io.open(path, "r")
    if f then f:close(); return true end
    return false
end

local demo_path = nil
for _, folder in ipairs({"first_vn", "demo/first_vn", "tests/projects/first_vn", "../tests/projects/first_vn"}) do
    local chapter, legacy = folder .. "/story.Ksn", folder .. "/story.ks"
    if file_exists(chapter) then demo_path = chapter; break end
    if file_exists(legacy) then demo_path = legacy; break end
end

if not demo_path then
    print("[FirstVN] FATAL: Cannot find first_vn/story.Ksn or legacy story.ks")
    return
end

print("[FirstVN] Loading: " .. demo_path)
local started = kag_runner.start(demo_path)
if not started then
    print("[FirstVN] FATAL: Failed to start story")
    return
end

-- History overlay coroutine: HistoryUI.show yields once per frame, so the
-- wrapper must be resumed every frame until it finishes (a single resume
-- would render one frame then freeze with ctx.input_focus stuck on
-- "history", deadlocking clicks/skip/auto).
local history_co = nil
local _toast = pcall(require, "toast") and require("toast") or nil

-- Ctrl hold-to-skip: D9.6 dispatches _KAG_onCtrlDown/Up from Engine.cpp
-- (key-repeat guarded); wire them so Ctrl skips while held and releases
-- restore the previous skip mode -- standard VN hold-skip behavior.
local _prevSkipMode = nil

function _KAG_onCtrlDown()
    local ctx = _G._CAESURA_CTX
    if not ctx then return end
    if _prevSkipMode == nil then _prevSkipMode = ctx.skip_mode end
    ctx.skip_mode = true
end

function _KAG_onCtrlUp()
    local ctx = _G._CAESURA_CTX
    if not ctx then return end
    ctx.skip_mode = _prevSkipMode
    _prevSkipMode = nil
end

function engine_update(dt)
    -- H key: open the backlog overlay ([history] command).
    if _G._GAME_KEY_H then
        _G._GAME_KEY_H = false
        local ctx = _G._CAESURA_CTX
        if ctx and ctx.input_focus ~= "history" and not history_co then
            history_co = coroutine.create(function()
                require("kag.commands.system").history(ctx, {})
            end)
        end
    end
    if history_co then
        local ok, err = coroutine.resume(history_co)
        if not ok then
            print("[History] overlay error: " .. tostring(err))
            history_co = nil
            -- The overlay may have set input_focus="history" before dying;
            -- reset it or clicks/H re-open stay deadlocked (soft-lock).
            local ctx = _G._CAESURA_CTX
            if ctx then
                ctx.input_focus = "kag"
                pcall(function()
                    require("history_ui")._hideAll(ctx)
                end)
            end
        elseif coroutine.status(history_co) == "dead" then
            history_co = nil
        end
    end
    -- V key: replay the current line's voice (backlog latest entry).
    if _G._GAME_KEY_V then
        _G._GAME_KEY_V = false
        local ctx = _G._CAESURA_CTX
        if ctx and ctx.input_focus ~= "history" and ctx.backlog and ctx.backlog[1] then
            local e = ctx.backlog[1]
            local v = e.voice
            if type(v) == "string" and #v > 0
                and not v:find("..", 1, true)
                and (v:match("%.ogg$") or v:match("%.wav$")) then
                pcall(function() backend.audio_play("voice", v) end)
            end
        end
    end
    -- A key: toggle auto mode in-game (Ren'Py-style quick toggle).
    if _G._GAME_KEY_A == true then
        _G._GAME_KEY_A = false
        local ctx = _G._CAESURA_CTX
        if ctx then
            ctx.auto_mode = not ctx.auto_mode
            if _toast then
                pcall(function() _toast.show(ctx.auto_mode and "Auto ON" or "Auto OFF") end)
            end
        end
    end
    if _toast then
        pcall(function() _toast.update(dt or 0.016) end)
    end
    kag_runner.update(dt or 0.016)
end

function engine_render()
    layers.render()
    kag_runner.render()
end

function _KAG_onClick()
    kag_runner.on_click()
end

print("[FirstVN] Ready. First-VN E2E project is the user-creation-flow fixture.")
