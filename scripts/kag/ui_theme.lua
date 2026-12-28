-- A closed descriptor, shared by native and Web. No Lua fragments, callbacks,
-- slot numbers, URLs or renderer handles can be supplied by an author.
local json = require("capability_json")
local scene_suffix = require("kag.compiler").scene_suffix
local Layout = require("kag.layout_math")
local Text = require("kag.text_layout")
local viewport = require("viewport")
local M = {}

local roles = {
    {id="dialog",kind="container",anchor="bottom",x=0,y=-3,w=94,h=26},
    {id="speaker",kind="text",parent="dialog",anchor="top-left",x=4,y=7,w=92,h=22},
    {id="body",kind="text",parent="dialog",anchor="top-left",x=4,y=32,w=92,h=62},
    {id="options",kind="container",anchor="center",x=0,y=-10,w=84,h=50},
    {id="button",kind="button",parent="options",anchor="center",x=0,y=0,w=100,h=100,action="choose"},
    {id="menu",kind="container",anchor="center",x=0,y=0,w=90,h=90},
    {id="image",kind="image",parent="menu",anchor="top-right",x=0,y=0,w=40,h=100,asset=""},
    {id="heading",kind="text",parent="menu",anchor="top-left",x=5,y=4,w=90,h=12},
    {id="command",kind="button",parent="menu",anchor="top-left",x=5,y=20,w=90,h=72,action="activate"},
}
local anchors = {
    ["top-left"]={0,0},top={0.5,0},["top-right"]={1,0},center={0.5,0.5},
    ["bottom-left"]={0,1},bottom={0.5,1},["bottom-right"]={1,1},
}
local defaults = {
    schema=1,panel="#152033",foreground="#f6f8fc",accent="#ffd791",muted="#acb7c7",
    opacity=224,fontSize=24,lineGap=6,scale=100,contrast=false,title="",systemMenu=false,
}
local limits = {fontSize={12,64},lineGap={0,32},scale={75,175},opacity={0,255}}
local fields = {id=true,kind=true,parent=true,anchor=true,x=true,y=true,w=true,h=true,asset=true,action=true}
local channels = {panel=true,accent=true,foreground=true,muted=true}
local function number(value,low,high)
    return type(value)=="number" and value>=low and value<=high and value==math.floor(value)
end
local function image(path)
    return type(path)=="string" and #path<=1024 and (path=="" or
        ((path:match("^assets/bg/") or path:match("^assets/fg/")) and not path:find("[\\:%c]")
         and not path:find("..",1,true) and not path:find("//",1,true)
         and (path:lower():match("%.png$") or path:lower():match("%.jpe?g$"))))
end

function M.read(raw)
    if type(raw)~="string" or #raw>32768 then return nil,"data" end
    local data = json.decode(raw)
    if not json.is_object(data) then return nil,"data" end
    if data.schema==0 then
        data.panel,data.foreground = data.background,data.color
        data.background,data.color,data.schema = nil,nil,1
    end
    if data.schema~=1 then return nil,"schema" end
    local out = {components={}}
    for key,value in pairs(defaults) do out[key]=value end
    for key,value in pairs(data) do
        if limits[key] then
            if not number(value,limits[key][1],limits[key][2]) then return nil,key end
        elseif channels[key] then
            if type(value)~="string" or not value:match("^#%x%x%x%x%x%x$") then return nil,key end
        elseif key=="title" then
            if type(value)~="string" or #value>240 or value:find("%c") then return nil,key end
        elseif key=="contrast" or key=="systemMenu" then
            if type(value)~="boolean" then return nil,key end
        elseif key=="components" then
            if not json.is_array(value) or #value>#roles then return nil,key end
        elseif key~="schema" then return nil,"unknown-field" end
        if key~="components" then out[key]=value end
    end
    if out.contrast then
        out.panel,out.foreground,out.accent,out.muted,out.opacity = "#000000","#ffffff","#ffed60","#ebebeb",255
    end
    for _,base in ipairs(roles) do
        local item={}
        for key,value in pairs(base) do item[key]=value end
        out.components[item.id]=item
    end
    local seen={}
    for i,node in ipairs(data.components or {}) do
        local where="components["..i.."]"
        if not json.is_object(node) or type(node.id)~="string" or seen[node.id] then return nil,where..".id" end
        local item=out.components[node.id]
        if not item then return nil,where..".id" end
        seen[node.id]=true
        for key,value in pairs(node) do
            if not fields[key] or ((key=="kind" or key=="action") and item[key]~=value)
                or (key=="parent" and (not out.components[value] or out.components[value].kind~="container"))
                or (key=="asset" and (item.kind~="image" or not image(value)))
                or (key=="anchor" and not anchors[value])
                or ((key=="x" or key=="y") and not number(value,-100,100))
                or ((key=="w" or key=="h") and not number(value,1,100)) then return nil,where.."."..key end
            item[key]=value
        end
    end
    for _,base in ipairs(roles) do
        local item,ancestors=out.components[base.id],{}
        while item do
            if ancestors[item.id] then return nil,"components."..item.id..".parent" end
            ancestors[item.id]=true
            item=out.components[item.parent]
        end
    end
    return out
