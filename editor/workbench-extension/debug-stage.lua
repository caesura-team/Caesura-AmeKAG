-- Isolated Studio preview only. Every successful [csp] publishes a new
-- source identity, even when it replaces a character with the same image.
-- Keep these associations out of the player's save and snapshot formats.
local stage = {}
local layers = require("layers")
local viewport = require("viewport")
local placements = setmetatable({}, {__mode="k"})
local views = setmetatable({}, {__mode="v"})
local sizes = {}

-- A freshly created [csp] layer has zero dimensions. Keep its logical
-- size untouched: setting w/h allocates an RTT, which survives [csd] and
-- then prevents the native rollback path from recording the cleared layer.
local function track(node, item)
    placements[node] = item
    if (node.w or 0) ~= 0 or (node.h or 0) ~= 0 or not node.view_id then return end
    local source = Restore.describe_texture(item.texture)
    if not source or source.kind ~= "asset" then return end
    local size = sizes[source.path]
    if not size then
        local ticket = Restore.prepare_image(source.path)
        if not ticket then return end
        local w, h = Restore.image_info(ticket)
        Restore.discard_image(ticket)
        if not w or not h then return end
        size = {w=w, h=h}
        sizes[source.path] = size
    end
    item.size = size
    views[node.view_id] = node
end

-- Match the existing layers.render flat batch. Only fill a zero-size
-- draw for the exact tracked node and texture, never another image which
-- reuses the same view after [csd], a transition or rollback.
local backend = require("backend")
local submit = backend.submit_batch
function backend.submit_batch(batch)
    for index = 1, batch[1] do
        local base = 1 + (index - 1) * 16
        local node = views[batch[base+1]]
        local item = node and placements[node]
        if item and item.size and node.view_id == batch[base+1]
            and item.texture == batch[base+2] and node.tex == item.texture
            and batch[base+6] == 0 and batch[base+7] == 0 then
            batch[base+6], batch[base+7] = item.size.w, item.size.h
        end
    end
    return submit(batch)
end

-- Setting a non-character image on an existing character layer invalidates
-- its provenance even when the texture cache returns exactly the same ID.
-- A subsequent [csp] re-establishes the association in preview.place.
local set_image = layers.set_layer_image
function layers.set_layer_image(node, ...)
    if node then placements[node] = nil end
    return set_image(node, ...)
end

local place = preview.place
function preview.place(ctx, node, texture)
    place(ctx, node, texture)
    local token = ctx.tokens and ctx.tokens[ctx._executing_index]
    track(node, {
        owner=ctx, texture=texture, scene=ctx.current_scene, index=origins[token],
    })
end

local function actor(ctx, layer)
    local character = ctx.characters and rawget(ctx.characters, layer)
    if type(character) ~= "table" then return end
    local node = layers.find(layer) or layers.get(layer)
    if not node or not node.tex or node.tex == 0 then return end
    local origin = placements[node]
    if not origin or origin.owner ~= ctx or origin.texture ~= node.tex then return end
    return node, character, origin
end

-- Native rollback installs a new layer tree and fresh texture IDs. Only
-- source coordinates cross this boundary, never a handle or node reference.
function stage.capture(ctx)
    local sources = {}
    for layer in next, ctx.characters or {} do
        if type(layer) == "string" then
            local _, _, origin = actor(ctx, layer)
            if origin then sources[layer] = {scene=origin.scene, index=origin.index} end
        end
    end
    return sources
end

function stage.restore(ctx, sources)
    for layer, origin in pairs(sources) do
        local node = layers.find(layer) or layers.get(layer)
        if node and node.tex and node.tex ~= 0 then
            track(node, {
                owner=ctx, texture=node.tex, scene=origin.scene, index=origin.index,
            })
        end
    end
end

local function editable(ctx, node)
    return ctx._session_active == true and ctx._kag_debug_paused == true
        and not ctx._pendingRestore and not ctx._pendingRollback and not ctx._pending_transition
        and node.parent == layers.get_root() and node.pos_x == nil and node.pos_y == nil
        and not (node.quake and node.quake.active) and not (node.shake and node.shake.active)
        and not (node.fade and node.fade.active)
end

-- Match layers.render's effective coordinates. A [position] override
-- takes precedence over [csp] coordinates; such layers remain read-only.
local function world(node)
    local x, y = 0, 0
    while node do
        x = x + (node.pos_x or node.x or 0)
        y = y + (node.pos_y or node.y or 0)
        for _, effect in ipairs({"quake", "shake"}) do
            local state = node[effect]
            if state and state.active then
                x, y = x + (state.offset_x or 0), y + (state.offset_y or 0)
            end
        end
        node = node.parent
    end
    return x, y
end

function stage.read()
    local ctx = assert(runner.get_ctx())
    local position = ctx._executing_index or ctx.token_index
    local token = ctx.tokens[position]
    local width, height = viewport.wh()
    local actors = json.array()
    for layer in next, ctx.characters or {} do
        if type(layer) == "string" then
            local node, character, origin = actor(ctx, layer)
            if node then
                local x, y = world(node)
                actors[#actors+1] = {
                    name=character.chara, file=character.file, layer=layer,
                    x=x, y=y, z=node.z or 0, opacity=node.opacity or 255,
                    visible=node.visible == true, editable=editable(ctx, node),
                    naturalSize=origin.size ~= nil and node.w == 0 and node.h == 0,
                    scene=origin.scene, index=origin.index,
                    w=node.w and node.w > 0 and node.w or origin.size and origin.size.w,
                    h=node.h and node.h > 0 and node.h or origin.size and origin.size.h,
                }
            end
        end
    end
    table.sort(actors, function(a, b)
        if a.z == b.z then return a.layer < b.layer end
        return a.z < b.z
    end)
    return assert(json.encode({
        scene=ctx.current_scene, index=origins[token] or 0,
        command=ctx._executing_command or (token and token[1]) or "input",
        width=width, height=height, actors=actors,
    }))
end

local limits = {x={-16384,16384}, y={-16384,16384}, z={-999,999}, opacity={0,255}}
function stage.edit(payload)
    local update = assert(json.decode(payload))
    assert(type(update) == "table" and type(update.layer) == "string", "Select a KAG character layer.")
    local ctx = assert(runner.get_ctx())
    local node = actor(ctx, update.layer)
    assert(node and editable(ctx, node), "Select an editable character in a paused scene.")
    local changed = false
    for key, value in pairs(update) do
        if key ~= "layer" then
            local range = limits[key]
            if key == "visible" then
                assert(type(value) == "boolean", "Expected a visibility flag.")
            else
                assert(range and type(value) == "number" and value % 1 == 0
                    and value >= range[1] and value <= range[2], "Invalid character property.")
            end
            changed = true
        end
    end
    assert(changed, "No character property to change.")
    -- All fields were checked before touching any part of the scene.
    if update.x or update.y then layers.move_layer(node, update.x, update.y) end
    if update.z then layers.set_z(node, update.z) end
    if update.opacity then layers.set_layer_opacity(node, update.opacity) end
    if update.visible ~= nil then layers.set_layer_visible(node, update.visible) end
    return true
end

return stage
