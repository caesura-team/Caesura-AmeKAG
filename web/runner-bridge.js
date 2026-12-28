// Web supplies trusted scenes and input/output; kag_runner owns every session.
export async function installRunnerBridge(lua, audioClock, presentScene) {
  lua.global.set('__READ_WEB_AUDIO_CLOCK', audioClock)
  lua.global.set('__READ_WEB_FRAME_CLOCK', () => performance.now())
  lua.global.set('__PRESENT_WEB_SCENE', presentScene)
  await lua.doString(`
    local runner = require('kag_runner')
    local read_audio_clock = __READ_WEB_AUDIO_CLOCK
    __READ_WEB_AUDIO_CLOCK = nil
    local frame_clock = __READ_WEB_FRAME_CLOCK
    __READ_WEB_FRAME_CLOCK = nil
    local present_scene = __PRESENT_WEB_SCENE
    __PRESENT_WEB_SCENE = nil
    local audio_wait_owner, audio_wait_clock
    local function park_audio(ctx)
      if audio_wait_owner ~= ctx._audio_wait then
        audio_wait_owner = ctx._audio_wait
        audio_wait_clock = read_audio_clock()
      end
      return 'WAIT_AUDIO:'..tostring(ctx.token_index)
    end
    local function audio_delta(ctx)
      local now = read_audio_clock()
      local elapsed = audio_wait_owner == ctx._audio_wait and math.max(0, now-audio_wait_clock) or 0
      -- This cutoff belongs to the update being consumed. Audio can advance
      -- during async publication; that later interval belongs to the next tick.
      audio_wait_owner, audio_wait_clock = ctx._audio_wait, now
      return elapsed
    end
    runner.set_resume_adapter({
      is_paused = function() return _CAESURA_DEBUG_PAUSED == true end,
      resume = function(_, co, value) return __resume_web_scene(co, value) end,
    })

    local function provider(sources, bundle, paths)
      sources = __copy_web_scenes(sources)
      -- Unique chapter filenames have short baked keys. Only resolve extra
      -- paths explicitly shipped by the project, never guess from a slot.
      if bundle and type(paths) == 'table' then
        local original = bundle
        bundle = __copy_web_scenes(original)
        for path,key in pairs(paths) do
          if type(key)=='string' and original[key] and not original[path]
            and require('kag.compiler').is_scene_path(path)
            and path:sub(-#key-1)=='/'..key then
            bundle[path]=original[key]
          end
        end
      end
      local function find(name)
        return __find_web_scene(bundle, name), __find_web_scene(sources, name)
      end
      return function(name)
        local serialized, source = find(name)
        if serialized ~= nil then return require('kag.compiler').deserialize(serialized) end
        if type(source) == 'string' and #source > 0 then return require('tokenizer').parse(source) end
      end, function(name)
        local serialized, source = find(name)
        return serialized ~= nil or source ~= nil
      end
    end

    local function publishText(ctx)
      __SCENE_DRAWS_TABLE = {}
      if package.loaded['kag.ui_theme'] then require('kag.ui_theme').publish(ctx) end
      if not ctx then return end
      local function text(text,x,y,r,g,b,a,scale,bold,italic,strike)
        if type(text)=='string' and #text>0 then
          local draw = {
            t=text,x=x or 0,y=y or 0,r=r or 255,g=g or 255,b=b or 255,a=a or 255,
            s=scale or 1,bd=bold and 1 or 0,it=italic and 1 or 0,st=strike and 1 or 0,
          }
          __SCENE_DRAWS_TABLE[#__SCENE_DRAWS_TABLE+1] = draw
          return draw
        end
      end
      local roll = ctx._scrollFrame
      if roll and roll.presentedByHost then
        -- Keep a guard row on either side of the viewport. No copying the
        -- entire credit list across the Wasmoon boundary on every frame.
        local first = math.max(1, math.floor(-roll.y/roll.lineHeight))
        local last = math.min(#roll.lines, 1+math.ceil((roll.height-roll.y)/roll.lineHeight))
        for i=first,last do
          local draw = text(roll.lines[i], 32, roll.y+(i-1)*roll.lineHeight, roll.r, roll.g, roll.b, 255)
          if draw then draw.sizePx=roll.size end
        end
        return
      end
      require('kag.text_scene').render(ctx,{
        render_text=text,
        render_choice=function(...)
          local draw = text(...)
          if draw then draw.choice = true end
        end,
        render_ruby=function(base,ruby,x,y,r,g,b,a)
          local draw = text(base,x,y,r,g,b,a)
          if draw then draw.ruby = ruby end
        end,
      })
    end
    __PUBLISH_WEB_TEXT = function() publishText(runner.get_ctx()) end

    local function complete_pending_render(ctx)
      local wait = ctx._transition_render_wait
      if not wait or (ctx._render_epoch or 0) >= wait.epoch then return true end
      publishText(ctx)
      -- Only the renderer's completed DOM/rAF pass can release this wait.
      -- Pump iterations and Wasmoon coroutine resumes are not presentations.
      -- A transition tick already awaits a genuine Web presentation. Only its
      -- exact snapshot owner can consume that completion; pending source holds
      -- and initial capture waits still require a new frame to render scene B.
      local owner = wait.owner
      local ok, frame = pcall(function()
        return present_scene(__SCENE_DRAWS_TABLE, owner and owner.from_tex,
          owner and owner.to_tex, wait.epoch):await()
      end)
      if runner.get_ctx() ~= ctx then return false, 'render-owner-changed' end
      if not ok or type(frame) ~= 'number' or frame ~= math.floor(frame)
          or frame <= (ctx._render_epoch or 0) then
        runner.stop() -- close the waiting coroutine and its owned snapshot leases
        return false, 'render-presentation-failed:'..tostring(frame)
      end
      ctx._render_epoch = frame -- validated actual presenter identity, not a synthetic increment
      return true
    end

    local function publish()
      local ctx = runner.get_ctx()
      if ctx then require('kag.snapshot').end_seen_batch(ctx) end
      if not ctx or not ctx._audio_wait then audio_wait_owner, audio_wait_clock = nil, nil end
      __CTXREF, __LAST_CTX, __CO = ctx, ctx, ctx and ctx.co
      publishText(ctx)
      __SCENE_ENDINGS = {}
      if not ctx then return end
      for id, info in pairs(ctx.seen_endings or {}) do
        __SCENE_ENDINGS[#__SCENE_ENDINGS+1] = {
          id=tostring(id), name=type(info)=='table' and tostring(info.name or '') or '',
        }
      end
      if ctx._web_restore_history then
        __RESTORED_WEB_BACKLOG = require('kag.save_state').copy(ctx.backlog or {})
        __SCENE_BACKLOG = nil
        __WEB_LINE_IDENTITIES = nil
      end
    end
    __PUBLISH_WEB_RUNNER = publish

    local sources = setmetatable({}, {__mode='k'})
    local function page(ctx)
      local draws = {}
      local page = ctx.text_state and ctx.text_state.page_src
      if page and #page == 1 and type(page[1].line_id)=='string' then
        local line = page[1]
        sources[draws] = {line_id=line.line_id,scene=line.scene,src=line.src,name=line.speaker}
      end
      for _, d in ipairs(ctx.text_state and ctx.text_state.draws or {}) do
        if d.text and #d.text > 0 then
          draws[#draws+1] = {t=tostring(d.text), x=d.x or 0, y=d.y or 0}
        end
      end
      return draws
    end

    local function aim_choice(ctx, opts)
      if ctx._choiceMode then
        local buttons = ctx._choiceButtonsActive or ctx._choiceButtons or {}
        local button = buttons[tonumber(opts.choiceIndex) or 1]
        _GAME_MOUSE_X = tonumber(opts.choiceX) or (button and button.x and button.w and (button.x + button.w/2)) or 100
        _GAME_MOUSE_Y = tonumber(opts.choiceY)
          or (button and ((tonumber(button.y) or 450)+(tonumber(button.h) or 24)/2)) or 460
        if type(_KAG_onClick)=='function' then _KAG_onClick() end
      end
    end

    local function remember_page(draws)
      __SCENE_PAGE = draws
      __SCENE_BACKLOG = __SCENE_BACKLOG or {}
      __SCENE_BACKLOG[#__SCENE_BACKLOG+1] = draws
      if sources[draws] then
        __WEB_LINE_IDENTITIES = __WEB_LINE_IDENTITIES or {}
        __WEB_LINE_IDENTITIES['page'..#__SCENE_BACKLOG] = sources[draws]
      end
    end

    local function click(ctx, opts)
      aim_choice(ctx, opts)
      if ctx._choiceMode then return false, 'waiting-input' end
      local pending_page = ctx.waiting_input and page(ctx)
      local ok, reason = runner.on_click()
      if ok and reason ~= 'revealed' and pending_page then
        remember_page(pending_page)
      end
      return ok, reason
    end

    local function pump(opts, advance)
      local frames, clicks = 0, 0
      local audio_tick = opts.audioTick == true
      local limit = tonumber(opts.maxFrames) or 200000
      local script_limit = tonumber(opts.maxScriptFrames) or limit
      local credit_ticks = 0
      local clicked = advance or __CLICK == true
      __CLICK = false
      -- Real players present timed beats on a browser frame, then resume
      -- the same Lua owner with elapsed seconds. Offline simulations still
      -- have their deterministic 16 ms clock. Input and audio own their own
      -- waits and must not be consumed by the visual clock.
      local last_frame, frame_owner
      local function visual_delta(ctx)
        local roll = ctx._scrollFrame
        if roll then
          roll.presentedByHost = opts.realtime and not ctx.skip_mode
          if opts.realtime and ctx.skip_mode == true then roll.skip = true end
        end
        if not opts.realtime or ctx.skip_mode or not (runner.waiting_for_visual_frame()
            or (ctx.tweens and #ctx.tweens > 0)) then
          last_frame, frame_owner = nil, nil
          return 0.016
        end
        publishText(ctx)
        local owner = roll or ctx
        local ok, result = pcall(function()
          if roll then
            local after = frame_owner == roll and last_frame or -1
            return present_scene(__SCENE_DRAWS_TABLE,nil,nil,nil,after):await()
          end
          return present_scene(__SCENE_DRAWS_TABLE):await()
        end)
        if runner.get_ctx() ~= ctx or ctx._scrollFrame ~= roll then error('timed-presentation-owner-changed', 0) end
        if not ok or type(roll and result.frame or result) ~= 'number' then
          runner.stop()
          error('timed-presentation-failed:'..tostring(result), 0)
        end
        local now = frame_clock()
        local elapsed = frame_owner == owner and now - last_frame or 0
        if roll then
          if result.resumed then elapsed = 0 end
          roll.skip = result.skip
        end
        last_frame, frame_owner = now, owner
        return math.min(250, math.max(0, elapsed)) / 1000
      end
      -- Only visible, advancing credits can use the live player's media
      -- allowance. An explicit maxFrames always bounds the entire drive.
      while frames < limit and frames - credit_ticks < script_limit do
        local ctx = runner.get_ctx()
        if not ctx then return 'ERR:no-context' end
        if not ctx.co and not ctx._pendingRestore and not ctx._scene_changed and not ctx._pendingJump then
          return 'DONE:'..tostring(ctx.token_index)..':'..clicks
        end
        frames = frames+1
        if __PERF_TRACE == true then __FRAME_COUNT=frames end
        local rendered, render_error = complete_pending_render(ctx)
        if not rendered then return 'ERR:'..render_error end
        local ok, reason
        -- A manual advance releases a restored checkpoint even when the host
        -- retains skip mode. Automatic input still stops at the checkpoint.
        local resume_rollback = ctx._rollback_waiting and clicked
        if ctx._audio_wait then
          if clicked and ctx._voice_wait_poll then
            ok, reason = click(ctx, opts)
            clicked = false
            clicks = clicks+1
          elseif audio_tick or (ctx._voice_wait_poll and ctx.skip_mode) then
            -- One real audio-clock delta per host frame, even when suspended.
            -- Never burn through a sound's timeout with synthetic 16-ms ticks.
            ok, reason = runner.update(audio_tick and audio_delta(ctx) or 0)
          else
            return park_audio(ctx)
          end
          audio_tick = false
        elseif ctx.waiting_input and not ctx._pendingRestore and (not ctx.skip_mode or resume_rollback) then
          if clicked or (opts.autoClick and clicks < 10000) then
            ok, reason = click(ctx, opts)
            clicked = false
            clicks = clicks+1
          else
            -- This synchronous host returns a settled page. The runner still
            -- advances reveal time through its normal 16-ms update path.
            local st = ctx.text_state
            if ctx.reveal and st and (st.reveal_chars or 0) < ctx.reveal.total then
              ok, reason = runner.update(0.016)
            else
              return 'WAIT:'..tostring(ctx.token_index)
            end
          end
        else
          local skipped_page = ctx.waiting_input and ctx.skip_mode and page(ctx)
          if skipped_page and ctx.skip_mode==true then aim_choice(ctx,opts) end
          local roll = ctx._scrollFrame
          local before = roll and roll.y
          ok, reason = runner.update(visual_delta(ctx))
          if roll and roll.presentedByHost and ctx._scrollFrame == roll and roll.y < before then
            credit_ticks = credit_ticks + 1
          end
          if ok and skipped_page then remember_page(skipped_page) end
        end
        local current = runner.get_ctx()
        if current ~= ctx and current then current._web_restore_history=true end
        if current and current._rollback_waiting then
          -- Rollback retains its context identity, but replaces that context's
          -- historical page and backlog. Use the existing restore publisher
          -- and hand this click point back to the host before any auto-click.
          current._web_restore_history=true
          return 'WAIT:'..tostring(current.token_index)
        end
        if not ok and reason=='waiting-input' and ctx.skip_mode=='seen' then
          return 'WAIT:'..tostring(ctx.token_index)
        end
        if not ok and reason ~= 'waiting-input' and reason ~= 'ended' and reason ~= 'dead' then
          return 'ERR:'..tostring(reason)
        end
        if current and current._audio_wait then
          return park_audio(current)
        end
      end
      local ctx = runner.get_ctx()
      local index = ctx and ctx.token_index or 0
      if runner.waiting_for_visual_frame() then runner.stop() end
      return 'ERR:frame-limit@'..tostring(index)
    end

    function __DRIVE_WEB_RUNNER(mode, name, opts, sources, bundle)
      if mode=='bundle' then
        local valid,reason=require('kag.compiler').validateBundle({version=1,scenes=bundle})
        if not valid then return 'ERR:'..tostring(reason) end
      end
      local owner = runner.get_ctx()
      if owner and owner ~= __CTXREF and owner.tf and owner.tf.load_result=='ok' then
        owner._web_restore_history=true
      end
      -- A host may call the public runner rollback between drives. Capture
      -- its history replacement before an explicit advance clears the wait.
      if owner and owner._rollback_waiting then owner._web_restore_history=true end
      local advance = opts.advance == true and opts.advanceScene == name
        and owner ~= nil
      if mode == 'audio-tick' then
        -- A stopped/replaced session may have retired the parked wait since
        -- the last publication. A frame must never restart or click it.
        if not owner or not owner._audio_wait then publish(); return nil end
      elseif mode == 'load' or not advance then
        local old_loader, old_has = __PREPARE_SCENE_TOKENS, __HAS_RESTORE_SCENE
        if sources ~= nil or bundle ~= nil then
          __PREPARE_SCENE_TOKENS, __HAS_RESTORE_SCENE = provider(sources, bundle, opts.scenePaths)
        end
        local ok, reason
        if mode == 'load' then
          local prepared
          prepared, reason = require('kag.commands.save').prepare_load({slot=opts.slot}, opts.projectEntry)
          if prepared then
            ok, reason = runner.restore_candidate(owner, prepared)
            if not ok then require('kag.presentation').discard(prepared._presentation) end
          end
        else
          ok, reason = runner.start(name, {replace=true, batch_seen=opts.autoClick or opts.skip,
            project_entry=opts.projectEntry,web_title=opts.initialTitle==true,from_menu=opts.fromMenu==true})
        end
        if not ok then
          __PREPARE_SCENE_TOKENS, __HAS_RESTORE_SCENE = old_loader, old_has
          if owner and runner.get_ctx()==owner then
            owner.tf=owner.tf or {}
            owner.tf.load_result, owner.tf.load_error='error', tostring(reason)
          end
          publish()
          return 'ERR:'..tostring(reason)
        end
        if mode~='load' then __WEB_NEW_SESSION=true end
        if mode=='load' then runner.get_ctx()._web_restore_history=true end
      end
      local ctx = runner.get_ctx()
      if ctx._opening_title then publish();return 'TITLE' end
      local cps = tonumber(opts.textSpeed)
      if cps and cps > 0 then ctx.cps=cps; ctx.text_speed=math.max(1,math.floor(1000/cps)) end
      if (mode~='load' and mode~='audio-tick') or opts.skip~=nil then ctx.skip_mode = opts.skip == true end
      local ok, result = pcall(pump, opts, advance)
      publish()
      return ok and result or 'ERR:'..tostring(result)
    end
  `)
}
