-- Read-only tool. Only the bundled tokenizer runs, never project code.
package.path = "scripts/?.lua;scripts/?/init.lua"
local tokenizer = require("tokenizer")
local json = require("capability_json")
local text = io.read(2097153) or ""
assert(#text <= 2097152)
local function describe(selected)
    if not selected or (selected.cmd ~= "csp" and selected.cmd ~= "csl")
        or text:sub(selected.end_offset, selected.end_offset) ~= "]" then
        return {error="无法准确定位立绘指令，请检查剧本。"}
    end
    local values, fields = {}, json.object()
    for i, pair in ipairs(selected.params) do
        local key, value = pair[1], pair[2]
        if key == "1" then key = "name" end
        if values[key] ~= nil or not key:match("^[%a_][%w_]*$") then
            return {error="立绘指令中的参数重复或存在歧义，请手动修改。"}
        end
        if value:find("[$%%&{}]") then return {error="动态立绘参数不能自动写回。"} end
        values[key] = value
        if key == "x" or key == "y" or key == "z" then
            if not value:match("^[+-]?%d+%.?%d*$") and not value:match("^[+-]?%.%d+$") then
                return {error="只能写回数字字面量坐标。"}
            end
            local span = selected.param_spans[i]
            local raw = text:sub(span.offset, span.end_offset)
            local start = span.offset - 1
            if raw == '"' .. value .. '"' or raw == "'" .. value .. "'" then
                start = start + 1
            elseif raw ~= value then
                return {error="立绘坐标使用了不支持的引号，请手动修改。"}
            end
            fields[key] = {start=start, ["end"]=start+#value, expected=value}
        end
    end
    local _, lines = text:sub(1, selected.offset - 1):gsub("\n", "")
    return {cmd=selected.cmd, layer=values.layer or "0", name=values.name,
        line=lines+1, insert=selected.end_offset-1, fields=fields}
end

local function locate()
    local tokens = tokenizer.parse(text)
    local index, by_index = 0, {}
    for _, token in ipairs(tokenizer.parse_with_offsets(text, true)) do
        -- Inlining can change every later token index, so don't guess
        -- whether this source maps directly onto the running instruction.
        if token.cmd == "macro" or token.cmd == "endmacro" then
            return {error="含宏定义的剧本需要手动修改立绘坐标。"}
        end
        if token.type or not text:sub(token.offset, token.end_offset):match('^"""%s*"""$') then
            index = index + 1
            by_index[index] = token
        end
    end
    if #tokens ~= index then return {error="无法准确定位立绘指令，请检查剧本。"} end
    if arg[1] ~= "--group" then return describe(by_index[assert(tonumber(arg[1]))]) end
    -- Parse once, including every alignment endpoint, and preserve caller order.
    local result = json.array()
    for i = 2, #arg do
        local tag = describe(by_index[assert(tonumber(arg[i]))])
        if tag.error then return tag end
        result[#result + 1] = tag
    end
    return result
end

local ok, result = pcall(locate)
io.write((assert(json.encode(ok and result or {error="无法解析当前剧本的立绘位置。"}))))
