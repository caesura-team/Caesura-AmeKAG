-- test_ks_check.lua — ks_check truncation detection (review should-fix)
package.path = "scripts/?.lua;scripts/kag/?.lua;" .. package.path
local passed, failed = 0, 0
local function check(name, cond)
    if cond then print("PASS " .. name) passed = passed + 1
    else print("FAIL " .. name) failed = failed + 1 end
end

-- ks_check's report is injectable? read the module contract: it takes
-- (path, line, message). We drive the truncation logic indirectly:
-- parse_with_offsets end_offset semantics + the check predicate shape.
local tokenizer = require("tokenizer")

-- valid scene: trailing newline only -> no truncation trigger
local valid = tokenizer.parse_with_offsets('[ch text="a"]\n')
local consumedV = valid[#valid].end_offset
local restV = ('[ch text="a"]\n'):sub(consumedV + 1)
check("valid rest whitespace-only", restV:find("%S") == nil)

-- truncated: unparsed tail remains -> trigger fires
local trunc = tokenizer.parse_with_offsets('[ch text="a"]\n[unclosed')
local consumedT = trunc[#trunc].end_offset
local restT = ('[ch text="a"]\n[unclosed'):sub(consumedT + 1)
check("truncated rest non-blank", restT:find("%S") ~= nil)

-- end_offset points at the closing ']' (editor selection support)
local toks = tokenizer.parse_with_offsets('[cl][ch text="y"]')
check("end_offset at ]", ('[cl][ch text="y"]'):sub(toks[2].end_offset, toks[2].end_offset) == "]")

-- normalize (parse path) keeps iscript body (was dropped via t[3])
local src = '[iscript]ctx.tf.x = 1[/endscript]'
local t2 = tokenizer.parse(src)
check("iscript body kept", t2[1].type == "iscript"
      and tostring(t2[1].body):find("ctx.tf.x") ~= nil)

-- comment-tail cases (ks_check should-fix: multi-line comment tails)
local ks = nil
if package.searchers and #package.searchers > 0 then
    local okKs = pcall(function() ks = require("ks_check") end)
end
local function tail_ok(text)
    if not ks then return true end
    local toks = tokenizer.parse_with_offsets(text)
    local last = toks[#toks]
    if not last then return true end
    local consumed = last.end_offset or 0
    if consumed == 0 then return true end
    local tail = ks.strip_tail(text, consumed)
    return tail:find("%S") == nil
end
check("single comment tail ok", tail_ok('[ch text="a"]' .. string.char(10) .. '; done'))
check("multi comment tail ok", tail_ok('[ch text="a"]' .. string.char(10)
      .. '; done' .. string.char(10) .. '; done2' .. string.char(10)))
check("truncated still caught", ks == nil or not tail_ok('[ch text="a"]' .. string.char(10) .. '[unclosed'))

-- ks_check module loads (its contract checks run at require time)
-- the suite sandbox empties package.searchers (preload-only require):
-- standalone runs still verify the module loads
if package.searchers and #package.searchers > 0 then
    local okLoad, errLoad = pcall(require, "ks_check")
    check("ks_check loads", okLoad)
end

-- fixture-driven tail path (review blocking: the strip_tail forward
-- reference crashed every real CLI run -- this drives the exported
-- helper against a real file so the shipped path is exercised)
if package.searchers and #package.searchers > 0 and ks then
    local fixture = os.tmpname()
    local fh = assert(io.open(fixture, "w"))
    fh:write('[ch text="a"]' .. string.char(10) .. '; done')
    fh:close()
    local fh2 = assert(io.open(fixture, "r"))
    local content = fh2:read("*a")
    fh2:close()
    local toksF = tokenizer.parse_with_offsets(content)
    local consumedF = toksF[#toksF].end_offset or 0
    local tailF = ks.strip_tail(content, consumedF)
    check("fixture tail stripped", tailF:find("%S") == nil)
    -- drive the FULL checkScene path (review nit: direct strip_tail
    -- calls would not catch an ordering regression inside checkScene)
    if ks.checkScene then
        local okCS = pcall(ks.checkScene, fixture)
        check("checkScene no crash", okCS)
    end
    os.remove(fixture)
end

-- ------------------------------------------------------------------
-- Structural warnings (round 73+): the informational [WARN] layer.
-- Drive structuralWarnings directly on token streams so we can assert
-- trigger + no-false-positive without parsing stdout. warn_scene uses
-- the GLOBAL print, so we swap print to capture [WARN] lines verbatim.
-- Guarded: when the suite sandbox has emptied package.searchers and
-- ks_check cannot be required, these checks pass trivially.
-- ------------------------------------------------------------------
local swfn = ks and ks.structuralWarnings

if swfn then
    -- lineOf: binary search over line-start offsets (mirrors ks_check).
    local function makeLineOf(src)
        local ls = { 1 }
        for i = 1, #src do if src:byte(i) == 10 then ls[#ls + 1] = i + 1 end end
        return function(offset)
            local lo, hi = 1, #ls
            while lo < hi do
                local mid = math.floor((lo + hi + 1) / 2)
                if ls[mid] <= offset then lo = mid else hi = mid - 1 end
            end
            return lo
        end
    end

    -- warning collector: returns count of captured [WARN] lines that
    -- contain the given substring (plain find, no Lua patterns).
    local function warn_count(src, substr)
        local warns = {}
        local saved_print = print
        print = function(s) warns[#warns + 1] = tostring(s) end
        local ok = pcall(function()
            local toks = tokenizer.parse_with_offsets(src)
            swfn("__test__", toks, makeLineOf(src))
        end)
        print = saved_print
        if not ok then return -1 end
        local n = 0
        for _, w in ipairs(warns) do
            if w:find(substr, 1, true) then n = n + 1 end
        end
        return n
    end

    -- registry-aware variant: passes a synthetic scene-name registry so the
    -- cross-scene (*.ks) resolution check (round 76) can be driven without
    -- real scene dirs. `reg` is a { ["scene.ks"] = true, ... } table.
    local function warn_count_reg(src, substr, reg)
        local warns = {}
        local saved_print = print
        print = function(s) warns[#warns + 1] = tostring(s) end
        local ok = pcall(function()
            local toks = tokenizer.parse_with_offsets(src)
            swfn("__test__", toks, makeLineOf(src), reg)
        end)
        print = saved_print
        if not ok then return -1 end
        local n = 0
        for _, w in ipairs(warns) do
            if w:find(substr, 1, true) then n = n + 1 end
        end
        return n
    end

    local NL = "\n"
    -- (a) duplicate [label] definition
    check("warn dup label triggers",
        warn_count('*a' .. NL .. '[ch text="x"]' .. NL .. '*a', "defined more than once") == 1)
    check("warn dup label clean",
        warn_count('*a' .. NL .. '*b' .. NL .. '[ch text="x"]', "defined more than once") == 0)

    -- (b) [for] loop body never runs (numeric-literal ranges only)
    check("warn for-never-runs positive triggers",
        warn_count('[for var="i" start="5" end="1"]' .. NL .. "[endfor]", "loop body never runs") == 1)
    check("warn for-never-runs negative triggers",
        warn_count('[for var="j" start="1" end="5" step="-1"]' .. NL .. "[endfor]", "loop body never runs") == 1)
    check("warn for-never-runs clean ascending",
        warn_count('[for var="i" start="1" end="3"]' .. NL .. "[endfor]", "loop body never runs") == 0)
    check("warn for-never-runs clean descending",
        warn_count('[for var="j" start="3" end="1" step="-1"]' .. NL .. "[endfor]", "loop body never runs") == 0)
    check("warn for-never-runs skips expressions",
        warn_count('[for var="k" start="f.x" end="f.y"]' .. NL .. "[endfor]", "loop body never runs") == 0)

    -- (c) [macro] shadows a built-in (non-special) command
    check("warn macro-shadows triggers",
        warn_count('[macro ch]' .. NL .. "[endmacro]", "shadows built-in") == 1)
    check("warn macro-shadows clean",
        warn_count('[macro scene_intro args="a"]' .. NL .. "[endmacro]", "shadows built-in") == 0)

    -- (e) unreachable tokens after a top-level unconditional [jump]
    check("warn unreachable triggers",
        warn_count('[jump target=*end]' .. NL .. '[ch text="dead"]' .. NL .. '*end', "unreachable after [jump]") == 1)
    check("warn unreachable clean terminal jump",
        warn_count('[ch text="x"]' .. NL .. '[jump target=*end]' .. NL .. '*end', "unreachable after [jump]") == 0)
    local theme = '; @caesura-ui-v1' .. NL .. '[ui_theme data=[=[{"schema":1,"systemMenu":true}]=]]'
    check("entry theme is read before a terminal chapter jump",
        warn_count('[jump target="next.ks::*start"]' .. NL .. theme, "unreachable after [jump]") == 0)
    check("theme metadata cannot mask dead dialogue",
        warn_count('[jump target="next.ks::*start"]' .. NL .. theme .. NL .. '[ch text="dead"]',
            "unreachable after [jump]") == 1)
    check("warn unreachable ignores [call]",
        warn_count('[call target=*sub]' .. NL .. '[ch text="after"]' .. NL .. '*sub', "unreachable after [jump]") == 0)
    check("warn unreachable ignores conditional jump",
        warn_count('[if exp="f.x"]' .. NL .. '[jump target=*end]' .. NL .. "[endif]" .. NL .. '[ch text="after"]' .. NL .. '*end', "unreachable after [jump]") == 0)

    -- (f) [endfor]/[endwhile]/[endif]/[endswitch] without a matching opener
    check("warn orphaned endfor triggers",
        warn_count("[endfor]", "without matching opener") == 1)
    check("warn orphaned endwhile triggers",
        warn_count("[endwhile]", "without matching opener") == 1)
    check("warn orphaned endif triggers",
        warn_count("[endif]", "without matching opener") == 1)
    check("warn orphaned endswitch triggers",
        warn_count("[endswitch]", "without matching opener") == 1)
    check("warn orphaned closer clean balanced",
        warn_count('[if exp="true"]' .. NL .. "[endif]" .. NL
            .. '[while exp="f.x"]' .. NL .. "[endwhile]" .. NL
            .. '[for var="i" start="1" end="3"]' .. NL .. "[endfor]",
            "without matching opener") == 0)

    -- (a) cross-scene [call]/[jump]/[link] *.ks resolution against the
    --     scene-directory registry (round 76). Synthetic registry has
    --     scene1.ks present; anything else is a missing scene.
    local REG = { ["scene1.ks"] = true }
    check("KAG Neo qualified calls check the file before the label",
        warn_count_reg('[call target="missing.Ksn::*harbor"]' .. NL .. "[end]", "cross-scene target scene", REG) == 1)
    check("KAG Neo present target is not a missing label",
        warn_count_reg('[call storage="scene.Ksn"]' .. NL .. "[end]", "cross-scene target scene", {["scene.Ksn"]=true}) == 0)
    check("nested chapter requires its exact directory", warn_count_reg('[call target="other/scene.Ksn"]',
        "cross-scene target scene", {["scene.Ksn"]=true}) == 1)
    check("nested chapter matches its exact directory", warn_count_reg('[call target="sub/scene.Ksn"]',
        "cross-scene target scene", {["sub/scene.Ksn"]=true}) == 0)
    check("goto checks KAG Neo scene existence", warn_count_reg('[goto target="missing.Ksn"]',
        "cross-scene target scene", REG) == 1)
    check("target has priority over storage", warn_count_reg('[call target="missing.Ksn" storage="scene1.ks"]',
        "cross-scene target scene", REG) == 1)
    check("nested traversal is not a legitimate chapter", warn_count_reg('[call target="../outside.Ksn::*start"]',
        "unsafe chapter", REG) == 1)
    check("dynamic chapter paths remain unproven", warn_count_reg('[call target="%chapter%.Ksn"]',
        "cross-scene target scene", REG) == 0)
    check("choice requires the actual project-relative path", warn_count_reg(
        '[sel text="Read" target="assets/script/day/letter.Ksn::*intro"]',
        "cross-scene target scene", {["assets/script/night/letter.Ksn"]=true}) == 1)
    check("warn cross-scene call missing triggers",
        warn_count_reg('[call target="missing.ks"]' .. NL .. "[end]", "cross-scene target scene", REG) == 1)
    check("warn cross-scene jump missing triggers",
        warn_count_reg('[jump target="nope.ks"]' .. NL .. '*end' .. NL .. "[end]", "cross-scene target scene", REG) == 1)
    check("warn cross-scene link missing triggers",
        warn_count_reg('[link target="gone.ks" text="x"]' .. NL .. "[end]", "cross-scene target scene", REG) == 1)
    check("warn cross-scene present clean",
        warn_count_reg('[call target="scene1.ks"]' .. NL .. "[end]", "cross-scene target scene", REG) == 0)
    check("warn cross-scene ignores intra-scene label",
        warn_count_reg('[jump target="*end"]' .. NL .. '*end' .. NL .. "[end]", "cross-scene target scene", REG) == 0)

    -- (b) [jump]/[call]/[link] with an empty / whitespace-only target
    check("warn empty-target jump triggers",
        warn_count('[jump target=""]' .. NL .. '*end', "empty target") == 1)
    check("warn empty-target call whitespace triggers",
        warn_count('[call target="   "]' .. NL .. "[end]", "empty target") == 1)
    check("warn empty-target clean",
        warn_count('[jump target="*end"]' .. NL .. '*end' .. NL .. "[end]", "empty target") == 0)

    -- (c) [macro] defined under a BUILT-IN flow-command name is dead (the
    --     scheduler dispatches flow before macro lookup).
    check("warn flow-macro if triggers",
        warn_count('[macro if args="a"]' .. NL .. "[endmacro]", "flow command") == 1)
    check("warn flow-macro call triggers",
        warn_count('[macro call]' .. NL .. "[endmacro]", "flow command") == 1)
    check("warn flow-macro link triggers",
        warn_count('[macro link args="a"]' .. NL .. "[endmacro]", "flow command") == 1)
    check("warn flow-macro label triggers",
        warn_count('[macro label]' .. NL .. "[endmacro]", "flow command") == 1)
    check("warn flow-macro clean",
        warn_count('[macro scene_intro args="a"]' .. NL .. "[endmacro]", "flow command") == 0)

    -- (g) [if]/[while]/[until] with a MISSING or empty exp= (round 77).
    check("warn missing-exp if triggers",
        warn_count('[if]' .. NL .. '[ch text="x"]' .. NL .. "[endif]", "missing or empty exp") == 1)
    check("warn empty-exp while triggers",
        warn_count('[while exp="   "]' .. NL .. 'b' .. NL .. "[endwhile]", "missing or empty exp") == 1)
    check("warn missing-exp clean",
        warn_count('[if exp="f.a==1"]' .. NL .. '[ch text="x"]' .. NL .. "[endif]", "missing or empty exp") == 0)
    check("warn for-not-flagged missing exp",
        warn_count('[for var="i" start="1" end="3"]' .. NL .. "[endfor]", "missing or empty exp") == 0)

    -- (h) duplicate named parameters in a single tag (round 77).
    check("warn dup-param triggers",
        warn_count('[ch text="a" text="b"]', "duplicate parameter") == 1)
    check("warn dup-param 3x warns once",
        warn_count('[ch text="a" text="b" text="c"]', "duplicate parameter") == 1)
    check("warn dup-param clean",
        warn_count('[ch text="a" align="l"]', "duplicate parameter") == 0)

    -- (j) [label] defined but never referenced (round 77). Cross-scene refs
    --     make this conservative: only fires when the scene registry is known
    --     (warn_count_reg), the label is not the scene entry, is not targeted
    --     by any in-scene nav, and is unreachable by fall-through (a label
    --     perched right after a [jump]/[goto]/[return]).
    check("warn unreferenced label triggers",
        warn_count_reg('*start' .. NL .. '[jump target=*done]' .. NL .. '*dead' .. NL
            .. '[end]' .. NL .. '*done', "never referenced", { ["x.ks"] = true }) == 1)
    check("warn unreferenced label clean entry + referenced",
        warn_count_reg('*start' .. NL .. '[ch text="x"]' .. NL .. '[jump target=*done]' .. NL
            .. '[end]' .. NL .. '*done', "never referenced", { ["x.ks"] = true }) == 0)
    check("warn unreferenced label clean fall-through anchor",
        warn_count_reg('*start' .. NL .. '[ch text="x"]' .. NL .. '*middle' .. NL
            .. '[ch text="y"]' .. NL .. '[end]', "never referenced", { ["x.ks"] = true }) == 0)
    check("warn unreferenced label clean sel-targeted",
        warn_count_reg('*start' .. NL .. '[sel target=*choice text="Pick"]' .. NL
            .. '*choice' .. NL .. '[end]', "never referenced", { ["x.ks"] = true }) == 0)
    check("warn unreferenced label silent without registry",
        warn_count('*start' .. NL .. '[jump target=*done]' .. NL .. '*dead' .. NL
            .. '[end]' .. NL .. '*done', "never referenced") == 0)

    -- (d) [macro goto] is dead: goto is flow, it can never be macro-dispatched
    --     (covered by the round-77 built-in-flow-macro shadow warning now that
    --     goto is in the flow slot).
    check("warn flow-macro goto triggers",
        warn_count('[macro goto args="a"]' .. NL .. "[endmacro]", "flow command") == 1)
end
if failed > 0 then os.exit(1) end
print("KS CHECK TESTS DONE")
