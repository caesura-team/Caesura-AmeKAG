-- ===========================================================================
--  saveload_menu.lua — Save/Load slot UI (KiriKiri-style, scheduler-driven)
--  Lists save slots (filled + empty), lets the player pick one to save into
--  or load from. Run via the [saveload mode=save|load] KAG command so the
--  scheduler coroutine drives the per-frame yield (never a bare resume).
-- ===========================================================================

local SaveLoad = {}
local backend = require("backend")
local layers = require("layers")
local Operation = require("kag.operation")
local i18n = require("i18n")
local draw_text = layers.queue_overlay_text or backend.render_text
local clear_text = layers.clear_overlay_text or function() end
local create_layer = layers.create_menu_layer or layers.ensure
local remove_layer = layers.remove_menu_layer or layers.remove_layer

local NUM_SLOTS = 10

local function solid(r, g, b, a)
    return backend.create_solid_texture(math.floor(r), math.floor(g), math.floor(b), math.floor(a or 255))
end

--- SaveLoad.show(ctx, mode, existingOnly) — returns {slot=, action=} or nil.
function SaveLoad.show(ctx, mode, existingOnly)
    mode = mode or "save"
    local scope <close> = Operation.start(ctx)
    local previousFocus = ctx.input_focus or "kag"
    local ok, focus = pcall(backend.get_input_focus)
    local previousBackendFocus = ok and type(focus) == "string" and focus
        or (previousFocus == "kag" and "KAG" or "GAME")
    local bg, texture, cleaned
    local function cleanup()
        if cleaned then return end
        cleaned = true
        clear_text()
        if bg then
            bg.visible, bg.texture = false, nil
            pcall(remove_layer, bg)
        end
        if texture then pcall(backend.destroy_texture, texture) end
        if ctx.input_focus == "saveload" then
            ctx.input_focus = previousFocus
            for _, key in ipairs({"UP", "DOWN", "ENTER", "ESC", "BACKSPACE"}) do
                _G["_GAME_KEY_" .. key] = false
            end
            pcall(backend.set_input_focus, previousBackendFocus)
        end
    end
    local function finish(result)
        cleanup()
        scope:complete()
        return result
    end
    scope.token:register(cleanup)
    ctx.input_focus = "saveload"
    backend.set_input_focus("GAME")

    bg = create_layer(ctx, "_saveload_bg", 192)
    bg.visible = true
    local vw, vh = require("viewport").wh()  -- viewported from 1280x720
    bg.x, bg.y, bg.w, bg.h = 0, 0, vw, vh
    local page = ctx.ui_theme and require("kag.ui_theme").menu(ctx,8)
    local caption=page and require("kag.ui_theme").caption
    if page then texture=page.paint(solid,"panel")
    else texture=solid(0,0,0,210) end
    bg.texture = texture

    require("kag.commands.save").listsaves(ctx, {})
    local slots = ctx.tf and ctx.tf.save_list
    -- slots is a list of {slot, desc, has_data} or similar
    local meta = {}
    if type(slots) == "table" then
        for _, s in ipairs(slots) do
            if s and s.slot then meta[s.slot] = s end
        end
    end

    local slotIds = {}
    if existingOnly then
        for slot in pairs(meta) do slotIds[#slotIds + 1] = slot end
        table.sort(slotIds)
    else
        for slot = 1, NUM_SLOTS do slotIds[slot] = slot end
    end
    local count = #slotIds
    local cursor, scroll, ITEMS = 1, 0, 8
    local pending
    while true do
        clear_text()
        local title = (mode == "save") and "Save / 保存" or "Load / 读档"
        if page then
            title=mode=="save" and caption("存档","Save","セーブ") or caption("读档","Load","ロード")
            page.draw(draw_text,pending and (caption("删除","Delete","削除").." #"..pending.slot.."? Enter / Esc") or title)
        else draw_text(title, 20, 8, 255, 200, 60, 255) end
        local y = 52
        if count == 0 then
            if page then page.draw(draw_text,caption("暂无存档","No saves","セーブデータなし"),1,false,true)
            else draw_text("No saves / 暂无存档", 40, y, 255, 255, 255, 255) end
        end
        for i = scroll + 1, math.min(scroll + ITEMS, count) do
            local slot = slotIds[i]
            local m = meta[slot]
            local label = (page and caption("存档 ","Slot ","セーブ ") or "Slot ") .. slot
            if m then
                local detail = type(m.desc) == "string" and m.desc ~= "" and m.desc or m.scene
                if type(detail) == "string" and detail ~= "" then label = label .. "  " .. detail end
            else
                label = label .. (page and caption("（空）"," (empty)","（空き）") or " (empty)")
            end
            local prefix = (i == cursor) and "> " or "  "
            local r, g, b = 255, 255, 255
            if i == cursor then r, g, b = 255, 220, 80 end
            if page then page.draw(draw_text,prefix..label,i-scroll,i==cursor,mode=="load" and not m)
            else draw_text(prefix .. label, 40, y, r, g, b, 255) end
            y = y + 52
        end
        draw_text(page and caption("Enter 确认 · Esc 取消 · Backspace 删除","Enter · Esc · Backspace: Delete",
            "Enter 決定 · Esc 戻る · Backspace 削除") or "[Up/Down] Select  [Enter] Confirm  [Esc] Cancel",
            20, vh - 30, 120, 120, 160, 255)
        coroutine.yield()
        if scope.token.cancelled then return end

        local hit=page and page.pressed()
        if pending then
            if _G._GAME_KEY_ESC then
                _G._GAME_KEY_ESC,pending=false,nil
            elseif _G._GAME_KEY_ENTER then
                _G._GAME_KEY_ENTER=false
                local ok,list=pcall(KAG.list_saves)
                for _,live in ipairs(ok and type(list)=="table" and list or {}) do
                    if live.slot==pending.slot and live.scene==pending.scene and
                            live.timestamp==pending.timestamp and live.token_index==pending.token_index then
                        local called,removed=pcall(KAG.delete_save,pending.slot)
                        if not called or not removed then print("[SaveLoad] Could not delete selected slot") end
                        return finish(nil)
                    end
                end
                print("[SaveLoad] Slot changed. Deletion cancelled.")
                return finish(nil)
            end
        elseif page and _G._GAME_KEY_BACKSPACE then
            _G._GAME_KEY_BACKSPACE=false
            local slot=slotIds[cursor]
            local current=meta[slot]
            if current and type(slot)=="number" and slot>=0 and slot<=99 and slot==math.floor(slot)
                and type(current.timestamp)=="number" and type(KAG.delete_save)=="function" then
                pending={slot=slot,timestamp=current.timestamp,scene=current.scene,token_index=current.token_index}
            end
        elseif _G._GAME_KEY_UP == true then
            _G._GAME_KEY_UP = false
            cursor = math.max(1, cursor - 1)
        elseif _G._GAME_KEY_DOWN == true then
            _G._GAME_KEY_DOWN = false
            cursor = math.min(math.max(1, count), cursor + 1)
        elseif _G._GAME_KEY_ENTER == true or hit then
            _G._GAME_KEY_ENTER = false
            if hit and hit+scroll<=count then cursor=hit+scroll end
            if (not hit or hit+scroll<=count) and slotIds[cursor] ~= nil and
                    (not page or mode~="load" or meta[slotIds[cursor]]) then
                return finish({ slot = slotIds[cursor], action = mode })
            end
        elseif _G._GAME_KEY_ESC == true then
            _G._GAME_KEY_ESC = false
            bg.visible = false
            return finish(nil)
        end
        if cursor <= scroll then scroll = cursor - 1
        elseif cursor >= scroll + ITEMS then scroll = cursor - ITEMS + 1 end
        scroll = math.max(0, math.min(count - ITEMS, scroll))
    end
end

return SaveLoad
