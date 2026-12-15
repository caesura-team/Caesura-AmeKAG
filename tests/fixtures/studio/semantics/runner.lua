-- Run the real scheduler and save/restore handlers against isolated chapters.
-- Only the platform bindings and slot storage are in memory.
package.path = arg[1] .. "/scripts/?.lua;" .. arg[1] .. "/scripts/?/init.lua"
local json = require("capability_json")
local function platform(fields)
    return setmetatable(fields or {}, {__index=function() return function() return true end end})
end
local function copy(value)
    if type(value) ~= "table" then return value end
    local out = {}
    for key, child in pairs(value) do out[key] = copy(child) end
    return out
end
local slots = {}
KAG = platform({
    save_game=function(key, state) slots[key]=copy(state); return true end,
    load_game=function(key) return copy(slots[key]), {slot=key} end,
    is_voice_playing=function() return false end,
    is_bgm_playing=function() return false end,
    get_active_voices=function() return 0 end,
})
Engine, Render, DevCore = platform(), platform(), platform()
backend = platform({get_resolution=function() return 1280, 720 end})

local opened = json.array()
local main, other = "assets/script/main.ks", "assets/script/route.ks"
if arg[2] == "web" or arg[2] == "legacy" then
    -- The Web bridge replaces package.loaded.flow completely. Supply only
    -- its declared functions and require the same strict script identifiers.
    local chapters = assert(json.decode(io.read("a")))
    local function prepare(path)
        if not chapters[path] then return nil, "not in bundle" end
        local compiler = require("kag.compiler")
        local parsed = require("tokenizer").parse(chapters[path])
        local bundle = assert(compiler.serialize(compiler.compile(parsed)))
        if arg[2] == "legacy" then
            for _, meta in pairs(bundle.flow) do meta.qualified = nil end
        end
        local tokens = assert(compiler.deserialize(bundle))
        return {tokens=tokens, labels=tokens._compiled.labels, path=path}
    end
    package.loaded.flow = {
        prepare_scene=prepare, load_scene=prepare,
        is_restore_scene=function(path) return chapters[path] ~= nil end,
    }
end
local flow = require("flow")
local read_scene = flow.load_scene
function flow.load_scene(path, ...)
    opened[#opened+1] = path
    return read_scene(path, ...)
end
local runner = require("kag_runner")
local save = require("kag.commands.save")
assert(runner.start(main))
local initial = assert(runner.get_ctx())
local layers, labels, history = initial.layers, initial.labelMap, initial.backlog
local output = {opened=opened}
local function finish()
    for _ = 1, 90 do
        local ctx = runner.get_ctx()
        if not ctx._session_active then return ctx end
        if ctx._choiceMode then
            local option = ctx._choiceButtonsActive[1]
            _GAME_MOUSE_X, _GAME_MOUSE_Y = 50, option.y + option.h / 2
            _KAG_onClick()
            assert(not ctx._choiceMode)
        end
        if ctx.current_scene == other and not output.entry then
            output.entry = ctx._resume_index
            output.entered = ctx.currentScene
        end
        local _, reason = runner.update(0.016)
        if type(reason) == "string" then output.reason = reason end
    end
    error("scheduler did not finish")
end
local ctx = finish()
output.result, output.scene, output.alias = ctx.f, ctx.current_scene, ctx.currentScene
output.same_labels, output.same_layers = labels == ctx.labelMap, layers == ctx.layers
output.same_history = history == ctx.backlog
output.frames = #(ctx.call_stack or {})
output.label = ctx.labelMap and ctx.labelMap.main
if slots[4] then
    local slot = slots[4]
    output.saved = {scene=slot.scene_path, token=slot.token_index, caller=slot.call_stack[1].scene}
    assert(save.load(ctx, {slot=4}))
    local restored = finish()
    output.restored = restored.f
    output.restored_scene, output.restored_alias = restored.current_scene, restored.currentScene
end
print("STUDIO-RUNNER " .. assert(json.encode(output)))
