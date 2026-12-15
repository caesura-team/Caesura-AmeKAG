-- Read-only Studio analysis of the runtime tokenizer's positioned tokens.
-- No macro expansion, expression evaluation, media I/O or project execution.
local json = require("capability_json")
local M = {}
local tracks = {
    bg="background", csp="character", csl="character", csd="character", fg="character",
    tween="character", camera="camera", wait="clock", delay="clock",
    playse="sound", stopse="sound", playvoice="voice", stopvoice="voice",
    playbgm="music", stopbgm="music",
}
local barriers = {
    ch="input", text="input", p="input", l="input", waitclick="input", button="input", select="input",
    ["if"]="flow", ["for"]="flow", ["while"]="flow", switch="flow", jump="flow", ["goto"]="flow",
    call="flow", ["return"]="flow", stop="flow", ["end"]="end", iscript="script", eval="script",
    macro="script", waitsound="audio", waitbgm="audio", voice_wait="audio", voice="audio",
}
local starts = {["if"]=true,["for"]=true,["while"]=true,switch=true,macro=true,select=true,button=true}
local ends = {endif=true,endfor=true,endwhile=true,endswitch=true,endmacro=true,endselect=true,endbutton=true}

local function timing(raw, default, limit)
    if raw == nil then return default end
    local value = tonumber(raw)
    if not value or value % 1 ~= 0 or value < 0 or value > limit then return end
    return value
end

local function flag(raw, default)
    if raw == nil then return default end
    raw = raw:lower()
    if raw == "true" or raw == "1" or raw == "yes" then return true end
    if raw == "false" or raw == "0" or raw == "no" then return false end
end

local function parse_clip(token, at)
    local cmd = token.cmd
    local fields, values = json.object(), {}
    for i, pair in ipairs(token.params) do
        local key, value, span = pair[1], pair[2], token.param_spans[i]
        if fields[key] or not span then return nil, "invalid", "同一指令中的参数重复或位置不明确。" end
        if value:find("[$%%&{}]") or key == "cond" then return nil, "dynamic" end
        fields[key] = { start=span.offset - 1, ["end"]=span.end_offset, value=value }
        values[key] = value
    end
    local track = tracks[cmd]
    local target, duration, delay, blocking, time_key = track, 0, 0, false, nil
    local asset = values.storage or values.path or values.file
    if track == "clock" then
        time_key = values.ms and "ms" or values["1"] and "1" or values.duration and "duration" or "time"
        duration, blocking = timing(values[time_key], 1000, 60000), true
    elseif cmd == "tween" then
        target = values.target
        if not target or target == "" or not values.attr or not tonumber(values.to)
            or (values.from and not tonumber(values.from)) then
            return nil, "invalid", "补间需要静态目标、属性和数值。"
        end
        if target == "bg" then track = "background" end
        time_key, duration = "dur", timing(values.dur, nil, 30000)
        if duration and duration > 0 and duration < 100 then duration = 100 end
        delay, blocking = timing(values.delay, 0, 30000), flag(values.wait, true)
    elseif cmd == "camera" then
        time_key, duration, blocking = "time", timing(values.time, 500, 30000), true
    elseif cmd == "bg" or cmd == "fg" then
        target, asset = cmd, asset or values["1"]
    elseif track == "character" then
        target = values.layer or "0"
    elseif cmd == "playvoice" then
        blocking = flag(values.wait, true)
    end
    if not duration or not delay or blocking == nil then
        return nil, "invalid", "请使用范围内的非负整数毫秒和有效的等待选项。"
    end
    return {
        cmd=cmd, track=track, target=target, asset=asset, at=at, duration=duration, delay=delay,
        start=token.offset-1, ["end"]=token.end_offset, fields=fields, timeKey=time_key, blocking=blocking,
    }
end

function M.compile(source, positioned)
    local sequences, clips = json.array(), json.array()
    local cursor, opaque, label = 0, 0, json.null
    local function finish(kind, cmd, start, issue)
        if #clips > 0 or issue then
            sequences[#sequences+1] = {
                label=label, start=clips[1] and clips[1].start or start,
                ["end"]=clips[#clips] and clips[#clips]["end"] or start,
                duration=cursor, clips=clips, issue=issue,
                barrier={kind=kind, cmd=cmd, start=start},
            }
            clips, cursor = json.array(), 0
        end
    end
    for _, token in ipairs(positioned) do
        local cmd = token.cmd or token.type or "text"
        local start = token.offset - 1
        if ends[cmd] then
            opaque = math.max(0, opaque - 1)
        elseif starts[cmd] then
            if opaque == 0 then finish(barriers[cmd], cmd, start) end
            opaque = opaque + 1
        elseif opaque == 0 then
            if token.type == "label" then
                finish("scene", "label", start)
                label = "*" .. token.name
            elseif not tracks[cmd] or token.type ~= "command" then
                finish(barriers[cmd] or "unknown", cmd, start)
            else
                local previous = clips[#clips]
                if previous and source:sub(previous["end"]+1,start):find("%S") then
                    finish("comment", "comment", previous["end"])
                end
                local clip, reason, issue = parse_clip(token, cursor)
                if not clip then finish(reason, cmd, start, issue)
                else
                    clips[#clips+1] = clip
                    if clip.blocking then cursor = cursor + clip.delay + clip.duration end
                    if cmd == "playvoice" and clip.blocking then finish("audio", cmd, clip["end"]) end
                end
            end
        end
    end
    finish("end", "end", #source)
    return sequences
end

return M
