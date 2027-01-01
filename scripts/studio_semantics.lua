-- A source index for the two Studio entry points. Only inspect the supplied
-- buffer. In particular, do not compile expressions, expand macros, resolve
-- mods, evaluate schema coercions or open an author's files.
local tokenizer = require("tokenizer")
local json = require("capability_json")
local schema = require("kag.schema")
local compiler = require("kag.compiler")
local normalize = compiler.normalize_params
local dependencies = require("kag.asset_dependencies")
local choice_scene = require("kag.commands.save")._safeScenePath
require("kag") -- Register the same built-in contracts as the runtime.

local M = {}
local navigation = { jump="jump", ["goto"]="jump", call="call", link="link", sel="choice", button="choice" }
local endings = { ["end"]=true, stop=true, ["return"]=true }
local opens = { ["if"]="endif", ["while"]="endwhile", ["for"]="endfor", switch="endswitch" }
local closes = { endif=true, endwhile=true, endfor=true, endswitch=true }
local branches = { ["else"]="if", ["elseif"]="if", case="switch", default="switch" }
local function report(source)
    return {schema=1, bytes=#source, complete=true, tokens=json.array(), definitions=json.array(),
            edges=json.array(), assets=json.array(), exits=json.array(), issues=json.array(), cast=json.array()}
end

