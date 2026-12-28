-- test_kag3_import.lua — KAG3 importer tests (scripts/kag3_import.lua)
package.path = "scripts/?.lua;scripts/kag/?.lua;" .. package.path
local passed, failed = 0, 0
local function check(name, cond)
    if cond then print("PASS " .. name) passed = passed + 1
    else print("FAIL " .. name) failed = failed + 1 end
end

local M = require("kag3_import")
local tokenizer = require("tokenizer")

-- ---------------------------------------------------------------------------
-- 1. &var embed conversion (text tokens and text-ish params)
-- ---------------------------------------------------------------------------
check("&f.x -> %f.x%", M.convertAmpVars("HP: &f.hp") == "HP: %f.hp%")
check("&tf.x -> %tf.x%", M.convertAmpVars("&tf.flag") == "%tf.flag%")
check("&sf.x -> %sf.x%", M.convertAmpVars("&sf.day") == "%sf.day%")
check("&mp.x -> %mp.x%", M.convertAmpVars("&mp.name") == "%mp.name%")
check("&lf.x -> %lf.x%", M.convertAmpVars("&lf.tmp") == "%lf.tmp%")
check("&& protected", M.convertAmpVars("a && b") == "a && b")
check("&& before &var", M.convertAmpVars("a && b &f.x") == "a && b %f.x%")
check("no & no-op", M.convertAmpVars("plain text") == "plain text")
check("& unknown ns untouched", M.convertAmpVars("&kag.status") == "&kag.status")
check("multi embeds", M.convertAmpVars("&f.a and &f.b") == "%f.a% and %f.b%")

-- ---------------------------------------------------------------------------
-- 2. Static TJS expression translation
-- ---------------------------------------------------------------------------
check("&& -> and", M.translateExpr("f.hp > 10 && f.mp > 5") == "f.hp > 10 and f.mp > 5")
check("|| -> or", M.translateExpr("f.a || f.b") == "f.a or f.b")
check("!= -> ~=", M.translateExpr("f.a != 3") == "f.a ~= 3")
check("! -> not", M.translateExpr("!f.a") == "not f.a")
check("string literal safe", M.translateExpr("f.s == \"a && b\"") == "f.s == \"a && b\"")
check("plain expr unchanged", M.translateExpr("f.hp == 10") == "f.hp == 10")

