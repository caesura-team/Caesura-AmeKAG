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
    local depth = 0
    for _, token in ipairs(tokenizer.parse_with_offsets(text)) do
        -- parse() drops whitespace-only triple-quoted blocks. The offset
        -- grammar retains them, but they have no scheduler index.
        if token.type or not text:sub(token.offset, token.end_offset):match('^"""%s*"""$') then
            offsets[#offsets+1] = depth > 0 and json.null or token.offset - 1
            if token.cmd == "macro" then depth = depth + 1
            elseif token.cmd == "endmacro" then depth = math.max(0, depth - 1) end
        end
    end
    assert(#tokens == #offsets, "Ambiguous KAG token positions")
    io.write((assert(json.encode(offsets))))
elseif method == "index" then
    local outline = require("studio_scene_outline")(text)
    io.write((assert(json.encode(outline.graph))))
elseif method == "diagnostics" then
    io.write((assert(json.encode(json.array(lsp.diagnostics(text))))))
else
    error("Unknown KAG language operation")
end
