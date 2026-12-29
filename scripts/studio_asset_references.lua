-- Studio reads saved sources as data through the same tokenizer and media
-- dependency analysis used for package preflight.
local mcp = arg[1] == "--mcp"
package.path = "scripts/?.lua;scripts/?/init.lua" .. (mcp and "" or ";" .. package.path)
if mcp then package.cpath = "" end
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

-- Inspect a saved buffer. Only the desktop caller needs editing spans.
local function review(raw, name, asset, found, warn)
    local bom = raw:sub(1, 3) == "\239\187\191" and 3 or 0
    local text = raw:sub(bom + 1)
    -- Run the bounded semantic pass before the strict parser on MCP input.
    -- The desktop review keeps its existing strict-first behavior.
    local valid = mcp or pcall(tokenizer.parse, text)
    local report, tokens
    if valid then report, tokens = semantics.analyze(text, true) end
    if report then
        for _, issue in ipairs(report.issues) do
            if mcp and issue.kind == "limit" then return false end
            if issue.kind == "syntax" or issue.kind == "limit" then tokens = nil; break end
        end
    end
    if mcp and tokens and not pcall(tokenizer.parse, text) then tokens = nil end
    if not tokens then
        warn({path=name, reason="invalid_scene_syntax"})
    else
        local line_starts = {1}
        for index in text:gmatch("\n()") do line_starts[#line_starts + 1] = index end
        local prior_offset, prior_column
        local function position(offset, line_only)
            local lo, hi = 1, #line_starts
            while lo < hi do
                local mid = (lo + hi + 1) // 2
                if line_starts[mid] <= offset then lo = mid else hi = mid - 1 end
            end
            if line_only then return lo end
            -- Monaco uses one-based UTF-16 units. Repeated preloads can
            -- share a very long line, so only scan the intervening bytes.
            local start, column = line_starts[lo], 1
            if prior_offset and start <= prior_offset and prior_offset <= offset then
                start, column = prior_offset, prior_column
            end
            for _, cp in utf8.codes(text:sub(start, offset-1)) do
                column = column + (cp > 0xffff and 2 or 1)
            end
            prior_offset, prior_column = offset, column
            return lo, column
        end
        local function uncertain(token, reason, candidate)
            warn({path=name, line=position(token.offset, true), command=token.cmd, reason=reason}, token.offset, candidate)
        end
        local lower = asset:lower()
        local unicode = asset:find("[\128-\255]")
        local function other_path(token, path)
            if path:lower() == lower then
                uncertain(token, "case_variant_media_reference")
            elseif mcp and (unicode or path:find("[\128-\255]")) then
                -- Lua lower() cannot decide Unicode equivalence. Only the
                -- private helper sees candidate names for the final check.
                uncertain(token, "case_variant_media_reference", path)
            end
        end
        local function rewrite(item, first, last, format)
            local line, column = position(first + 1)
            found({path=name, line=line, column=column, command=item.cmd,
                kind="rewrite", before=asset, start=first+bom, ["end"]=last+bom,
                expected=text:sub(first + 1, last), format=format, dataBytes=item.dataBytes})
        end
        if report.castIssue then uncertain({cmd="cast",offset=1}, "unrecognized_cast_directory") end
        for _, item in ipairs(report.castAssets or {}) do
            if item.path == asset then rewrite(item, item.start, item["end"], "json")
            else other_path({cmd="cast",offset=1}, item.path) end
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
            elseif item.path == asset then
                handled[item.token .. ":" .. item.field] = true
                local rewritten = false
                if item.cmd == "ui_theme" then
                    rewrite(item, item.start, item["end"], "json")
                    rewritten = true
                elseif fold(item.expected) == asset then
                    for index, span in ipairs(token.param_spans) do
                        if span.offset - 1 <= item.start and span.end_offset >= item["end"] then
                            if item.cmd == "preload" and item.preload and item.preload ~= "single" then
                                rewrite(item, item.start, item["end"], item.preload == "quoted" and "list" or "bare_list")
                                rewritten = true
                            elseif fold(token.params[index][2]) == asset then
                                rewrite(item, span.offset - 1, span.end_offset, "literal")
                                rewritten = true
                            end
                            break
                        end
                    end
                end
                if not rewritten then
                    local line, column = position(token.offset)
                    found({path=name,line=line,column=column,command=item.cmd,
                        kind="retained", before=item.path})
                    uncertain(token, "implicit_or_compound_media_reference")
                end
            else
                other_path(token, item.path)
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
                    and type(value) == "string" and fold(value) == asset
                    and not handled[index .. ":" .. tostring(key)] then
                    uncertain(token, "unresolved_media_command")
                end
            end
        end
    end
    return true
end

if mcp then
    -- Project paths are identifiers. No path provided on stdin is opened.
    return semantics.serve_references(function(source, name, query)
        local refs, warnings, variants, seen = json.array(), json.array(), {}, {}
        local complete = review(source, name, query.path, function(row)
            refs[#refs+1] = {line=row.line, column=row.column, command=row.command}
        end, function(row, offset, candidate)
            offset = offset or 0
            if candidate then
                -- Repeated uses of an unrelated name must not each incur
                -- a full warning record before Unicode comparison.
                local sites = variants[candidate]
                if not sites then sites = json.array(); variants[candidate] = sites end
                if not sites[#sites] or sites[#sites][1] ~= offset then
                    sites[#sites+1] = json.array({offset, row.line, row.command})
                end
                return
            end
            -- A single preload can repeat thousands of dynamic values.
            -- Enforce the per-site rule before encoding the private report.
            local key = offset .. ":" .. row.reason
            if seen[key] then return end
            seen[key] = true
            local command = row.command
            if command and row.reason == "unresolved_media_command"
                    and not require("kag.schema").isPublicCommand(command) then command = nil end
            warnings[#warnings+1] = {line=row.line, command=command, reason=row.reason, offset=offset}
        end)
        if not complete then os.exit(3) end
        return {references=refs, unproven=warnings, variants=variants}
    end)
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
    review(read_bytes(scene.file), scene.name, input.asset, function(row)
        references[#references+1] = row
        flush(false)
    end, function(row)
        unproven[#unproven+1] = row
        flush(false)
    end)
end
flush(true)
assert(output:close())
