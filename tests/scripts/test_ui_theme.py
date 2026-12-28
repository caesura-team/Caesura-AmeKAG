"""KAG UI theme checks through the installed Lua parser, runner and save commands."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
from caesura_build import find_lua

THEME = {"schema": 1, "panel": "#203345", "foreground": "#f9fafb", "accent": "#ffa533",
         "fontSize": 24, "lineGap": 6, "scale": 125}

START = r"""
package.path=arg[1].."/scripts/?.lua;"..arg[1].."/scripts/?/init.lua"
local function platform(fields)
    return setmetatable(fields or {}, {__index=function() return function() return true end end})
end
local function copy(v)
    if type(v) ~= "table" then return v end
    local next = {}
    for k,item in pairs(v) do next[k]=copy(item) end
    return next
end
local slots={}
KAG=platform({
    save_game=function(id,data) slots[id]=copy(data); return true end,
    load_game=function(id) return copy(slots[id]), {slot=id} end,
    is_voice_playing=function() return false end,
    is_bgm_playing=function() return false end,
    get_active_voices=function() return 0 end,
})
Engine,Render,DevCore=platform(),platform(),platform()
local json=require("capability_json")
local width,height=tonumber(arg[2]),tonumber(arg[3])
local backend=require("backend")
backend.get_resolution=function() return width,height end
backend.line_height=function() return 24 end
local function result(data)
    print("THEME_RESULT " .. assert(json.encode(data)))
end
"""

CHOICES = """
*start
[set var=f.answer value=0]
[select]
[sel target=*wrong text="Leave"]
[sel target=*ok text="第二条路线，经过很长的译文也应该可以点击。"]
[endselect]
*wrong
[set var=f.answer value=1]
[end]
*ok
[set var=f.answer value=2]
[end]
"""

PLAY = r"""
local runner=require("kag_runner")
assert(runner.start("assets/script/main.ks"))
local ctx=runner.get_ctx()
for _=1,30 do if ctx._choiceMode then break end; runner.update(0.016) end
assert(ctx._choiceMode, "did not reach choice")
local buttons=ctx._choiceButtonsActive
local first,second=buttons[1],buttons[2]
local how=arg[4]
if how=="legacy" or how=="classic-keyboard" then
    assert(not ctx.ui_theme and first.y==450)
else
    assert(ctx.ui_theme and ctx.ui_theme.schema==1, "missing authored theme at first choice")
    assert(second.x>=0 and second.x+second.w<=width and second.y+second.h<=height)
    assert(first.y+first.h<=second.y and second.h>0)
    _GAME_MOUSE_X,_GAME_MOUSE_Y=second.x-1,second.y
    _KAG_onClick()
    assert(ctx._choiceMode, "accepted an out-of-box click")
end
if how=="keyboard" or how=="classic-keyboard" then
    _GAME_KEY_DOWN=true
    runner.update(0)
    assert(ctx._choiceMode and ctx._choiceFocus==2, "second option was not focused")
    _GAME_KEY_ENTER=true
    runner.update(0)
else
    _GAME_MOUSE_X,_GAME_MOUSE_Y=(second.x or 0)+(second.w or 160)/2,second.y+second.h/2
    _KAG_onClick()
end
for _=1,30 do if not ctx._session_active then break end; runner.update(0.016) end
assert(not ctx._session_active,"choice did not finish")
result({answer=ctx.f.answer,x=second.x,y=second.y,w=second.w,h=second.h})
"""


class Theme(unittest.TestCase):
    def run_lua(self, script, story="", theme=THEME, dimensions=(1280, 720), how="pointer", other=None):
        if theme is not None:
            raw = json.dumps(theme, ensure_ascii=False, separators=(",", ":"))
            story += "\n; @caesura-ui-v1\n[ui_theme data=[==[" + raw + "]==]]\n"
        with tempfile.TemporaryDirectory(prefix="ui-theme-") as folder:
            scene = Path(folder) / "assets/script/main.ks"
            scene.parent.mkdir(parents=True)
            scene.write_bytes(story.encode())
            if other:
                (scene.parent / "other.ks").write_bytes(other.encode())
            run = subprocess.run([find_lua(), "-E", "-", ROOT.as_posix(), *map(str, dimensions), how],
                                 cwd=folder, input=(START + script).encode(), capture_output=True, timeout=15)
        self.assertEqual(run.returncode, 0, (run.stdout[-550:], run.stderr[-600:]))
        return json.loads(run.stdout.split(b"THEME_RESULT ")[-1])

    def test_packaged_plain_dialogue_respects_input_ownership_and_advances_on_enter(self):
        script = r"""
