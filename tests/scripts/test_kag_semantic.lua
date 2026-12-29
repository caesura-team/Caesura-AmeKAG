-- =============================================================================
--  Caesura (AmeKAG) — test_kag_semantic.lua
--  Unit tests for KAG Unified Semantic Representation & AST Layer
-- =============================================================================

local BS = string.char(92)
local here = (arg and arg[0] and arg[0]:match("(.*[/" .. BS .. "])")) or "scripts/"
if not package.path:find(here, 1, true) then
    package.path = here .. "?.lua;" .. here .. "?/init.lua;" .. "scripts/?.lua;scripts/?/init.lua;" .. package.path
end

local semantic = require("kag.semantic")

local passed = 0
local failed = 0

local function check(cond, msg)
    if cond then
        passed = passed + 1
        print("  [PASS] " .. msg)
    else
        failed = failed + 1
        print("  [FAIL] " .. msg)
    end
end

print("=== Running KAG Semantic Layer Tests ===")

-- 1. Basic labels and commands
local ks1 = [[
*start
[bg storage="assets/bg/room.png" time=500]
[ch name="Mio" text="Hello world!"]
[p]
[jump target=*next]

*next
[ending name="happy_end"]
]]

local m1 = semantic.parse(ks1, "scene1.ks")
check(#m1.nodes == 7, "Node count equals 7 (2 labels + 5 commands)")
check(m1.labels["*start"] ~= nil, "Label *start recognized")
check(m1.labels["*next"] ~= nil, "Label *next recognized")
check(#m1.jumps == 1, "Jump count equals 1")
check(m1.jumps[1].target == "*next", "Jump target matches *next")
check(#m1.endings == 1, "Ending count equals 1")
check(m1.endings[1].name == "happy_end", "Ending name matches happy_end")

do
    local model = semantic.parse('[jump target="Act/夏天.Ksn::*harbor"]\n'
        .. '[call target="Next.Ksn"]\n[sel text="Old" target="assets/script/Old.ks::*intro"]', "story.Ksn")
    check(model.jumps[1].target == "Act/夏天.Ksn::*harbor", "Qualified chapter keeps its path and case")
    check(model.calls[1].target == "Next.Ksn", "KAG Neo call is not a local label")
    check(model.choices[1].target == "assets/script/Old.ks::*intro", "Qualified legacy choices still resolve")
    local storage = semantic.parse('[jump storage="Next.Ksn"]\n[call storage="chapter.Ksn::*start"]\n'
        .. '[button text="Read" storage="assets/script/Act.Ksn"]', "story.Ksn")
    check(storage.jumps[1].target == "Next.Ksn", "Storage jumps resolve as scenes")
    check(storage.calls[1].target == "chapter.Ksn::*start", "Storage calls retain anchors")
    check(storage.choices[1].target == "assets/script/Act.Ksn", "Storage choices retain the runtime root")
end

-- 2. Choice branching and Select block
local ks2 = [[
*start
[select]
[sel target=*left text="Go Left"]
[sel target=*right text="Go Right"]
[endselect]

*left
[jump target=*end]

*right
[jump target=*end]

*end
[ending]
]]

local m2 = semantic.parse(ks2, "choices.ks")
check(#m2.choices == 2, "Choice count equals 2")
check(m2.choices[1].target == "*left" and m2.choices[1].text == "Go Left", "First choice targets *left")
check(m2.choices[2].target == "*right" and m2.choices[2].text == "Go Right", "Second choice targets *right")
check(#m2.flow_graph.edges == 4, "Flow graph has 4 edges (2 choices + 2 jumps)")

-- 3. Translatable strings & deterministic hashing
local ks3 = [[
[ch name="Hero" text="Line one."]
[ch name="Hero" text="Line one."]
[notify msg="Saved!"]
]]

local m3 = semantic.parse(ks3, "trans.ks")
check(#m3.translatables == 3, "Translatables extracted (2 ch + 1 notify)")
check(m3.translatables[1].speaker == "Hero", "Speaker identified as Hero")
check(m3.translatables[3].kind == "notify", "Notify translatable identified")
-- Deterministic hashing
local m3_again = semantic.parse(ks3, "trans.ks")
check(m3.translatables[1].key == m3_again.translatables[1].key, "Translation keys are deterministic")

-- 4. Diagnostics: Broken jump target
local ks4 = [[
*start
[jump target=*nonexistent]
]]

local m4 = semantic.parse(ks4, "broken.ks")
local has_broken_error = false
for _, d in ipairs(m4.diagnostics) do
    if d.code == "BROKEN_JUMP_TARGET" then has_broken_error = true end
end
check(has_broken_error, "Broken jump target detected by diagnostics")

-- A placeholder in a named macro body is not a static label. Do not
-- execute macros to build the graph or change the compiler's input.
do
    local function count(model, code)
        local n = 0
        for _, d in ipairs(model.diagnostics) do
            if d.code == code then n = n + 1 end
        end
        return n
    end
    local scene = "tests/fixtures/macro_target.Ksn"
    local model = semantic.parse_file(scene)
    local jump = model.jumps[1]
    local node = model.nodes[jump.node_id]
    check(jump.target == "%dest%" and jump.dynamic and node.dynamic
        and node.params.target == "%dest%" and node.target == "%dest%",
        "Macro target retains its literal argument and is marked dynamic")
    check(jump.line == 2 and jump.col == 17 and node.line == jump.line and node.col == jump.col,
        "Macro target retains the command position")
    local warning
    for _, d in ipairs(model.diagnostics) do
        if d.code == "DYNAMIC_MACRO_TARGET" then warning = d end
    end
    check(warning and warning.line == 2 and warning.col == 17 and warning.severity == "WARN"
        and count(model, "BROKEN_JUMP_TARGET") == 0, "Lint defers the argument to expansion without a broken label")
    check(#model.flow_graph.edges == 0 and not semantic.to_mermaid(model):find('|"jump"|', 1, true),
        "The graph invents neither a placeholder edge nor a resolved call-site edge")
    local lines = {}
    local cli = setmetatable({
        arg = {[0] = "scripts/kag_semantic.lua", "flow", scene, "--format", "json", "--lint"},
        print = function(line) lines[#lines + 1] = line end,
    }, {__index = _G})
    assert(loadfile(cli.arg[0], "t", cli))()
    local output = table.concat(lines, "\n")
    check(output:find("DYNAMIC_MACRO_TARGET", 1, true) and output:find("after expansion", 1, true)
        and not output:find("All story jumps", 1, true) and not output:find("*%dest%", 1, true),
        "Flow lint reports deferred targets without declaring every transfer resolved")
    local compiled = require("kag.compiler").compile_from_ast(model)
    local found = false
    for _, token in ipairs(compiled) do
        if token[1] == "jump" and token[2].target == "*ok" then found = true end
    end
    check(found, "Compiler still inlines the macro argument into the real call site")

    local nested = semantic.parse('[macro wrap args="suffix"]\n[goto "*chapter_%suffix%"]\n'
        .. '[macro name=inner][call target="%1%"][endmacro]\n'
        .. '[select][sel text="Read" target="*part%2%"][endselect]\n'
        .. '[button text="More" target="%item_2%"][link target="%link%"]\n'
        .. '[jump target="*missing"][endmacro]\n[jump target="*known"]\n*known', "nested.Ksn")
    check(count(nested, "DYNAMIC_MACRO_TARGET") == 5 and nested.calls[1].target == "%1%"
        and nested.choices[1].target == "*part%2%" and nested.jumps[1].target == "*chapter_%suffix%",
        "Nested named and positional arguments, including fragments, stay unresolved")
    check(count(nested, "BROKEN_JUMP_TARGET") == 1 and #nested.flow_graph.edges == 2
        and nested.flow_graph.edges[1].to == "*missing" and nested.flow_graph.edges[2].to == "*known",
        "Real missing and valid static jumps still appear inside and after macros")

    for _, command in ipairs({
        'jump *missing file="%dest%"', 'goto *missing file="%dest%"', 'call *missing label="%dest%"',
        'button *missing text="Go" label="%dest%"', 'sel *missing jump="%dest%"', 'link *missing label="%dest%"',
    }) do
        local mixed = semantic.parse('[macro hop][' .. command .. '][endmacro]', "mixed.Ksn")
        check(count(mixed, "DYNAMIC_MACRO_TARGET") == 0 and #mixed.flow_graph.edges == 1
            and mixed.flow_graph.edges[1].to == "*missing" and mixed.diagnostics[1].severity == "ERROR",
            "A placeholder in an unrelated field cannot hide the actual target: " .. command)
    end
    local actual = semantic.parse('[macro hop][jump *missing storage="%dest%"]'
        .. '[call "%1%" label="*ignored"][button target="*missing" storage="%ignored%"][endmacro]')
    check(count(actual, "DYNAMIC_MACRO_TARGET") == 2 and actual.calls[1].target == "%1%"
        and count(actual, "BROKEN_CHOICE_TARGET") == 1 and #actual.flow_graph.edges == 1,
        "Only the operand selected by the runtime decides whether the target is dynamic")
    local empty_alias = semantic.parse('[macro hop][jump "%dest%" file=""][call "%1%" label=""][endmacro]')
    check(count(empty_alias, "DYNAMIC_MACRO_TARGET") == 2,
        "Empty legacy fields do not hide positional placeholders")
    local overlap = semantic.parse('[macro hop][jump *missing file="*ok"][call *missing label="*ok"]'
        .. '[jump *ok file="*missing"][endmacro]\n*ok')
    check(count(overlap, "BROKEN_JUMP_TARGET") == 1 and count(overlap, "BROKEN_CALL_TARGET") == 1
        and overlap.jumps[1].target == "*missing" and overlap.jumps[2].target == "*ok",
        "Static operands in a macro use the same target priority as its placeholders")

    for _, source in ipairs({
        '[jump target="%dest%"]', '[macro][jump target="%dest%"][endmacro]',
        '[macro name=""][jump target="%dest%"][endmacro]', '[macro bad-name][jump target="%dest%"][endmacro]',
        '[macro hop][jump target="%dest%"]', '[macro hop][endmacro][jump target="%dest%"]',
        '[macro outer][macro inner][jump target="%dest%"][endmacro]',
        '[macro][macro inner][jump target="%dest%"][endmacro][endmacro]',
        '[macro hop][jump file="%dest%"][endmacro]',
        '; [macro hop]\n[jump target="%dest%"][endmacro]',
        '[macro hop][jump target="*missing%"][endmacro]', '[macro hop][jump target="*missing%%"][endmacro]',
        '[macro hop][jump target="%bad-name%"][endmacro]', '[macro hop][jump target="%f.route%"][endmacro]',
        '[macro hop][jump target="$f.route"][endmacro]', '[macro hop][jump target="&f.route"][endmacro]',
    }) do
        local invalid = semantic.parse(source, "invalid.Ksn")
        check(count(invalid, "DYNAMIC_MACRO_TARGET") == 0 and count(invalid, "BROKEN_JUMP_TARGET") == 1,
            "Unresolved literal remains an error: " .. source)
    end
    local unsupported = semantic.parse('[macro hop][call label="%dest%"][button jump="%dest%"][endmacro]')
    check(count(unsupported, "BROKEN_CALL_TARGET") == 1 and count(unsupported, "BROKEN_CHOICE_TARGET") == 1,
        "Fields ignored by the runtime cannot make an unsupported target dynamic")
end

-- 5. Diagnostics: Unclosed select block
local ks5 = [[
*start
[select]
[sel target=*start text="Repeat"]
]]

local m5 = semantic.parse(ks5, "unclosed.ks")
local has_unclosed_error = false
for _, d in ipairs(m5.diagnostics) do
    if d.code == "UNCLOSED_BLOCK" then has_unclosed_error = true end
end
check(has_unclosed_error, "Unclosed select block detected by diagnostics")

-- 6. Diagnostics: Unreferenced (orphan) label
local ks6 = [[
*start
[ending]

*orphan_label
[ch text="Never reached."]
]]

local m6 = semantic.parse(ks6, "orphan.ks")
local has_orphan_warn = false
for _, d in ipairs(m6.diagnostics) do
    if d.code == "UNREFERENCED_LABEL" and d.message:find("orphan_label", 1, true) then
        has_orphan_warn = true
    end
end
check(has_orphan_warn, "Unreferenced orphan label detected as warning")

-- 7. Call and return
local ks7 = [[
*start
[call target=*sub]
[ending]

*sub
[ch text="In subroutine"]
[return]
]]

local m7 = semantic.parse(ks7, "sub.ks")
check(#m7.calls == 1, "Call count equals 1")
check(m7.calls[1].target == "*sub", "Call target matches *sub")

-- 8. Quoted strings with escapes
local ks8 = [[
[ch name="Author" text="He said: \"Hello world!\""]
[set var="f.msg" value='It\'s nice!']
]]

local m8 = semantic.parse(ks8, "escapes.ks")
check(m8.nodes[1].params.text == 'He said: \\"Hello world!\\"', "Quoted text with inner escape captured")
check(m8.nodes[2].params.value == "It\\'s nice!", "Quoted single-quote escape captured")

-- 9. Expressions recognition
local ks9 = [[
[if exp="f.trust > 0 && f.clues == 3"]
[ch text="True branch"]
[endif]
]]

local m9 = semantic.parse(ks9, "expr.ks")
check(m9.nodes[1].cmd == "if", "If node parsed")
check(m9.nodes[1].params.exp == "f.trust > 0 && f.clues == 3", "Expression preserved")

-- 10. Exporters: Mermaid, JSON, CSV, PO
local mermaid_str = semantic.to_mermaid(m2)
check(mermaid_str:find("flowchart TD", 1, true) ~= nil, "Mermaid flowchart generated")
check(mermaid_str:find("Go Left", 1, true) ~= nil, "Mermaid contains choice edge label")

local json_str = semantic.to_json(m1)
check(json_str:find('"file":"scene1.ks"', 1, true) ~= nil, "JSON serializer outputs valid file field")

local csv_str = semantic.to_csv(m3)
check(csv_str:find("Key,File,Line,Col,Speaker,Kind,SourceText", 1, true) ~= nil, "CSV header formatted properly")

local po_str = semantic.to_po(m3)
check(po_str:find("msgid", 1, true) ~= nil, "PO format generated with msgid")

-- 11. Compiler AST Integration
local comp = require("kag.compiler")
local compiled1 = comp.compile_from_ast(m1)
check(compiled1._compiled ~= nil, "compile_from_ast creates _compiled side-table")
check(compiled1._compiled.labels.start == 1, "compile_from_ast maps runtime label start to token index 1")

local compiled_src = comp.compile_from_source([[
*main
[ch text="Hello from source"]
[jump target=*main]
]], "test_source.ks")
check(compiled_src._compiled ~= nil, "compile_from_source creates compiled stream")
check(compiled_src._compiled.labels.main == 1, "compile_from_source maps runtime label main")

-- 12. Tooling names retain the star; bare arguments retain their runtime type.
local bare_model = semantic.parse("*entry\n[switch flag]\n[case yes]\n[endswitch]\n"
    .. "[set f.value 7 value=9]", "bare.ks")
check(bare_model.nodes[1].name == "*entry" and bare_model.labels["*entry"] ~= nil,
    "Semantic label names retain their star for tooling")
check(bare_model.nodes[2].params[1] == "flag"
    and bare_model.nodes[2].positional_params[1] == "flag"
    and bare_model.nodes[2].params.flag == nil,
    "Bare flag is a positional string, not a named boolean")
check(bare_model.nodes[5].params[1] == "f.value"
    and bare_model.nodes[5].params[2] == "7"
    and bare_model.nodes[5].params.value == "9",
    "Mixed bare and named parameters keep positions and explicit named precedence")

print(string.format("\nKAG Semantic AST Tests: %d passed, %d failed.", passed, failed))
if failed > 0 then os.exit(1) end
