-- Shared only by the Studio debugger and the isolated route explorer.
-- State is supplied by the owner of the replay, never by the project.
local M = {}
local period = 2147483646

local function exact(value)
    if type(value) == "number" then return math.tointeger(value) end
end

function M.integer(state, minimum, maximum)
    state, minimum, maximum = exact(state), exact(minimum), exact(maximum)
    if not state or state < 1 or state > period then error("Invalid Studio seed", 0) end
    if not minimum or not maximum or maximum < minimum then error("Invalid [random] interval", 0) end
    local span = maximum - minimum + 1
    if span <= 0 or span > period then error("Unrecordable [random] range", 0) end
    local ceiling = period - period % span
    local value
    repeat
        state = state * 48271 % (period + 1)
        value = state - 1
    until value < ceiling
    return minimum + value % span, state
end

return M
