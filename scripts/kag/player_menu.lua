-- Native packaged-player controller. It never resumes a scene or replaces
-- its owner inside an overlay coroutine. The runner commits the returned
-- navigation request once the page's resources have been released.
local ui=require("kag.ui_theme")
local title=require("title_menu")
local saves=require("kag.commands.save")
local slots=require("saveload_menu")
local M={}

local captions={
    title={"标题","Title","タイトル"}, start={"开始游戏","New game","最初から"},
    resume={"继续阅读","Resume","戻る"}, quick={"快捷菜单","Quick menu","クイックメニュー"},
    continue={"继续","Continue","続きから"}, settings={"设置","Settings","設定"},
    history={"历史","History","履歴"}, save={"存档","Save","セーブ"}, load={"读档","Load","ロード"},
    endings={"结局回忆","Endings","回想"}, cg={"CG 鉴赏","Gallery","CG 鑑賞"},
    music={"音乐鉴赏","Music","音楽鑑賞"}, chapters={"章节选择","Chapters","章選択"},
    back={"返回","Back","戻る"},
    save_failed={"未能保存，请重试","Save failed. Try again.","保存できませんでした"},
    load_failed={"无法读取此存档，请另选","Load failed. Choose a different slot.","読み込めませんでした"},
    scene_failed={"章节不可用","Scene unavailable","章が見つかりません"},
}
local function word(id)
    return ui.caption(table.unpack(captions[id]))
end

local function safe_scene(ctx,path)
    if type(path)~="string" or path:find("[\\:%c]") or path:find("//",1,true)
        or not saves._safeScenePath(path) then return false end
    return path==ctx._theme_entry or path:match("^assets/script/")~=nil
end

local function destinations(ctx,endings)
    local rows={}
    local function add(path,name)
        if safe_scene(ctx,path) then
            rows[#rows+1]={label=name or path:match("([^/]+)%.[^.]+$"),action="play",value=path}
        end
    end
    if endings then
        for _,entry in ipairs(ui.endings(ctx)) do add(entry.scene,entry.name) end
    else
        for _,path in ipairs(ui.chapters(ctx)) do add(path) end
    end
    return rows
end

local function latest_slot()
    if type(KAG)~="table" or type(KAG.list_saves)~="function" then return end
    local ok,list=pcall(KAG.list_saves)
    local latest
    for _,slot in ipairs(ok and type(list)=="table" and list or {}) do
        if type(slot)=="table" and type(slot.slot)=="number" and slot.slot%1==0 and slot.slot>=-2 and slot.slot<=99
            and type(slot.timestamp)=="number" and (not latest or slot.timestamp>latest.timestamp) then
            latest=slot
        end
    end
    return latest and latest.slot
end

local function message(ctx,text)
    title.show(ctx,{heading=text,rows={{label=word("back"),action="back"}},dismiss=true})
end

function M.open(ctx,opening)
    ctx._system_co=coroutine.create(function()
        local home=opening
        while true do
            local rows={}
            local function item(key,disabled)
                rows[#rows+1]={action=key,label=word(key),disabled=disabled}
            end
            local latest=latest_slot()
            local chapters=destinations(ctx,false)
            local endings=destinations(ctx,true)
            local images=ui.media(ctx.unlockedCG,"cg")
            local tracks=ui.media(ctx.unlockedMusic,"music")
            if home then
                item("start")
                item("continue",latest==nil)
            else
                item("resume")
                item("history",#ctx.backlog==0)
                item("save",ctx._choiceMode or ctx._inputMode)
            end
            item("load",latest==nil)
            item("settings")
            item("endings",#endings==0)
            item("cg",#images==0)
            item("music",#tracks==0)
            item("chapters",#chapters==0)
            if home then
                if not opening then item("resume") end
            else item("title") end
            local heading=home and (ctx.ui_theme.title~="" and ctx.ui_theme.title or word("title")) or word("quick")
            local action=title.show(ctx,{rows=rows,heading=heading,art=home,dismiss=not opening})
            if not action or action=="resume" then return end
            if action=="title" then home=true
            elseif action=="settings" then require("settings").show(ctx,true)
            elseif action=="history" then
                -- A reader can scroll and replay voices here. Arbitrary
                -- saved history positions are not chapter restart actions.
                require("history_ui").show(ctx,true)
            elseif action=="cg" then require("gallery").show(ctx,nil,images)
            elseif action=="music" then require("music_room").show(ctx,tracks)
            elseif action=="chapters" or action=="endings" then
                local items=action=="chapters" and chapters or endings
                items[#items+1]={label=word("back"),action="back"}
                local key,path=title.show(ctx,{heading=word(action),rows=items,dismiss=true})
                if key=="play" and safe_scene(ctx,path) then return "start",path end
            elseif action=="save" then
                local chosen=slots.show(ctx,"save")
                if chosen then
                    if saves.save(ctx,{slot=chosen.slot}) then return end
                    message(ctx,word("save_failed"))
                end
            elseif action=="load" or action=="continue" then
                local chosen=action=="continue" and {slot=latest} or slots.show(ctx,"load",true)
                if chosen then
                    local prepared=saves.prepare_load({slot=chosen.slot})
                    if prepared then return "load",prepared end
                    message(ctx,word("load_failed"))
                end
            elseif action=="start" then return "start",ctx._theme_entry end
        end
    end)
end

function M.active(ctx)
    return ctx and ctx.ui_theme and ctx.ui_theme.systemMenu and ctx._theme_entry and
        rawget(_G,"CAESURA_STORY_PATH")==ctx._theme_entry and not package.loaded.studio_preview_layers
end

function M.available(ctx)
    return ctx.waiting_input and not ctx._inputMode and not ctx._gesture_history_co
        and not ctx._settingsActive and not ctx._system_co and not ctx._kag_debug_paused
        and (not ctx.input_focus or ctx.input_focus=="kag")
end

function M.shortcut(ctx,click)
    if not M.active(ctx) or not M.available(ctx) then return false end
    local layout=ui.current(ctx)
    local w,h=math.min(layout.width,200),44
    local x,y=layout.width-w,0
    -- Leave authored hit boxes intact. Esc stays available if the author
    -- has deliberately placed a choice over the shortcut.
    for _,choice in ipairs(ctx._choiceButtonsActive or {}) do
        if choice.y<y+h and choice.x+choice.w>x then return false end
    end
    if click then
        local px,py=_G._GAME_MOUSE_X,_G._GAME_MOUSE_Y
        if type(px)~="number" or type(py)~="number" or px<x or px>=x+w or py<y or py>=y+h then return false end
        M.open(ctx,false)
        return true
    end
    local draw=require("backend").render_text
    local text=word("quick").." · Esc"
    draw(text,x+9,y+9,0,0,0,235,0.8,true)
    draw(text,x+8,y+8,255,255,255,255,0.8,true)
end

function M.update(ctx,runner)
    local co=ctx._system_co
    local ok,action,value=coroutine.resume(co)
    if ok and coroutine.status(co)~="dead" then return true,"menu" end
    ctx._system_co=nil
    if not ok then
        coroutine.close(co)
        print("[Player menu] "..tostring(action))
        return false,"menu-error"
    end
    if action=="load" then return runner.restore_candidate(ctx,value) end
    if action=="start" then
        local started,reason=runner.start(value,{replace=true,project_entry=ctx._theme_entry,
            from_menu=true,playback_settings=ctx.settingsValues})
        if not started and runner.get_ctx()==ctx then
            M.open(ctx,ctx._opening_title==true)
            print("[Player menu] "..word("scene_failed"))
        end
        return started,reason
    end
    return true,"menu-closed"
end

return M
