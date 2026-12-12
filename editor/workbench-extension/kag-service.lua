-- Read only the text buffer supplied by the extension. The working directory
-- is Studio's engine installation, never the opened project.
package.path = "scripts/?.lua;scripts/?/init.lua"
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
    local depth, has_macro = 0, false
    for _, token in ipairs(tokenizer.parse_with_offsets(text)) do
        -- parse() drops whitespace-only triple-quoted blocks. The offset
        -- grammar retains them, but they have no scheduler index.
        if token.type or not text:sub(token.offset, token.end_offset):match('^"""%s*"""$') then
            offsets[#offsets+1] = depth > 0 and json.null or token.offset - 1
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
    io.write((assert(json.encode(offsets))))
elseif method == "index" then
    local outline = require("studio_scene_outline")(text)
    io.write((assert(json.encode(outline.graph))))
elseif method == "diagnostics" then
    io.write((assert(json.encode(json.array(lsp.diagnostics(text))))))
else
    error("Unknown KAG language operation")
end