end

function M.attach(ctx, raw)
    local theme,issue
    if raw then theme,issue=M.read(raw) end
    ctx.ui_theme,ctx.ui_theme_data,ctx.ui_theme_issue = theme,theme and raw or nil,issue
    ctx._theme_layout,ctx._theme_dialog = nil,nil
    return theme,issue
end

-- Studio appends the declaration so adding a skin does not move existing
-- command positions in a saved game or a breakpoint table.
function M.declaration(tokens)
    local depth,raw = 0,nil
    for _,token in ipairs(tokens or {}) do
        local cmd=token[1]
        if cmd=="macro" or cmd=="if" or cmd=="for" or cmd=="while" or cmd=="switch" then
            depth=depth+1
        elseif cmd=="endmacro" or cmd=="endif" or cmd=="endfor" or cmd=="endwhile" or cmd=="endswitch" then
            depth=math.max(0,depth-1)
        elseif depth==0 and cmd=="ui_theme" and type(token[2])=="table" then
            raw=token[2].data
        end
    end
    return raw
end

-- The entry is supplied by the live player, never by the slot. Its current
-- declaration governs every chapter, including removal of a previous skin.
-- Prepare the entry without running it or replacing the live scene cache.
function M.for_scene(ctx,entry,scene,prepare,saved)
    local raw=M.declaration(scene.tokens)
    if entry then
        ctx._theme_entry=entry
        if entry~=ctx.current_scene then
            local ok,source=pcall(prepare,entry)
            raw=ok and source and M.declaration(source.tokens) or nil
        end
    elseif not raw then
        -- Standalone hosts without an entry keep the legacy fallback.
        raw=saved
    end
    return M.attach(ctx,raw)
end

function M.rgb(color)
    return {r=tonumber(color:sub(2,3),16),g=tonumber(color:sub(4,5),16),b=tonumber(color:sub(6,7),16),a=255}
end

function M.caption(zh,en,ja)
    local lang=package.loaded.i18n and package.loaded.i18n.current
    if lang=="en" then return en end
    return lang=="ja" and ja or zh
end
local function round(n) return math.floor(n+0.5) end
function M.layout(theme,width,height)
    local nodes={}
    local screen={x=0,y=0,w=width,h=height}
    local function place(id)
        if nodes[id] then return nodes[id] end
        local item=theme.components[id]
        local parent=item.parent and place(item.parent) or screen
        local anchor=anchors[item.anchor]
        local function axis(origin,extent,percent,offset,a)
            local size=math.max(1,round(extent*percent/100))
            local position=round((extent-size)*a + extent*offset/100)
            return origin+math.max(0,math.min(extent-size,position)),size
        end
        local x,w=axis(parent.x,parent.w,item.w,item.x,anchor[1])
        local y,h=axis(parent.y,parent.h,item.h,item.y,anchor[2])
        local rect={x=x,y=y,w=w,h=h}
        nodes[id]=rect
        return rect
    end
    for _,role in ipairs(roles) do place(role.id) end
    local font=round(theme.fontSize*theme.scale/100)
    return {nodes=nodes,width=width,height=height,font=font,line=font+theme.lineGap,
        panel=M.rgb(theme.panel),text=M.rgb(theme.foreground),accent=M.rgb(theme.accent),muted=M.rgb(theme.muted)}
end

function M.current(ctx)
    if not ctx or not ctx.ui_theme then return end
    local w,h=viewport.wh()
    local layout=ctx._theme_layout
    if not layout or layout.width~=w or layout.height~=h then
        layout=M.layout(ctx.ui_theme,w,h)
        ctx._theme_layout=layout
    end
    return layout
