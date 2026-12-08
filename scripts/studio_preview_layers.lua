-- Native Studio previews track the exact token that placed a visible layer.
-- These weak maps belong to the preview VM and stay out of saves, runtime
-- snapshots, and the ordinary player startup.
local module = {}
local origins = setmetatable({}, { __mode = "k" })
local placements = setmetatable({}, { __mode = "k" })
local stop_at = tonumber(os.getenv("CAESURA_STUDIO_BREAK_TOKEN"))

function module.remember(path, tokens)
    if stop_at then
        require("kag_debug").set_breakpoint(path, stop_at)
        stop_at = nil
    end
    for i, token in ipairs(tokens) do
        origins[token] = { path = path, index = i }
    end
end

function module.place(ctx, node, texture)
    local current = ctx.tokens and ctx.tokens[ctx._executing_index]
    local origin = ctx._executing_command == "csp" and current and origins[current]
    -- Replacing a layer from an expression or a macro can invalidate a
    -- previous authored placement even when the texture handle is reused.
    placements[node] = origin and {
        origin = origin, texture = texture, context = ctx, x = node.x, y = node.y,
    } or nil
end

function module.snapshot(ctx)
    local layers = require("layers")
    local json = require("capability_json")
    local anchors = json.array()
    if ctx then
        layers.forEach(function(_, node)
            local item = placements[node]
            if item and item.context == ctx and item.origin.path == ctx.current_scene and
                node.parent == layers.get_root() and node.visible and (node.opacity or 255) > 0 and
                node.tex == item.texture and node.x == item.x and node.y == item.y and
                (node.pos_x == nil or node.pos_x == item.x) and (node.pos_y == nil or node.pos_y == item.y) then
                local x, y = layers.get_world_pos(node)
                anchors[#anchors + 1] = { tokenIndex = item.origin.index, x = x, y = y, z = node.z or 0 }
            end
        end)
        table.sort(anchors, function(a, b) return a.tokenIndex < b.tokenIndex end)
    end
    return anchors
end

package.loaded.studio_preview_layers = module
return module
