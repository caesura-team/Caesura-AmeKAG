-- =============================================================================
--  Caesura (AmeKAG) — kag/expr.lua
--  KAG Neo-Genesis expression language.
--
--  Legacy KAG3 scripts use TJS-style operators in [if]/[while]/[eval]:
--      &&  ||  !   !=   cond ? a : b
--  Lua uses:      and or not ~= (a and b or c)
--  This module translates TJS expressions into Lua before compilation, so
--  old scenes run as-is instead of silently failing (previously a TJS
--  expression failed to compile, eval_expr swallowed the error and the
--  [if] silently took the else branch).
--
--  Translation is string-literal aware: operators inside '...' / "..." are
--  left untouched. Ternary is translated to `(cond and (a) or (b))`, which
--  is exact for numbers/strings and for booleans where the then-branch is
--  truthy. Nested ternaries are supported.
--
--  Error visibility: compile/runtime failures now print a scene:line
--  diagnostic instead of returning false silently.
-- =============================================================================

local expr = {}

-- Expression chunk cache, bucketed by translated source + ctx.f. A bucket
-- matches only while all five bound namespace identities still match.
-- Bounded like the scheduler's own cache.
local cache = {}
local CACHE_MAX = 128

-- AOT bytecode cache (Battle 1c): translated source -> string.dump chunk.
-- Loading a dumped chunk with `load(bc, name, "b", env)` skips Lua's
-- lexer+parser (measured ~6x faster than source load). The compiler
-- pre-generates dumps for compiled streams (_compiled.exprDumps); this
-- table back-fills lazily for hand-built/deserialized streams, so the
-- second env identity for the same source is already AOT.
local dump_cache = {}
local DUMP_CACHE_MAX = 128

-- ---------------------------------------------------------------------------
-- Character-level scanner helpers (string-literal aware)
-- ---------------------------------------------------------------------------

