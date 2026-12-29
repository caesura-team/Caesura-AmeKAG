-- Studio insertion points for the raw UTF-8 text provided on stdin.
-- Parse with the runtime grammar before using token positions. Inserting
-- inside a macro, Lua block, incomplete tag, or choice would change behavior.
if ... ~= "studio_scene_outline" and arg and arg[1] == "semantics" then
    package.path = "scripts/?.lua;scripts/?/init.lua"
    if arg[2] == "references" then
        package.cpath = ""
        return require("studio_semantics").serve_references()
    end
    return require("studio_semantics").serve()
end
package.path = "scripts/?.lua;scripts/?/init.lua;" .. package.path
local tokenizer = require("tokenizer")
local json = require("capability_json")

local open_blocks = {
    ["if"] = "endif", ["for"] = "endfor", ["while"] = "endwhile",
    switch = "endswitch", macro = "endmacro", select = "endselect",
}
local close_blocks = {
    endif = true, endfor = true, endwhile = true,
    endswitch = true, endmacro = true, endselect = true,
}
local terminators = {
    ["end"] = true, ["return"] = true, jump = true, stop = true, select = true, button = true,
}

local flow_command = {
    jump = "jump", ["goto"] = "jump", call = "call",
    sel = "choice", button = "choice", link = "choice",
}

local movable_cue = {
    bg = true, csp = true, csl = true, csd = true,
    playbgm = true, playse = true, playvoice = true,
    stopbgm = true, stopse = true, stopvoice = true, wait = true, trans = true,
}
local story_cue = {
    tween = true, camera = true, delay = true,
    ch = true, p = true, text = true, select = true, ["end"] = true,
    jump = true, ["goto"] = true, call = true, ["return"] = true, save = true,
}

