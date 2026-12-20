-- Run from a fresh generated project. --play needs a disposable copy: the
-- engine writes its own compiled cache. No source is evaluated by the graph pass.
local scripts, case, mode = arg[1], arg[2], arg[3]
assert(scripts and (case == "C" or case == "Deep") and (not mode or mode == "--play"))
package.path = scripts .. "/?.lua;" .. scripts .. "/?/init.lua;" .. package.path
local json = require("capability_json")
local function read(path)
    local file = assert(io.open(path, "rb"))
    local data = assert(file:read("*a"))
    assert(file:close())
    return data
end

local project = assert(json.decode(read("caesura.project.json")))
assert(project.entry == "assets/script/chapter001.ks")
local deep = case == "Deep"

if mode == "--play" then
    -- Only platform bindings are substitutes. Let the real scheduler jump
    -- between chapters, dispatch choice hit-tests and update the KAG variable.
    _G.Render = {load_texture = function(path)
        assert(read(path):sub(1, 8) == "\137PNG\r\n\26\n")
        return 1
    end}
    _G.KAG = {clear_text = function() end}
    local runner = require("kag_runner")
    _G._KAG_onClick = runner.on_click
    assert(runner.start(project.entry, {batch_seen = true}))
    local visited, choices = 0, 0
    for tick = 1, 100000 do
        local _, reason = runner.update(0.05)
        local ctx = assert(runner.get_ctx(), reason)
        local current = ctx.f.station
        if current and current ~= visited then
            assert(current == visited + 1, "out of order at station " .. current)
            visited = current
        end
        if reason == "ended" then
            local report = {visited = visited, choices = choices, cross_file = ctx._sceneSwitches or 0, ticks = tick}
            print((assert(json.encode(report))))
            return
        elseif ctx._choiceMode then
            local button = ctx._choiceButtonsActive[1]
            _G._GAME_MOUSE_X, _G._GAME_MOUSE_Y = 75, button.y + button.h / 2
            _G._KAG_onClick()
            assert(not ctx._choiceMode, "choice did not receive the click")
            choices = choices + 1
        elseif ctx.waiting_input then
            runner.on_click()
        end
    end
    error("runner budget exhausted at station " .. visited)
end

local outline = require("studio_scene_outline")
local tokenizer = require("tokenizer")
local compiler = require("kag.compiler")
local dependencies = require("kag.asset_dependencies")
local data = {scripts = 0, scenes = 0, labels = 0, edges = 0, choices = 0, cross_file = 0,
              han = 0, assets = 0, script_bytes = 0, largest_outline_bytes = 0}
local graph, media = {}, {}
local function node(path, label)
    return path .. (label == json.null and "" or label)
end

for chapter = 1, deep and 10 or 100 do
    local path = string.format("assets/script/chapter%03d.ks", chapter)
    local source = read(path)
    local part = outline(source)
    -- Enforce the same serialisation limit as the editor's Lua process.
    local encoded = assert(json.encode(part))
    data.largest_outline_bytes = math.max(data.largest_outline_bytes, #encoded)
    data.script_bytes = data.script_bytes + #source
    data.scripts = data.scripts + 1
    local tokens = tokenizer.parse(source)
    local refs = dependencies.collect(tokens, path)
    assert(#refs.dynamic == 0 and #refs.invalid == 0)
    for _, ref in ipairs(refs.media) do
        assert(ref.path:match("^assets/bg/window%d%d%d%d%.png$") and not media[ref.path])
        assert(read(ref.path):sub(1, 8) == "\137PNG\r\n\26\n")
        media[ref.path] = true
        data.assets = data.assets + 1
    end
    compiler.compile(tokens)
    local explicit = 0
    for _, token in ipairs(tokens) do
        local cmd, params = token[1], token[2]
        if cmd == "ch" then
            assert(utf8.len(params.text) == 100)
            for _, point in utf8.codes(params.text) do
                assert(point >= 0x4e00 and point <= 0x9fff, "unexpected non-Han character")
                data.han = data.han + 1
            end
        elseif cmd == "jump" or cmd == "sel" then
            explicit = explicit + 1
            assert(params.target == part.graph.links[explicit].target)
        end
    end
    assert(explicit == #part.graph.links and #part.scenes == #part.graph.scenes)
    for _, scene in ipairs(part.graph.scenes) do
        local key = node(path, scene.label)
        assert(not graph[key], "duplicate node " .. key)
        graph[key] = {}
        if scene.label ~= json.null then
            assert(tokens._compiled.labels[scene.label:sub(2)])
            data.labels = data.labels + 1
        end
        data.scenes = data.scenes + 1
    end
    for _, link in ipairs(part.graph.links) do
        assert(not link.dynamic and (link.kind == "jump" or link.kind == "choice"))
        local edges = assert(graph[node(path, link.from)])
        local destination
        if link.target:sub(1, 1) == "*" then
            destination = node(path, link.target)
            assert(tokens._compiled.labels[link.target:sub(2)], "missing label " .. link.target)
        else
            assert(link.kind == "jump")
            destination = "assets/script/" .. link.target
            data.cross_file = data.cross_file + 1
        end
        assert(not edges[destination], "duplicate edge to " .. destination)
        edges[destination] = true
        if link.kind == "choice" then data.choices = data.choices + 1 end
        data.edges = data.edges + 1
    end
end

-- Resolve graph identities from the Studio outline without recursive traversal.
local queued, seen = {project.entry}, {[project.entry] = true}
local cursor = 1
while cursor <= #queued do
    local key = queued[cursor]
    local edges = assert(graph[key], "unresolved edge to " .. key)
    local degree = 0
    for destination in pairs(edges) do
        degree = degree + 1
        if not seen[destination] then
            seen[destination] = true
            queued[#queued + 1] = destination
        end
    end
    if deep then assert(degree == (cursor == data.scenes and 0 or 1), "broken chain at " .. key) end
    cursor = cursor + 1
end
data.reachable = #queued
assert(data.reachable == data.scenes, "some scenes were unreachable")
print((assert(json.encode(data))))