-- Leave unterminated literals to the Lua parser and avoid searching again
-- for every subsequent opener in their contents.
local function skip_long_string(src, at)
    local eqs = src:match("^=*", at + 1) or ""
    if src:sub(at + #eqs + 1, at + #eqs + 1) ~= "[" then return nil end
    local closer = "]" .. eqs .. "]"
    local last = src:find(closer, at + #eqs + 2, true)
    return last and last + #closer or #src + 1
end

local function skip_literal(src, at, quote)
    if quote == "[" then return skip_long_string(src, at) end
    if quote == "-" and src:byte(at + 1) == 45 then
        if src:byte(at + 2) == 91 then
            local last = skip_long_string(src, at + 2)
            if last then return last end
        end
        return src:find("[\r\n]", at + 2) or #src + 1, true
    end
    if quote ~= '"' and quote ~= "'" then return nil end
    local pattern = quote == '"' and '[\\"]' or "[\\']"
    local cursor = at + 1
    while true do
        local pos = src:find(pattern, cursor)
        if not pos then return #src + 1 end
        if src:sub(pos, pos) == quote then return pos + 1 end
        cursor = pos + 2
    end
end

-- Consume ?? as a single operator before looking for ternary boundaries.
-- Copy ordinary spans in bulk and keep quoted text completely opaque.
local operators = { ["&&"]="and", ["||"]="or", ["!="]="~=", ["??"]="or" }
local function translate_operators(src, grouped)
    if not src:find("[&|!]") and not src:find("??", 1, true) then return src end
    local out, start, cursor = {}, 1, 1
    while true do
        local pos = src:find("[&|!?'\"%[%-]", cursor)
        if not pos then break end
        local ch = src:sub(pos, pos)
        local literal = skip_literal(src, pos, ch)
        if literal then
            cursor = literal
        else
            local op = operators[src:sub(pos, pos + 1)]
            local length = 2
            if not op and ch == "!" then op, length = "not", 1 end
            if op then
                if pos > start then
                    local chunk = src:sub(start, pos - 1)
                    out[#out + 1] = chunk
                    if not chunk:find("%s$") and
                            not (grouped and op == "not" and chunk:find("[%(%[]$")) then
                        out[#out + 1] = " "
                    end
                end
                out[#out + 1] = op .. " "
                local _, space = src:find("^%s*", pos + length)
                start, cursor = space + 1, space + 1
            else
                cursor = pos + 1
            end
        end
    end
    if start == 1 then return src end
    out[#out + 1] = src:sub(start)
    return table.concat(out)
end

local function trim_end(src, start, last)
    while last >= start do
        local byte = src:byte(last)
        if byte ~= 32 and (byte < 9 or byte > 13) then break end
        last = last - 1
    end
    return last
end

-- Compile each source span once. A group owns its unmatched question marks
-- and the number of else branches to close at the next boundary. The first
-- chunk of each operand reserves the slot for a possible "((" prefix.
-- This avoids scanning generated Lua or recursing down a long ?: chain.
local closers = { ["("]=")", ["["]="]", ["{"]="}" }
local function translate(input)
    if type(input) ~= "string" then return tostring(input) end
    local src = translate_operators(input, true)
    if not src:find("?", 1, true) and not src:find(",", 1, true) then return src end

    local out, parents = {}, {}
    local group = { closing=0 }
    local first, line_end = 1, 0
    local function begin(at, strip)
        local _, space = src:find("^%s*", at)
        first = space + 1
        group.head = #out + 1
        out[group.head] = strip and "" or src:sub(at, space)
    end
    local function emit(at, strip)
        local last = strip and trim_end(src, first, at - 1) or at - 1
        out[#out + 1] = src:sub(first, last)
        -- A newly emitted suffix must not become part of a line comment.
        if strip and last >= first and last < line_end then out[#out + 1] = "\n" end
    end
    local function finish(at, strip)
        strip = strip or group.closing > 0 or group.comma
        if strip then out[group.head] = "" end
        emit(at, strip)
        if group.closing > 0 then out[#out + 1] = string.rep("))", group.closing) end
    end

    begin(1, false)
    local cursor = first
    while true do
        local pos = src:find("['\"%[%]%(%){}?:,%-]", cursor)
        if not pos then break end
        local ch = src:sub(pos, pos)
        local literal, comment = skip_literal(src, pos, ch)
        cursor = pos + 1
        if literal then
            cursor = literal
            if comment then line_end = literal end
        elseif closers[ch] then
            out[#out + 1] = src:sub(first, pos)
            parents[#parents + 1] = group
            group = { closing=0, closer=closers[ch] }
            begin(pos + 1, false)
        elseif ch == ")" or ch == "]" or ch == "}" then
            if ch ~= group.closer or #group > 0 then return src end
            finish(pos, false)
            out[#out + 1] = ch
            group = table.remove(parents)
            first = pos + 1
        elseif ch == "," and group.closer == ")" then
            if #group > 0 then return src end
            finish(pos, true)
            out[#out + 1] = ", "
            group.comma, group.closing = true, 0
            begin(pos + 1, true)
        elseif ch == "?" then
            out[group.head] = "(("
            emit(pos, true)
            out[#out + 1] = ") and ("
            group[#group + 1] = group.closing
            group.closing = 0
            begin(pos + 1, true)
        elseif ch == ":" and #group > 0 then
            finish(pos, true)
            out[#out + 1] = ") or ("
            group.closing = table.remove(group) + 1
            begin(pos + 1, true)
        end
    end
    -- Leave unbalanced input intact so diagnostics still report bad syntax.
    if #parents > 0 or #group > 0 then return src end
    finish(#src + 1, false)
    return table.concat(out)
end

-- ---------------------------------------------------------------------------
-- Public API
-- ---------------------------------------------------------------------------

--- expr.translate(source) -> Lua source. Exported for tests/tooling.
function expr.translate(source)
    if type(source) ~= "string" then return tostring(source) end
    return translate(source)
end

--- expr.translateOperators(source) — TJS operator translation ONLY
--  (&& || ! != ??), no ternary wrap. Used by [eval] where assignment
--  statements make the (a and b or c) ternary wrap invalid (round 61).
function expr.translateOperators(source)
    if type(source) ~= "string" then return tostring(source) end
    return translate_operators(source)
end

--- expr.translateAssignment(source) — translate an [eval] statement.
--  Splits at the FIRST top-level '=' and runs the FULL pipeline (ternary
--  included) on the RHS — x = cond ? a : b becomes
--  x = ((cond) and (a) or (b)), which is valid as an assignment RHS
--  (round 68: eval assignments previously never got ternary support).
--  With no assignment, falls back to operators-only translation.
function expr.translateAssignment(source)
    if type(source) ~= "string" then return tostring(source) end
    local depth, cursor, line_end = 0, 1, 0
    while true do
        local pos = source:find("['\"%[%]%(%){}=%-]", cursor)
        if not pos then break end
        local ch = source:sub(pos, pos)
        local literal, comment = skip_literal(source, pos, ch)
        cursor = pos + 1
        if literal then
            cursor = literal
            if comment then line_end = literal end
        elseif closers[ch] then
            depth = depth + 1
        elseif ch == ")" or ch == "]" or ch == "}" then
            depth = math.max(0, depth - 1)
        elseif ch == "=" then
            if source:sub(pos + 1, pos + 1) == "=" then
                cursor = pos + 2
            elseif depth == 0 and not source:sub(pos - 1, pos - 1):find("[><!~]") then
                local last = trim_end(source, 1, pos - 1)
                local separator = last < line_end and "\n= " or " = "
                return source:sub(1, last) .. separator .. translate(source:sub(pos + 1):gsub("^%s+", ""))
            end
        end
    end
    return translate_operators(source)
end

--- expr.evaluate(ctx, source) -> ok, value
--  Compiles the translated expression in the ctx variable environment
--  (ctx.f / ctx.sf / ctx.tf / ctx.mp / ctx.lf). On compile or runtime error
--  prints a scene:line diagnostic and returns false, nil -- the [if] then
--  takes the else branch, but the author sees the error.
function expr.evaluate(ctx, source)
    if type(source) ~= "string" then return true, source end
    local translated = translate(source)
    return expr.evaluateTranslated(ctx, translated, source)
end

--- expr.evaluateTranslated(ctx, translated, original) → ok, value
--  Same as evaluate() but SKIPS the TJS->Lua translation: the compile-time
--  front-end (kag/compiler.lua) already translated the source once, so the
--  runtime hot path avoids re-scanning it on every [if]/[while] evaluation
--  (measured: 400-if scene ~30% faster on the eval path). `original` is
--  used only for error diagnostics (source shown to the author).
--  Optional `dump` (Battle 1c): precompiled string.dump bytecode from the
--  compiler (_compiled.exprDumps). Loading bytecode skips Lua's lexer+
--  parser (~6x faster than source load, measured). The dump is bound to
--  the caller's env at load time (mode "b" + env), so the same dump
--  serves every env identity — a session-wide AOT win, not per-env.
function expr.evaluateTranslated(ctx, translated, original, dump)
    if type(translated) ~= "string" then return true, translated end
    -- Compare the actual namespaces before allocating fallback tables: an
    -- absent namespace is stable too. rawequal excludes user __eq methods.
    local f, sf, tf = ctx and ctx.f or nil, ctx and ctx.sf or nil, ctx and ctx.tf or nil
    local mp, lf = ctx and ctx.mp or nil, ctx and ctx.lf or nil
    local key = translated .. "\0" .. tostring(f)
    local cached = cache[key]
    local fn = cached and rawequal(cached.f, f) and rawequal(cached.sf, sf)
        and rawequal(cached.tf, tf) and rawequal(cached.mp, mp)
        and rawequal(cached.lf, lf) and cached.fn or nil
    if not fn then
        -- Bind a fresh function instead of replacing a live function's _ENV:
        -- an expression may re-enter evaluation with a different call frame.
        -- Bare identifiers resolve through f; qualified names use the five
        -- explicit namespace tables, with independent empty defaults.
        local env = { f = f or {}, sf = sf or {}, tf = tf or {}, mp = mp or {}, lf = lf or {} }
        setmetatable(env, { __index = env.f })
        -- AOT path: use the precompiled bytecode when available (either
        -- supplied by the compiler or back-filled in dump_cache). Fall
        -- back to source load on any dump failure (e.g. a dump produced
        -- by a different Lua build) — correctness beats speed.
        local bc = dump or dump_cache[translated]
        local okChunk, chunk
        if bc then
            okChunk, chunk = pcall(load, bc, "=kag_expr", "b", env)
            if okChunk and chunk and not dump_cache[translated] then
                -- Share the compiler-supplied dump session-wide: a
                -- deserialized (.ksc) stream evaluating the same
                -- expression gets the AOT path too.
                dump_cache[translated] = bc
                local n = 0
                for _ in pairs(dump_cache) do n = n + 1 end
                if n > DUMP_CACHE_MAX then
                    local keys = {}
                    for k in pairs(dump_cache) do keys[#keys + 1] = k end
                    for j = 1, math.floor(#keys / 2) do
                        dump_cache[keys[j]] = nil
                    end
                end
            end
        end
        if not bc or not okChunk or not chunk then
            okChunk, chunk = pcall(load, "return " .. translated,
                                   "=kag_expr", "t", env)
            if okChunk and chunk and not dump_cache[translated] then
                -- Back-fill: a hand-built/deserialized stream has no
                -- compiler-supplied dump; make the NEXT env identity AOT.
                local okDump, dumped = pcall(string.dump, chunk, true)
                if okDump and dumped then
                    dump_cache[translated] = dumped
                    local n = 0
                    for _ in pairs(dump_cache) do n = n + 1 end
                    if n > DUMP_CACHE_MAX then
                        local keys = {}
                        for k in pairs(dump_cache) do keys[#keys + 1] = k end
                        for j = 1, math.floor(#keys / 2) do
                            dump_cache[keys[j]] = nil
                        end
                    end
                end
            end
        end
        if okChunk and chunk then
            fn = chunk
            cache[key] = { fn = fn, f = f, sf = sf, tf = tf, mp = mp, lf = lf }
            local n = 0
            for _ in pairs(cache) do n = n + 1 end
            if n > CACHE_MAX then
                local keys = {}
                for k in pairs(cache) do keys[#keys + 1] = k end
                for j = 1, math.floor(#keys / 2) do
                    cache[keys[j]] = nil
                end
            end
        else
            local where = "?"
            if ctx then
                where = (ctx.current_scene or ctx.currentScene or "?")
                    .. ":" .. tostring(ctx.token_index or ctx.tokenIndex or "?")
            end
            print(string.format(
                "[KAG] expression error in %s: %s (source: %s)",
                where, tostring(chunk), tostring(original or translated)))
            return false, nil
        end
    end
    local ok, value = pcall(fn)
    if not ok then
        local where = "?"
        if ctx then
            where = (ctx.current_scene or ctx.currentScene or "?")
                .. ":" .. tostring(ctx.token_index or ctx.tokenIndex or "?")
        end
        print(string.format(
            "[KAG] expression runtime error in %s: %s (source: %s)",
            where, tostring(value), tostring(original or translated)))
        return false, nil
    end
    return true, value
end

--- expr.reset_cache() — test/tooling hook.
function expr.reset_cache()
    cache = {}
    dump_cache = {}
end

return expr
