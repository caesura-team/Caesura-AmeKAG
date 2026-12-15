-- This chunk runs inside the isolated preview VM. Keep debugger checkpoints
-- separate from the player's click history and use the native rollback commit
-- to replace the running coroutine, presentation, variables and control flow.
local snapshot = require("kag.snapshot")
local history, records = {}, {}
local owner, thread, undo
local max_records = 64
local audio = require("kag.audio_state")
local copy = require("kag.save_state").copy
local choice, retained = nil, 0

local function discard(record)
    if record and record~=choice then retained=retained-record.cost end
end

local function attached(value)
    for _,record in ipairs(records) do if value==record then return true end end
    return false
end

local function same_session(ctx)
    return ctx == owner and ctx.co == thread and ctx._undoStack == undo
end

local function reset(ctx,reason)
    if reason or ctx~=owner then
        choice=nil
        if reason then route.cut(reason) end
    end
    records = {}
    retained = choice and choice.cost or 0
    owner, thread, undo = ctx, ctx.co, ctx._undoStack
end

function history.invalidate(ctx,reason)
    reset(ctx,reason)
end

local function blocked(ctx)
    return ctx._choiceMode or ctx._inputMode or ctx._pendingRestore
        or ctx._pendingRollback or ctx._pending_transition
        or (ctx._macroStack and #ctx._macroStack > 0)
end

local function capture(ctx, stopped, counters)
    -- snapshot.capture deep-copies the call stack. Separate immutable token
    -- streams and label maps so a long script isn't copied once per caller
    -- per instruction. Reattach the exact objects on restore to keep source
    -- origins valid. Macro and choice edits replace the undo stack, which
    -- invalidates every checkpoint that might share a rewritten stream.
    local calls, streams = {}, {}
    for i, frame in ipairs(ctx.call_stack or {}) do
        calls[i] = {scene=frame.scene, index=frame.index, control=frame.control, lf=frame.lf, mp=frame.mp}
        streams[i] = {tokens=frame.tokens, labels=frame.label_index, shared_mp=frame.mp == ctx.mp}
    end
    local view = setmetatable({call_stack=calls}, {__index=ctx})
    local snap = snapshot.capture(view)
    if not snap then return end
    -- This is before dispatch. A [p] here hasn't yielded in its handler yet.
    snap.resume_page_wait = false
    local hits = {}
    for id, count in pairs(counters) do hits[id] = count end
    return {
        snap=snap, streams=streams, stopped=stopped, hits=hits, actors=stage.capture(ctx),
        clicks={table.unpack(ctx._undoStack)}, switches=ctx._sceneSwitches,
        audio=route.enabled and audio.capture() or nil,
        -- [sel] appends to this array before [endselect] owns any input.
        -- It is not part of ordinary player click snapshots.
        menu=copy(ctx._choiceButtons), focus=ctx._choiceFocus,
    }
end

function history.record(ctx, stopped, counters)
    if not same_session(ctx) then reset(ctx) end
    local barrier=route.guard(ctx)
    if barrier or blocked(ctx) then reset(ctx,barrier or "active-operation") return end
    local ok, record = pcall(capture, ctx, stopped, counters)
    -- Never silently step back across an uncapturable token (e.g. a tween).
    if not ok or not record then reset(ctx,"snapshot-unavailable") return end
    if route.enabled then
        local measured,cost = pcall(function()
            route.sample(ctx,record)
            return route.cost(record)
        end)
        if not measured or cost>route.budget then reset(ctx,measured and "byte-budget" or "snapshot-unavailable") return end
        record.cost=cost
    else record.cost=0 end
    local cmd = ctx._executing_command
    if route.enabled and (cmd=="select" or ((cmd=="button" or cmd=="sel") and not ctx._choiceButtons)) then
        if choice and not attached(choice) then retained=retained-choice.cost end
        choice=record
    end
    records[#records+1] = record
    retained=retained+record.cost
    while #records>max_records or retained>route.budget do
        if choice and (choice==records[1] or not attached(choice)) then
            if not attached(choice) then retained=retained-choice.cost end
            choice=nil
            if #records<=max_records and retained<=route.budget then break end
        end
        discard(table.remove(records,1))
    end
end

-- A debugger edit belongs to the command that will consume it. Do not
-- mutate the previous checkpoint, or a page already waiting for input.
function history.edited(ctx, counters)
    if same_session(ctx) and not ctx.waiting_input and #records > 0 then
        local last=table.remove(records)
        if last==choice then choice=nil end
        discard(last)
        route.cut("debug-edit")
        history.record(ctx, true, counters)
    end
end

function history.trace(ctx)
    if ctx~=owner then error("Expired route history",0) end
    return route.read(records,choice,retained)
end

function history.restore(ctx, reverse_continue, include_current, choice_id)
    if not ctx or runner.get_ctx() ~= ctx or not same_session(ctx) or blocked(ctx) then
        return nil, "Cannot rewind across a scene reset, choice, macro or active transition."
    end
    local target = #records - (include_current and 0 or 1)
    while target > 0 and reverse_continue and not records[target].stopped do
        target = target - 1
    end
    local record = records[target]
    if choice_id then
        if not route.enabled or not choice or choice.id~=choice_id then return nil,"No retained choice before this boundary." end
        record=choice
    end
    if not record then return nil, "No earlier KAG checkpoint in the current history." end

    -- Temporarily supply only our candidate. A failed prepare leaves the live
    -- debugger and the original player history exactly as they were.
    local prepared
    if record.audio then
        local ready,plan=pcall(audio.prepare,record.audio)
        if not ready then return nil,"Cannot prepare recorded audio." end
        prepared=plan
    end
    ctx._undoStack = {record.snap}
    local called, ok, reason = pcall(runner.rollback)
    ctx._undoStack = undo
    if not called or not ok then
        if prepared then audio.discard(prepared) end
        if runner.get_ctx() ~= ctx or ctx.co ~= thread then
            error("Native KAG rollback failed after retiring the previous session.", 0)
        end
        return nil, tostring(called and reason or ok)
    end
    if prepared then audio.apply(prepared) end
    ctx._choiceButtons,ctx._choiceFocus=copy(record.menu),record.focus
    ctx._choiceButtonsActive,ctx._selectedChoice,ctx._themeChoiceInput=nil,nil,nil
    ctx._choiceMode,ctx._pendingJump=false,nil
    if choice_id then
        records,retained,target={record},record.cost,1
    end
    route.restored(record)
    for i, frame in ipairs(ctx.call_stack) do
        local source = record.streams[i]
        frame.tokens, frame.label_index = source.tokens, source.labels
        if source.shared_mp then frame.mp = ctx.mp end
    end
    stage.restore(ctx, record.actors)
    ctx.labelMap = ctx.tokens._compiled.labels
    ctx._sceneSwitches = record.switches
    for i = #undo, 1, -1 do undo[i] = nil end
    for i, click in ipairs(record.clicks) do undo[i] = click end
    thread = ctx.co
    for i = #records, target+1, -1 do
        if records[i]==choice then choice=nil end
        discard(records[i])
        records[i] = nil
    end
    ctx._rollback_waiting, ctx.waiting_input = nil, false
    runner.continue_scene_debugger()
    local counters = {}
    for id, count in pairs(record.hits) do counters[id] = count end
    return counters
end

return history