-- ---------------------------------------------------------------------------
-- 3. Command mapping table
-- ---------------------------------------------------------------------------
local notes1 = {}
local new1, n1 = M.convertCommand("waitse", {})
check("waitse renamed to waitsound", new1 == "waitsound" and #n1 == 1)
local new2, n2 = M.convertCommand("ch", {})
check("known command unchanged", new2 == "ch" and #n2 == 0)
local new3, n3 = M.convertCommand("chara_show", {})
check("chara_show reported unsupported", new3 == "chara_show"
      and #n3 == 1 and n3[1]:find("UNSUPPORTED", 1, true) ~= nil)

-- ---------------------------------------------------------------------------
-- 4. processScene: end-to-end check on a KAG3-style scene
-- ---------------------------------------------------------------------------
local scene = [[
; KAG3 legacy scene (typical)
*start
&f.hp 是生命值，&mp.mp 是魔力
[ch name="Hero" text="HP: &f.hp && MP: &mp.mp"]
[waitse]
[chara_show name="hero" storage="chara/hero.png"]
[if exp="f.hp > 10 && f.flag != 0"]
[ch text="ok"]
[else]
[ch text="no"]
[endif]
[jump target=*next]
*next
[iscript]
// TJS-ish comment inside Lua block
var x = 1;  // this is Lua, kept verbatim
[/endscript]
[ch text="done"]
]]

-- write temp scene
local tmp = os.tmpname() .. ".ks"
local f = io.open(tmp, "w")
f:write(scene)
f:close()

local rep, err = M.processScene(tmp)
check("processScene parses", rep ~= nil)
if rep then
    check("scene tokens counted", rep.tokens > 10)
    check("&var embeds converted (text + param)", rep.converted_embeds >= 2)
    check("TJS expression converted", rep.converted_exprs >= 1)
    check("waitse renamed", rep.renames >= 1)
    local foundChara = false
    for _, u in ipairs(rep.unsupported) do
        if u.cmd == "chara_show" and u.line == 6 then foundChara = true end
    end
    check("chara_show reported at line 6", foundChara)
    check("iscript block flagged", #rep.iscript_blocks == 1
          and rep.iscript_blocks[1] == 14)
    check("strict blocking detected", M.hasBlocking(rep))

    -- 5. convert rebuild: comments preserved + re-tokenizable
    local out = rep.output
    check("comment preserved", out:find("KAG3 legacy scene", 1, true) ~= nil)
    check("label preserved", out:find("*start", 1, true) ~= nil)
    check("&f.hp converted in output", out:find("text=\"HP: %f.hp%", 1, true) ~= nil)
    check("&& intact in output", out:find("MP: %mp.mp%\"", 1, true) ~= nil)
    check("TJS && translated to and in output",
          out:find("f.hp > 10 and f.flag ~= 0", 1, true) ~= nil)
    local retoks = tokenizer.parse(out)
    check("output re-tokenizes", type(retoks) == "table" and #retoks > 0)
    check("waitse renamed to waitsound in output",
          out:find("waitse", 1, true) == nil
          and out:find("[waitsound]", 1, true) ~= nil)
    check("unsupported kept verbatim (reported, not deleted)",
          out:find("chara_show", 1, true) ~= nil)
end

-- ---------------------------------------------------------------------------
-- 5b. clean scene: no unsupported, strict not blocking
-- ---------------------------------------------------------------------------
local clean = [[
*start
[ch text="hello &f.name"]
[jump target=*end]
*end
[stop]
]]
local tmp2 = os.tmpname() .. ".ks"
f = io.open(tmp2, "w")
f:write(clean)
f:close()
local rep2 = M.processScene(tmp2)
check("clean scene parses", rep2 ~= nil)
if rep2 then
    check("clean scene: no unsupported", #rep2.unsupported == 0)
    check("clean scene: no iscript", #rep2.iscript_blocks == 0)
    check("clean scene: not strict-blocking", not M.hasBlocking(rep2))
    check("clean scene: embed converted", rep2.converted_embeds >= 1)
end

-- ---------------------------------------------------------------------------
-- 6. error handling
-- ---------------------------------------------------------------------------
local rep3, err3 = M.processScene(os.tmpname() .. "-nonexistent.ks")
check("missing file returns error", rep3 == nil and err3 ~= nil)


-- ---------------------------------------------------------------------------
-- 7. round-71 KAG3-compat commands: known (not UNSUPPORTED) + param aliases
-- ---------------------------------------------------------------------------
local R71_KNOWN = {
    "csp", "csd", "csl",
    "add", "sub", "mul", "div", "mod", "dec",
    "vibrate", "textspeed", "cps",
    "preload",
}
for _, cmd in ipairs(R71_KNOWN) do
    local nc, notes = M.convertCommand(cmd, {})
    local unsup = false
    for _, n in ipairs(notes) do
        if n:find("UNSUPPORTED", 1, true) then unsup = true end
    end
    check("round-71 known: " .. cmd, nc == cmd and not unsup)
end

-- KAG3 -> engine parameter aliases flow through processScene:
--   [add var=...] -> [add name=...]  (math contract is name= + value/amount=)
--   [csp]/[csl] left/top=... -> x/y=...  (engine pixel-coordinate positions)
--   [palette] passes through as KNOWN but is surfaced as a non-blocking
--   conflict note (KAG3 index palette vs engine LUT grading).
local r71scene = [[
*start
[csp name="hero" layer="0" left="320" top="240"]
[csl name="hero" layer="0" left="340" top="260"]
[add var="f.hp" value="5"]
[dec var="f.hp"]
[vibrate time="300"]
[textspeed 50]
[cps 60]
[notify msg="saved"]
[palette effect="night"]
[preload path="bg/01.png"]
]]
local tmp3 = os.tmpname() .. ".ks"
local f3 = io.open(tmp3, "w")
f3:write(r71scene)
f3:close()
local rep71 = M.processScene(tmp3)
check("round-71 scene parses", rep71 ~= nil)
if rep71 then
    local out = rep71.output
    check("round-71 scene: no unsupported", #rep71.unsupported == 0)
    check("csp left->x", out:find('left="320"', 1, true) == nil
          and out:find('x="320"', 1, true) ~= nil)
    check("csp top->y", out:find('top="240"', 1, true) == nil
          and out:find('y="240"', 1, true) ~= nil)
    check("csl left/top->x/y", out:find('top="260"', 1, true) == nil
          and out:find('y="260"', 1, true) ~= nil)
    check("add var->name", out:find('var="f.hp"', 1, true) == nil
          and out:find('name="f.hp" value="5"', 1, true) ~= nil)
    check("dec var->name", out:find('[dec name="f.hp"]', 1, true) ~= nil)
    check("vibrate kept", out:find('[vibrate time="300"]', 1, true) ~= nil)
    check("textspeed positional kept", out:find('[textspeed 50]', 1, true) ~= nil)
    check("cps positional kept", out:find('[cps 60]', 1, true) ~= nil)
    check("notify kept", out:find('[notify msg="saved"]', 1, true) ~= nil)
    check("palette passthrough", out:find('[palette effect="night"]', 1, true) ~= nil)
    check("preload kept", out:find('[preload path="bg/01.png"]', 1, true) ~= nil)
    local palConflict = false
    for _, cf in ipairs(rep71.conflicts or {}) do
        if cf.cmd == "palette" then palConflict = true end
    end
    check("palette conflict noted (advisory)", palConflict)
    check("conflict not strict-blocking", not M.hasBlocking(rep71))
end
-- cleanup
os.remove(tmp)
os.remove(tmp2)
os.remove(tmp3)

-- ---------------------------------------------------------------------------
-- 8. round-73 deep-import coverage: [macro]..[endmacro] arg refs, [emb],
--    star-form [jump], [goto] -> [jump], [wait]/[delay], combined [if]
--    TJS operators, and [iscript] verbatim passthrough.
-- ---------------------------------------------------------------------------
check("goto renamed to jump", (function()
    local nc, _ = M.convertCommand("goto", {})
    return nc == "jump"
end)())
check("wait is known", (function()
    local nc, notes = M.convertCommand("wait", {})
    for _, n in ipairs(notes) do
        if n:find("UNSUPPORTED", 1, true) then return false end
    end
    return nc == "wait"
end)())
check("delay is known (KAG3 wait alias)", (function()
    local nc, notes = M.convertCommand("delay", {})
    for _, n in ipairs(notes) do
        if n:find("UNSUPPORTED", 1, true) then return false end
    end
    return nc == "delay"
end)())
check("macro/endmacro known (not unsupported)", (function()
    local okM, okE = false, false
    local _, nM = M.convertCommand("macro", {})
    local _, nE = M.convertCommand("endmacro", {})
    okM = true
    for _, n in ipairs(nM) do if n:find("UNSUPPORTED", 1, true) then okM = false end end
    okE = true
    for _, n in ipairs(nE) do if n:find("UNSUPPORTED", 1, true) then okE = false end end
    return okM and okE
end)())
-- convertMacroArgs unit cases (needs require of M).
check("macro arg &1 -> %1%", M.convertMacroArgs("&1") == "%1%")
check("macro arg &2 -> %2%", M.convertMacroArgs("&2") == "%2%")
check("macro named arg &who -> %who%", M.convertMacroArgs("&who") == "%who%")
check("macro arg ns var shielded (&f.x)", M.convertMacroArgs("&f.x raw") == "&f.x raw")
check("macro arg non-AMP ns shielded (&kag.status)",
      M.convertMacroArgs("&kag.status") == "&kag.status")
check("macro arg && protected", M.convertMacroArgs("a && &1") == "a && %1%")

-- A single scene exercising every deep-import construct at once.
local r73 = [[
*start
[macro greeting args="who"]
Hello &who, HP &f.hp, p1 &1
[endmacro]
[iscript]
var legacy_tjs = 1;  // kept verbatim
[/endscript]
[emb exp="f.hp + 1"]
[if exp="f.a && f.b || !f.c"]
[ch text="cond"]
[endif]
[wait time="100"]
[delay time="200"]
[jump *finale]
*mid
[jump target=*finale]
*finale
[ch text="done"]
[stop]
]]
local tmp73 = os.tmpname() .. ".ks"
local f73 = io.open(tmp73, "w")
f73:write(r73)
f73:close()
local rep73 = M.processScene(tmp73)
check("round-73 scene parses", rep73 ~= nil)
if rep73 then
    local out = rep73.output
    check("macro body &who -> %who%", out:find("Hello %who%,", 1, true) ~= nil)
    check("macro body &f.hp -> %f.hp%", out:find("HP %f.hp%,", 1, true) ~= nil)
    check("macro body &1 -> %1%", out:find(", p1 %1%", 1, true) ~= nil)
    check("macro head args= preserved", out:find('[macro greeting args="who"]', 1, true) ~= nil)
    check("macro tail endmacro preserved", out:find("[endmacro]", 1, true) ~= nil)
    check("iscript kept verbatim", out:find("var legacy_tjs = 1;", 1, true) ~= nil
          and out:find("[/endscript]", 1, true) ~= nil)
    check("emb exp translated", out:find('[emb exp="f.hp + 1"]', 1, true) ~= nil)
    check("if TJS &&/||/! -> and/or/not",
          out:find("f.a and f.b or not f.c", 1, true) ~= nil)
    check("wait kept", out:find('[wait time="100"]', 1, true) ~= nil)
    check("delay kept (no unsupported)", out:find('[delay time="200"]', 1, true) ~= nil)
    check("bare star jump preserved", out:find("[jump *finale]", 1, true) ~= nil)
    check("named star jump preserved", out:find("[jump target=*finale]", 1, true) ~= nil)
    check("goto not in output", out:find("[goto", 1, true) == nil
          and out:find("goto", 1, true) == nil)
end
os.remove(tmp73)

-- ---------------------------------------------------------------------------
-- 9. round-84 deep-boundary: alias matrix, RENAME matrix, macro-arg forms,
--    CONFLICT_NOTES depth, KAG3-specific commands, iscript/emb preservation.
-- ---------------------------------------------------------------------------
local function procInline(src)
    local t = os.tmpname() .. ".ks"
    local h = io.open(t, "wb"); h:write(src); h:close()
    local rp = M.processScene(t)
    os.remove(t)
    return rp
end

do
    local source = '\239\187\191; [jump ignored.ks]\r\n*start\n'
        .. '[ch text="target=word.ks"]\n[fg storage="cover.ks"]\r\n'
        .. '[iscript]local name = "old.ks"[endscript]\n'
        .. '[jump target="&f.branch.ks"]\n[call target="%route%.ks"]\n'
    local refs = "[goto Intro.ks]\r\n[call storage='夏天.ks']\n"
        .. '[jump target="Act/One.ks::*door"]\n[link storage="chapter.ks" target="*mark"]\n'
        .. '[sel text="chapter.ks" target="assets/script/End.ks::*bye"]\n'
        .. '[preload type=scene path="a.ks, sub/b.ks"]\n'
    local expected = "[jump Intro.Ksn]\r\n[call storage='夏天.Ksn']\n"
        .. '[jump target="Act/One.Ksn::*door"]\n[link storage="chapter.Ksn" target="chapter.Ksn::*mark"]\n'
        .. '[sel text="chapter.ks" target="assets/script/End.Ksn::*bye"]\n'
        .. '[preload type=scene path="a.Ksn, sub/b.Ksn"]\n'
    local converted = procInline(source .. refs)
    check("import proposes a .Ksn leaf", converted and converted.output_name
        and converted.output_name:match("%.Ksn$") and not converted.output_name:find("[/\\]"))
    check("import only rebases literal scene transfers", converted and converted.output == source .. expected)
end

-- 9a. PARAM_ALIASES full matrix: every math command var->name (quoted).
for _, c in ipairs({ "add", "sub", "mul", "div", "mod", "dec" }) do
    local sc = "*start\n[" .. c .. " var=\"f." .. c .. "\" value=\"5\"]\n[stop]\n"
    local rp = procInline(sc)
    check("r84 var->name matrix (quoted): " .. c,
        rp and rp.output:find("var=", 1, true) == nil
        and rp.output:find('name="f.' .. c .. '" value="5"', 1, true) ~= nil,
        rp and rp.output or "nil")
end
check("r84 csp left/top -> x/y (quoted)", (function()
    local rp = procInline("*start\n[csp name=\"h\" layer=\"0\" left=\"320\" top=\"240\"]\n[stop]\n")
    return rp and rp.output:find("left=", 1, true) == nil
        and rp.output:find("top=", 1, true) == nil
        and rp.output:find('x="320" y="240"', 1, true) ~= nil, rp and rp.output or "nil"
end)())
check("r84 csl left/top -> x/y (bare/unquoted)", (function()
    local rp = procInline("*start\n[csl name=h layer=0 left=300 top=200]\n[stop]\n")
    return rp and rp.output:find("left=", 1, true) == nil
        and rp.output:find("top=", 1, true) == nil
        and rp.output:find("x=300 y=200", 1, true) ~= nil, rp and rp.output or "nil"
end)())
-- Alias + explicit engine param coexist: the importer currently does NOT
-- dedup -- var->name is applied greedily, producing two name= keys whose
-- runtime winner is the LAST one (positional), not reliably the explicit
-- engine param. Lock the converted OUTPUT shape here; runtime + finding in
-- the e2e file and the report.
check("r84 alias+explicit coexist: var->name dup (quoted)", (function()
    local rp = procInline("*start\n[add var=\"f.a\" name=\"f.b\" value=\"5\"]\n[stop]\n")
    return rp and rp.output:find('add name="f.a" name="f.b"', 1, true) ~= nil,
        rp and rp.output or "nil"
end)())
check("r84 alias+explicit coexist: csp left+x -> x dup (quoted)", (function()
    local rp = procInline("*start\n[csp name=\"h\" layer=\"0\" left=\"1\" x=\"2\" top=\"3\" y=\"4\"]\n[stop]\n")
    return rp and rp.output:find('x="1" x="2" y="3" y="4"', 1, true) ~= nil,
        rp and rp.output or "nil"
end)())

-- 9b. RENAME matrix: goto->jump, waitse->waitsound; target params preserved.
check("r84 rename matrix: goto->jump, waitse->waitsound, params kept", (function()
    local rp = procInline("*start\n[goto target=*end]\n[waitse end=1]\n*end\n[stop]\n")
    if not rp then return false, "nil" end
    local ok = rp.output:find("[goto", 1, true) == nil
        and rp.output:find("[jump target=*end]", 1, true) ~= nil
        and rp.output:find("waitse", 1, true) == nil
        and rp.output:find("[waitsound end=1]", 1, true) ~= nil
        and rp.output:find("[stop]", 1, true) ~= nil
    return ok, rp.output
end)())
check("r84 waitse rename counted + params preserved", (function()
    local rp = procInline("*start\n[waitse stop=1]\n[stop]\n")
    return rp and rp.renames >= 1
        and rp.output:find("[waitsound stop=1]", 1, true) ~= nil,
        rp and rp.output or "nil"
end)())

-- 9c. Macro-arg forms in TEXT position (bare dialogue lines inside a macro
--     body): &1/&2 numeric, &name named, &f.x namespaced, && escape protected.
--     (Attribute/param-position macro args are NOT converted by the current
--     importer -- see the documented-gap check below + the round report.)
check("r84 macro body arg forms (text position)", (function()
    local rp = procInline("*start\n[macro greet args=\"who\"]\nHello &who (p1=&1 p2=&2) hp &f.hp, a && b\n[endmacro]\n[stop]\n")
    if not rp then return false, "nil" end
    local out = rp.output
    return out:find("Hello %who% (p1=%1% p2=%2%) hp %f.hp%, a && b", 1, true) ~= nil
        and out:find("[endmacro]", 1, true) ~= nil, out
end)())
-- Documented gap (round-84 finding): a KAG3 macro named arg in a COMMAND
-- PARAM inside a macro body (e.g. [ch text="hi &who"]) is left as raw &who.
-- The param-value rewrite only calls convertAmpVars (dot-namespace embeds);
-- convertMacroArgs is applied only to bare dialogue TEXT lines. Recorded so
-- a future fix can convert attr-position macro args too; the current
-- importer output is locked here so the gap is visible, not silently broken.
check("r84 [GAP] macro arg in command param NOT converted (attr position)", (function()
    local rp = procInline("*start\n[macro greet args=\"who\"]\n[ch name=\"H\" text=\"hi &who\"]\n[endmacro]\n[stop]\n")
    if not rp then return false, "nil" end
    local out = rp.output
    return out:find('text="hi &who"', 1, true) ~= nil
        and out:find('text="hi %who%"', 1, true) == nil, out
end)())
check("r84 macro body &f.x/&tf.flag namespaced (separate embed conv)", (function()
    local rp = procInline("*start\n[macro m]\n&f.hp &tf.flag\n[endmacro]\n[stop]\n")
    return rp and rp.output:find("%f.hp% %tf.flag%", 1, true) ~= nil,
        rp and rp.output or "nil"
end)())
check("r84 convertMacroArgs mixed forms shielded", (function()
    local got = M.convertMacroArgs("&1 &who &f.x a && b &kag.st")
    return got == "%1% %who% &f.x a && b &kag.st", tostring(got)
end)())

-- 9d. CONFLICT_NOTES: [palette] passes through KNOWN with an advisory NOTE,
--     never blocks in --strict, and stays usable (re-tokenizable + params in
--     the output).
check("r84 palette NOTE + known + usable + non-blocking", (function()
    local rp = procInline("*start\n[palette effect=\"night\"]\n[stop]\n")
    if not rp then return false, "nil" end
    local hasNote = false
    for _, cc in ipairs(rp.conflicts or {}) do
        if cc.cmd == "palette" and cc.note:find("NOTE", 1, true) then hasNote = true end
    end
    local retok = type(tokenizer.parse(rp.output)) == "table"
    return hasNote and #rp.unsupported == 0 and not M.hasBlocking(rp)
        and retok and rp.output:find('[palette effect="night"]', 1, true) ~= nil,
        rp.output .. " | retok=" .. tostring(retok)
end)())

-- 9e. KAG3-specific command families: unsupported commands surface a
--     suggestion ([chara_show]/[chara_hide]/[monocro]/...); the end-to-end
--     family [endtag]/[endform]/[g] are REAL KAG3-compat no-op handlers in
--     kag.lua, so they must never be RENAMED. (Round-84 finding: whether the
--     importer classifies them as KNOWN vs UNSUPPORTED is ambient-cache
--     dependent -- package.loaded["kag"] completeness at kag3_import load
--     time; here we lock only the stable "no rename" contract.) [endimage]/
--     [color] are unsupported (no suggestion in table).
for _, c in ipairs({ "chara_show", "chara_hide", "monocro", "motion", "btndef", "user" }) do
    local nc, notes = M.convertCommand(c, {})
    local unsup, sug = false, nil
    for _, n in ipairs(notes) do
        if n:find("UNSUPPORTED", 1, true) then unsup = true end
        if n:find(": ", 1, true) then sug = n:match(": (.+)$") end
    end
    check("r84 unsupported + suggestion: " .. c,
        nc == c and unsup and type(sug) == "string" and #sug > 0, tostring(sug))
end
for _, c in ipairs({ "endtag", "endform", "g" }) do
    local nc = M.convertCommand(c, {})
    check("r84 end-family (no rename): " .. c, nc == c)
end
check("r84 end-family: convertCommand returns a pair (never nil)", (function()
    local ok = true
    for _, c in ipairs({ "endtag", "endform", "g" }) do
        local nc = M.convertCommand(c, {})
        if type(nc) ~= "string" or nc == "" then ok = false end
    end
    return ok
end)())
check("r84 endimage/color unsupported", (function()
    local a, b = false, false
    local _, na = M.convertCommand("endimage", {})
    local _, nb = M.convertCommand("color", {})
    for _, n in ipairs(na) do if n:find("UNSUPPORTED", 1, true) then a = true end end
    for _, n in ipairs(nb) do if n:find("UNSUPPORTED", 1, true) then b = true end end
    return a and b
end)())

-- 9f. iscript/emb preservation + [goto] inside a macro body -> [jump].
check("r84 iscript verbatim + emb expr + goto-in-macro -> jump", (function()
    local rp = procInline("*start\n[macro m]\n[goto target=*in]\n*in\n&f.hp\n[endmacro]\n[iscript]\nvar legacy_tjs = 1;\n[/endscript]\n[emb exp=\"f.hp + 1\"]\n[m]\n[stop]\n")
    if not rp then return false, "nil" end
    local out = rp.output
    return out:find("var legacy_tjs = 1;", 1, true) ~= nil
        and out:find("[/endscript]", 1, true) ~= nil
        and out:find('[emb exp="f.hp + 1"]', 1, true) ~= nil
        and out:find("[goto", 1, true) == nil
        and out:find("[jump target=*in]", 1, true) ~= nil
        and out:find("%f.hp%", 1, true) ~= nil, out
end)())

-- Exit gate (runner convention).
if failed > 0 then
    print(string.format("KAG3 IMPORT TESTS: %d passed, %d FAILED", passed, failed))
    os.exit(1)
end
print(string.format("KAG3 IMPORT TESTS DONE (%d passed)", passed))
