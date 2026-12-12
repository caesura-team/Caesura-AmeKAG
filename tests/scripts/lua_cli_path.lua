-- Test-only quoting for io.popen. Keep each path one literal shell word.
local windows = package.config:sub(1, 1) == "\\"
local function argument(path)
    if windows then
        return '"' .. path:gsub("/", "\\") .. '"'
    end
    return "'" .. path:gsub("'", "'\\''") .. "'"
end

local function interpreter(path)
    if not windows then return argument(path) end
    -- cmd /c removes the leading quote pair when the command starts with
    -- a quote. Prefix a quoted executable with call only on Windows.
    if path:match("^[%w_.%-]+$") then return path end
    return "call " .. argument(path)
end

return { argument = argument, interpreter = interpreter }
