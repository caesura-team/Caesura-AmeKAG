-- Private to a Studio debugger VM. Never injected into a player build or a
-- project. Retain positions, not command bodies, in the input log.
local route = { enabled=false, budget=8*1024*1024 }
local seed, random_state, serial, logical = 0, 0, 0, 0
local events, inputs, previous, writes = {}, {}, nil, {}
local lost, input_cut, barrier = 0, false, nil
local function valid(value,limit)
    return type(value)=="string" and #value<=limit and not value:find("%z") and (not utf8 or utf8.len(value))
end

-- An explicit debug seed covers [random] only. Other Lua execution and other
-- uses of randomness are barriers. Rejection sampling avoids modulo bias.
local function integer(minimum,maximum)
    local value
    value,random_state=route_random.integer(random_state,minimum,maximum)
    return value
end

function route.enable(data)
    local input=assert(json.decode(data))
    assert(type(input)=="table" and type(input.seed)=="number" and input.seed%1==0 and
           input.seed>0 and input.seed<2147483647 and type(input.maxBytes)=="number" and
           input.maxBytes%1==0 and input.maxBytes>=65536 and input.maxBytes<=16777216)
    seed,random_state = input.seed,input.seed
    route.enabled,route.budget = true,input.maxBytes
    runner.get_ctx()._studioRandom = integer
    return true
end

-- Unknown and extension commands are barriers too. Only these handlers have
-- a reversible state contract; irreversible events must never be replayed.
local reversible = {}
for name in ("label jump goto call return if else elseif elsif endif while endwhile for endfor " ..
    "switch case default endswitch break continue repeat until end stop s assert set inc dec random " ..
    "ch text p l r cm ct clear cl wait pt font resetfont textbox nameplate position layer " ..
    "bg image csp csl csd sprite_swap hide show move layeropt " ..
    "select sel endselect button endbutton"):gmatch("%S+") do reversible[name] = true end

function route.guard(ctx)
    local cmd = ctx._executing_command
    if not reversible[cmd] then return valid(cmd,64) and cmd or "unknown" end
    if cmd=="ch" or cmd=="text" then
        local tok=ctx.tokens[ctx._executing_index]
        local params=tok and tok[2]
        if params and (params.voice or params.voicefile or params.voice_zh or params.voice_en or params.voice_ja) then
            return "voice"
        end
    end
end

