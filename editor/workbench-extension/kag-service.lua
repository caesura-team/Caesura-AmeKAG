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
elseif method == "index" then
    local outline = require("studio_scene_outline")(text)
    io.write((assert(json.encode(outline.graph))))
elseif method == "diagnostics" then
    io.write((assert(json.encode(json.array(lsp.diagnostics(text))))))
else
    error("Unknown KAG language operation")
end
