-- test_scroll.lua — [scroll] multi-line ED credits (audit)
package.path = "scripts/?.lua;scripts/kag/?.lua;" .. package.path
local passed, failed = 0, 0
local function check(name, cond)
    if cond then print("PASS " .. name) passed = passed + 1
    else print("FAIL " .. name) failed = failed + 1 end
end

local tokenizer = require("tokenizer")
local toks = tokenizer.parse('[scroll text="L1\nL2\nL3" speed=60]')
check("scroll parses", toks[1].cmd == "scroll")

-- behavior: 3 lines render with the REAL contract (text, x, y, r, g, b, a)
local renders = {}
local backend_backup = _G._CAESURA_BACKEND
_G._CAESURA_BACKEND = { render = function(cmd, ...)
    if cmd == "render_text" then renders[#renders + 1] = { ... } end
    if cmd == "text_set_font" then return true end
    if cmd == "clear_text" then return true end
    return true end }
local T = package.loaded["kag.commands.transition"] or require("kag.commands.transition")
check("scroll contract waits for completion", require("kag.schema").meta("scroll").blocking == true)
local ctx = { f = {}, tf = {}, sf = {}, mp = {}, variables = {},
    viewport = { width = 1280, height = 720 } }
local co = coroutine.create(function()
    T.scroll(ctx, { text = "L1\nL2\nL3", speed = 5000, size = 28, color = "red" })
end)
local r1 = coroutine.resume(co)
local r2 = coroutine.resume(co, 16)
check("scroll coroutine", r1 and r2)
check("three lines rendered", #renders == 3)
if #renders == 3 then
    -- x is the fixed 32; y increases by lineHeight (28+10); color 255,0,0
    check("x fixed 32", renders[1][2] == 32 and renders[2][2] == 32)
    check("y stride", renders[2][3] > renders[1][3])
    check("color parsed", renders[1][4] == 255 and renders[1][5] == 0
          and renders[1][6] == 0 and renders[1][7] == 255)
end
coroutine.close(co)
_G._CAESURA_BACKEND = backend_backup

-- source locks: color resolution + font set + 7-arg render
local f = assert(io.open("scripts/kag/commands/transition.lua", "r"))
local src = f:read("*a")
f:close()
check("color parsed", src:find('color:match("(%d+),%s*(%d+),%s*(%d+)")', 1, true) ~= nil)
check("font set", src:find("pcall(backend.text_set_font", 1, true) ~= nil)
check("render 7-arg", src:find("render_text(line, 32, y + (i - 1) * lineHeight,", 1, true) ~= nil)
check("multi-line split", src:find("gmatch(\"(.-)", 1, true) ~= nil)

-- normalize + multi-newline direct assertions (review nit)
local renders2 = {}
_G._CAESURA_BACKEND = { render = function(cmd, ...)
    if cmd == "render_text" then renders2[#renders2 + 1] = { ... } end
    return true end }
local co2 = coroutine.create(function()
    T.scroll(ctx, { text = "A" .. string.char(10) .. "B" .. string.char(10) .. string.char(10), speed = 5000, size = 28, color = "RED" })
end)
coroutine.resume(co2)
coroutine.resume(co2, 16)
check("RED normalizes", renders2[1] and renders2[1][4] == 255
      and renders2[1][5] == 0 and renders2[1][6] == 0)
check("multi-newline no empty line", #renders2 == 2)
coroutine.close(co2)
_G._CAESURA_BACKEND = backend_backup

-- A host can change the size of its existing default face. A failed resize
-- still takes the regular font-selection path with the original color.
local backend = require("backend")
local oldResize, oldSelect = backend.resize_default_font, backend.text_set_font
for _, mode in ipairs({"active", "absent", "rejected", "threw"}) do
    local attempts, selections = 0, 0
    backend.resize_default_font = nil
    if mode ~= "absent" then
        backend.resize_default_font = function(size)
            attempts = attempts + 1
            if mode == "threw" then error("resize unavailable") end
            return mode == "active" and size == 32
        end
    end
    backend.text_set_font = function(face, size, color)
        if face == "default" and size == 32 and color == "255,255,255" then selections = selections + 1 end
    end
    local credit = coroutine.create(function()
        T.scroll(ctx, {text = "Credits", speed = 80, size = 32, color = "white"})
    end)
    check("scroll font adjustment " .. mode, coroutine.resume(credit)
        and attempts == (mode == "absent" and 0 or 1) and selections == (mode == "active" and 0 or 1))
    check("current credit height " .. mode, ctx._scrollFrame and ctx._scrollFrame.y == 720)
    coroutine.close(credit)
    check("cancel clears the current credits " .. mode, ctx._scrollFrame == nil)
end
backend.resize_default_font, backend.text_set_font = oldResize, oldSelect

if failed > 0 then os.exit(1) end
print("SCROLL TESTS DONE")
