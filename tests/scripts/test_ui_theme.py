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
if how=="legacy" then
    assert(not ctx.ui_theme and first.y==450)
else
    assert(ctx.ui_theme and ctx.ui_theme.schema==1, "missing authored theme at first choice")
    assert(second.x>=0 and second.x+second.w<=width and second.y+second.h<=height)
    assert(first.y+first.h<=second.y and second.h>0)
    _GAME_MOUSE_X,_GAME_MOUSE_Y=second.x-1,second.y
    _KAG_onClick()
    assert(ctx._choiceMode, "accepted an out-of-box click")
end
if how=="keyboard" then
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
    def run_lua(self, script, story="", theme=THEME, dimensions=(1280, 720), how="pointer"):
        if theme is not None:
            raw = json.dumps(theme, ensure_ascii=False, separators=(",", ":"))
            story += "\n; @caesura-ui-v1\n[ui_theme data=[==[" + raw + "]==]]\n"
        with tempfile.TemporaryDirectory(prefix="ui-theme-") as folder:
            scene = Path(folder) / "assets/script/main.ks"
            scene.parent.mkdir(parents=True)
            scene.write_bytes(story.encode())
            run = subprocess.run([find_lua(), "-E", "-", ROOT.as_posix(), *map(str, dimensions), how],
                                 cwd=folder, input=(START + script).encode(), capture_output=True, timeout=15)
        self.assertEqual(run.returncode, 0, (run.stdout[-550:], run.stderr[-600:]))
        return json.loads(run.stdout.split(b"THEME_RESULT ")[-1])

    def test_real_choice_targets_and_keyboard_in_both_orientations(self):
        for size in ((1920, 1080), (720, 1280), (360, 640)):
            for mode in ("pointer","keyboard"):
                with self.subTest(size=size, mode=mode):
                    self.assertEqual(self.run_lua(PLAY, CHOICES, dimensions=size, how=mode)["answer"], 2)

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
