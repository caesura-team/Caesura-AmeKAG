-- One fresh process per route. The only substitutes are device and slot I/O.
-- The scheduler, scene, save/load, button hit-testing and displayed text are real.
local scripts, story, index = arg[1], arg[2], tonumber(arg[3])
package.path = scripts .. "/?.lua;" .. scripts .. "/?/init.lua;" .. package.path
local json = require("capability_json")
local reads, writes = 0, 0
local slot_path = "slot73.json"
-- The CLI JSON writer requires explicit array markers. Mark only a detached,
-- validated value copy so the live scene keeps its own tables.
local function tag_arrays(value)
    if type(value) == "table" then
        if value[1] ~= nil then json.array(value) end
        for _, child in pairs(value) do tag_arrays(child) end
    end
    return value
end
local function accepted() return true end
local function idle() return false end
local textures = {}
local function materialize(source)
    textures[#textures + 1] = source
    return #textures
end
local function prepare_image(path)
    return {kind = "asset", path = path}
end
local function image_size(source)
    local file = assert(io.open(story:match("^(.*%/)") .. source.path, "rb"))
    local header = assert(file:read(24))
    assert(file:close())
    local w, h = string.unpack(">I4I4", header, 17)
    return w, h
end
_G.Render = {
    load_texture = function(path) return materialize(prepare_image(path)) end,
    is_valid_handle = function(kind, id) return kind == 0 and textures[id] ~= nil end,
    destroy_texture = function(id) textures[id] = nil end,
    create_viewport = function() return 1 end,
}
_G.Restore = {
    describe_texture = function(id) return textures[id] end,
    prepare_image = prepare_image, image_info = image_size,
    discard_image = accepted, materialize_image = materialize,
}
_G.KAG = {
    clear_text = accepted,
    play_bgm = accepted, play_se = accepted, play_voice = accepted,
    stop_bgm = accepted, stop_se = accepted, stop_voice = accepted,
    is_voice_playing = idle, is_bgm_playing = idle,
    save_game = function(slot, state)
        writes = writes + 1
        assert(slot == 73 and index == 1 and writes == 1, "unexpected save")
        local file = assert(io.open(slot_path, "wb"))
        local snapshot = require("kag.save_state").copy(state)
        local encoded = assert(json.encode(tag_arrays(snapshot)))
        assert(file:write(encoded))
        assert(file:close())
        return true
    end,
    load_game = function(slot)
        reads = reads + 1
        assert(slot == 73 and reads == 1, "unexpected load")
        local file = io.open(slot_path, "rb")
        if not file then return nil, "empty slot" end
        local state = assert(json.decode(file:read("*a")))
        assert(file:close())
        return state, {slot = slot}
    end,
}

local runner = require("kag_runner")
local text = require("kag.text_scene")
_G._KAG_onClick = runner.on_click
assert(runner.start(story))
local choices, pages, ending = 0, 0, nil
for _ = 1, 5000 do
    local _, reason = runner.update(0.05)
    local ctx = runner.get_ctx()
    if reason == "ended" then
        assert(reads == 1 and writes == 2 - index)
        assert(choices == 1 and ending, "did not complete the selected route")
        print("ENDING " .. ending)
        return
    elseif not ctx then
        error("route " .. index .. " lost its context: " .. tostring(reason))
    elseif ctx._choiceMode then
        assert(#ctx._choiceButtonsActive == 2 and choices == 0)
        if index == 1 then
            assert(pages > 0 and ctx.tf.save_result == "ok", tostring(ctx.tf.save_error))
        else
            assert(pages == 0 and ctx.tf.load_result == "ok", tostring(ctx.tf.load_error))
        end
        local button = ctx._choiceButtonsActive[index]
        print("CHOICE " .. button.text)
        _G._GAME_MOUSE_X, _G._GAME_MOUSE_Y = -1, button.y
        _G._KAG_onClick()
        assert(ctx._choiceMode, "outside click selected a branch")
        _G._GAME_MOUSE_X = 75
        _G._KAG_onClick()
        assert(not ctx._choiceMode, "button edge click missed")
        choices = choices + 1
    elseif ctx.waiting_input then
        pages = pages + 1
        if choices == 1 then
            local draws = {}
            for _, draw in ipairs(text.get_state(ctx).draws) do
                if draw.text then draws[#draws + 1] = draw.text end
            end
            ending = table.concat(draws)
        end
        runner.on_click()
    end
end
error("route did not finish")
