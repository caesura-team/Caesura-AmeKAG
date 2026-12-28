-- Host-only Studio adapter. Data dictionaries are lexically restricted before the
-- actual Lua parser handles their strings, escapes, numbers, and table syntax.
package.path = "scripts/?.lua;scripts/?/init.lua;" .. package.path
local json = require("capability_json")
local compiler = require("kag.compiler")
local extract = require("ks_i18n")
local i18n = require("i18n")

local function long_end(text, pos)
    local equals, body = text:match("^%[(=*)%[()", pos)
    if not equals then return nil end
    local first, last = text:find("]" .. equals .. "]", body, true)
    assert(first, "Unfinished Lua long literal")
    return last + 1
end

local function decode_dictionary(text)
    text = text:gsub("^\239\187\191", "")
    local pos, first = 1, nil
    while pos <= #text do
        local ch = text:sub(pos, pos)
        if ch:match("%s") then
            pos = pos + 1
        elseif text:sub(pos, pos + 1) == "--" then
            pos = long_end(text, pos + 2) or ((text:find("\n", pos + 2, true) or #text) + 1)
        else
            if ch == "'" or ch == '"' then
                pos = pos + 1
                while pos <= #text and text:sub(pos, pos) ~= ch do
                    pos = pos + (text:sub(pos, pos) == "\\" and 2 or 1)
                end
                assert(pos <= #text, "Unfinished Lua quoted literal")
                pos = pos + 1
            elseif ch == "[" then
                pos = long_end(text, pos) or (pos + 1)
            elseif ch:match("[%a_]") then
                local word, next_pos = text:match("^([%a_][%w_]*)()", pos)
                local assignment = text:match("^%s*=", next_pos)
                assert((first == nil and word == "return") or assignment,
                    "The language file must be a data-only Lua table")
                if first == nil then first = word end
                pos = next_pos
            elseif ch:match("[%d%.%-]") then
                local number, next_pos = text:match("^(%-?[%da-fA-F.][%da-fA-FxX.pPeE+%-]*)()", pos)
                assert(number and tonumber(number), "Invalid Lua number literal")
                pos = next_pos
            else
                assert(ch:match("[{}%]=,;]"), "The language file must be a data-only Lua table")
                pos = pos + 1
            end
            first = first or ch
        end
    end
    local chunk = assert(load(first == "return" and text or ("return " .. text), "Studio language data", "t", {}))
    local data = chunk()
    local function validate(value, lines, depth)
        assert(type(value) == "table" and depth <= 1, "Invalid language dictionary")
        for key, child in pairs(value) do
            assert(type(key) == "string", "Language keys must be strings")
            if not lines and type(child) == "table" then
                validate(child, key == "lines", depth + 1)
            else
                assert(type(child) == "string" or (not lines and type(child) == "number" and
                       child == child and math.abs(child) ~= math.huge), "Invalid language dictionary value")
            end
        end
    end
    validate(data, false, 0)
    if data.lines == nil then data.lines = {} end
    assert(type(data.lines) == "table", "Invalid line translation dictionary")
    return data
end

local function read_bytes(path)
    local file = assert(io.open(path, "rb"))
    local bytes = assert(file:read("*a"))
    assert(file:close())
    return bytes
end

-- One count-checked snapshot, decoded a record at a time. Missing records
-- must fail the review rather than silently dropping the last translation.
local function read_request(path)
    local input <close> = assert(io.open(path, "rb"))
    local function record()
        local line = assert(input:read("*l"), "Incomplete localization snapshot")
        return assert(json.decode(line))
    end
    local request = record()
    request.scenes, request.translations = {}, {}
    for index = 1, request.sceneCount do request.scenes[index] = record() end
    for _ = 1, request.translationCount do
        local pair = record()
        assert(not request.translations[pair[1]], "Duplicate translation in snapshot")
        request.translations[pair[1]] = pair[2]
    end
    local extra, reason = input:read(1)
    assert(not extra and not reason, "Invalid localization snapshot")
    return request
end
local request = read_request(assert(arg[1]))
local function respond(value)
    -- One chapter can fit the strict codec while 100 valid chapters exceed
    -- its single-value budget. Stream one bounded row at a time, preserving
    -- the original JSON object format and using the codec for every literal.
    local output = assert(arg[2])
    local file = assert(io.open(output, "wb"))
    local bytes,limit = 0,{}
    local function emit(part)
        if not part or bytes+#part > 8*1024*1024 then error(limit,0) end
        bytes=bytes+#part
        assert(file:write(part))
    end
    local function dictionary(data)
        if type(data)~="table" then emit(json.encode(data));return end
        emit("{")
        local first=true
        for key,item in pairs(data) do
            if not first then emit(",") end
            first=false
            emit(json.encode(key));emit(":");dictionary(item)
        end
        emit("}")
    end
    local ok,reason=pcall(function()
        if value.problem then emit(json.encode(value));return end
        emit('{"dictionary":')
        dictionary(value.dictionary)
        for _,key in ipairs({"entries","issues"}) do
            emit(',"'..key..'":[')
            for i,row in ipairs(value[key]) do
                if i>1 then emit(",") end
                emit(json.encode(row))
            end
            emit("]")
        end
        emit("}")
    end)
    assert(file:close())
    if not ok then
        if reason~=limit then error(reason,0) end
        file=assert(io.open(output,"wb"))
        assert(file:write('{"problem":"LOCALIZATION_REPORT_LIMIT"}'))
        assert(file:close())
    end
end
local dict
if request.dictionary then
    local ok, value = pcall(decode_dictionary, read_bytes(request.dictionary))
    if not ok then
        respond({problem="LANGUAGE_FORMAT_UNSUPPORTED"})
        return
    end
    dict = value
else
    dict = {lines={}}
end

local scene_paths = {}
for index, scene in ipairs(request.scenes) do scene_paths[index] = scene.name end
local bundle_keys = #scene_paths > 0 and assert(compiler.bundleSceneKeys(scene_paths)) or {}
local entries, issues, seen = json.array(), json.array(), {}
local all, counts, ids = {}, {}, {}
local function problem(code,item)
    issues[#issues+1]={code=code,scene=item.scene,key=item.key}
end
for index, scene in ipairs(request.scenes) do
    local ok, records = pcall(extract.extract_rows,read_bytes(scene.file))
    if not ok then
        issues[#issues+1] = {code="SCENE_PARSE_FAILED",scene=scene.name}
    else
        for _,record in ipairs(records) do
            local text=record.text
            local old=i18n.line_key(scene.name,text)
            local aliases,local_seen = json.array(),{}
            for _,path in ipairs({scene.name,"projects/"..request.project.."/"..scene.name,bundle_keys[index]}) do
                local alias=i18n.line_key(path,text)
                if not local_seen[alias] then
                    aliases[#aliases+1]=alias
                    counts[alias]=(counts[alias] or 0)+1
                    local_seen[alias]=true
                end
            end
            local stable=i18n.stable_key(record.id)
            local row={key=stable or old,scene=scene.name,source=text,aliases=aliases,
                dynamic=record.macro or text:find("$" .. "{",1,true)~=nil,
                context=table.concat({record.label,record.cmd,record.speaker}," · "),token=record.token,
                placeholders=json.array(i18n.placeholder_keys(text))}
            if record.id and (not stable or record.duplicate or record.macro) then
                problem("INVALID_LINE_ID",row)
            elseif stable and ids[stable] then
                problem("DUPLICATE_LINE_ID",row)
            else
                if stable then ids[stable]=true; row.id=record.id end
                all[#all+1]=row
            end
        end
    end
end

local layout=require("kag.text_layout")
local originals=dict.__studio_line_source or {}
if type(originals)~="table" then respond({problem="LANGUAGE_FORMAT_UNSUPPORTED"});return end
for _,row in ipairs(all) do
    local key,text=row.key,row.source
    if seen[key] then
        if seen[key]~=text then problem("TRANSLATION_KEY_COLLISION",row)
        else problem("TRANSLATION_LEGACY_REPEAT",row) end
    else
        seen[key]=text
        local previous,conflict,shared
        -- Prefer the entire current set of aliases over stale translations
        -- left in an old dictionary. Only writes to new keys are proposed.
        local inherited=true
        for _,alias in ipairs(row.aliases) do
            if dict.lines[alias]~=nil then inherited=false;break end
        end
        for _,alias in ipairs(row.aliases) do
            local current=dict.lines[alias]
            if inherited then current=i18n.translated_line(dict.lines,alias) end
            if current and current~="" then
                if previous and previous~=current then conflict=true end
                if counts[alias]>1 then shared=true end
                previous=previous or current
            end
        end
        if row.id then
            -- One legacy key might have been shared by multiple speakers.
            -- Keep its value for review but never duplicate it automatically.
            row.aliases=json.array({key})
            if dict.lines[key] and dict.lines[key]~="" then
                previous=dict.lines[key]
                if originals[key] and originals[key]~=text then
                    row.review=true
                    problem("TRANSLATION_SOURCE_CHANGED",row)
                end
            elseif conflict or shared then
                row.review=true
                problem(conflict and "TRANSLATION_ALIAS_CONFLICT" or "TRANSLATION_AMBIGUOUS_LEGACY",row)
            elseif previous then
                row.migrate=true
                problem("TRANSLATION_MIGRATION_AVAILABLE",row)
            end
        elseif conflict then
            problem("TRANSLATION_ALIAS_CONFLICT",row)
        end
        row.previous=previous or ""
        local proposed=request.translations and request.translations[key]
        if proposed then
            row.proposed_placeholders=json.array(i18n.placeholder_keys(proposed))
            row.proposed_dynamic=proposed:find("$" .. "{",1,true)~=nil
        end
        local candidate=(proposed and proposed~="" and proposed) or (not row.review and previous)
        if candidate and #candidate>0 then
            local lines=layout.wrap(candidate,{max_width=1184,font_size=24})
            if #lines>4 then row.overflow=true end
        end
        entries[#entries+1]=row
    end
end
respond({dictionary=dict,entries=entries,issues=issues})
