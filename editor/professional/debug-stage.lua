-- Isolated Studio preview only. Every successful [csp] publishes a new
-- source identity, even when it replaces a character with the same image.
-- Keep these associations out of the player's save and snapshot formats.
local stage = {}
local layers = require("layers")
local viewport = require("viewport")
local placements = setmetatable({}, {__mode="k"})
-- The engine owns image extents, including natural-size [csp] sprites.
-- Do not replace its draw submission path in an authoring session.
local coordinates = {"x", "y", "z"}
local function detached(origin)
    return {
        scene=origin.scene, index=origin.index, placementScene=origin.placementScene,
        placementIndex=origin.placementIndex, placementCommand=origin.placementCommand,
        baseX=origin.baseX, baseY=origin.baseY, baseZ=origin.baseZ,
        x=origin.x, y=origin.y, z=origin.z, blocked=origin.blocked,
    }
end

local function drifted(node, item)
    return item.blocked or item.x ~= node.x or item.y ~= node.y or item.z ~= node.z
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
    placements[node] = {
        owner=ctx, texture=texture, scene=ctx.current_scene, index=origins[token],
        placementScene=ctx.current_scene, placementIndex=origins[token], placementCommand="csp",
        blocked=ctx._executing_command ~= "csp" or coroutine.running() ~= ctx.co,
        baseX=node.x, baseY=node.y, baseZ=node.z, x=node.x, y=node.y, z=node.z,
    }
end

-- A move can come from a different scene or branch. Only an executed [csl]
-- is an authored replacement for both axes. A tween or layout adjustment
-- invalidates the previous position even if the numbers happen to match.
local move, set_z = layers.move_layer, layers.set_z
function layers.move_layer(node, x, y)
    move(node, x, y)
    local item = placements[node]
    if not item then return end
    local ctx = item.owner
    if ctx._executing_command == "csl" and not ctx._kag_debug_paused and coroutine.running() == ctx.co
        and x ~= nil and y ~= nil then
        item.placementScene = ctx.current_scene
        item.placementIndex = origins[ctx.tokens[ctx._executing_index]]
        item.placementCommand = "csl"
        item.baseX, item.baseY, item.x, item.y = node.x, node.y, node.x, node.y
        item.blocked = not item.placementIndex or item.z ~= node.z
    else
        item.blocked = true
    end
end

function layers.set_z(node, z)
    set_z(node, z)
    if placements[node] then placements[node].blocked = true end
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
            if origin then sources[layer] = detached(origin) end
        end
    end
    return sources
end

function stage.restore(ctx, sources)
    for layer, origin in pairs(sources) do
        local node = layers.find(layer) or layers.get(layer)
        if node and node.tex and node.tex ~= 0 then
            local item = detached(origin)
            item.owner, item.texture = ctx, node.tex
            placements[node] = item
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
    local order = {}
    for index, node in ipairs(layers.get_root().children or {}) do order[node] = index end
    for layer in next, ctx.characters or {} do
        if type(layer) == "string" then
            local node, character, origin = actor(ctx, layer)
            if node then
                local x, y = world(node)
                local blocked, mirrored
                if preview.transform then blocked, mirrored = preview.transform(node) end
                local changed = json.array()
                if origin.x ~= origin.baseX then changed[#changed+1] = "x" end
                if origin.y ~= origin.baseY then changed[#changed+1] = "y" end
                if origin.z ~= origin.baseZ then changed[#changed+1] = "z" end
                actors[#actors+1] = {
                    name=character.chara, file=character.file, layer=layer,
                    x=x, y=y, z=node.z or 0, opacity=node.opacity or 255,
                    visible=node.visible == true, editable=not blocked and editable(ctx, node),
                    mirrored=mirrored, drawOrder=order[node],
                    scene=origin.scene, index=origin.index,
                    placementScene=origin.placementScene, placementIndex=origin.placementIndex,
                    placementX=origin.baseX, placementY=origin.baseY, placementZ=origin.baseZ,
                    placementCommand=origin.placementCommand, changed=changed,
                    placementBlocked=blocked ~= nil or drifted(node, origin) or x ~= node.x or y ~= node.y
                        or not origin.index or not origin.placementIndex,
                    w=node.w and node.w > 0 and node.w or node.natural_w,
                    h=node.h and node.h > 0 and node.h or node.natural_h,
                }
            end
        end
    end
    table.sort(actors, function(a, b)
        if a.drawOrder and b.drawOrder then return a.drawOrder < b.drawOrder end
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
    local node, _, origin = actor(ctx, update.layer)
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
    if drifted(node, origin) then origin.blocked = true end
    if update.x or update.y then move(node, update.x, update.y) end
    if update.z then set_z(node, update.z) end
    for _, key in ipairs(coordinates) do
        if update[key] ~= nil then origin[key] = update[key] end
    end
    if update.opacity then layers.set_layer_opacity(node, update.opacity) end
    if update.visible ~= nil then layers.set_layer_visible(node, update.visible) end
    return true
end

return stage
