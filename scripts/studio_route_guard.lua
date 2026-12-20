-- Admission policy for the isolated Studio runner. The compiler translates
-- KAG operators before the scheduler calls its debug hook. Only an expression
-- made entirely of literals, known scalar variables and basic operators can
-- reach the normal evaluator. Never try arbitrary expressions and catch them.
local expr = require("kag.expr")
local M = {}

local function names(text)
    local out = {}
    for name in text:gmatch("%S+") do out[name] = true end
    return out
end
local scopes = names("f sf tf lf mp")
local code = names("iscript endscript emb eval lua script macro endmacro erasemacro plugin")
local storage = names("save load quicksave quickload autosave savegame loadgame deletesave saveglobal")
local external = names("url openurl input edit network ai aiwrite exec achievement cloud cloudsync screenshot replay")
local effects = names("movie video playvideo playmovie waitsound waitbgm voice_wait minigame startgame")
local portraits = names("sprite_swap sprite_move sprite_scale sprite_fade")
local marks = names("bg fg csp csl csd camera tween trans image cl ui_theme playse stopse playbgm stopbgm voice stopvoice playvoice unlock ending")
for cmd in pairs(portraits) do marks[cmd] = true end
function M.visual(cmd) return marks[cmd] and cmd ~= "ui_theme" end
local direct = names([[
    label end stop jump goto call return link if elseif else endif while endwhile for endfor break
    switch case default endswitch set inc random assert select sel button endbutton endselect
    ch text p l r er wait delay waitclick
]])
local function scalar(value)
    local kind = type(value)
    return kind == "boolean" or kind == "string" or (kind == "number" and value * 0 == 0)
end
local function variable(name)
    if type(name) ~= "string" or #name > 128 then return end
    local scope, field = name:match("^([%a_]+)%.([%a_][%w_]*)$")
    if scope and scopes[scope] then return scope, field end
    if name:match("^[%a_][%w_]*$") and name ~= "_ENV" then return "f", name end
end

local comparison = names("== ~= <= >=")
local binary = names("+ - * / % > <")
local function condition(ctx, raw)
    if type(raw) ~= "string" or #raw > 512 or raw:find("--", 1, true) then return false end
    local text = expr.translate(raw)
    local i, depth, need_value = 1, 0, true
    while i <= #text do
        local c = text:sub(i,i)
        local pair = text:sub(i,i+1)
        local word = text:match("^[%a_][%w_]*",i)
        if c:match("%s") then
            i = i+1
        elseif need_value then
            if c == "(" then
                depth, i = depth+1, i+1
                if depth > 32 then return false end
            elseif c == "-" or word == "not" then
                i = i + (c == "-" and 1 or 3)
            elseif c == "'" or c == '"' then
                local finish = text:find(c,i+1,true)
                if not finish or text:sub(i+1,finish-1):find("[\\%c]") then return false end
                i, need_value = finish+1, false
            elseif c:match("%d") then
                local n = text:match("^%d+%.%d+",i) or text:match("^%d+",i)
                if not scalar(tonumber(n)) then return false end
                i, need_value = i+#n, false
            elseif word then
                if word == "true" or word == "false" then i = i + #word
                else
                    local name = text:match("^[%a_]+%.[%a_][%w_]*",i) or word
                    local scope, key = variable(name)
                    if not scope or scopes[name] or not scalar(ctx[scope] and ctx[scope][key]) then return false end
                    i = i+#name
                end
                need_value = false
            else return false end
        elseif c == ")" and depth > 0 then
            depth, i = depth-1, i+1
        elseif word == "and" or word == "or" then
            i, need_value = i+#word, true
        elseif comparison[pair] or binary[c] then
            i, need_value = i+(comparison[pair] and 2 or 1), true
        else return false end
    end
    if depth ~= 0 or need_value then return false end
    local ok, value = expr.evaluateTranslated(ctx,text,raw)
    return ok and scalar(value)
end

function M.admit(ctx, cmd, p)
    if code[cmd] then return "barrier", "lua" end
    if storage[cmd] then return "barrier", "storage" end
    if external[cmd] or cmd:match("^steam") or cmd:match("^cloud") then return "barrier", "external" end
    if effects[cmd] then return "barrier", "media" end
    if not direct[cmd] and not marks[cmd] then return "unknown", "unsupported" end
    for key, value in pairs(p) do
        if type(value) == "string" then
            if #value > 16384 then return "budget", "memory" end
            if value:find("$",1,true) or value:find("%%[%w_]+%%") or value:match("^&") then
                return "unknown", "dynamic"
            end
        end
        if key == "cond" and cmd ~= "sel" and cmd ~= "button" then return "unknown", "condition" end
    end
    if cmd == "if" or cmd == "elseif" or cmd == "while" or cmd == "assert" or cmd == "switch" then
        if not condition(ctx,p.exp or (cmd == "assert" and p[1])) then return "unknown", "condition" end
    elseif cmd == "for" then
        if not condition(ctx,p.start or "1") or not condition(ctx,p["end"]) or not condition(ctx,p.step or "1") then
            return "unknown", "condition"
        end
    elseif cmd == "sel" or cmd == "button" then
        if p.cond and p.cond ~= "" and not condition(ctx,p.cond) then return "unknown", "condition" end
        if p.x and not variable(p.x) then return "unknown", "variable" end
    elseif cmd == "endselect" or cmd == "endbutton" then
        for _, option in ipairs(ctx._choiceButtons or {}) do
            if option.cond and option.cond ~= "" and not condition(ctx,option.cond) then return "unknown", "condition" end
        end
    elseif cmd == "set" or cmd == "inc" or cmd == "random" then
        if not variable(p.var or p[1]) then return "unknown", "variable" end
    elseif portraits[cmd] then
        if not p.speaker or p.speaker == "" or
            (cmd == "sprite_swap" and (not p.sprite or p.sprite == "")) then return "unknown", "unsupported" end
    elseif cmd == "unlock" or cmd == "ending" then
        -- The explorer substitutes wait(0) for these presentation markers.
        -- Never invoke the real handler or claim an item was persisted.
        -- No admitted scalar expression can observe the player's gallery.
        local id = p.id or (cmd == "unlock" and p.name) or p[1]
        if type(id) ~= "string" or id == "" or #id > 1024 then return "unknown", "unsupported" end
        if cmd == "unlock" and p.type and p.type ~= "cg" and p.type ~= "music" then
            return "barrier", "external"
        end
    elseif cmd == "playvoice" then
        if p.wait ~= "false" and p.wait ~= "no" and p.wait ~= "0" then return "barrier", "media" end
    end
    local attached = (cmd == "ch" or cmd == "text") and (p.voice or p.voicefile or p.voice_zh or p.voice_ja or p.voice_en)
    return nil, nil, marks[cmd] or attached ~= nil and attached ~= false
end

return M
