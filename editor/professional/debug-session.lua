-- Installed once, via the private stdio pipe of a disposable Studio preview.
-- Boot already paused on token 1. No project file or player script is patched.
local runner, kd = require("kag_runner"), require("kag_debug")
local json, preview = require("capability_json"), require("studio_preview_layers")
local first = runner.get_ctx()
assert(first and first._kag_debug_paused, "No KAG scene paused at startup")
kd.clear_breakpoints()

-- Track source identity across macro splices. Synthetic tokens have no
-- source, so stepping skips them instead of highlighting unrelated lines.
local origins = setmetatable({}, {__mode="k"})
local function remember(tokens)
    for i, token in ipairs(tokens) do origins[token] = i end
end
remember(first.tokens)
-- Recompiling after a dynamic macro splice replaces *every* token table.
-- Carry over the remaining source identities, leaving generated code unmapped.
local compiler = require("kag.compiler")
local compile = compiler.compile
function compiler.compile(tokens)
    if not tokens or not tokens._runtime_rewritten or tokens._compiled then return compile(tokens) end
    local positions = {}
    for i, token in ipairs(tokens) do positions[i] = origins[token] end
    local result = compile(tokens)
    for i, index in pairs(positions) do origins[tokens[i]] = index end
    return result
end
local original = preview.remember
function preview.remember(path, tokens)
    original(path, tokens)
    remember(tokens)
end

local control = {}
kd.studio = control
-- #include debug-stage
-- #include studio_route_random
-- #include studio_route_guard
-- #include debug-route
-- #include debug-history
-- #include debug-breakpoints
control.bind, control.watch = rules.bind, rules.watch
-- A single click or auto tick may reach a new wait inside the same batch.
-- An instruction counter distinguishes even repeated visits to the same line.
local epoch = 1
control.enableRoute=route.enable
function control.route()
    return history.trace(runner.get_ctx())
end
function control.stage(expected)
    if expected and epoch ~= expected then return "stale" end
    if not runner.get_ctx() then return "stale" end
    return stage.read()
end
function control.adjust(payload)
    stage.edit(payload)
    if route.enabled then route.cut("debug-edit") end
    history.edited(runner.get_ctx(), rules.counters())
    return true
end
function control.edit(payload)
    rules.edit(payload)
    -- A page that is already waiting cannot replace its pre-dispatch
    -- checkpoint, but an edit to that page still invalidates the replay.
    if route.enabled then route.cut("debug-edit") end
    history.edited(runner.get_ctx(), rules.counters())
    return true
end
local reason, limit, pending = "entry", nil, nil
local hit, description, exception, restoring
local replaying, replay_failed
local function trap(_, message)
    exception = type(message) == "string" and message or "KAG command failed"
    if #exception > 4096 or (utf8 and not utf8.len(exception)) then exception = "KAG command failed (invalid or long message)" end
    reason, limit, hit, description = "exception", nil, nil, exception
    coroutine.yield("__kag_pause")
    local ctx = runner.get_ctx()
    ctx._command_error, ctx.stop_flag = true, true
end

local function arm_error(ctx)
    if ctx.handle_error == ctx._default_error_handler then
        ctx.handle_error = trap
    end
end
arm_error(first)
function control.begin(stop)
    hit = rules.check(first, 1)
    if hit then reason = "breakpoint" end
    history.record(first, stop or hit ~= nil, rules.counters())
    return control.events()
end

function control.rewind(previous, choice_id)
    local ctx = assert(runner.get_ctx())
    local counts, why = history.restore(ctx, previous, exception ~= nil or ctx.waiting_input,choice_id)
    if not counts then return why end
    exception, limit, restoring = nil, nil, true
    rules.reset(ctx, counts)
    return "ok"
end

