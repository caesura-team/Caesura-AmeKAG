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
        origin = origin, texture = texture, context = ctx, x = node.x, y = node.y, z = node.z,
        layer = tostring(node.tag or node.name or node.id),
    } or nil
end

-- No alpha mask is available to Studio. Only publish a picking rectangle
-- when the native submission has an untransformed, unclipped image.
function module.transform(node)
    local sx, sy = node.scale or node.scaleX or 1, node.scale or node.scaleY or 1
    if sx < 0 or sy < 0 then return "镜像立绘请在剧本中调整", true end
    if sx ~= 1 or sy ~= 1 or (node.rotation or 0) ~= 0 or (node.clipW or 0) > 0 or (node.clipH or 0) > 0 then
        return "当前图层有缩放、旋转或裁剪，请在剧本中调整"
    end
    if node.pos_x ~= nil or node.pos_y ~= nil or (node.quake and node.quake.active)
        or (node.shake and node.shake.active) or (node.fade and node.fade.active) then
        return "当前图层的位置或透明度正在变化"
    end
end

function module.snapshot(ctx)
    local layers = require("layers")
    local json = require("capability_json")
    local anchors = json.array()
    if ctx then
        -- Root children are in native draw order, including equal z values.
        local root = layers.get_root()
        for _, node in ipairs(root.children or {}) do
            local item = placements[node]
            local character = item and ctx.characters and rawget(ctx.characters, item.layer)
            if character and item.context == ctx and item.origin.path == ctx.current_scene and
                node.parent == root and node.tex == item.texture and node.character_image then
                local rect = layers.get_world_rect(node)
                local blocked, mirrored = module.transform(node)
                if not blocked and (node.x ~= item.x or node.y ~= item.y or node.z ~= item.z or
                    rect.x ~= item.x or rect.y ~= item.y) then blocked = "来源指令已被其他指令覆盖" end
                anchors[#anchors + 1] = {
                    tokenIndex = item.origin.index, x = rect.x, y = rect.y, z = node.z or 0,
                    name = character.chara, layer = item.layer, visible = node.visible == true,
                    opacity = node.opacity or 255, blocked = blocked, mirrored = mirrored,
                    w = not blocked and rect.w or nil, h = not blocked and rect.h or nil,
                }
            end
        end
    end
    return anchors
end

package.loaded.studio_preview_layers = module
return module
