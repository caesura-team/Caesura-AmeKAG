-- Studio reads saved sources as data through the same tokenizer and media
-- dependency analysis used for package preflight.
package.path = "scripts/?.lua;scripts/?/init.lua;" .. package.path
local json = require("capability_json")
local tokenizer = require("tokenizer")
local semantics = require("studio_semantics")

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
local output = assert(io.open(assert(arg[2]), "wb"))
local references, unproven = json.array(), json.array()
-- Bound each strict JSON document and the total private report separately.
-- An incomplete report is never eligible for a rename.
local bytes = 0
local function flush(final)
    if not final and #references + #unproven < 64 then return end
    local batch = assert(json.encode({references=references,unproven=unproven,final=final}))
    bytes = bytes + #batch + 1
    assert(bytes <= 4 * 1024 * 1024, "Asset review exceeds the desktop report limit.")
    assert(output:write(batch, "\n"))
    references, unproven = json.array(), json.array()
end

for _, scene in ipairs(input.scenes) do
    local raw = read_bytes(scene.file)
    local bom = raw:sub(1, 3) == "\239\187\191" and 3 or 0
    local text = raw:sub(bom + 1)
    local valid = pcall(tokenizer.parse, text)
    local report, tokens
    if valid then report, tokens = semantics.analyze(text, true) end
    if tokens then
        for _, issue in ipairs(report.issues) do
            if issue.kind == "syntax" or issue.kind == "limit" then tokens = nil; break end
        end
    end
    if not tokens then
        unproven[#unproven + 1] = {path=scene.name, reason="invalid_scene_syntax"}
        flush(false)
    else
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
            flush(false)
        end
        local function rewrite(item, first, last, format)
            local line, column = position(first + 1)
            references[#references + 1] = {path=scene.name, line=line, column=column, command=item.cmd,
                kind="rewrite", before=input.asset, start=first+bom, ["end"]=last+bom,
                expected=text:sub(first + 1, last), format=format, dataBytes=item.dataBytes}
            flush(false)
        end
        if report.castIssue then uncertain({cmd="cast",offset=1}, "unrecognized_cast_directory") end
        for _, item in ipairs(report.castAssets or {}) do
            if item.path == input.asset then rewrite(item, item.start, item["end"], "json")
            elseif item.path:lower() == input.asset:lower() then
                uncertain({cmd="cast",offset=1}, "case_variant_media_reference")
            end
        end
        for _, issue in ipairs(report.issues) do
            if issue.kind == "unknown" or issue.kind == "macro" then
                uncertain(tokens[issue.token], "unresolved_media_command")
            end
        end
        local handled, themes = {}, {}
        for _, item in ipairs(report.assets) do
            local token = tokens[item.token]
            if item.cmd == "ui_theme" then themes[item.token] = true end
            if item.mode ~= "static" then
                uncertain(token, item.reason or "unresolved_media_command")
            elseif item.path == input.asset then
                handled[item.token .. ":" .. item.field] = true
                local rewritten = false
                if item.cmd == "ui_theme" then
                    rewrite(item, item.start, item["end"], "json")
                    rewritten = true
                elseif fold(item.expected) == input.asset then
                    for index, span in ipairs(token.param_spans) do
                        if span.offset - 1 <= item.start and span.end_offset >= item["end"] then
                            if fold(token.params[index][2]) == input.asset then
                                rewrite(item, span.offset - 1, span.end_offset, "literal")
                                rewritten = true
                            elseif item.cmd == "preload" and item.preload then
                                rewrite(item, item.start, item["end"], item.preload == "quoted" and "list" or "bare_list")
                                rewritten = true
                            end
                            break
                        end
                    end
                end
                if not rewritten then
                    local line, column = position(token.offset)
                    references[#references + 1] = {path=scene.name,line=line,column=column,command=item.cmd,
                        kind="retained", before=item.path}
                    uncertain(token, "implicit_or_compound_media_reference")
                end
            elseif item.path:lower() == input.asset:lower() then
                uncertain(token, "case_variant_media_reference")
            end
        end
        for index, token in ipairs(tokens) do
            if token.type == "iscript" or token.cmd == "eval" or token.cmd == "emb" then
                uncertain(token, "embedded_lua_or_expression")
            elseif token.cmd == "ui_theme" and not themes[index] then
                local params = require("kag.compiler").normalize_params(token.cmd, token.params)
                if token.opaque or not require("kag.ui_theme").read(params.data) then
                    uncertain(token, "unrecognized_theme")
                end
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
flush(true)
assert(output:close())