-- Replay owns the scheduler until the host accepts a verified stop. Pause
-- *before* every dispatch, including commands that cannot be checkpointed.
-- No breakpoint configuration or saved event is allowed to resume a token.
local static_style={font=true,pt=true,textbox=true,resetfont=true,nameplate=true}
local function admitted(ctx)
    local cmd=ctx._executing_command
    local params=ctx.tokens[ctx._executing_index][2] or {}
    -- Studio's three project templates start by selecting a font and text
    -- speed. These presentation settings have a native checkpoint contract.
    if static_style[cmd] then
        for key,value in pairs(params) do
            if key=="cond" or (type(value)=="string" and
                (value:find("[$%%&{}%c]") or value:find("..",1,true) or #value>1024)) then return false end
        end
        return true
    end
    return replay_guard.admit(ctx,cmd,params)==nil
end

local function replay_visit(ctx, position)
    if not position or route.guard(ctx) then replay_failed=true;return end
    local ok, allowed=pcall(admitted,ctx)
    if not ok or not allowed then replay_failed=true;return end
    history.record(ctx,false,rules.counters())
    if route.truncated() then replay_failed=true end
end

function control.beginReplay()
    assert(route.enabled and not replaying and first==runner.get_ctx() and first._kag_debug_paused)
    replaying=true
    replay_visit(first,origins[first.tokens[first._executing_index]])
    return true
end

function kd.check(ctx, command, index)
    epoch = epoch + 1
    arm_error(ctx)
    local position = origins[ctx.tokens[index]]
    if replaying then
        replay_visit(ctx,position)
        return "pause"
    end
    if not position then history.invalidate(ctx,"generated-token") return end
    if restoring then
        restoring, hit, description, reason = nil, nil, nil, "step"
        return "pause"
    end
    hit, description = rules.changed(ctx)
    local point = rules.check(ctx, position)
    if hit then reason = "data breakpoint"
    elseif point then
        reason, hit = "breakpoint", point
    elseif limit and #(ctx.call_stack or {}) <= limit then
        reason = pending
    else
        history.record(ctx, false, rules.counters())
        return
    end
    history.record(ctx, true, rules.counters())
    limit = nil
    return "pause"
end

-- A page click can batch many resumes in one tick. Honour the KAG pause
-- inside that batch as well as the native Lua debugger's existing guard.
runner.set_resume_adapter({
    is_paused = function()
        local ctx = runner.get_ctx()
        if ctx and ctx._kag_debug_paused then return true end
        local probe = rawget(_G, "_CAESURA_DEBUG_IS_PAUSED")
        if type(probe) == "function" then return probe() end
        return rawget(_G, "_CAESURA_DEBUG_PAUSED") == true
    end,
    resume = function(_, co, value) return coroutine.resume(co, value) end,
})

function control.resume(action)
    local ctx = assert(runner.get_ctx())
    assert(ctx._kag_debug_paused, "The scene is running")
    local depth = #(ctx.call_stack or {})
    limit = ({stepIn = math.huge, next = depth, stepOut = depth - 1})[action]
    pending = "step"
    return runner.continue_scene_debugger()
end

function control.pause()
    local ctx = runner.get_ctx()
    if ctx._kag_debug_paused then return true end
    if ctx.waiting_input then
        -- Waiting commands are already suspended. Hold their input until
        -- continue, without re-executing the dialogue or consuming a choice.
        ctx._kag_debug_paused = true
        kd.set_paused(true)
        reason, limit, hit, description = "pause", nil, nil, nil
    else
        limit, pending = math.huge, "pause"
    end
    return true
end

local function apply_input(x, y, expected)
    local ctx = runner.get_ctx()
    if expected ~= epoch or not ctx or ctx._kag_debug_paused or not ctx.waiting_input then return false end
    local buttons=ctx._choiceButtonsActive
    local input=route.input(x,y,epoch,ctx)
    _G._GAME_MOUSE_X, _G._GAME_MOUSE_Y = x, y
    if type(_G._KAG_onClick) == "function" then _G._KAG_onClick() else runner.on_click() end
    return true,route.selected(input,buttons,ctx._selectedChoice)
end

function control.input(x, y, expected)
    return (apply_input(x,y,expected))
end

-- A bounded, raw snapshot. Never invoke project metamethods or evaluate a
-- watch expression in Lua. Globals are shared, lf/mp belong to each frame.
local function snapshot(ctx)
    local remaining, budget = 2048, 65536
    local function copy(value, depth)
        local kind = type(value)
        if kind == "boolean" then return value end
        if kind == "number" then
            if value * 0 ~= 0 then return tostring(value) end
            return value
        end
        if kind == "string" then
            if #value > math.min(budget, 8192) then return "<long string>" end
            budget = budget - #value
            if utf8 and not utf8.len(value) then return "<binary>" end
            return value
        end
        if kind ~= "table" then return "<" .. kind .. ">" end
        if depth > 5 then return "<depth limit>" end
        local object = json.object()
        for key, item in next, value do
            if remaining <= 0 or budget <= 0 then object["…"] = "<limit>" break end
            remaining = remaining - 1
            if type(key) == "number" or (type(key) == "string" and #key <= 256
                and (not utf8 or utf8.len(key))) then
                local name = tostring(key)
                budget = budget - #name
                object[name] = copy(item, depth + 1)
            end
        end
        return object
    end
    local frames = json.array()
    local function frame(owner, index, command)
        frames[#frames+1] = {
            scene = owner.scene or owner.current_scene, index = origins[owner.tokens[index]] or 0,
            command = command, lf = copy(owner.lf or {}, 0), mp = copy(owner.mp or {}, 0),
        }
    end
    local current = ctx._executing_index or ctx.token_index
    frame(ctx, current, ctx._executing_command or (ctx.tokens[current] or {})[1] or "input")
    local stack = ctx.call_stack or {}
    for i = #stack, 1, -1 do
        frame(stack[i], stack[i].index - 1, "call")
    end
    return assert(json.encode({reason = reason, frames = frames, hit = hit, description = description,
        f = copy(ctx.f, 0), sf = copy(ctx.sf, 0), tf = copy(ctx.tf, 0)}))
end

function control.state()
    local ctx = runner.get_ctx()
    if not ctx or ctx._command_error then return "error" end
    if ctx._session_active == false then return "ended" end
    if ctx._kag_debug_paused then return snapshot(ctx) end
    if ctx.waiting_input then
        hit, description = rules.changed(ctx)
        if hit then
            reason, limit = "data breakpoint", nil
            ctx._kag_debug_paused = true
            kd.set_paused(true)
            return snapshot(ctx)
        end
        -- The panel shows one still per wait. Finish revealing the line
        -- before capture, without consuming the page or making a choice.
        if not ctx._choiceMode and ctx.reveal and
            require("kag.text_scene").get_state(ctx).reveal_chars < ctx.reveal.total then
            runner.on_click()
        end
        return "waiting"
    end
    return "running"
end
function control.events()
    local state = control.state()
    if state == "waiting" then state = state .. ":" .. epoch end
    return rules.flush() .. "\n" .. state
end

function control.replayState()
    local ctx=runner.get_ctx()
    if not replaying or not ctx or ctx._command_error or ctx._session_active==false then return "ended" end
    if replay_failed or route.truncated() then return "barrier" end
    if not ctx._kag_debug_paused and not ctx.waiting_input then return "running" end
    if not ctx._kag_debug_paused then control.state() end
    local index=ctx._executing_index or ctx.token_index
    local token=ctx.tokens[index]
    local kind=exception and "exception" or (ctx.waiting_input and "waiting" or "token")
    return (assert(json.encode({kind=kind,logical=route.cursor(),epoch=epoch,
        index=origins[token] or 0,scene=ctx.current_scene,command=ctx._executing_command or token[1],
        depth=#(ctx.call_stack or {}),menu=ctx.waiting_input and route.menu(ctx) or nil})))
end

function control.replayNext(step)
    assert(replaying and not replay_failed and not exception and step==route.cursor())
    local ctx=assert(runner.get_ctx())
    assert(ctx._kag_debug_paused and not ctx.waiting_input and not route.guard(ctx))
    runner.continue_scene_debugger()
    return true
end

function control.replayInput(x,y,expected,step)
    assert(replaying and not replay_failed and not exception and step==route.cursor())
    local ok,pick=apply_input(x,y,expected)
    assert(ok)
    return pick
end

function control.finishReplay()
    assert(replaying and not replay_failed and not route.truncated())
    local ctx=assert(runner.get_ctx())
    if not ctx._kag_debug_paused then assert(ctx.waiting_input and control.pause()) end
    if not exception then reason="step" end
    replaying=false
    return control.events()
end
return "ready"
