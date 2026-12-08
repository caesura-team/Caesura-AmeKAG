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

local request = assert(json.decode(read_bytes(assert(arg[1]))))
local function respond(value)
    local file = assert(io.open(assert(arg[2]), "wb"))
    assert(file:write((assert(json.encode(value)))))
    assert(file:close())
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
for index, scene in ipairs(request.scenes) do
    local ok, messages = pcall(extract.extract_messages, read_bytes(scene.file))
    if not ok then
        issues[#issues+1] = {code="SCENE_PARSE_FAILED", scene=scene.name}
    else
        for _, text in ipairs(messages) do
            local key = i18n.line_key(scene.name, text)
            if seen[key] and seen[key] ~= text then
                issues[#issues+1] = {code="TRANSLATION_KEY_COLLISION", scene=scene.name, key=key}
            elseif not seen[key] then
                seen[key] = text
                local native = i18n.line_key("projects/" .. request.project .. "/" .. scene.name, text)
                local browser = i18n.line_key(bundle_keys[index], text)
                local aliases = json.array({key, native, browser})
                -- Represent conflicting older aliases explicitly instead of
                -- reporting two hosts as already using the same translation.
                local candidates = {}
                for _, alias in ipairs(aliases) do
                    local current = dict.lines[alias]
                    if current and current ~= "" then candidates[current] = true end
                end
                local previous
                for current in pairs(candidates) do
                    if previous then
                        issues[#issues+1] = {code="TRANSLATION_ALIAS_CONFLICT", scene=scene.name, key=key}
                        break
                    end
                    previous = current
                end
                local row = {key=key, scene=scene.name, source=text, aliases=aliases,
                    previous=dict.lines[native] or dict.lines[browser] or dict.lines[key] or "",
                    dynamic=text:find("${", 1, true) ~= nil,
                    placeholders=json.array(i18n.placeholder_keys(text))}
                local proposed = request.translations and request.translations[key]
                if proposed then
                    row.proposed_placeholders = json.array(i18n.placeholder_keys(proposed))
                    row.proposed_dynamic = proposed:find("${", 1, true) ~= nil
                end
                entries[#entries+1] = row
            end
        end
    end
end

respond({dictionary=dict, entries=entries, issues=issues})
