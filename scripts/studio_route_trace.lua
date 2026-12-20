-- In-memory evidence for one run of the route explorer. Hashes are compact
-- replay diagnostics, never equality tests: pruning uses the complete key.
local json = require("capability_json")
local M = {}
function M.hash(text, hash)
    local out = hash or 0xcbf29ce484222325
    for i = 1, #text do out = (out ~ text:byte(i)) * 0x100000001b3 end
    return out
end
function M.hex(value) return string.format("%016x", value) end

-- Include Lua value types and byte lengths. A string "1", false, and a
-- numeric variable must produce distinct keys even in a suspended caller.
local function canonical(value)
    local parts, size, entries = {}, 0, 0
    local function write(text)
        size = size + #text
        if size > 65536 then error("state size",0) end
        parts[#parts+1] = text
    end
    local function visit(item, depth)
        if depth > 12 or entries > 4096 then error("state depth",0) end
        entries = entries + 1
        local kind = type(item)
        if kind == "number" then
            if item * 0 ~= 0 then error("non-finite value",0) end
            write(math.type(item) == "integer" and "i"..tostring(item)..";" or string.format("n%a;",item))
        elseif kind == "boolean" then write(item and "T" or "F")
        elseif kind == "string" then write("s"..#item..":"..item)
        elseif kind == "table" then
            local keys = {}
            for key in next,item do
                if type(key) ~= "number" and type(key) ~= "string" then error("state key",0) end
                keys[#keys+1] = key
            end
            table.sort(keys,function(a,b)
                if type(a) ~= type(b) then return type(a)<type(b) end
                return a<b
            end)
            write("{")
            for _,key in ipairs(keys) do
                visit(key,depth+1)
                visit(item[key],depth+1)
            end
            write("}")
        else error("state value",0) end
    end
    visit(value,0)
    return table.concat(parts)
end

function M.key(ctx, index, random)
    local stack = {}
    for i, frame in ipairs(ctx.call_stack or {}) do
        stack[i]={scene=frame.scene,index=frame.index,lf=frame.lf,mp=frame.mp,control=frame.control}
    end
    local options = {}
    for i, choice in ipairs(ctx._choiceButtonsActive or ctx._choiceButtons or {}) do
        options[i]={target=choice.target,cond=choice.cond,text=choice.text,x=choice.x}
    end
    local ok, key = pcall(canonical,{
        scene=ctx.current_scene, token=index, random=random,
        f=ctx.f, sf=ctx.sf, tf=ctx.tf, mp=ctx.mp, lf=ctx.lf, variables=ctx.variables,
        stack=stack, ifs=ctx._ifStack, loops=ctx._whileStack, counters=ctx._forStack,
        marks=ctx._forStackMarks, rewind=ctx._forRewound, switch=ctx._switchStack, back=ctx._backJumps,
        pending=ctx._pendingJump, options=options,
    })
    if ok then return key end
end

local Graph = {}
Graph.__index = Graph
function M.new(request, source_hash)
    local graph = setmetatable({
        ids={}, edges={}, cost=0, request=request, source=source_hash,
        report={
            schema=1,mode=request.mode,entry=request.entry,seed=request.seed,sourceHash=M.hex(source_hash),
            status="complete",runs=0,omitted=0,unvisitedCount=0,
            nodes=json.array(),edges=json.array(),results=json.array(),unvisited=json.array(),
            limits={maxDepth=request.maxDepth,maxStates=request.maxStates,maxTokens=request.maxTokens,timeMs=request.timeMs},
        },
    },Graph)
    return graph
end

function Graph:begin()
    self.prev,self.choice=nil,nil
    self.row={steps=json.array(),choices=json.array(),decisions=json.array(),random=self.request.seed}
    self.digest=M.hash(tostring(self.request.seed).."/",self.source)
    self.report.runs=self.report.runs+1
    return self.row
end

function Graph:step(position,key,media)
    if self.cost > 5*1024*1024 then return false end
    local row = self.row
    local id = self.ids[position]
    if not id then
        id=#self.report.nodes+1
        position.id=id
        position.presentation=media and true or nil
        self.ids[position]=id
        self.report.nodes[id]=position
        self.cost=self.cost+#assert(json.encode(position))+1
    end
    local previous = self.prev
    if previous then
        local tag=table.concat({previous,id,self.choice or 0},":")
        local edge=self.edges[tag]
        if not edge then
            edge={from=previous,to=id,choice=self.choice,hits=0}
            self.report.edges[#self.report.edges+1]=edge
            self.edges[tag]=edge
            self.cost=self.cost+80
        end
        edge.hits=edge.hits+1
    end
    self.prev,self.choice=id,nil
    self.digest=M.hash(key,self.digest)
    row.steps[#row.steps+1]=id
    return true
end

function Graph:pick(button, index, count, state)
    local row = self.row
    local caption = button.text or ""
    local boundary = utf8.offset(caption,97)
    if boundary then caption=caption:sub(1,boundary-1).."…" end
    row.decisions[#row.decisions+1]=index
    row.choices[#row.choices+1]={
        step=#row.steps,pick=index,visible=count,text=caption,target=button.target or "",state=M.hex(M.hash(state)),
    }
    self.choice=index
    self.digest=M.hash("choice:"..index..":"..state,self.digest)
end

function Graph:finish(status,reason,position,key)
    local row, report=self.row,self.report
    row.status,row.reason,row.where=status,reason,position
    row.state=M.hex(M.hash(key or "unavailable"))
    row.proof=M.hex(M.hash(table.concat({status,reason,row.state,row.random},"/"),self.digest))
    report.results[#report.results+1]=row
    self.cost=self.cost+#assert(json.encode(row))+1
    if status ~= "ending" and status ~= "joined" then report.status="partial" end
    if (status == "failure" or status == "loop") and not report.firstFailure then
        -- Queue order is breadth first. The first failure uses the fewest
        -- menu decisions reachable under this seed and exploration budget.
        report.firstFailure=#report.results
    end
end

function Graph:unvisited(position)
    if self.ids[position] then return end
    self.report.unvisitedCount=self.report.unvisitedCount+1
    if #self.report.unvisited < 200 then
        self.report.unvisited[#self.report.unvisited+1]=position
    end
end

-- The shared strict codec has a per-document node ceiling. Encode each
-- bounded record separately; a long but valid trace is not truncated.
function Graph:encode()
    local groups={}
    for _,name in ipairs{"nodes","edges","results","unvisited"} do
        local rows={}
        for i,row in ipairs(self.report[name]) do rows[i]=assert(json.encode(row)) end
        groups[#groups+1]='"'..name..'":['..table.concat(rows,",")..']'
        self.report[name]=nil
    end
    return assert(json.encode(self.report)):sub(1,-2)..","..table.concat(groups,",").."}"
end
return M
