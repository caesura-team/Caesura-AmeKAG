-- Loaded inside the private debug VM. The host only supplies parsed data.
local rules = {}
local sources, watches, counters = {}, {}, {}
local logs, dropped = json.array(), 0

local function log(text)
    if #logs >= 64 or #text > 2048 or (utf8 and not utf8.len(text)) then
        dropped = dropped + 1
    else
        logs[#logs+1] = text
    end
end

function rules.flush()
    if dropped > 0 then logs[#logs+1] = tostring(dropped) .. " KAG messages omitted (size or rate limit)." end
    local result = assert(json.encode(logs))
    logs, dropped = json.array(), 0
    return result
end

local function read(ctx, parts)
    local value = ctx
    for _, key in ipairs(parts) do
        if type(value) ~= "table" then return nil end
        value = rawget(value, key)
    end
    return value
end

local function compare(op, a, b)
    if op == "==" then return rawequal(a, b) end
    if op == "~=" then return not rawequal(a, b) end
    if type(a) ~= type(b) or (type(a) ~= "number" and type(a) ~= "string") then
        error("Compare two numbers or two strings.", 0)
    end
    if op == ">" then return a > b end
    if op == ">=" then return a >= b end
    if op == "<" then return a < b end
    if op == "<=" then return a <= b end
    error("Unknown comparison.", 0)
end

local function calculate(op, a, b)
    if type(a) ~= "number" or type(b) ~= "number" then error("Expected numeric operands.", 0) end
    if op == "+" then return a + b end
    if op == "-" then return a - b end
    if op == "*" then return a * b end
    if b == 0 then error("Division by zero.", 0) end
    return a / b
end

local function evaluate(ctx, ast)
    local op = ast.op
    if op == "path" then return read(ctx, ast.parts) end
    if op == "nil" then return nil end
    if op == "literal" then return ast.value end
    local a = evaluate(ctx, ast.a)
    if op == "not" then return not a end
    if op == "and" then return a and evaluate(ctx, ast.b) end
    if op == "or" then return a or evaluate(ctx, ast.b) end
    local b
    if op == "neg" then op, a, b = "-", 0, a else b = evaluate(ctx, ast.b) end
    if op ~= "+" and op ~= "-" and op ~= "*" and op ~= "/" then return compare(op, a, b) end
    local result = calculate(op, a, b)
    if result * 0 ~= 0 then error("Non-finite number.", 0) end
    return result
end

local function format(value)
    local kind = type(value)
    if kind == "nil" or kind == "number" or kind == "boolean" then return tostring(value) end
    if kind == "string" and #value <= 1024 and (not utf8 or utf8.len(value)) then return value end
    return "<" .. kind .. ">"
end

local function matches(ctx, point)
    local count = (counters[point.id] or 0) + 1
    counters[point.id] = count
    local hit = point.hit
    if hit then
        if hit.op == "%" then
            if count % hit.count ~= 0 then return false end
        elseif not compare(hit.op, count, hit.count) then return false end
    end
    if point.condition and not evaluate(ctx, point.condition) then return false end
    if not point.log then return true end
    local parts = {}
    for i, value in ipairs(point.log) do
        if type(value) == "string" then parts[i] = value
        else parts[i] = format(evaluate(ctx, value)) end
    end
    log(table.concat(parts))
    return false
end

function rules.bind(payload)
    local config = assert(json.decode(payload))
    local points = {}
    for _, item in ipairs(config.points) do
        local group = points[item.index] or {}
        points[item.index] = group
        group[#group+1] = item
    end
    for _, scene in ipairs(config.scenes) do
        local old = sources[scene]
        sources[scene] = points
        if old then
            for _, group in pairs(old) do
                for _, item in ipairs(group) do
                    if not config.keep[tostring(item.id)] then counters[item.id] = nil end
                end
            end
        end
    end
    return true
end

function rules.check(ctx, index)
    local by_index = sources[ctx.current_scene]
    local group = by_index and by_index[index]
    local stop
    for _, point in ipairs(group or {}) do
        local ok, match = pcall(matches, ctx, point)
        if not ok then
            log("KAG breakpoint: " .. tostring(match))
            stop = point.id
        elseif match then stop = point.id end
    end
    return stop
end

function rules.counters() return counters end
function rules.reset(ctx, restored)
    if restored then counters = restored end
    for _, watch in ipairs(watches) do watch.last = read(ctx, watch.parts) end
end

function rules.watch(payload)
    watches = assert(json.decode(payload))
    rules.reset(runner.get_ctx())
    return true
end

function rules.changed(ctx)
    local id, description
    for _, watch in ipairs(watches) do
        local value = read(ctx, watch.parts)
        if not rawequal(value, watch.last) then
            description = watch.name .. ": " .. format(watch.last) .. " → " .. format(value)
            id, watch.last = watch.id, value
        end
    end
    return id, description
end

function rules.edit(payload)
    local input = assert(json.decode(payload))
    local ctx = assert(runner.get_ctx())
    assert(ctx._kag_debug_paused, "KAG is running")
    local stack, parts = ctx.call_stack, input.parts
    local owner = ctx
    if (parts[1] == "lf" or parts[1] == "mp") and input.depth > 0 then
        owner = assert(stack[#stack - input.depth + 1], "Expired KAG frame")
    end
    local parent = owner
    for i = 1, #parts-1 do parent = rawget(parent, parts[i]) end
    local key = parts[#parts]
    local kind = type(rawget(parent, key))
    assert(kind == "string" or kind == "number" or kind == "boolean", "Not a scalar variable")
    local value = input.value
    assert(type(value) == "string" or type(value) == "number" or type(value) == "boolean")
    rawset(parent, key, value)
    rules.reset(ctx)
    return true
end

return rules