CAESURA_STORY_PATH="assets/script/main.ks"
local runner=require("kag_runner")
assert(runner.start(CAESURA_STORY_PATH))
local ctx=runner.get_ctx()
for _=1,20 do runner.update(0.1) end
assert(ctx.waiting_input and ctx.f.step==1)
for _,key in ipairs({"_inputMode","_settingsActive","_kag_debug_paused"}) do
    ctx[key]=true
    _GAME_KEY_ENTER=true
    runner.update(0)
    assert(ctx.f.step==1 and ctx.waiting_input and _GAME_KEY_ENTER, key)
    _GAME_KEY_ENTER=false
    ctx[key]=nil
end
for _=1,3 do
    _GAME_KEY_ENTER=true
    runner.update(0)
    assert(not _GAME_KEY_ENTER, "Enter was not consumed at a dialogue wait")
    for i=1,8 do runner.update(0.016) end
    if ctx.f.step==2 then break end
end
result({step=ctx.f.step,waiting=ctx.waiting_input})
"""
        story = '*start\n[set var=f.step value=1]\n[ch text="甲"]\n[p]\n[set var=f.step value=2]\n[ch text="乙"]\n[p]\n[end]'
        for theme in (None, THEME):
            with self.subTest(theme=theme):
                self.assertEqual(self.run_lua(script, story, theme=theme), {"step": 2, "waiting": True})

    def test_classic_packaged_choices_allow_keyboard_with_legacy_coordinates(self):
        play = 'CAESURA_STORY_PATH="assets/script/main.ks"\n' + PLAY
        self.assertEqual(self.run_lua(play, CHOICES, theme=None, how="classic-keyboard")["answer"], 2)

    def test_real_choice_targets_and_keyboard_in_both_orientations(self):
        for size in ((1920, 1080), (720, 1280), (360, 640)):
            for mode in ("pointer","keyboard"):
                with self.subTest(size=size, mode=mode):
                    self.assertEqual(self.run_lua(PLAY, CHOICES, dimensions=size, how=mode)["answer"], 2)

    def test_current_entry_beats_stale_skin_across_chapters_and_removal(self):
        reply = self.run_lua(r"""
local runner=require("kag_runner")
local saves=require("kag.commands.save")
local path="assets/script/main.ks"
assert(runner.start(path))
local function wait()
    for _=1,40 do
        if runner.get_ctx().waiting_input then return runner.get_ctx() end
        runner.update(0.016)
    end
    error("page was not reached")
end
local c=wait()
assert(c.current_scene=="assets/script/other.ks" and c.ui_theme.title=="Old")
assert(slots[4] and slots[4].ui_theme_data)
local saved=copy(slots[4])
local function change(skin)
    local f=assert(io.open(path,"wb"))
    f:write('*start\n[jump target="other.ks::*target"]\n[end]\n')
    if skin then f:write('; @caesura-ui-v1\n[ui_theme data=[=['..skin..']=]]\n') end
    f:close()
end
local function restore(expected)
    assert(saves.load(runner.get_ctx(),{slot=4}))
    local current=wait()
    assert(current.current_scene=="assets/script/other.ks")
    assert((current.ui_theme and current.ui_theme.title)==expected,
        "wrong active skin: "..tostring(current.ui_theme and current.ui_theme.title))
end
change('{"schema":1,"title":"New"}')
restore("New")
slots[4].ui_theme_data=nil
restore("New")
slots[4]=copy(saved)
change(nil)
restore(nil)
change('{"schema":88,"title":"Invalid"}')
restore(nil)
assert(slots[4].ui_theme_data==saved.ui_theme_data)
result({loaded=runner.get_ctx().tf.load_slot})
""", '*start\n[jump target="other.ks::*target"]\n[end]\n', {"schema":1,"title":"Old"},
            other='*target\n[save slot=4]\n[ch text="From the other chapter"]\n[p]\n[end]\n')
        self.assertEqual(reply, {"loaded":4})

    def test_title_readiness_requires_a_successful_first_menu_frame(self):
        for mode in ("title", "queue-failure", "render-failure", "rejected", "empty", "cancelled"):
            with self.subTest(mode=mode):
                reply = self.run_lua(r"""