local function outline(source)
    -- This is the exact input rendered by Monaco. Require the parent to send
    -- LF-normalized text and omit its disk-only UTF-8 BOM.
    if source:sub(1, 3) == "\239\187\191" or source:find("\r", 1, true) then
        error("Studio expects a normalized script buffer.", 0)
    end
    tokenizer.parse(source)
    local scenes, labels = json.array(), json.array()
    local stack, known = {}, {}
    local label, insertion, has_body, buttons = nil, nil, false, false
    local graph = { scenes = json.array({ { label = json.null, offset = 0 } }), links = json.array() }
    local properties = json.array()
    local in_macro = 0
    local timeline = json.array()
    local cue_group, previous_cue_end = 0, nil

    local function parameter_index(token, keys)
        for _, key in ipairs(keys) do
            -- Duplicate parameters are normalized to the final value.
            for i = #token.params, 1, -1 do
                if token.params[i][1] == key then return i end
            end
        end
    end

    local function get_span(token, index)
        local loc = token.param_spans[index]
        return {
            start = loc.offset - 1, ["end"] = loc.end_offset,
            expected = source:sub(loc.offset, loc.end_offset),
        }
    end

    local function numeric(token, key)
        local index = parameter_index(token, { key })
        if not index then return nil end
        local value = tonumber(token.params[index][2])
        if not value or value * 0 ~= 0 then return nil end
        local span = get_span(token, index)
        span.value = value
        return span
    end

    local function finish(offset)
        if label or has_body then
            scenes[#scenes + 1] = { label = label or json.null, offset = insertion or offset }
        end
    end

    local positioned = tokenizer.parse_with_offsets(source, true)
    for token_index, token in ipairs(positioned) do
        if token.type == "label" and #stack == 0 and not buttons then
            finish(token.offset - 1)
            local next_label = "*" .. token.name
            if not insertion then
                graph.links[#graph.links + 1] = {
                    from = label or json.null, target = next_label, kind = "next", offset = token.offset - 1,
                }
            end
            label, insertion, has_body = next_label, nil, false
            previous_cue_end = nil
            graph.scenes[#graph.scenes + 1] = { label = label, offset = token.offset - 1 }
            if known[label] then error("Duplicate scene label " .. label .. ".", 0) end
            known[label] = true
            labels[#labels + 1] = label
        else
            has_body = true
            local cmd = token.cmd
            -- The general runtime grammar accepts an unmatched opening tag
            -- as an ordinary command or text. Such a span has no safe
            -- semantic insertion boundary until its delimiter is complete.
            if cmd == "iscript" or cmd == "endscript"
                or (token.type == "text" and source:sub(token.offset, token.offset + 2) == '"""') then
                error("Complete the embedded script or dialogue block before editing it in Studio.", 0)
            end
            -- Screen cues in choices or dynamic blocks remain visible, but
            -- only directly adjacent literal cues share an editable group.
            local movable = cmd and movable_cue[cmd] and #stack == 0 and not buttons
            if movable then
                local remainder = source:find("\n", token.end_offset + 1, true) or #source + 1
                if source:sub(token.end_offset + 1, remainder - 1):match("^%s*;") then movable = false end
            end
            if movable then
                for _, pair in ipairs(token.params) do
                    if pair[2]:find("$", 1, true) or pair[2]:find("%%[%a_]") then
                        movable = false
                        break
                    end
                end
            end
            if cmd and (movable_cue[cmd] or story_cue[cmd]) then
                local index = parameter_index(token, { "storage", "file", "text", "name" })
                local event = {
                    label = label or json.null, cmd = cmd, start = token.offset - 1, ["end"] = token.end_offset,
                    detail = index and token.params[index][2] or nil,
                }
                if movable then
                    if not previous_cue_end or source:sub(previous_cue_end + 1, token.offset - 1):find("%S") then
                        cue_group = cue_group + 1
                    end
                    event.group = cue_group
                    event.order = #timeline + 1
                    event.expected = source:sub(token.offset, token.end_offset)
                end
                timeline[#timeline + 1] = event
            end
            previous_cue_end = movable and token.end_offset or nil
            if cmd then
                if in_macro == 0 and flow_command[cmd] then
                    local keys = cmd == "call" and { "target", "storage", "1" }
                        or flow_command[cmd] == "choice" and { "target", "storage", "1" }
                        or { "target", "label", "storage", "1" }
                    local index = parameter_index(token, keys)
                    local target = index and token.params[index][2] or ""
                    local dynamic = target:find("$", 1, true) ~= nil or target:find("%%[%a_]")
                    local link = {
                        from = label or json.null, target = target, kind = flow_command[cmd],
                        offset = token.offset - 1, dynamic = dynamic and true or nil,
                    }
                    if index and not dynamic and target:match("^%*[%a_][%w_]*$") then
                        link.edit = get_span(token, index)
                    end
                    graph.links[#graph.links + 1] = link
                end
                if #stack == 0 and cmd == "csp" then
                    local x, y, z = numeric(token, "x"), numeric(token, "y"), numeric(token, "z")
                    local name = parameter_index(token, { "name", "1" })
                    -- Runtime parameter normalization keeps only the final value.
                    -- The stage must not guess which duplicated source to rewrite.
                    local fields, blocked = {}, nil
                    for _, pair in ipairs(token.params) do
                        local key = pair[1] == "1" and "name" or pair[1]
                        if fields[key] or pair[2]:find("[$%%&{}]") then blocked = true end
                        fields[key] = pair[2]
                    end
                    if x or y or z then
                        properties[#properties + 1] = {
                            label = label or json.null, offset = token.offset - 1,
                            name = name and token.params[name][2] or "csp", x = x, y = y,
                            tokenIndex = token_index, z = z, layer = fields.layer or "0", placementBlocked = blocked,
                        }
                    end
                end
                if #stack == 0 and terminators[cmd] and not insertion then
                    insertion = token.offset - 1
                end
                if open_blocks[cmd] then
                    stack[#stack + 1] = open_blocks[cmd]
                    if cmd == "macro" then in_macro = in_macro + 1 end
                elseif close_blocks[cmd] then
                    if stack[#stack] ~= cmd then error("Check the matching block before " .. cmd .. ".", 0) end
                    stack[#stack] = nil
                    if cmd == "endmacro" then in_macro = in_macro - 1 end
                elseif cmd == "button" and #stack == 0 then
                    buttons = true
                elseif cmd == "endbutton" and #stack == 0 then
                    buttons = false
                end
            end
        end
    end
    if #stack > 0 or buttons then
        error("Complete the script block before adding a Studio action.", 0)
    end
    finish(#source)
    if #scenes == 0 then scenes[1] = { label = json.null, offset = #source } end
    return { scenes = scenes, labels = labels, appendOffset = #source, graph = graph,
        properties = properties, timeline = timeline, performance = require("studio_timeline").compile(source, positioned) }
end

if ... == "studio_scene_outline" then return outline end

local function preview_signature(source)
    tokenizer.parse(source)
    local allowed = { bg = true, csp = true, fg = true, ch = true, p = true, r = true, ["end"] = true }
    local signature = json.array()
    for _, token in ipairs(tokenizer.parse_with_offsets(source)) do
        if token.type == "label" then
            signature[#signature + 1] = { label = token.name }
        elseif token.type == "text" and not token.content:find("[$&{}]") then
            signature[#signature + 1] = "text"
        elseif token.type == "command" and allowed[token.cmd] then
            local params = json.array()
            for _, pair in ipairs(token.params) do
                if type(pair[2]) ~= "string" or pair[2]:find("[$&{}]") then return { signature = json.null } end
                if token.cmd ~= "ch" or pair[1] ~= "text" then
                    params[#params + 1] = json.array({ pair[1], pair[2] })
                end
            end
            signature[#signature + 1] = { cmd = token.cmd, params = params }
        else
            return { signature = json.null }
        end
    end
    return { signature = signature }
end

local source = io.read(2 * 1024 * 1024 + 1) or ""
if #source > 2 * 1024 * 1024 then
    io.stderr:write("The script is larger than the Studio outline limit.\n")
    os.exit(1)
end
local ok, result = pcall(arg[1] == "--preview-signature" and preview_signature or outline, source)
if not ok then
    io.stderr:write(tostring(result), "\n")
    os.exit(1)
end
local response, message = json.encode(result)
if not response and result.performance and tostring(message):find("limit exceeded", 1, true) then
    -- The legacy outline is also used for navigation and ordinary insertion.
    -- Never drop those features or raise the codec's input budget merely to
    -- include additional editable timeline metadata on a very large chapter.
    result.performance, result.performanceUnavailable = nil, true
    response, message = json.encode(result)
end
if response == nil then
    io.stderr:write(message, "\n")
    os.exit(1)
end
io.write(response, "\n")