-- Locations from the grammar include their quote delimiters. Only accept an
-- exact slice belonging to the effective parameter, never a substring search
-- across the command or a duplicate parameter.
local function parameter(source, token, field, allow_empty)
    local key = tostring(field)
    local function find(k)
        for index = #token.params, 1, -1 do
            if token.params[index][1] == k then return index end
        end
    end
    local index = find(key)
    if not index then
        local spec = (schema.specs(token.cmd) or {})[key]
        if spec and spec.positional_index then index = find(tostring(spec.positional_index)) end
        if token.cmd == "csp" and key == "name" then index = index or find("1") end
    end
    if not index then return end
    local loc = token.param_spans[index]
    local value = token.params[index][2]
    local raw = source:sub(loc.offset, loc.end_offset)
    local skip = 0
    if raw ~= value then
        skip = #(raw:match("^%[=+%[") or raw:match("^[\"']") or "")
    end
    if (allow_empty or #value > 0) and #raw == #value + 2 * skip and raw:sub(skip + 1, #raw - skip) == value then
        return loc.offset - 1 + skip, value, token.params[index][1]
    end
end

local cast_commands = {ch=true, text=true, csp=true, csl=true, csd=true, sprite_swap=true}

-- Mirror Schema's canonical-before-alias selection without coercion or
-- interpolation. Preserve the spelling of the actual source parameter.
local function cast_line(source, tok, params)
    local cmd = tok.op
    local row = {token=tok.id, cmd=cmd, start=tok.offset-1, ["end"]=tok.end_offset, from=tok.owner}
    if tok.type == "text" then
        local text = source:sub(tok.offset, tok.end_offset)
        local start = row.start
        if text:sub(1,3) == '"""' then
            start = start + (text:sub(4,4) == "\n" and 4 or 3)
            text = text:sub(4,-4):gsub("^\n", ""):gsub("\n$", "")
        end
        row.text = {start=start, ["end"]=start+#text, expected=text, field="raw"}
        row.opaque = true
        return row
    end
    if tok.opaque then row.opaque = true end
    local specs = schema.specs(cmd) or {}
    local function param(key)
        local field = key
        if params[key] == nil then
            for _, alias in ipairs((specs[key] or {}).aliases or {}) do
                if params[alias] ~= nil then field = alias; break end
            end
        end
        if params[field] == nil then return end
        local start, value, actual = parameter(source, tok, field, true)
        if not start or value ~= params[field] then row.opaque = true; return end
        if value:find("%%[%w_]+%%") or value:find("%$[{]")
                or (key ~= "text" and (value:find("[$%%]") or value:match("^%s*&"))) then
            row.opaque = true
        end
        return {start=start, ["end"]=start+#value, expected=value, field=actual}
    end
    if cmd == "ch" or cmd == "text" then
        row.text = param("text")
        row.lineId = param("line_id")
    end
    if cmd ~= "text" then row.speaker = param(cmd == "sprite_swap" and "speaker" or "name") end
    if cmd == "ch" then
        row.voice = param("voice")
        row.voiceEn,row.voiceJa,row.voiceZh = param("voice_en"),param("voice_ja"),param("voice_zh")
        if params.sprite and params.sprite ~= "" then row.portrait = param("sprite")
        else row.portrait = param("storage") or param("file") or param("sprite") end
    elseif cmd == "csp" then
        row.portrait = param("storage") or param("path") or param("file")
    elseif cmd == "sprite_swap" then
        row.portrait = param("sprite")
    end
    return row
end

local function choice_literal(source, token, field)
    local start, value = parameter(source, token, field, true)
    if start then return {start=start, ["end"]=start+#value, expected=value} end
end

local function location(source, token, start, value)
    start = start or token.offset - 1
    value = value or source:sub(token.offset, token.end_offset)
    return {token=token.id, cmd=token.op, start=start, ["end"]=start+#value, expected=value, from=token.owner}
end

local function issue(result, source, token, kind, start, value)
    result.complete = false
    local item = location(source, token, start, value)
    item.kind = kind
    result.issues[#result.issues+1] = item
end

-- Never emit a partial graph (or the unbounded command name which exhausted
-- the codec). Model the entire document as one opaque region.
local function oversized(source)
    local result = report(source)
    result.tokens[1] = {token=1, cmd="limit", start=0, ["end"]=#source}
    issue(result, source, {id=1, op="limit", owner=json.null}, "limit", 0,
          source:sub(1, (utf8.offset(source, 2) or #source + 1) - 1))
    return result
end

-- Token numbers refer to this source snapshot, before runtime macro expansion.
-- The offset grammar leaves triple-quoted blocks untyped. Match parse() by
-- dropping only their whitespace-only form. A broken suffix is one opaque
-- span, so tag-like strings inside incomplete Lua or dialogue never leak out.
local function source_tokens(source)
    local rows = tokenizer.parse_with_offsets(source, true)
    local result, macros = {}, {}
    local cursor = 1
    for _, tok in ipairs(rows) do
        if tok.cmd == "iscript" or tok.cmd == "endscript" or
                (tok.type == "text" and source:sub(tok.offset, tok.offset + 2) == '"""') then
            cursor = tok.offset
            break
        end
        cursor = tok.end_offset + 1
        if tok.type or not source:sub(tok.offset, tok.end_offset):match('^"""%s*"""$') then
            tok.type = tok.type or "text"
            if tok.cmd == "macro" then
                local p = normalize(tok.cmd, tok.params)
                if p.name or p[1] then macros[p.name or p[1]] = true end
            end
            result[#result+1] = tok
        end
    end
    while cursor <= #source do
        local first = source:find("%S", cursor)
        if not first then break end
        if source:sub(first, first) ~= ";" then
            result[#result+1] = {type="syntax", offset=first, end_offset=#source}
            break
        end
        cursor = (source:find("\n", first, true) or #source) + 1
    end
    return result, macros
end

-- Jump/goto/call consume a leading star locally and otherwise prepend
-- assets/script/. Link always loads a file. The deferred button/sel handler
-- instead validates an already-rooted native path in kag_runner.update.
local function transfer(source, tok, kind, params)
    local field = params.target and "target" or (kind == "jump" and params.label and "label")
        or (params.storage and "storage") or 1
    local target = params[field] or ""
    local start, value = parameter(source, tok, field)
    local edge = location(source, tok, start, value)
    edge.kind, edge.target, edge.mode = kind, target, "invalid"
    if kind == "choice" and not tok.opaque then
        edge.caption = choice_literal(source, tok, params.text and "text" or "caption")
        edge.condition = choice_literal(source, tok, "cond")
        edge.lineId = choice_literal(source, tok, "line_id")
        if edge.lineId then edge.lineId.field = "line_id" end
    end
    if tok.opaque or (start and value ~= target) or target:find("[$%%]") or target:match("^%s*&") then
        edge.mode = "dynamic"
    elseif start and kind ~= "link" and target:match("^%*[%a_][%w_]*$") then
        edge.mode, edge.name = "label", target:sub(2)
        edge.start, edge.expected = start + 1, edge.name
    elseif start then
        local file, name = compiler.split_scene_target(target)
        if file and (kind ~= "choice" or choice_scene(file)) then
            edge.path = kind == "choice" and file or "assets/script/" .. file
            edge.mode = name and "label" or "file"
            if name then
                edge.start, edge.name, edge.expected = edge["end"] - #name, name, name
            end
        end
    end
    return edge
end

-- Return the raw slice (not the decoded string) so a reviewed patch can
-- preserve escaping and surrounding bytes, including a title equal to a path.
local function title_image(start, value, path)
    local theme, spans = json.decode_with_spans(value)
    if not json.is_object(theme) or not json.is_array(theme.components) then return end
    for _, node in ipairs(theme.components) do
        if json.is_object(node) and node.id == "image" and node.asset == path then
            local span = spans[node].asset
            return start + span.start, value:sub(span.start + 1, span["end"])
        end
    end
end

-- A versioned first-line comment, not executable KAG. Use object identity
-- rather than a textual search so that names, titles and prose are untouched.
local cast_marker = "; @caesura-cast-v1 "
local function cast_assets(text)
    if not text:find("@caesura-cast-", 1, true) then return end
    if text:find("[\r\n][ \t]*;[ \t]*@caesura%-cast%-") then return nil, true end
    if not text:find("^[ \t]*;[ \t]*@caesura%-cast%-") then return end
    local line = text:match("^[^\r\n]+")
    if not line or line:sub(1, #cast_marker) ~= cast_marker or #line > 65536 then return nil, true end
    local data, spans = json.decode_with_spans(line:sub(#cast_marker + 1))
    if not json.is_object(data) or data.schema ~= 1 or not json.is_array(data.roles)
        or not json.is_array(data.assets) then return nil, true end
    local entries, seen = json.array(), {}
    for _, asset in ipairs(data.assets) do
        if not json.is_object(asset) or type(asset.id) ~= "string" or seen[asset.id]
            or type(asset.path) ~= "string" or (asset.kind ~= "fg" and asset.kind ~= "voice")
            or not asset.path:find("^assets/" .. asset.kind .. "/") then return nil, true end
        seen[asset.id] = true
        local span = spans[asset].path
        local first, last = #cast_marker + span.start, #cast_marker + span["end"]
        entries[#entries + 1] = {start=first, ["end"]=last, expected=text:sub(first + 1, last),
            dataBytes=#line, cmd="cast", id=asset.id,path=asset.path}
    end
    return entries
end

local function media_edges(source, tokens, result)
    local media = dependencies.collect(tokens, "")
    local preload_params = {}
    local function append(row, mode)
        local tok = tokens[row.token]
        local start, value
        if tok.cmd == "preload" then
            -- All entries of the same preload share one path parameter.
            -- Avoid copying and verifying that entire list for every item.
            local param = preload_params[row.token]
            if not param then
                param = {parameter(source, tok, row.field)}
                preload_params[row.token] = param
            end
            start, value = param[1], param[2]
        else
            start, value = parameter(source, tok, row.field)
        end
        local data_bytes, preload
        if tok.cmd == "ui_theme" and start then
            data_bytes = #value
            start, value = title_image(start, value, row.path)
        elseif tok.cmd == "preload" and start then
            -- The collector separates static/dynamic paths. Keep each item's
            -- original position, even in repeated or mixed lists.
            local before = source:sub(start, start)
            local quoted = before == '"' or before == "'" or before == "["
            local whole = value
            if not tok.paths then
                tok.paths = {}
                for pos, piece in value:gmatch("()([^,]+)") do
                    local leading, text = piece:match("^(%s*)(.-)%s*$")
                    local normalized = text:gsub("\\", "/")
                    local slots = tok.paths[normalized] or {next=1}
                    slots[#slots+1] = {start+pos-1+#leading, text}
                    tok.paths[normalized] = slots
                end
            end
            local slots = tok.paths[row.path]
            if slots and slots[slots.next] then
                start, value = table.unpack(slots[slots.next])
                slots.next = slots.next + 1
                preload = value == whole and "single" or (quoted and "quoted" or "bare")
            end
        end
        local item = location(source, tok, start, value)
        item.path, item.field = row.path, row.field
        item.dataBytes = data_bytes
        item.preload = preload
        item.reason = row.reason
        if tok.opaque or not start then mode = "dynamic" end
        item.mode = mode
        if mode ~= "static" then issue(result, source, tok, mode, start, value) end
        result.assets[#result.assets+1] = item
    end
    for _, row in ipairs(media.media) do append(row, "static") end
    for _, row in ipairs(media.dynamic) do append(row, "dynamic") end
    for _, row in ipairs(media.invalid) do append(row, "invalid") end
    table.sort(result.assets, function(a, b) return a.start < b.start end)
end

function M.analyze(source, include_tokens)
    -- Bound dense command / label / preload lists before allocating a
    -- potentially huge intermediate PEG stream for a 2 MiB document.
    if #source > json.MAX_NODES and select(2, source:gsub("[*%[\n,]", "")) > json.MAX_NODES then
        return oversized(source)
    end
    local result = report(source)
    local tokens, macros = source_tokens(source)
    if #tokens * 5 > json.MAX_NODES then return oversized(source) end
    local owner, terminated, uncertain = json.null, false, false
    local blocks, macro, definitions = {}, {}, {}
    local choices
    for i, tok in ipairs(tokens) do
        local cmd = tok.cmd or (tok.type == "text" and "ch" or tok.type)
        tok.id, tok.op, tok.owner = i, cmd, owner
        result.tokens[i] = {token=i, cmd=cmd, start=tok.offset-1, ["end"]=tok.end_offset}
        local params = tok.cmd and normalize(cmd, tok.params) or {}
        local conditional = #blocks > 0 or nil
        tok.opaque = #macro > 0 or macros[cmd]
        if cast_commands[cmd] then result.cast[#result.cast+1] = cast_line(source,tok,params) end
        if tok.type == "syntax" then
            issue(result, source, tok, "syntax")
        elseif tok.type == "iscript" or cmd == "eval" or cmd == "emb" then
            issue(result, source, tok, "lua")
            uncertain = true
        elseif cmd == "macro" then
            macro[#macro+1] = tok
            issue(result, source, tok, "macro")
        elseif cmd == "endmacro" then
            if #macro == 0 then issue(result, source, tok, "syntax") else macro[#macro] = nil end
        elseif tok.opaque or cmd == "erasemacro" then
            if #macro == 0 or cmd == "label" then issue(result, source, tok, "macro") end
            if #macro == 0 then uncertain = true end
            if navigation[cmd] then
                result.edges[#result.edges+1] = transfer(source, tok, navigation[cmd], params)
            end
        elseif cmd == "label" then
            local start, name
            if tok.type == "label" then start, name = tok.offset, tok.name
            else start, name = parameter(source, tok, "name") end
            if name and name:match("^[%a_][%w_]*$") then
                local definition = location(source, tok, start, name)
                definition.name, definition.from = name, nil
                result.definitions[#result.definitions+1] = definition
                if definitions[name] then issue(result, source, tok, "duplicate", start, name) end
                definitions[name] = true
                if not terminated then
                    local edge = location(source, tok, start, name)
                    edge.kind, edge.target, edge.mode, edge.name = "next", "*" .. name, "label", name
                    edge.conditional = (conditional or uncertain) or nil
                    result.edges[#result.edges+1] = edge
                end
                owner, terminated, uncertain = "*" .. name, false, false
            else
                issue(result, source, tok, "invalid")
            end
        elseif navigation[cmd] then
            local kind = navigation[cmd]
            local edge = transfer(source, tok, kind, params)
            edge.conditional = conditional or (kind == "choice" and params.cond ~= nil and params.cond ~= "") or nil
            result.edges[#result.edges+1] = edge
            if edge.mode == "dynamic" or edge.mode == "invalid" then
                issue(result, source, tok, edge.mode, edge.start, edge.expected)
                uncertain = true
            end
            if kind == "choice" then
                choices = choices or {token=tok}
                if not edge.conditional then choices.visible = true end
                if edge.target == "" then choices.empty = true end
            elseif kind ~= "call" and edge.mode ~= "invalid" then
                if conditional then uncertain = true else terminated = true end
            end
        elseif endings[cmd] then
            local exit = location(source, tok)
            exit.conditional = conditional
            result.exits[#result.exits+1] = exit
            if conditional then uncertain = true else terminated = true end
        elseif cmd == "select" then
            choices = choices or {token=tok}
        elseif cmd == "endselect" or cmd == "endbutton" then
            if choices and choices.visible and not choices.empty and not conditional then
                terminated = true
            elseif choices then
                uncertain = true
            end
            choices = nil
        elseif opens[cmd] then
            blocks[#blocks+1] = tok
        elseif branches[cmd] then
            local top = blocks[#blocks]
            if not top or branches[cmd] ~= top.cmd or top.has_else then
                issue(result, source, tok, "syntax")
            elseif cmd == "else" then
                top.has_else = true
            end
        elseif closes[cmd] then
            if #blocks > 0 and opens[blocks[#blocks].cmd] == cmd then
                blocks[#blocks] = nil
            else
                issue(result, source, tok, "syntax")
            end
        elseif not schema.isPublicCommand(cmd) then
            issue(result, source, tok, "unknown")
            uncertain = true
        end
    end
    if choices then issue(result, source, choices.token, "syntax") end
    for _, stack in ipairs({blocks, macro}) do
        for _, token in ipairs(stack) do issue(result, source, token, "syntax") end
    end
    media_edges(source, tokens, result)
    result.castAssets, result.castIssue = cast_assets(source)
    -- The saved-file rename tool also needs the original parameter bounds
    -- (including quotes). Never send those internal tokens to the renderer.
    if include_tokens then return result, tokens end
    return result
end

-- Batched, pre-authorized buffers from the saved-project MCP adapter.
-- Project paths are identifiers only. The semantic index owns all parsing.
local function references(source, path, query)
    local index = M.analyze(source)
    local out = {definitions=json.array(), edges=json.array(), partial=false, damaged=false}
    if path == query.path then
        for _, def in ipairs(index.definitions) do out.definitions[#out.definitions+1] = def.name end
    end
    for _, issue in ipairs(index.issues) do
        if issue.kind ~= "duplicate" and issue.kind ~= "dynamic" then out.partial = true end
        if issue.kind == "syntax" or issue.kind == "limit"
                or (issue.kind == "macro" and issue.cmd == "label") then
            out.damaged = true
        end
    end
    local line, previous = 1, 0
    for _, edge in ipairs(index.edges) do
        local direct = edge.path == query.path
        local selected = query.label and edge.name == query.label
            and (direct or (not edge.path and path == query.path))
        if edge.kind ~= "next" and (edge.mode == "dynamic" or selected or (not query.label and direct)) then
            -- The target value may be several lines after the command.
            local start = index.tokens[edge.token].start
            local _, breaks = source:sub(previous + 1, start):gsub("\n", "")
            line, previous = line + breaks, start
            out.edges[#out.edges+1] = {
                line=line, kind=edge.kind, command=edge.cmd, target=edge.target,
                label=edge.name or json.null, dynamic=edge.mode == "dynamic",
            }
        end
    end
    return out
end

function M.serve_references(analyze)
    analyze = analyze or references
    local function read()
        return assert(json.decode(assert(io.read("l"))))
    end
    local query = read()
    assert(type(query.path) == "string" and #query.path <= 4096)
    local bytes, output = 0, 0
    for _ = 1, 1024 do
        local header = io.read("l")
        if not header then return end
        local doc = assert(json.decode(header))
        assert(type(doc.path) == "string" and #doc.path <= 4096)
        assert(math.tointeger(doc.parts) and doc.parts >= 1 and doc.parts <= 32)
        local chunks, size = {}, 0
        for i = 1, doc.parts do
            local chunk = read()
            assert(type(chunk) == "string" and not chunk:find("[%z\r]"))
            size, bytes = size + #chunk, bytes + #chunk
            assert(size <= 2097152 and bytes <= 12582912)
            chunks[i] = chunk
        end
        local result = analyze(table.concat(chunks), doc.path, query)
        local encoded = json.encode(result)
        if not encoded or output + #encoded + 1 > 8388608 then os.exit(3) end
        output = output + #encoded + 1
        io.write(encoded, "\n")
    end
    assert(io.read(1) == nil)
end

function M.serve()
    local source = io.read(2097153) or ""
    if #source > 2097152 or not utf8.len(source) or source:find("\0", 1, true) then
        io.stderr:write("Expected a UTF-8 KAG buffer up to 2 MiB.\n")
        os.exit(1)
    end
    source = source:gsub("^\239\187\191", ""):gsub("\r\n?", "\n")
    local result = M.analyze(source)
    local encoded = json.encode(result)
    -- A long line may exceed the JSON literal or response limit. Preserve
    -- all navigation data and mark cast data unavailable, never truncated.
    if not encoded and (#result.cast > 0 or result.castAssets) then
        result.cast, result.castAssets = nil, nil
        encoded = json.encode(result)
    end
    io.write(encoded or assert(json.encode(oversized(source))))
end

return M
