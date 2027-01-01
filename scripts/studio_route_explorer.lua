-- Studio-only CLI. A request is one JSON header followed by JSON strings
-- containing the LF source buffers. Never use a project as the Lua cwd.
package.path = "scripts/?.lua;scripts/?/init.lua"
local tokenizer = require("tokenizer")
package.cpath = ""
local json = require("capability_json")
local trace = require("studio_route_trace")
local random = require("studio_route_random")
local guard = require("studio_route_guard")
local compiler = require("kag.compiler")
local clock = os.clock
local function integer(value, lo, hi)
    return type(value) == "number" and math.tointeger(value) ~= nil and value >= lo and value <= hi
end
local function exact(value, fields)
    assert(json.is_object(value))
    for key in pairs(value) do assert(fields[key]) end
end
local function path_ok(path)
    if type(path) ~= "string" or #path > 4096 or not path:match(compiler.scene_suffix) or
        path:find("[\\:%c]") or path:sub(1,1) == "/" or path:find("//",1,true) then return false end
    for name in path:gmatch("[^/]+") do if name == "." or name == ".." then return false end end
    return true
end
local function read_value()
    local line=assert(io.stdin:read("l"))
    return assert(json.decode(line))
end
local function request()
    local opts = read_value()
    exact(opts,{schema=true,mode=true,entry=true,files=true,seed=true,maxTokens=true,maxStates=true,
        maxDepth=true,timeMs=true,decisions=true,proof=true})
    assert(opts.schema == 1 and (opts.mode == "explore" or opts.mode == "replay") and path_ok(opts.entry))
    assert(integer(opts.seed,1,2147483646) and integer(opts.maxTokens,1,2000) and integer(opts.maxStates,1,500))
    assert(integer(opts.maxDepth,0,64) and integer(opts.timeMs,1,300000))
    if opts.mode == "replay" then
        assert(json.is_array(opts.decisions) and #opts.decisions <= opts.maxDepth)
        assert(type(opts.proof) == "string" and #opts.proof == 16 and opts.proof:match("^[0-9a-f]+$"))
        for _, n in ipairs(opts.decisions) do assert(integer(n,1,2000)) end
    else assert(opts.decisions == nil and opts.proof == nil) end
    assert(json.is_array(opts.files) and #opts.files >= 1 and #opts.files <= 1024)
    local files, total = {}, 0
    for _,doc in ipairs(opts.files) do
        exact(doc,{path=true,parts=true})
        assert(path_ok(doc.path) and not files[doc.path] and integer(doc.parts,1,64))
        local parts, bytes = {}, 0
        for i=1,doc.parts do
            local part=read_value()
            assert(type(part) == "string" and not part:find("[%z\r]"))
            bytes,total=bytes+#part,total+#part
            assert(bytes <= 2*1024*1024 and total <= 12*1024*1024)
            parts[i]=part
        end
        local source=table.concat(parts)
        assert(source:sub(1,3) ~= "\239\187\191")
        files[doc.path]={source=source,path=doc.path}
    end
    assert(files[opts.entry] and io.stdin:read(1) == nil)
    table.sort(opts.files,function(a,b) return a.path<b.path end)
    return opts,files
end

local function closed_host()
    -- The only loader left is the trusted engine's own Lua module path.
    -- A normal runner may probe settings and translation files at startup.
    -- The explorer always starts from empty defaults, with no file access.
    local function unavailable() return nil,"Unavailable during route exploration" end
    io.open,io.popen,io.input,io.output,io.lines,io.tmpfile=unavailable,unavailable,unavailable,unavailable,unavailable,unavailable
    os.remove,os.rename,os.execute,os.getenv=unavailable,unavailable,unavailable,unavailable
    loadfile,dofile,package.loadlib=unavailable,unavailable,unavailable
    print=function() end
end

-- Use the same semantic tokens as stream(). The tooling grammar records
-- a span without a type for a complete triple-quoted block, including the
-- blank blocks that the runtime discards. Keep byte offsets in source units.
local function bind_offsets(source,tokens,timed_out)
    local count=0
    for i,span in ipairs(tokenizer.parse_with_offsets(source)) do
        if i%64==0 and timed_out() then return "time" end
        local blank=false
        if not span.type then
            local block=source:sub(span.offset,span.end_offset)
            if block:sub(1,3)~='"""' or block:sub(-3)~='"""' then return "source" end
            blank=block:match('^"""%s*"""$')~=nil
        elseif span.type=="text" and source:sub(span.offset,span.offset+2)=='"""' then
            -- Incomplete delimiters fall back to prose. Do not explore the
            -- apparent commands inside an unfinished dialogue.
            return "syntax"
        end
        if not blank then
            count=count+1
            local token=tokens[count]
            if not token or token.type~=(span.type or "text") or token.cmd~=span.cmd then return "source" end
            token.offset=span.offset
        end
    end
    if count~=#tokens then return "source" end
end

local function catalog(files,opts,timed_out)
    local digest=trace.hash(opts.entry.."\0")
    local total=0
    for _,doc in ipairs(opts.files) do
        local file=files[doc.path]
        if timed_out() then return digest,"time" end
        digest=trace.hash(file.source.."\0",trace.hash(doc.path.."\0",digest))
        local ok,raw=pcall(tokenizer.parse,file.source)
        if ok and #raw>0 then
            total=total+#raw
            if total > 100000 then return digest,"memory" end
            local problem=bind_offsets(file.source,raw,timed_out)
            if problem=="syntax" then ok=false
            elseif problem then return digest,problem end
        end
        if not ok or #raw==0 then
            file.error=ok and "empty" or "syntax"
        else
            local line,last,label=1,1,nil
            file.positions,file.visuals={},{}
            for i,token in ipairs(raw) do
                if i%64 == 0 and timed_out() then return digest,"time" end
                local _,newlines=file.source:sub(last,token.offset-1):gsub("\n","")
                last,line=token.offset,line+newlines
                if token.type=="label" then
                    label="*"..token.name
                elseif token.cmd=="label" then
                    local name=compiler.normalize_params(token.cmd,token.params).name
                    if name and name:match("^[%a_][%w_]*$") then label="*"..name end
                end
                local cmd=token.cmd or (token.type=="text" and "ch" or token.type)
                if #cmd>1024 or (label and #label>4096) then return digest,"source" end
                file.positions[i]={path=file.path,offset=last-1,line=line,token=i,cmd=cmd,label=label}
                if cmd=="macro" or cmd=="endmacro" then file.has_macro=true end
                if guard.visual(cmd) then
                    -- Preserve the original arguments for admission. Use a
                    -- zero-time marker for presentation-only instructions
                    -- in the control-flow stream before normal compilation.
                    file.visuals[i]=compiler.normalize_params(cmd,token.params)
                end
            end
        end
    end
    return digest
end

local function stream(file)
    if not file or not file.positions then return end
    local tokens=tokenizer.parse(file.source)
    -- Never expand project macros (even statically inlineable ones) before
    -- the admission hook sees their source position. Executing a declaration
    -- or an unrecognized invocation is itself a reported boundary.
    if file.has_macro then tokens._runtime_rewritten=true end
    for i in pairs(file.visuals) do
        tokens[i]={type="command",cmd="wait",params={{"ms","0"}}}
    end
    compiler.compile(tokens)
    assert(#tokens==#file.positions)
    for i,position in ipairs(file.positions) do
        assert(tokens[i][1]==(file.visuals[i] and "wait" or position.cmd))
    end
    return {path=file.path,base_path=file.path,tokens=tokens,labels=tokens._compiled.labels}
end

local function run(opts,files)
    local started=clock()
    local function elapsed() return math.floor((clock()-started)*1000) end
    local function expired() return elapsed()>=opts.timeMs end
    local source_hash,incomplete=catalog(files,opts,expired)
    local graph=trace.new(opts,source_hash)
    local report,flow=graph.report,require("flow")
    local runner,kd=require("kag_runner"),require("kag_debug")
    local queue,head={{}},1
    if opts.mode=="replay" then queue[1]=opts.decisions end
    local expanded,expanded_bytes={},0

    local function drive(decisions)
        local row=graph:begin()
        local visited,bytes={},0
        local where,key,stop,reason,owner
        local forced={}
        local function finish(status,why)
            if not stop then stop,reason=status,why end
        end
        local function draw(lo,hi)
            local value
            value,row.random=random.integer(row.random,lo,hi)
            return value
        end
        flow.load_scene=function(path)
            local file=files[path]
            if not file or file.error then
                finish("failure",file and file.error or "destination")
                return
            end
            if expired() then finish("budget","time");return end
            local ok,scene=pcall(stream,file)
            if not ok or not scene then finish("unknown","source");return end
            return scene
        end
        -- The scheduler reports missing local labels by warning and falling
        -- through. Treat those as a failed path, never as an ending.
        print=function(warning)
            if type(warning)~="string" then return end
            if warning:match("^%[WARN%] %[jump%] backward goto into macro body") then
                finish("loop","repeated")
            elseif warning:match("^%[WARN%] %[(%w+)%]") then
                local cmd=warning:match("^%[WARN%] %[(%w+)%]")
                if cmd=="jump" or cmd=="call" or cmd=="link" or cmd=="return" then finish("failure","destination") end
            end
        end
        kd.check=function(ctx,cmd,index)
            -- A suspended callee may unwind into its caller during teardown.
            -- Keep the first stop and its evidence bound to the callee.
            if stop then return "pause" end
            owner=ctx
            ctx._studioRandom=draw
            ctx.handle_error=function() ctx._command_error=true;ctx.stop_flag=true end
            local file=files[ctx.current_scene]
            where=file and file.positions and file.positions[index]
            if not where then finish("unknown","source") end
            if not stop and expired() then finish("budget","time") end
            if not stop and #row.steps>=opts.maxTokens then finish("budget","tokens") end
            if not stop then
                key=trace.key(ctx,index,row.random)
                if not key or bytes+#key>6*1024*1024 then finish("budget","memory")
                elseif visited[key] then finish("loop","repeated")
                else
                    visited[key]=true
                    bytes=bytes+#key
                    local params=file.visuals[index] or ctx.tokens[index][2]
                    local kind,why,media=guard.admit(ctx,where.cmd,params)
                    if kind then finish(kind,why)
                    elseif not graph:step(where,key,media) then finish("budget","report") end
                end
            end
            -- Returning a debugger pause prevents even a fallback command
            -- from running. The suspended owner is then closed by runner.stop.
            if stop then return "pause" end
        end

        local function menu(ctx)
            local options=ctx._choiceButtonsActive
            if not options or #options==0 then finish("unknown","input");return end
            key=trace.key(ctx,where.token,row.random)
            if not key then finish("budget","memory");return end
            local index=decisions[#row.decisions+1]
            if not index then
                if forced[key] then finish("loop","repeated");return end
                if opts.mode=="replay" then finish("unknown","choice");return end
                if expanded[key] then finish("joined","already-explored");return end
                if #decisions>=opts.maxDepth then
                    report.omitted=report.omitted+#options
                    finish("budget","depth");return
                end
                expanded_bytes=expanded_bytes+#key
                if expanded_bytes>4*1024*1024 then finish("budget","memory");return end
                expanded[key]=true
                local admitted=math.min(#options,opts.maxStates-#queue)
                for n=1,admitted do
                    local child={table.unpack(decisions)}
                    child[#child+1]=n
                    queue[#queue+1]=child
                end
                if admitted<#options then
                    report.omitted=report.omitted+#options-admitted
                    finish("budget","states")
                else finish("branch","queued") end
                return
            end
            local choice=options[index]
            if not choice then finish("unknown","choice");return end
            if #options==1 then forced[key]=true else forced={} end
            _G._GAME_MOUSE_X=type(choice.x)=="number" and choice.x+choice.w/2 or 100
            _G._GAME_MOUSE_Y=choice.y+choice.h/2
            _G._KAG_onClick()
            if ctx._selectedChoice~=choice then finish("unknown","input");return end
            graph:pick(choice,index,#options,key)
            -- A return to a menu can be productive. Detect cycles within
            -- each straight run and deduplicate decision states separately.
            visited,bytes={},0
        end
        local function play()
            local ok,why=runner.start(opts.entry,{playback_settings={text_speed=0}})
            local ticks=0
            while not stop do
                local ctx=runner.get_ctx()
                if expired() then finish("budget","time")
                elseif not ok and why~="waiting-input" then
                    if why=="ended" or why=="dead" then finish("ending","end")
                    elseif why=="label-not-found" or why=="unsafe-jump-target" then finish("failure","destination")
                    else finish("failure",where and where.cmd=="assert" and "assert" or "runtime") end
                elseif not ctx then finish("ending","end")
                elseif ticks>opts.maxTokens*10+32 then finish("budget","frames")
                elseif ctx._choiceMode then menu(ctx)
                elseif ctx.waiting_input then
                    local clicked=runner.on_click()
                    if not clicked then finish("unknown","input") end
                end
                if not stop then
                    ticks=ticks+1
                    ok,why=runner.update(60)
                end
            end
        end
        if incomplete then finish("budget",incomplete)
        else
            local ok=pcall(play)
            if not ok then finish("unknown","runtime") end
        end
        -- The hook runs before dispatch. Include writes made by the final
        -- token even when the scene falls off the end without an [end].
        if owner and where then
            local final=trace.key(owner,where.token,row.random)
            if final then key=final
            elseif stop=="ending" then stop,reason="budget","memory" end
        end
        runner.stop()
        if stop~="branch" then graph:finish(stop,reason,where,key) end
    end
    while head<=#queue do
        drive(queue[head])
        head=head+1
        if expired() or incomplete or graph.cost>5*1024*1024 then
            if head<=#queue then
                report.omitted=report.omitted+#queue-head+1
                report.status="partial"
                report.limit=expired() and "time" or "report"
            end
            break
        end
    end
    if opts.mode=="replay" then
        local first=report.results[1]
        report.status=first and first.proof==opts.proof and #first.decisions==#opts.decisions and "verified" or "diverged"
    end
    report.unparsed=json.array()
    for _,doc in ipairs(opts.files) do
        local file=files[doc.path]
        if not file.positions then
            report.unparsed[#report.unparsed+1]={path=doc.path,reason=file.error or incomplete or "source"}
            if report.status=="complete" then report.status="partial" end
        else
            for _,position in ipairs(file.positions) do graph:unvisited(position) end
        end
    end
    report.elapsedMs=elapsed()
    return graph:encode()
end

local ok,opts,files=pcall(request)
if not ok then io.stderr:write("INVALID_ROUTE_REQUEST\n");os.exit(2) end
closed_host()
local success,result=pcall(run,opts,files)
if not success then io.stderr:write("ROUTE_EXPLORATION_FAILED\n");os.exit(3) end
io.stdout:write(result,"\n")