local runner=require("kag_runner")
local layers=require("layers")
CAESURA_STORY_PATH="assets/script/main.ks"
local ready, started, draws=0,0,0
local original=print
print=function(message,...)
    if message=="[Player menu] Title ready: "..CAESURA_STORY_PATH then
        assert(draws>0 and runner.get_ctx().input_focus=="title")
        ready=ready+1
    end
    if tostring(message):find("[KAG Runner] Started:",1,true) then started=started+1 end
    original(message,...)
end
backend.get_input_focus=function() return "KAG" end
backend.set_input_focus=function() end
backend.create_solid_texture=function() return 7 end
backend.destroy_texture=function() end
KAG.list_saves=function() return {} end
local queue=layers.queue_overlay_text
layers.queue_overlay_text=function(...)
    if arg[4]=="queue-failure" then error("injected queue failure") end
    queue(...)
end
backend.render_text=function()
    draws=draws+1
    if arg[4]=="render-failure" then error("injected render failure") end
    return arg[4]~="rejected" or draws~=2
end
local ok,reason=runner.start(CAESURA_STORY_PATH)
assert(ok and reason=="title" and ready==0 and started==0)
local active,state=runner.update(0.016)
assert(ready==0 and started==0 and draws==0, "queueing text is not a rendered title")
if arg[4]=="queue-failure" then
    assert(not active and state=="menu-error")
elseif arg[4]=="cancelled" then
    assert(runner.stop())
    runner.render()
    assert(draws==0)
elseif arg[4]=="render-failure" then
    assert(not pcall(runner.render) and draws>0)
elseif arg[4]=="rejected" then
    runner.render()
    assert(draws>=2)
elseif arg[4]=="empty" then
    layers.clear_overlay_text()
    runner.render()
    assert(draws==0)
else
    assert(active and state=="menu")
    runner.render()
    assert(ready==1)
    for _=1,60 do runner.update(0.016);runner.render() end
    assert(started==0 and not runner.get_ctx().f.entered)
    _GAME_KEY_ENTER=true
    for _=1,8 do runner.update(0.016) end
    assert(runner.get_ctx().f.entered)
    _GAME_KEY_ESC=true
    for _=1,4 do runner.update(0.016);runner.render() end
    assert(runner.get_ctx().input_focus=="title")
end
result({ready=ready,started=started})
""", '*start\n[set var=f.entered value=1]\n[ch text="Hello"]\n[p]\n[end]\n',
                    {"schema": 1, "title": "Station", "systemMenu": True}, how=mode)
                expected = int(mode == "title")
                self.assertEqual(reply, {"ready": expected, "started": expected})

    def test_opt_in_player_start_defers_story_but_never_blocks_studio_sampling(self):
        story = '*start\n[set var=f.started value=1]\n[ch text="Welcome"]\n[p]\n[end]\n'
        for host in ("packaged","preview","debug"):
            with self.subTest(host=host):
                reply = self.run_lua(r"""
local runner=require("kag_runner")
local folder="assets/script/main.ks"
local layers=require('layers')
local labels={}
layers.queue_overlay_text=function(label) labels[label]=true end
backend.get_input_focus=function() return 'KAG' end
backend.set_input_focus=function() end
backend.create_solid_texture=function() return 7 end
backend.destroy_texture=function() end
KAG.list_saves=function() return {} end
if arg[4]=="packaged" then
    DevCore=setmetatable({}, {__index=function(_,name)
        if name=="quit" then error("blocked by packaged sandbox") end
    end})
end
if arg[4]~="debug" then CAESURA_STORY_PATH=folder end
if arg[4]=="preview" then package.loaded.studio_preview_layers={remember=function() end} end
local function frame(key)
    if key then _G["_GAME_KEY_"..key]=true end
    runner.update(0.016)
end
assert(runner.start(folder))
for _=1,8 do frame() end
local owner=runner.get_ctx()
assert(owner.ui_theme and owner.ui_theme.systemMenu)
if arg[4]=="packaged" then
    assert(not owner.f.started and labels['Station'] and owner.input_focus=="title")
    assert(not require("kag.commands.save").save(owner,{slot=4}) and not slots[4])
    frame("ENTER")