-- Count retained values, including string bytes and conservative table/slot
-- charges. Token streams are immutable and shared with the live VM. Only the
-- snapshot-owned structures and their references are charged here.
function route.cost(record)
    local seen,stack = {}, {record}
    local cost = 96
    local snap=record.snap
    for _,key in ipairs({"tokens","macros","backlog"}) do
        if type(snap[key])=="table" then seen[snap[key]]=true end
    end
    for _,frame in ipairs(record.streams) do
        if frame.tokens then seen[frame.tokens]=true end
        if frame.labels then seen[frame.labels]=true end
    end
    while #stack>0 and cost<=route.budget do
        local item=table.remove(stack)
        if not seen[item] then
            seen[item]=true
            cost=cost+80
            for key,value in next,item do
                cost=cost+48+(type(key)=="string" and #key or 0)+(type(value)=="string" and #value or 0)
                if type(value)=="table" and not seen[value] then stack[#stack+1]=value end
                if cost>route.budget then break end
            end
        end
    end
    return cost
end

local function summarize(record)
    local values,seen,remaining,clipped = json.object(),{},4096,false
    local function visit(key,v,depth)
        if remaining<=0 or not valid(key,200) then clipped=true;return end
        local t=type(v)
        if t=="table" and depth<3 and not seen[v] then
            seen[v]=true
            local count=0
            for name,child in next,v do
                count=count+1
                if count>96 or remaining<=0 then clipped=true;values["…"]="<limit>" break end
                if valid(name,96) or type(name)=="number" then visit(key.."."..tostring(name),child,depth+1)
                else clipped=true end
            end
            return
        end
        local value
        if t=="string" then
            if valid(v,160) then value='"'..v..'"' else clipped=true;value="<string>" end
        elseif t=="number" or t=="boolean" then value=tostring(v)
        elseif t=="nil" then return
        else clipped=true;value="<"..t..">" end
        remaining=remaining-#key-#value-4
        values[key]=value
    end
    local snap=record.snap
    for _,key in ipairs({"f","sf","tf","lf","mp"}) do visit(key,snap[key],0) end
    visit("stack.depth",#record.streams,1)
    for i,frame in ipairs(snap.call_stack or {}) do
        visit("stack."..i..".scene",frame.scene,1)
        visit("stack."..i..".token",frame.index,1)
    end
    for i,layer in ipairs((snap.layers or {}).nodes or {}) do
        local name = "layer."..(valid(layer.id,80) and layer.id or tostring(i))
        for _,key in ipairs({"x","y","z","visible","opacity","scaleX","scaleY","rotation","source"}) do
            visit(name.."."..key,layer[key],1)
        end
    end
    if record.audio then visit("audio",record.audio.bgm,0) end
    visit("random.state",random_state,0)
    return values,clipped
end

local function push(entry)
    events[#events+1]=entry
    if #events>256 then table.remove(events,1);lost=lost+1 end
end

function route.cut(reason)
    barrier=reason or "unavailable"
    previous,writes=nil,{}
end

-- The lifecycle serial and input epoch must never be reused by a live
-- debugger. The logical cursor, in contrast, rewinds with its checkpoint.
function route.cursor() return logical end
function route.truncated() return barrier or input_cut or lost > 0 end

function route.menu(ctx)
    local buttons = ctx._choiceMode and ctx._choiceButtonsActive
    if not buttons then return {choice=false,visible=0,options=""} end
    -- Capture the order and geometry of visible choices. Never put dialogue
    -- or conditional expressions in a route file.
    local key = 0xcbf29ce484222325
    local function add(value)
        local text=tostring(value)
        text=#text..":"..text
        for i=1,#text do key=(key ~ text:byte(i))*0x100000001b3 end
    end
    for _,button in ipairs(buttons) do
        add(button.target); add(button.text); add(button.x); add(button.y); add(button.w); add(button.h)
    end
    return {choice=true,visible=#buttons,options=string.format("%016x",key)}
end

function route.input(x,y,epoch,ctx)
    if not route.enabled then return end
    if #inputs>=256 then input_cut=true;return end
    local input=route.menu(ctx)
    input.x,input.y,input.epoch,input.step,input.pick=x,y,epoch,logical,0
    inputs[#inputs+1]=input
    return input
end

function route.selected(input,buttons,choice)
    if input and buttons and choice then
        for i,button in ipairs(buttons) do
            if button==choice then input.pick=i;break end
        end
    end
    return input and input.pick or 0
end

function route.sample(ctx,record)
    serial=serial+1
    logical=logical+1
    local index=ctx._executing_index or ctx.token_index
    local token=ctx.tokens[index]
    local scene=ctx.current_scene or ""
    local cmd=ctx._executing_command or (token and token[1])
    record.id,record.logical,record.random,record.inputCount=serial,logical,random_state,#inputs
    record.location={id=serial,logical=logical,scene=valid(scene,1024) and scene or "",index=origins[token] or 0,
        command=valid(cmd,64) and cmd or "?",depth=#record.streams,stopped=record.stopped and true or false}
    if not route.enabled then return end
    record.state,record.clipped=summarize(record)
    local map={}
    for key,value in next,record.state do
        if previous and value~=previous.state[key] then map[key]=previous.location
        else map[key]=writes[key] end
    end
    writes,record.writes,previous=map,map,record
    push(record.location)
end

function route.restored(record)
    if not route.enabled then return end
    random_state=record.random
    logical=record.logical
    for i=#inputs,record.inputCount+1,-1 do inputs[i]=nil end
    while #events>0 and events[#events].id>record.id do table.remove(events) end
    previous=record
    writes={}
    for key,where in next,record.writes do writes[key]=where end
end

function route.read(records,choice,total)
    assert(route.enabled,"Studio recording was not enabled for this session.")
    local inputRows,steps=json.array(),json.array()
    for _,v in ipairs(inputs) do inputRows[#inputRows+1]=v end
    for _,v in ipairs(events) do steps[#steps+1]=v end
    local current = records[#records]
    local ctx=runner.get_ctx()
    return assert(json.encode({schema=1,seed=seed,bytes=total,maxBytes=route.budget,
        logical=logical,waiting=ctx.waiting_input and route.menu(ctx) or nil,
        stateCut=current and current.clipped or false,
        barrier=barrier,choiceId=choice and choice.id,earliest=records[1] and records[1].id,
        dropped=lost,inputCut=input_cut,inputs=inputRows,steps=steps,
        current=current and {id=current.id,state=current.state} or {id=0,state=json.object()},
        writes=current and current.writes or json.object()}))
end

return route
