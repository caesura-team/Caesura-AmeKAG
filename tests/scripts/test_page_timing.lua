-- Use the real compiler and input dispatcher in a fresh runner VM.
package.path = "scripts/?.lua;scripts/?/init.lua;" .. package.path
local failed = 0
local function check(name, ok)
    if not ok then failed = failed + 1 end
    print((ok and "PASS " or "FAIL ") .. name)
end

-- A page click can batch instant commands, but must leave the first credit
-- at the bottom until the application provides a real frame delta.
do
    local path = "tests/scripts/_timed_page.ks"
    local source = '[p]\n[scroll text="First" speed=1000 size=32]\n[scroll text="Second" speed=1000 size=26]\n[p]\n[end]\n'
    local tokenizer = require("tokenizer")
    local parse_file = tokenizer.parse_file
    tokenizer.parse_file = function(name)
        if name == path then return tokenizer.parse(source) end
        return parse_file(name)
    end
    local runner = require("kag_runner")
    assert(runner.start(path))
    local owner = runner.get_ctx()
    for _ = 1, 4 do if not owner.waiting_input then runner.update(.016) end end
    check("page is waiting before credits", owner.waiting_input)
    assert(runner.on_click())
    local first = owner._scrollFrame
    check("page click leaves first credit at the bottom", first and first.lines[1] == "First" and first.y == first.height)
    if first then
        local can_save, reason = pcall(require("kag.transient_state").assert_saveable, owner)
        check("a partially played credit cannot become a checkpoint", not can_save and tostring(reason):find("unfinished scroll"))
        runner.update(.016)
        check("first credit uses frame time", first.y == first.height - 16)
        runner.on_click()
        check("additional clicks cannot consume synthetic ticks", first == owner._scrollFrame and first.y == first.height - 16)
        for _ = 1, 100 do if first == owner._scrollFrame then runner.update(.05) end end
        for _ = 1, 4 do if not owner._scrollFrame then runner.update(.016) end end
        check("second credit follows first", owner._scrollFrame and owner._scrollFrame.lines[1] == "Second")
    end
    runner.stop()
    check("stopping runner releases credits", owner._scrollFrame == nil)
    check("stopping runner releases the operation", #(owner.active_operations or {}) == 0)

    for _, effect in ipairs({"quake", "shake", "vib", "vibrate"}) do
        source = '[p]\n[' .. effect .. ' time=500]\n[p]\n[end]\n'
        assert(runner.start(path))
        owner = runner.get_ctx()
        for _ = 1, 4 do if not owner.waiting_input then runner.update(.016) end end
        require("layers").ensure(owner, "message", 2)
        assert(runner.on_click())
        check(effect .. " waits for a frame after click", owner._executing_command == effect)
        runner.update(.1)
        check(effect .. " survives repeated input", not runner.on_click() and owner._executing_command == effect)
        for _ = 1, 15 do runner.update(.05) end
        check(effect .. " ends at next page", owner.waiting_input and #(owner.active_operations or {}) == 0)
        runner.stop()
    end
    tokenizer.parse_file = parse_file
end

-- Visible effects must reach the real layer submission path. The terminal
-- renderer is a recorder so this also runs on a machine without a GPU.
do
    local layers, backend = require("layers"), require("backend")
    local prior = layers.ensure({}, "__flash", 10)
    local colors, drawn = {}, {}
    backend.create_solid_texture = function(r,g,b,a)
        colors[#colors+1] = table.concat({r,g,b,a}, ",")
        return 70+#colors
    end
    backend.submit_batch = function(batch)
        for n=0,batch[1]-1 do
            local base = 1 + n*16
            if batch[base+2] == 70+#colors then
                drawn[#drawn+1] = {batch[base+6], batch[base+7], batch[base+8]}
            end
        end
    end
    backend.create_viewport = function() return 41 end
    local ctx = {viewport={width=960,height=540}}
    local count = layers.count()
    for i=1,2 do
        local co = coroutine.create(function()
            require("vfx").flash(ctx,{time=400,r=10*i,g=20,b=30})
        end)
        assert(coroutine.resume(co))
        assert(coroutine.resume(co,200))
        layers.render()
        local row = drawn[i]
        check("flash covers viewport at peak "..i, row and row[1]==960 and row[2]==540
              and row[3]>=127 and row[3]<=128 and colors[i]==(10*i)..",20,30,255")
        if i==1 then assert(coroutine.resume(co,200)) else assert(coroutine.close(co)) end
        check("flash releases only its overlay "..i, layers.count()==count and layers.get("__flash")==prior)
        check("script flash record is detached "..i, ctx.layers.__flash.texture==70+i
              and ctx.layers.__flash.alpha==0 and not ctx.layers.__flash.parent)
    end
    backend.create_solid_texture = function() return nil, "test renderer allocation failed" end
    local co = coroutine.create(function() require("vfx").flash(ctx,{time=100}) end)
    assert(coroutine.resume(co))
    local ok, reason = coroutine.resume(co, 50)
    check("a live renderer failure is reported", not ok and tostring(reason):find("allocation failed"))
    coroutine.close(co)
    check("failed flash leaves no transient layers", layers.count()==count and #ctx.active_operations==0)

    local live, serial, released, peak = {}, 1000, 0, 0
    local oldRestore = _G.Restore
    _G.Restore = {
        prepare_color = function(r,g,b,a) return {r,g,b,a} end,
        materialize_image = function(ticket)
            assert(ticket[4]==255)
            serial = serial + 1
            live[serial] = true
            peak = math.max(peak, serial - 1000 - released)
            return serial
        end,
    }
    backend.create_solid_texture = function() return 71 end
    backend.destroy_texture = function(id)
        assert(live[id], "unowned texture")
        live[id] = nil
        released = released + 1
    end
    for i=1,300 do
        local roll = coroutine.create(function()
            require("vfx").flash(ctx,{time=32,r=i%256,g=i//256,b=10})
        end)
        assert(coroutine.resume(roll))
        assert(coroutine.resume(roll,16))
        if i%3 == 0 then assert(coroutine.close(roll)) else assert(coroutine.resume(roll,16)) end
    end
    check("300 colors use at most one owned texture", peak==1 and released==300 and not next(live))
    check("released IDs are not exposed as usable textures", ctx.layers.__flash.texture==0)
    local add = layers.add_layer
    layers.add_layer = function() error("test layer failure") end
    local broken = coroutine.create(function() require("vfx").flash(ctx,{time=32}) end)
    assert(coroutine.resume(broken))
    local created, failure = coroutine.resume(broken,16)
    coroutine.close(broken)
    layers.add_layer = add
    check("failed layer creation releases only the owned texture",
          not created and tostring(failure):find("test layer failure") and released==301 and not next(live))
    _G.Restore = oldRestore
end

assert(failed == 0, "Timed page failures: " .. failed .. " tests")