end
for _=1,20 do frame() end
owner=runner.get_ctx()
assert(owner.waiting_input and owner.f.started)
if arg[4]=="packaged" then
    frame("ESC")
    assert(owner.input_focus=="title" and owner.waiting_input)
    assert(not runner.on_click() and owner.waiting_input)
    frame("ESC")
    assert(owner.input_focus=="kag" and owner.waiting_input)
    -- A line has its own wait. The following explicit [p] is another.
    for _=1,80 do frame() end
    frame("ENTER")
    assert(owner._executing_command=="p" and owner.waiting_input,"line did not advance to [p]")
    frame("ENTER")
    for _=1,20 do frame() end
    local home=runner.get_ctx()
    assert(home~=owner and home.input_focus=="title" and not home.f.started,"Enter did not return to title")
    assert(runner.stop() and home.input_focus=="kag")
    assert(#(owner.active_operations or {})==0 and #(home.active_operations or {})==0)
end
result({started=owner.f.started})
""", story, {"schema":1,"title":"Station","systemMenu":True}, how=host)
                self.assertEqual(reply, {"started":1})

    def test_legacy_or_invalid_descriptor_keeps_classic_input(self):
        for bad in (None, {"schema": 99}, {"schema":1,"components":[{"id":"button","action":"eval"}]}):
            self.assertEqual(self.run_lua(PLAY, CHOICES, bad, how="legacy")["answer"], 2)

    def test_scene_added_after_a_declaration_does_not_disable_it(self):
        extra = '\n; @caesura-ui-v1\n[ui_theme data=[=[{"schema":1}]=]]\n*new_scene\n[end]'
        self.assertEqual(self.run_lua(PLAY, CHOICES + extra, theme=None)["answer"], 2)
        hidden = '\n[macro name=skin][ui_theme data=[=[{"schema":1}]=]][endmacro]'
        self.assertEqual(self.run_lua(PLAY, CHOICES + hidden, theme=None, how="legacy")["answer"], 2)

    def test_dialogue_layout_and_old_or_damaged_theme_save_do_not_change_the_slot(self):
        story = '*start\n[save slot=4]\n[ch name=Mei text="' + '海风。' * 32 + '"]\n[p]\n[end]\n'
        reply = self.run_lua(r"""
local runner=require('kag_runner')
local theme=require('kag.ui_theme')
local save=require('kag.commands.save')
assert(runner.start("assets/script/main.ks"))
local function show()
    local ctx=runner.get_ctx()
    for _=1,16 do if ctx.waiting_input then break end; runner.update(0.016) end
    assert(ctx.ui_theme and ctx.waiting_input)
    local plan=theme.current(ctx)
    local draws=ctx.text_state.draws
    assert(#draws>2, "expected a wrapped line")
    assert(draws[1].x==plan.nodes.speaker.x and draws[1].y==plan.nodes.speaker.y,"speaker anchor")
    assert(draws[2].x==plan.nodes.body.x and draws[2].y==plan.nodes.body.y,"dialogue anchor")
    assert(draws[2].r==249 and draws[2].g==250 and draws[2].b==251,"foreground color")
    assert(draws[3].y-draws[2].y==plan.line and ctx.ui_overflow.id=="body","line or overflow")
    return ctx
end
local ctx=show()
assert(type(slots[4].ui_theme_data)=="string","save must carry declarative theme data")
local original=copy(slots[4])
for _,bad in ipairs({false,'{"schema":99}'}) do
    slots[4]=copy(original)
    if bad then slots[4].ui_theme_data=bad else slots[4].ui_theme_data=nil end
    assert(save.load(ctx,{slot=4}))
    ctx=show()
    assert(ctx.tf.load_slot==4 and ctx.current_scene=="assets/script/main.ks")
end
assert(slots[3]==nil and slots[5]==nil)
result({slot=ctx.tf.load_slot,overflow=ctx.ui_overflow.id})
""", story, dimensions=(360,640))
        self.assertEqual(reply, {"slot":4,"overflow":"body"})

    def test_shared_layout_rejects_unknown_shapes_actions_and_cycles_with_location(self):
        reply = self.run_lua(r"""
local theme=require("kag.ui_theme")
local data=assert(theme.read('{"schema":1,"scale":125,"fontSize":24}'))
local plan=theme.layout(data,width,height)
assert(plan.font==30 and plan.nodes.dialog.y>height/2)
local old=assert(theme.read('{"schema":0,"background":"#112233","color":"#fffffe"}'))
assert(old.panel=="#112233" and old.foreground=="#fffffe" and old.schema==1)
for _,example in ipairs({
    '{"schema":1,"components":[{"id":"unknown","kind":"script"}]}',
    '{"schema":1,"components":[{"id":"options","parent":"dialog"},{"id":"dialog","parent":"options"}]}',
    '{"schema":1,"components":[{"id":"button","action":"runLua"}]}',
    '{"schema":1,"components":[{"id":"image","asset":"../secret.png"}]}',
    '{"schema":1,"components":[{"id":"dialog","w":0}]}',
    '{"schema":1,"components":[{"id":"dialog"},{"id":"dialog"}]}',
}) do
  local valid,why=theme.read(example)
  assert(not valid and type(why)=="string" and why:match("components"), why)
end
result({font=plan.font,y=plan.nodes.dialog.y})
""")
        self.assertEqual(reply["font"],30)

    def test_themed_slot_cancel_stale_delete_and_title_bindings(self):
        reply = self.run_lua(r"""
local theme = require("kag.ui_theme")
local owner = {tf={},sf={},input_focus='kag'}
assert(theme.attach(owner,'{"schema":1,"title":"Night Train","scale":150}'))
local labels={}
local layers=require("layers")
layers.queue_overlay_text=function(text,x,y) labels[text]={x=x,y=y} end
backend.get_input_focus=function() return 'KAG' end
backend.set_input_focus=function() end
backend.create_solid_texture=function() return 1 end
backend.destroy_texture=function() end
local deleted = json.array()
local metadata={{slot=7,timestamp=10,scene='a.ks',token_index=3},{slot=3,timestamp=8,scene='b.ks',token_index=6}}
KAG.list_saves=function() return copy(metadata) end
KAG.delete_save=function(slot) deleted[#deleted+1]=slot;return true end
local function key(co,key)
    if key then _G['_GAME_KEY_'..key]=true end
    local ok,result=coroutine.resume(co)
    assert(ok,result)
    return result
end
local title=coroutine.create(function() return require('title_menu').show(owner) end)
key(title)
assert(labels['Night Train'],"custom title not rendered")
key(title,'DOWN')
assert(key(title,'ENTER')=='load')
local function menu()
    local co=coroutine.create(function() return require('saveload_menu').show(owner,'load',true) end)
    key(co)
    key(co,'DOWN')
    return co
end
local first=menu()
key(first,'BACKSPACE')
key(first,'ESC')
assert(#deleted==0 and coroutine.status(first)=='suspended',"cancel dismissed selection or deleted slot")
local chosen=key(first,'ENTER')
assert(chosen.slot==7 and chosen.action=='load')
local stale=menu()
key(stale,'BACKSPACE')
metadata[1].timestamp=11
key(stale,'ENTER')
assert(#deleted==0 and coroutine.status(stale)=='dead',"stale slot must abort")
local remove=menu()
key(remove,'BACKSPACE')
key(remove,'ENTER')
assert(owner.input_focus=='kag')
result({deleted=deleted})
""")
        self.assertEqual(reply,{"deleted":[7]})

    def test_closing_themed_pages_releases_only_private_images(self):
        reply=self.run_lua(r"""
local ui=require('kag.ui_theme')
local active,deleted={},{}
local borrowed,borrowed_art=10,11
local next_image=12
local layers=require("layers")
KAG.list_assets=function() return {"en.lua","zh.lua","ja.lua"} end
backend.get_input_focus=function() return "KAG" end
backend.set_input_focus=function() end
backend.create_solid_texture=function() return borrowed end
backend.load_texture=function() return borrowed_art end
backend.destroy_texture=function(id)
    deleted[#deleted+1]=id
    active[id]=nil
end
KAG.list_saves=function() return {} end
Restore={
    prepare_color=function(...) return {type="color"} end,
    prepare_image=function(path) return {type="image",path=path} end,
    materialize_image=function(ticket)
        next_image=next_image+1
        active[next_image]=ticket
        return next_image
    end,
}
local c={f={},sf={},tf={},active_operations={},input_focus="kag",backlog={{text="hello"}},unlockedCG={},
    labelMap={chapter_1=1}}
local art="assets/bg/morning.png"
c.unlockedCG[art]=true
assert(ui.attach(c,'{"schema":1,"systemMenu":true,"components":[{"id":"image","asset":"assets/bg/morning.png"}]}'))
local body=layers.ensure(c,'_textbox',2)
body.texture=borrowed
local background=layers.ensure(c,'story-bg',0)
background.tex=borrowed_art
local before=#layers.get_root().children
local function check_page(fn)
    local co=coroutine.create(fn)
    local ok,why=coroutine.resume(co)
    assert(ok and coroutine.status(co)=="suspended",why)
    assert(coroutine.close(co))
    assert(next(active)==nil and #deleted==next_image-12,"menu resource leak or shared texture destroyed")
    assert(#layers.get_root().children==before and body.texture==borrowed and background.tex==borrowed_art)
    assert(c.input_focus=="kag" and not next(c.active_operations))
end
for i=1,3 do
    check_page(function() require('saveload_menu').show(c,"save") end)
    check_page(function() require('title_menu').show(c) end)
    check_page(function() require('gallery').show(c,nil,ui.media(c.unlockedCG,"cg")) end)
    check_page(function() require('history_ui').show(c,true) end)
    check_page(function() require('settings').show(c,true) end)
    check_page(function() require('music_room').show(c,{{id='a',path='assets/bgm/a.wav',name='a',unlocked=true}}) end)
    check_page(function() require('chapter_select').show(c) end)
end
local seen={}
for _,id in ipairs(deleted) do
    assert(id>12 and not seen[id],"menu destroyed a borrowed image or released twice")
    seen[id]=true
end
result({closed=#deleted})
""")
        self.assertEqual(reply, {"closed":36})

    def test_native_system_pages_use_the_theme_and_do_not_play_locked_tracks(self):
        reply = self.run_lua(r"""
local theme=require("kag.ui_theme")
local owner={tf={},sf={},f={},input_focus="kag",labelMap={chapter_1=1,chapter_2=4},
    backlog={{text="First page"},{text="Second page"}},unlockedCG={sun=true}}
assert(theme.attach(owner,'{"schema":1,"scale":150}'))
local layers=require('layers')
local rows={}
local draw=function(text,x,y,r,g,b) rows[#rows+1]={x=x,y=y,text=text,r=r,g=g,b=b} end
layers.queue_overlay_text=draw
backend.render_text=draw
backend.get_input_focus=function() return 'KAG' end
backend.set_input_focus=function() end
backend.create_solid_texture=function() return 1 end
backend.destroy_texture=function() end
backend.load_texture=function() return 3 end
require("i18n").available=function() return {"zh","en"} end
local function key(co,key)
    if key then _G['_GAME_KEY_'..key]=true end
    local ok,value=coroutine.resume(co)
    assert(ok,value)
    return value
end
local function show(name)
    rows={}
    local co=coroutine.create(function() return require(name).show(owner) end)
    key(co)
    local header=theme.current(owner).nodes.heading
    assert(rows[1] and rows[1].x==header.x and rows[1].y==header.y,name.." title")
    return co
end
local settings=show("settings")
local geo=require("settings")._rowGeometry(owner)
local first=theme.current(owner).nodes.command
assert(geo.rowX(1)==first.x and geo.rowY(1)==first.y)
assert(coroutine.close(settings))
local chapters=show("chapter_select")
key(chapters,"DOWN")
assert(key(chapters,"ENTER")=="chapter_2")
local history=show("history_ui")
key(history,"ESC")
local gallery=require("gallery")
gallery.scan=function() return {{id="locked",path="no.png"},{id="sun",name="Sun",path="sun.png"}} end
local images=show("gallery")
assert(#owner.galleryState.cgs==1 and owner.galleryState.cgs[1].id=="sun")
key(images,"ESC")
local room=require("music_room")
room.list=function() return {{id="locked",name="Locked",unlocked=false},{id="free",name="Free",unlocked=true}} end
local played=json.array()
room.play=function(id) played[#played+1]=id end
local tracks=show("music_room")
key(tracks,"ENTER")
key(tracks,"DOWN")
key(tracks,"ENTER")
key(tracks,"ESC")
result({played=played})
""", dimensions=(720,1280))
        self.assertEqual(reply,{"played":["free"]})

    def test_filtered_history_activates_the_visible_row_instead_of_the_original_ordinal(self):
        reply = self.run_lua(r"""
local owner={input_focus="kag",backlog={
    {scene="assets/script/main.ks",token_index=2,text="no voice"},
    {scene="assets/script/main.ks",token_index=5,text="voice",voice="assets/voice/a.wav"},
}}
backend.create_solid_texture=function() return 1 end
backend.set_input_focus=function() end
backend.render_text=function() end
local co=coroutine.create(function() return require("history_ui").show(owner) end)
assert(coroutine.resume(co))
_GAME_KEY_F=true
assert(coroutine.resume(co))
_GAME_KEY_ENTER=true
local ok,which=coroutine.resume(co)
assert(ok,which)
result({index=which.index})
""")
        self.assertEqual(reply["index"], 5)


if __name__ == "__main__":
    unittest.main(verbosity=2)
