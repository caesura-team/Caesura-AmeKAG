package.path = "scripts/?.lua;scripts/kag/?.lua;" .. package.path
local t = require("tokenizer")
local passed, failed = 0, 0
local function check(name, ok)
    if ok then passed = passed + 1; print("  [OK] " .. name)
    else failed = failed + 1; print("  [FAIL] " .. name) end
end
print("\n=== Tokenizer Advanced Tests ===\n")

-- Label test
local r = t.parse("*start")
check("label token type", #r == 1 and r[1].type == "label" and r[1].name == "start")

-- iscript block
local r2 = t.parse("[iscript]\nlocal x = 1\nprint(x)\n[endscript]")
check("iscript block", #r2 == 1 and r2[1].type == "iscript")

-- Label in context
local r3 = t.parse("Hello *chapter1 more text")
check("label in text context (count)", #r3 == 3)
check("label in text context (type)", r3[2].type == "label")

-- Mixed commands + labels
local r4 = t.parse("[bg storage=bg1]\n*main_scene\nHello World")
check("mixed command + label + text", #r4 == 3)

-- Params
local r5 = t.parse("[move path=(100,200,300) time=500 accel=-2]")
check("move with complex params", #r5 == 1 and r5[1].type == "command" and r5[1].cmd == "move")

-- Comment skipping
local r6 = t.parse("[bgm storage=bgm1]; this is a comment\n[wait time=1000]")
check("comment ignored", #r6 == 2)

-- Full story smoke test
local r7 = t.parse([[
*start
[bg storage=classroom]
[fg storage=hero_normal pos=center]
[wait time=1000]
Hello, this is a test.
[bgm storage=bgm01 loop=1]
; this line is a comment
*chapter2
[se file=click.wav]
[end]
]])
check("full story token count >= 8", #r7 >= 8)

-- Long named values retain both quote styles, framing characters, and newlines
-- without interpreting backslashes or breaking the following command.
local exact = [===[她说："it's [ready]" 🎮
path\ 结束 ]=] ]===]
local line = "[ch text=[==[" .. exact .. "]==] name='Aina']"
local source = "; heading\r\n" .. line .. "\r\n[p]"
local tokens = t.parse(source)
local positioned = t.parse_with_offsets(source)
check("long named value is literal",
    #tokens == 2 and tokens[1].params[1][2] == exact and tokens[1].params[2][2] == "Aina")
check("long named value yields exact byte offsets",
    #positioned == 2 and positioned[1].params[1][2] == exact
    and source:sub(positioned[1].offset, positioned[1].end_offset) == line
    and source:sub(positioned[2].offset, positioned[2].end_offset) == "[p]")
local conventional = t.parse([=[[ch text="it's [ok] \"quote\""]]=])
check("legacy quoted parameter remains unchanged",
    conventional[1].params[1][2] == [=[it's [ok] \"quote\"]=])

local semantic = require("kag.semantic")
local json = require("capability_json")
local compiler = require("kag.compiler")
local model = semantic.parse(source, "scene.ks")
local decoded = json.decode(semantic.to_json(model))
check("long named value survives compile normalization and editor JSON",
    compiler.normalize_params("ch", tokens[1].params).text == exact
    and decoded.nodes[1].named_params.text == exact)

local outline = require("studio_scene_outline")
local scene_source = [==[*start
[ch text=[=[对白 "it's [end]" 🌱]=]]
[iscript]
local s = "*ignored [end]"
[endscript]
[macro name=demo]
*hidden
[end]
[endmacro]
[select]
[sel target=*left text="左"]
[sel target=*right text="右"]
[endselect]
*left
[end]
*right
[jump target=*left]
]==]
local boundaries = outline(scene_source)
check("Studio boundaries use the real parser and skip opaque tokens",
    #boundaries.scenes == 3 and #boundaries.labels == 3
    and boundaries.scenes[1].offset == scene_source:find("[select]", 1, true) - 1
    and boundaries.scenes[3].offset == scene_source:find("[jump", 1, true) - 1
    and boundaries.appendOffset == #scene_source)
check("Studio rejects incomplete or ambiguous scene structure",
    not pcall(outline, "[macro name=unfinished]\n[ch text=hello]")
    and not pcall(outline, "*repeat\n[end]\n*repeat\n[end]")
    and not pcall(outline, "[ch text=")
    and not pcall(outline, "[iscript]\nlocal state = 1\n[end]")
    and not pcall(outline, '"""\nunfinished dialogue\n[end]'))
local empty = outline("; comment only")
check("Studio can insert into a comment-only or blank script",
    #empty.scenes == 1 and #empty.labels == 0
    and empty.scenes[1].label == json.null and empty.scenes[1].offset == #"; comment only")

local positioned_parameters = t.parse_with_offsets(source, true)[1]
local text_span = positioned_parameters.param_spans and positioned_parameters.param_spans[1]
check("Studio opt-in parameter positions include exact delimiters and keep token values",
    text_span and text_span.key == "text" and positioned_parameters.params[1][2] == exact
    and source:sub(text_span.offset, text_span.end_offset) == "[==[" .. exact .. "]==]"
    and not positioned[1].param_spans)

local graph_source = [==[*start
[csp name="美羽" x="25" y=30]
[jump target="*right"]
*left
[jump target=$f.scene]
*right
[end]
]==]
local positioned_outline = outline(graph_source)
local function written_at(span) return graph_source:sub(span.start + 1, span["end"]) end
check("Studio visual topology resolves declarations and distinguishes dynamic references",
    #positioned_outline.graph.scenes == 4 and #positioned_outline.graph.links == 3
    and positioned_outline.graph.links[1].kind == "next"
    and positioned_outline.graph.links[2].target == "*right"
    and written_at(positioned_outline.graph.links[2].edit) == '"*right"'
    and positioned_outline.graph.links[3].dynamic and not positioned_outline.graph.links[3].edit)
check("Studio visual properties identify exact editable literals",
    #positioned_outline.properties == 1 and positioned_outline.properties[1].name == "美羽"
    and written_at(positioned_outline.properties[1].x) == '"25"'
    and positioned_outline.properties[1].y.value == 30)

local timeline_source = [==[*start
[bg storage="assets/bg/房间.png"]
[playse storage="assets/se/点击.wav"]
; comment intentionally separates cues
[trans method=dissolve time=300]
[ch text=[=[她说 "it's ready"]=]]
[wait time=500]
[if exp="f.enabled"]
[playse storage="assets/se/click.wav"]
[endif]
[csp name=Mio x=$f.position]
[end]
]==]
local timeline = outline(timeline_source).timeline
check("Studio timeline only groups adjacent literal events within a straight-line block",
    timeline and #timeline == 8
    and timeline[1].group == timeline[2].group and timeline[1].group ~= timeline[3].group
    and timeline[4].cmd == "ch" and timeline[4].group == nil
    and timeline[5].group ~= timeline[3].group
    and timeline[6].group == nil and timeline[7].group == nil
    and timeline_source:sub(timeline[1].start + 1, timeline[1]["end"]) == timeline[1].expected)

local timed = [==[*start
[bg storage="assets/bg/classroom.png"]
[csp name=夏音 layer=front x="40" y=0 storage="assets/fg/girl.png"]
[tween target=front attr=x from=40 to=640 dur=10000 wait=false]
[tween target=front attr=alpha from=255 to=128 delay=500 dur=2000 wait=false]
[playse storage="assets/se/bell.wav"]
[playvoice storage="assets/voice/hello.wav" wait=false]
[camera x=10 y=20 time=5000]
[wait ms=25000]
[p]
[wait 500]
[call target=*next]
[wait time=200]
[iscript]
error("never execute this")
[endscript]
[wait ms=45]
[unknown]
[wait ms=23]
[tween target=front attr=x to=$f.x dur=300]
*next
[playvoice storage="assets/voice/stop.wav"]
[wait duration=123]
[end]
]==]
local segments = outline(timed).performance or {}
local first_segment = segments[1]
check("performance compiles 30 seconds of simultaneous static tracks up to player input",
    first_segment and first_segment.duration == 30000 and first_segment.label == "*start"
    and #first_segment.clips == 8 and first_segment.barrier.kind == "input"
    and first_segment.clips[4].delay == 500 and first_segment.clips[7].at == 0
    and first_segment.clips[8].at == 5000 and first_segment.clips[6].track == "voice")
check("performance preserves precise UTF-8 field offsets with a quoted literal",
    first_segment and (function()
        local span = first_segment.clips[2].fields.x
        return span.value == "40" and timed:sub(span.start+1, span["end"]) == '"40"'
    end)())
check("performance barriers cover calls, Lua, unknown code, dynamic inputs and real audio completion",
    #segments == 7 and segments[2].duration == 500 and segments[2].barrier.kind == "flow"
    and segments[3].barrier.kind == "script" and segments[4].barrier.kind == "unknown"
    and segments[5].barrier.kind == "dynamic" and segments[6].barrier.kind == "audio"
    and segments[7].duration == 123 and segments[7].barrier.kind == "end")
local branch = outline("[wait time=5][if exp=\"f.flag\"][wait ms=900][endif][wait ms=23][select][sel target=*x][endselect]").performance or {}
check("conditional and choice bodies never become an unconditional sequence",
    #branch == 2 and branch[1].duration == 5 and branch[2].duration == 23 and branch[2].barrier.kind == "input")
local invalid = outline("[wait time=-1][wait time=3 time=2][wait time=1.5]").performance or {}
check("invalid, duplicate and fractional timing fields are explicit barriers",
    #invalid == 3 and invalid[1].issue and invalid[2].issue and invalid[3].issue)

print(string.format("\nResults: %d passed, %d failed", passed, failed))
if failed > 0 then os.exit(1) end
