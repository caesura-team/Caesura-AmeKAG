-- Read only the text buffer supplied by the editor. The working directory
-- is Studio's engine installation, never the opened project.
package.path = "scripts/?.lua;scripts/?/init.lua"
if arg[1] == "semantics" then return require("studio_semantics").serve() end
local lsp = require("kag.lsp")
local json = require("capability_json")
local method = arg[1]
local text = io.read(2097153) or ""
assert(#text <= 2097152, "KAG buffer exceeds 2 MiB")
if method == "completion" then
    io.write(lsp.json("completion", text, #text + 1))
elseif method == "hover" then
    io.write(lsp.json("hover", text, arg[2] or ""))
elseif method == "debug" then
    local tokenizer = require("tokenizer")
    local tokens = tokenizer.parse(text)
    local offsets = json.array()
    local layers, state_events = {}, {}
    local state_command = { set = true, inc = true, dec = true, eval = true }
    local depth, has_macro = 0, false
    for _, token in ipairs(tokenizer.parse_with_offsets(text)) do
        -- parse() drops whitespace-only triple-quoted blocks. The offset
        -- grammar retains them, but they have no scheduler index.
        if token.type or not text:sub(token.offset, token.end_offset):match('^"""%s*"""$') then
            offsets[#offsets+1] = depth > 0 and json.null or token.offset - 1
            -- Keep data writes visible beside visual cues. They are navigable
            -- in the debugger and never participate in the composer's move groups.
            if depth == 0 and state_command[token.cmd] then
                state_events[#state_events+1] = { cmd = token.cmd, start = token.offset-1 }
            end
            if token.cmd == "csp" or token.cmd == "csl" or token.cmd == "csd" then
                layers[token.offset-1] = "0"
                for _, pair in ipairs(token.params) do
                    if pair[1] == "layer" then layers[token.offset-1] = pair[2] end
                end
            end
            if token.cmd == "macro" then depth, has_macro = depth + 1, true
            elseif token.cmd == "endmacro" then depth = math.max(0, depth - 1) end
        end
    end
    assert(#tokens == #offsets, "Ambiguous KAG token positions")
    if has_macro then
        -- Ask the native inliner how many instructions each call produces.
        -- Markers exist only in this tooling copy, never in macro bodies or
        -- the game. The compiler leaves their table identities intact.
        local compiler = require("kag.compiler")
        local stream, markers, expanded = {}, {}, json.array()
        for i, token in ipairs(tokens) do
            if offsets[i] ~= json.null then
                local marker = {false, {}}
                markers[marker] = i
                stream[#stream+1] = marker
            end
            local cmd = token.cmd or (token.type == "text" and "ch" or token.type)
            stream[#stream+1] = {cmd, compiler.normalize_params(cmd, token.params or {})}
        end
        local current
        for _, token in ipairs(compiler.inlineStaticMacros(stream)) do
            if markers[token] then
                current = markers[token]
            else
                expanded[#expanded+1] = current and offsets[current] or json.null
                if current and tokens[current].cmd == "macro" then current = nil end
            end
        end
        offsets = expanded
    end
    -- Visual metadata is optional. An incomplete or unusually large outline
    -- must not disable source breakpoints or corrupt compiled positions.
    local ok, outline = pcall(require("studio_scene_outline"), text)
    if ok then
        if #state_events > 0 then
            for _, event in ipairs(state_events) do outline.timeline[#outline.timeline+1] = event end
            table.sort(outline.timeline, function(left, right) return left.start < right.start end)
        end
        for _, cue in ipairs(outline.timeline) do
            cue.expected, cue.layer = nil, layers[cue.start]
            if cue.detail and #cue.detail > 512 then cue.detail = "…" end
        end
        for _, link in ipairs(outline.graph.links) do link.edit = nil end
        local result = json.encode({offsets=offsets, graph=outline.graph, timeline=outline.timeline})
        if result and #result < 8 * 1024 * 1024 then io.write(result) return end
    end
    io.write((assert(json.encode({offsets=offsets}))))
elseif method == "index" then
    -- Ask the native tokenizer for the exact value spans. A label-looking
    -- string in dialogue, comments or a sibling parameter is never an edit.
    local tokenizer = require("tokenizer")
    local entries = json.array()
    local navigation = {jump=true, ["goto"]=true, call=true, link=true, sel=true, button=true}
    if not pcall(tokenizer.parse, text) then io.write("[]") return end
    local tokens = tokenizer.parse_with_offsets(text, true)
    local normalize = require("kag.compiler").normalize_params
    local calls, owners, pending, seen, blocked = {}, {}, {}, {}, {}
    for _, tok in ipairs(tokens) do
        if tok.cmd == "macro" then
            local params = normalize(tok.cmd, tok.params)
            local name = params.name or params[1]
            if type(name) == "string" then
                tok.macro = name
                calls[name], seen[name] = {}, {}
            end
        end
    end
    local placeholder = "%%([%w_]+)%%"
    local function follow(owner, target)
        if owner and not seen[owner][target] and target:find(placeholder) then
            seen[owner][target] = true
            pending[#pending+1] = {owner=owner, target=target}
        end
    end
    -- Index the original tokens exactly once, including macro bodies.
    -- Expansion can repeat a static jump at several call sites. Keeping all
    -- source definitions also lets both editors reject ambiguous renames.
    for _, tok in ipairs(tokens) do
        if tok.cmd == "macro" then
            owners[#owners+1] = tok.macro or false
        elseif tok.cmd == "endmacro" then
            owners[#owners] = nil
        elseif calls[tok.cmd] then
            local sites = calls[tok.cmd]
            sites[#sites+1] = {owner=owners[#owners], params=normalize(tok.cmd, tok.params)}
        end
        if tok.type == "label" then
            -- Zero-based byte offset of the name, excluding the leading '*'.
            entries[#entries+1] = {kind="definition", name=tok.name, offset=tok.offset}
        elseif navigation[tok.cmd] then
            local keys = {}
            for i, pair in ipairs(tok.params) do keys[pair[1]] = i end
            local jump = tok.cmd == "jump" or tok.cmd == "goto"
            local i = keys.target or (jump and keys.label) or keys.storage or keys["1"]
            if i then
                local target, span = tok.params[i][2], tok.param_spans[i]
                local value = text:sub(span.offset, span.end_offset)
                local at = value:find(target, 1, true)
                if at and target:match("^%*[%a_][%w_]*$") then
                    entries[#entries+1] = {kind="reference", name=target:sub(2), offset=span.offset+at-1}
                elseif at and target:lower():match("%.ksn?$") and not target:find("..", 1, true)
                    and not target:find("[$%%&%*\\:%c]") and not target:match("^/") then
                    entries[#entries+1] = {kind="file", name=target, offset=span.offset+at-2}
                else
                    follow(owners[#owners], target)
                end
            end
        end
    end
    -- Trace only navigation templates back through the arguments of their
    -- callers. A supplied value can also be dialogue, or only one part of a
    -- label, so never turn it into a text edit. Bound recursive forwarding
    -- by visited templates and a byte budget without running project code.
    local budget = 4 * 1024 * 1024
    for _, item in ipairs(pending) do
        for _, site in ipairs(calls[item.owner]) do
            budget = budget - #item.target - 32
            if budget < 0 then break end
            local target = item.target:gsub(placeholder, function(key)
                local value = site.params[tonumber(key) or key]
                if type(value) ~= "string" then return nil end
                budget = budget - #value
                if budget >= 0 then return value end
            end)
            if budget < 0 then break end
            local name = target:match("^%*([%a_][%w_]*)$")
            if name then blocked[name] = true else follow(site.owner, target) end
        end
        if budget < 0 then break end
    end
    for _, entry in ipairs(entries) do
        if entry.kind == "definition" and (budget < 0 or blocked[entry.name]) then
            entry.renameBlocked = true
        end
    end
    -- Do not publish a partial index if the bounded codec rejects it.
    io.write(json.encode(entries) or "[]")
elseif method == "diagnostics" then
    text = text:gsub("^\239\187\191", ""):gsub("\r\n?", "\n")
    local issues = json.array(lsp.diagnostics(text))
    -- Use the same unmatched blocks as project navigation. The cheap test
    -- only avoids an extra parse on chapters without conditionals.
    if text:find("%[%s*if[%s%]]") then
        local occupied = {}
        for _, item in ipairs(issues) do occupied[item.line .. ":" .. item.col] = true end
        local starts = {}
        for _, item in ipairs(require("studio_semantics").analyze(text).issues) do
            if item.kind == "syntax" and item.cmd == "if" then starts[#starts+1] = item.start end
        end
        table.sort(starts)
        -- Semantic offsets are zero-based UTF-8 bytes. The language client
        -- consumes one-based byte columns and maps them to UTF-16 once.
        local line, base, newline = 1, 0, text:find("\n",1,true)
        for _, offset in ipairs(starts) do
            while newline and newline <= offset do
                line, base = line + 1, newline
                newline = text:find("\n",base+1,true)
            end
            local col = offset - base + 1
            if not occupied[line .. ":" .. col] then
                issues[#issues+1] = {line=line, col=col, severity=1, message="[if] is missing a matching [endif]"}
            end
        end
    end
    io.write((assert(json.encode(issues))))
else
    error("Unknown KAG language operation")
end