end

-- Changing a title or menu label must not retranslate a parked page.
-- Compare only properties that affect the current dialogue presentation.
function M.page_change(previous,theme)
    local old=previous and M.read(previous)
    local function key(value)
        if not value then return end
        local w,h=viewport.wh()
        local p=M.layout(value,w,h)
        return json.encode({box=p.nodes.dialog,body=p.nodes.body,speaker=p.nodes.speaker,
            font=p.font,line=p.line,foreground=value.foreground,panel=value.panel,
            opacity=value.opacity,accent=value.accent})
    end
    if key(old)==key(theme) then return end
    return old and old.panel or true
end

function M.choice_rows(layout,buttons)
    local box=layout.nodes.button
    local n=#buttons
    if n==0 then return {} end
    local gap=math.min(10,math.floor(box.h/(n*5)))
    local rowHeight=math.max(1,math.floor((box.h-gap*(n-1))/n))
    local font=math.max(1,math.min(layout.font,rowHeight))
    local line=math.max(1,math.min(layout.line,rowHeight))
    local rows,items={},{}
    for i,choice in ipairs(buttons) do
        local label=i..". "..choice.text
        local lines=Text.wrap(label,{max_width=math.max(1,box.w-16),font_size=font})
        local count=math.max(1,math.floor(rowHeight/line))
        local overflow=#lines>count
        if overflow then
            for j=#lines,count+1,-1 do lines[j]=nil end
            local text=lines[count].text
            lines[count].text=text:sub(1,(utf8.offset(text,-1) or 1)-1).."…"
        end
        local height=math.min(rowHeight,math.max(44,#lines*line+10))
        rows[i]={x=box.x,w=box.w,h=height,lines=lines,font=font,line=line,overflow=overflow}
        items[i]={w=box.w,h=height}
    end
    local slots=Layout.vbox(items,{w=box.w,h=box.h,gap=gap}).slots
    local total=slots[n].y+slots[n].h
    local top=box.y+math.floor((box.h-total)/2)
    for i,row in ipairs(rows) do row.y=top+slots[i].y end
    return rows
end

-- The normal backend caches solids by RGBA and assets by path. A temporary
-- panel can match a live dialogue texture exactly. Only destroy textures
-- owned by the panel, never a cached ID still used by the scene.
function M.color(solid,r,g,b,a)
    local restore=rawget(_G,"Restore")
    if restore and restore.prepare_color and restore.materialize_image then
        local ticket=restore.prepare_color(r,g,b,a)
        if ticket then return restore.materialize_image(ticket) end
        return
    end
    return solid(r,g,b,a)
end

function M.picture(load,path)
    local restore=rawget(_G,"Restore")
    if restore and restore.prepare_image and restore.materialize_image then
        local ticket=restore.prepare_image(path)
        if ticket then return restore.materialize_image(ticket) end
        return
    end
    return load(path)
end

-- System menus keep their own controller, ownership and cleanup. Geometry,
-- focus colors and hit testing use the same theme as the dialogue stage.
function M.menu(ctx,count)
    local layout = M.current(ctx)
    if not layout then return end
    local box = layout.nodes.command
    local step = math.max(1,math.min(layout.line+14,math.floor(box.h/math.max(1,count))))
    local held = _G._GAME_MOUSE_DOWN == true
    local page = {layout=layout,step=step,x=box.x,y=box.y,w=box.w}
    function page.paint(solid,role,alpha)
        local color = layout[role]
        return M.color(solid,color.r,color.g,color.b,alpha or ctx.ui_theme.opacity)
    end
    function page.draw(draw,text,index,selected,disabled)
        local frame = index and box or layout.nodes.heading
        local rowHeight = index and step or frame.h
        local font = math.max(1,math.min(layout.font,rowHeight-2))
        local color = disabled and layout.muted or ((not index or selected) and layout.accent or layout.text)
        local y = frame.y + (index and (index-1)*step or 0)
        local lines = Text.wrap(text,{max_width=frame.w,font_size=font})
        local line = lines[1] and lines[1].text or ""
        if #lines>1 then
            ctx.ui_overflow={id=index and "command" or "heading",index=index}
            line=line:sub(1,(utf8.offset(line,-1) or 1)-1).."…"
        end
        draw(line,frame.x,y,color.r,color.g,color.b,255,font/24,selected or not index)
    end
    function page.pressed()
        local pressed = _G._GAME_MOUSE_DOWN == true
        local click = pressed and not held
        held = pressed
        if not click then return end
        local x,y = _G._GAME_MOUSE_X,_G._GAME_MOUSE_Y
        if type(x)~="number" or type(y)~="number" or x<box.x or x>=box.x+box.w then return end
        local index=math.floor((y-box.y)/step)+1
        if index>=1 and index<=count then return index end
    end
    return page
end

-- Accept explicit, project-relative unlocks without guessing a same-stem
-- file in a different gallery. Saved IDs are data, never arbitrary paths.
function M.media(values,kind)
    local entries={}
    for name,unlocked in pairs(values or {}) do
        if unlocked==true and type(name)=="string" and #name<=1024
            and name:match("^assets/") and not name:find("[\\:%c]")
            and not name:find("..",1,true) and not name:find("//",1,true)
            and not name:find("/./",1,true) then
            local folder=name:match("^assets/([^/]+)/")
            local ext=name:lower():match("%.([^.]+)$")
            if (kind=="music" and folder=="bgm" and (ext=="wav" or ext=="mp3" or ext=="ogg"))
                or (kind=="cg" and (folder=="cg" or folder=="fg" or folder=="bg")
                    and (ext=="png" or ext=="jpeg" or ext=="jpg")) then
                entries[#entries+1]={id=name,path=name,name=name:match("([^/]+)%.[^.]+$") or name,unlocked=true}
            end
        end
    end
    table.sort(entries,function(a,b) return a.path<b.path end)
    return entries
end

function M.chapters(ctx)
    local rows=json.array()
    local unique={}
    local function add(name)
        if type(name)=="string" and #name<=1024 and name:match(scene_suffix) and not unique[name] then
            unique[name]=true
            rows[#rows+1]=name
        end
    end
    for name,seen in pairs(ctx.seen_scenes or {}) do
        if seen==true or (type(seen)=="table" and next(seen)) or (type(seen)=="number" and seen>0) then add(name) end
    end
    for _,name in ipairs(ctx._ui_chapters or {}) do add(name) end
    if not ctx._opening_title then add(ctx.current_scene) end
    table.sort(rows)
    return rows
end

function M.endings(ctx)
    local rows=json.array()
    for id,entry in pairs(ctx.seen_endings or {}) do
        if type(id)=="string" and type(entry)=="table" and type(entry.scene)=="string"
            and #entry.scene<=1024 and #id<=256 then
            local name=type(entry.name)=="string" and #entry.name<=512 and entry.name~="" and entry.name or id
            rows[#rows+1]={id=id,name=name,scene=entry.scene}
        end
    end
    table.sort(rows,function(a,b) return a.id<b.id end)
    return rows
end

-- The Web host receives only presentation data; actions remain with the
-- trusted player. No project script, expression or arbitrary URL is sent.
function M.publish(ctx)
    local sink=rawget(_G,"__CAESURA_UI_THEME")
    if not sink then return end
    local theme=ctx and ctx.ui_theme
    if not theme then pcall(sink,"null");return end
    local options=json.array()
    for i,row in ipairs(ctx._choiceButtonsActive or {}) do
        options[i]={text=row.text,x=row.x,y=row.y,w=row.w,h=row.h,index=i}
    end
    local function names(values)
        local rows=json.array()
        if type(values)~="table" then return rows end
        for name,enabled in pairs(values) do
            if type(name)=="string" and #name<=1024 and enabled==true and #rows<256 then rows[#rows+1]=name end
        end
        table.sort(rows)
        return rows
    end
    local chapters,endings=M.chapters(ctx),M.endings(ctx)
    for i=#chapters,257,-1 do chapters[i]=nil end
    for i=#endings,257,-1 do endings[i]=nil end
    local wire=json.encode({schema=1,panel=theme.panel,foreground=theme.foreground,accent=theme.accent,
        muted=theme.muted,title=theme.title,scale=theme.scale,options=options,image=theme.components.image.asset,
        systemMenu=theme.systemMenu,opening=ctx._opening_title==true,endings=endings,
        cg=names(ctx.unlockedCG),music=names(ctx.unlockedMusic),chapters=chapters})
    pcall(sink,wire or "null")
end

return M
