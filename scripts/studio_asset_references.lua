-- Studio reads saved sources as data through the same tokenizer and media
-- dependency analysis used for package preflight.
package.path = "scripts/?.lua;scripts/?/init.lua;" .. package.path
local json = require("capability_json")
local tokenizer = require("tokenizer")
local dependencies = require("kag.asset_dependencies")

local function read_bytes(path)
    local file = assert(io.open(path, "rb"))
    local bytes = assert(file:read("*a"))
    assert(file:close())
    return bytes
end

local function fold(path)
    return path:gsub("\\", "/")
end

local input = assert(json.decode(read_bytes(assert(arg[1]))))
local references, unproven = json.array(), json.array()
for _, scene in ipairs(input.scenes) do
    local raw = read_bytes(scene.file)
    local bom = raw:sub(1, 3) == "\239\187\191" and 3 or 0
    local text = raw:sub(bom + 1)
    local valid = pcall(tokenizer.parse, text)
    if not valid then
        unproven[#unproven + 1] = {path=scene.name, reason="invalid_scene_syntax"}
    else
        local tokens = tokenizer.parse_with_offsets(text, true)
        local line_starts = {1}
        for index in text:gmatch("\n()") do line_starts[#line_starts + 1] = index end
        local function position(offset)
            local lo, hi = 1, #line_starts
            while lo < hi do
                local mid = (lo + hi + 1) // 2
                if line_starts[mid] <= offset then lo = mid else hi = mid - 1 end
            end
            -- Monaco uses one-based UTF-16 units, unlike LPeg's byte offsets.
            local column = 1
            for _, cp in utf8.codes(text:sub(line_starts[lo], offset-1)) do
                column = column + (cp > 0xffff and 2 or 1)
            end
            return lo, column
        end
        local function uncertain(token, reason)
            local line = position(token.offset)
            unproven[#unproven + 1] = {path=scene.name, line=line, command=token.cmd, reason=reason}
        end
        local media = dependencies.collect(tokens, scene.name)
        local handled = {}
        for _, item in ipairs(media.media) do
            if item.path == input.asset then
                local token = tokens[item.token]
                handled[item.token .. ":" .. item.field] = true
                local line, column = position(token.offset)
                local edit = {path=scene.name, line=line, column=column, command=item.command,
                    kind="retained", before=item.path}
                for index = #token.params, 1, -1 do
                    local parameter = token.params[index]
                    if tostring(parameter[1]) == item.field then
                        local value, span = parameter[2], token.param_spans[index]
                        if type(value) == "string" and fold(value) == input.asset and span then
                            edit.start = span.offset - 1 + bom
                            edit["end"] = span.end_offset + bom
                            edit.expected = text:sub(span.offset, span.end_offset)
                            edit.line, edit.column = position(span.offset)
                            edit.kind = "rewrite"
                        end
                        break
                    end
                end
                references[#references + 1] = edit
                if edit.kind == "retained" then uncertain(token, "implicit_or_compound_media_reference") end
            elseif item.path:lower() == input.asset:lower() then
                uncertain(tokens[item.token], "case_variant_media_reference")
            end
        end
        for _, item in ipairs(media.dynamic) do uncertain(tokens[item.token], item.reason) end
        for index, token in ipairs(tokens) do
            if token.type == "iscript" or token.cmd == "eval" or token.cmd == "emb" then
                uncertain(token, "embedded_lua_or_expression")
            end
            for _, pair in ipairs(token.params or {}) do
                local key, value = pair[1], pair[2]
                if (key == "storage" or key == "path" or key == "file" or key == "sprite" or key == "voice"
                    or key == "voicefile" or key == "voice_zh" or key == "voice_en" or key == "voice_ja")
                    and type(value) == "string" and fold(value) == input.asset
                    and not handled[index .. ":" .. tostring(key)] then
                    uncertain(token, "unresolved_media_command")
                end
            end
        end
    end
end
local serialized = assert(json.encode({references=references, unproven=unproven}))
local output = assert(io.open(assert(arg[2]), "wb"))
assert(output:write(serialized))
assert(output:close())
