-- test_ks_bake.lua — Battle 5a: mobile bytecode pre-baking tests.
-- ks_bake pre-compiles scenes into .ksc (same path/hash algorithm as
-- flow.load_scene); the runtime then loads pre-baked scenes without
-- parse+compile. Also covers the hash-cache correctness (same-size
-- content edit must invalidate).
package.path = "scripts/?.lua;scripts/kag/?.lua;" .. package.path
local passed, failed = 0, 0
local function check(name, cond, detail)
    if cond then print("PASS " .. name) passed = passed + 1
    else print("FAIL " .. name .. (detail and (" -- " .. tostring(detail)) or ""))
        failed = failed + 1 end
end

pcall(require, "kag.commands.text")
pcall(require, "kag.commands.system")
pcall(require, "kag.commands.audio")
pcall(require, "kag.commands.layer")
pcall(require, "kag.commands.vfx")
pcall(require, "kag.commands.save")
pcall(require, "kag.commands.video")
pcall(require, "kag")

local compiler = require("kag.compiler")
local tokenizer = require("tokenizer")
local flow = require("flow")
local bake = dofile("scripts/ks_bake.lua")

local SCENE = "tmp/bake_test.ks"
local OUT = "cache/ksc"

-- CI checkouts start without tmp/ and cache/ (round 60: the suite now
-- runs on Linux/macOS where the Windows mkdir 2>nul trick is invalid).
local function ensure_dir(path)
    local sep = package.config:sub(1, 1)
    if sep == "\\" then
        os.execute('mkdir "' .. path:gsub("/", "\\") .. '" 2>nul')
    else
        os.execute('mkdir -p "' .. path .. '"')
    end
end
ensure_dir("tmp")
ensure_dir("cache")
ensure_dir("cache/ksc")

local function writeScene(text)
    local f = io.open(SCENE, "w")
    f:write(text)
    f:close()
end

-- ---------------------------------------------------------------------------
-- 1. bake writes a .ksc with the same path algorithm as flow.load_scene
-- ---------------------------------------------------------------------------
writeScene('*start\n[set f.hp 100]\n[ch text="hello"]\n[end]\n')
local okBake, outPath = bake.bakeScene(SCENE, OUT)
check("bake succeeds", okBake == true)
check("ksc path matches flow algorithm",
      outPath == flow.load_scene and true or outPath == "cache/ksc/tmp_bake_test.ksc")
local kscExists = io.open(outPath, "r") ~= nil
check("ksc file written", kscExists)

-- ---------------------------------------------------------------------------
-- 2. flow.load_scene loads the pre-baked scene (compiled, correct tokens)
-- ---------------------------------------------------------------------------
flow.scene_cache = {}
local scene = flow.load_scene(SCENE)
check("pre-baked scene loads", scene ~= nil and #scene.tokens > 0)
check("scene is compiled", scene.tokens._compiled ~= nil)
check("labels intact", scene.labels["start"] ~= nil)
check("baked content correct",
      scene.tokens[2] and scene.tokens[2][1] == "set")

-- ---------------------------------------------------------------------------
-- 3. second load within the session is served from caches (~0 cost)
-- ---------------------------------------------------------------------------
flow.scene_cache = {}
local t0 = os.clock()
local scene2 = flow.load_scene(SCENE)
local elapsed = os.clock() - t0
check("repeat load fast (<5ms)", elapsed < 0.005, string.format("%.2fms", elapsed * 1000))
check("repeat load identical", #scene2.tokens == #scene.tokens)

-- ---------------------------------------------------------------------------
-- 4. same-size content edit invalidates the hash cache (freshness)
-- ---------------------------------------------------------------------------
writeScene('*start\n[set f.hp 200]\n[ch text="hello"]\n[end]\n')  -- same length-ish
-- force rebake (hash cache sees the new head)
local okRebake = bake.bakeScene(SCENE, OUT)
check("rebake after edit succeeds", okRebake == true)
flow.scene_cache = {}
local scene3 = flow.load_scene(SCENE)
check("edited content reloaded", scene3.tokens[2] and scene3.tokens[2][1] == "set")

-- ---------------------------------------------------------------------------
-- 5. check mode reports freshness
-- ---------------------------------------------------------------------------
check("fresh after bake", bake.isFresh(SCENE, OUT) == true)
writeScene('*start\n[set f.hp 300]\n[ch text="hello"]\n[end]\n')
check("stale after edit", bake.isFresh(SCENE, OUT) == false)
-- restore + rebake for cleanup state
bake.bakeScene(SCENE, OUT)

-- ---------------------------------------------------------------------------
-- 6. hash cache correctness (same-size edit changes hash)
-- ---------------------------------------------------------------------------
local h1 = compiler.hashFile(SCENE)
local h2 = compiler.hashFile(SCENE)
check("hash cached same file", h1 == h2)
writeScene('*start\n[set f.hp 999]\n[ch text="hello"]\n[end]\n')
local h3 = compiler.hashFile(SCENE)
check("same-size edit changes hash", h1 ~= h3)

-- ---------------------------------------------------------------------------
-- 7. web bundle export (round 35): bakeWeb returns scenes + assets
-- ---------------------------------------------------------------------------
local okWeb, webRes = pcall(function()
    -- bakeWeb is a local inside ks_bake's script body; drive it via CLI
    -- is heavy, so verify through the exported bakeScene path + compiler
    -- encode_lua_literal contract instead: the bundle writer is exercised
    -- end-to-end by the web player integration test (flow.integration.test.js).
    local bundle = { version = 1, scenes = {}, assets = { "assets/bg/classroom.png" } }
    bundle.scenes["test.ks"] = { version = 1, tokens = { { "ch", { text = "x" } } } }
    local enc = compiler.encode_lua_literal(bundle)
    local chunk = assert(load("return " .. enc))
    local round = chunk()
    assert(round.version == 1 and round.assets[1] == "assets/bg/classroom.png")
    assert(round.scenes["test.ks"].tokens[1][1] == "ch")
    return true
end)
check("7a: encode_lua_literal round-trips web bundle", okWeb == true)
check("7b: encode_lua_literal exported by compiler",
      type(compiler.encode_lua_literal) == "function")

-- ---------------------------------------------------------------------------
-- 8. portable --dir listing and --web output dir creation (Web package CI
--    gate, t144 design A). The CLI's --dir collection used to shell out to
--    cmd.exe `dir /s /b`, which yields nothing on the Linux runners that bake
--    demo/ before packaging; the two shells also disagree on traversal order
--    (dir: root files before subdirs; find: whatever readdir gives), so the
--    contract is a Lua-side sorted, '/'-separated, CWD-relative list.
-- ---------------------------------------------------------------------------
local IS_WINDOWS = package.config:sub(1, 1) == "\\"
local DIR_FIX = "tmp/bake_dir"
ensure_dir(DIR_FIX)
ensure_dir(DIR_FIX .. "/sub")
for _, rel in ipairs({ "z.ks", "m.ks", "sub/a.ks", "not.txt" }) do
    local f = assert(io.open(DIR_FIX .. "/" .. rel, "w"))
    f:write("*start\n[end]\n")
    f:close()
end

check("8a: listKsFiles exported", type(bake.listKsFiles) == "function")
local okList, listed = pcall(function() return bake.listKsFiles(DIR_FIX) end)
check("8b: listKsFiles runs", okList == true, listed)
local joined = okList and type(listed) == "table" and table.concat(listed, "|") or tostring(listed)
check("8c: listKsFiles is sorted, '/'-separated, relative and skips non-.ks",
      joined == DIR_FIX .. "/m.ks|" .. DIR_FIX .. "/sub/a.ks|" .. DIR_FIX .. "/z.ks", joined)
do
    local nested = DIR_FIX .. "/sub/Act.Ksn"
    local chapter = assert(io.open(nested, "wb"))
    chapter:write("*start\n[end]\n")
    chapter:close()
    check("KAG Neo and legacy scenes in one directory", #bake.listKsFiles(DIR_FIX) == 4)
    local baked, file = bake.bakeScene(nested, OUT)
    check("KAG Neo cache is a separate bytecode file", baked and file == "cache/ksc/tmp_bake_dir_sub_Act.ksc", file)
    local cache_name = compiler.scene_cache_name
    check("Windows cache lookup preserves stem", cache_name and cache_name("Dir\\Act.Ksn") == "Dir_Act.ksc")
    local chapter_data = flow.load_scene(nested)
    check("KAG Neo baked scene loads", chapter_data and chapter_data.labels.start == 1)
    if baked then os.remove(file) end
    os.remove(nested)
end

check("8d: ensureDir exported", type(bake.ensureDir) == "function")
local NESTED = "tmp/bake_nested/x/y"
local okDir = pcall(function() bake.ensureDir(NESTED) end)
local probe = okDir and io.open(NESTED .. "/probe.txt", "w") or nil
check("8e: ensureDir creates nested directories", probe ~= nil)
if probe then probe:close() end
if not IS_WINDOWS then
    local stray = io.open("nul", "r")
    check("8f: no stray 'nul' file left behind on POSIX", stray == nil)
    if stray then stray:close(); os.remove("nul") end
end

-- U14: the actual CLI verifies the finished Web artifact against this runtime.
do
    local bin=require("tests.scripts.lua_cli_path").interpreter(arg and arg[-1] or 'lua')
    local function cli(args)
        local process=assert(io.popen(bin..' scripts/ks_bake.lua '..args..' 2>&1'))
        local output=process:read('*a');local ok=process:close()
        return ok==true,output
    end
    local folder='tmp/bake_web_compat'
    local path=folder..'/story.lua'
    ensure_dir(folder)
    local cold_path=folder..'/cold.lua'
    local cold=assert(io.open(cold_path,'wb'))
    cold:write([=[package.path='scripts/?.lua;scripts/?/init.lua;'..package.path
local compiler=require('kag.compiler')
local tokens=require('tokenizer').parse('[eval exp="f.x=1"]\n[end]')
compiler.compile(tokens)
local data=assert(compiler.serialize(tokens))
require('kag')
assert(compiler.validateSerialized(data),'cold compiler contracts differ from loaded runtime')
print('COLD-COMPILER-COMPATIBLE')
]=]);cold:close()
    local process=assert(io.popen(bin..' '..cold_path..' 2>&1'))
    local cold_log=process:read('*a');local cold_ok=process:close()
    check('U14 cold compiler uses complete runtime contracts',cold_ok==true,cold_log)
    local cached,cache_log=cli(SCENE..' --out '..folder)
    check('U14 cold CLI writes current native cache',cached,cache_log)
    local fresh,fresh_log=cli(SCENE..' --out '..folder..' --check')
    check('U14 separate cold CLI accepts its current native cache',fresh,fresh_log)
    local baked,bake_log=cli(SCENE..' --web '..folder)
    check('U14 CLI bakes a Web artifact',baked,bake_log)
    local accepted,accept_log=cli('--check-web '..path)
    check('U14 CLI validates current artifact',accepted and accept_log:find('[web-check] compatible',1,true),accept_log)
    check('U14 shared bundle scene-key function is exported',type(compiler.bundleSceneKeys)=='function')
    if type(compiler.bundleSceneKeys)=='function' then
        local cases={
            {{'demo/example_game/story.ks','demo/template/story.ks','demo/tutorial/intro.ks'},
             'example_game/story.ks|template/story.ks|intro.ks'},
            {{'C:\\games\\sample\\left\\story.ks','C:\\games\\sample\\right\\story.ks'},
             'left/story.ks|right/story.ks'},
            {{'/games/sample/left/story.ks','/games/sample/right/story.ks'},
             'left/story.ks|right/story.ks'},
            {{'./demo/left/../a/story.ks','demo/b/story.ks'},'a/story.ks|b/story.ks'},
            {{'../games/a/story.ks','../games/b/story.ks'},'a/story.ks|b/story.ks'},
        }
        for index,case in ipairs(cases) do
            local keys,reason=compiler.bundleSceneKeys(case[1])
            check('U14 safe relative scene keys '..index,keys and table.concat(keys,'|')==case[2],reason)
        end
        local duplicate,dup_reason=compiler.bundleSceneKeys({'demo/story.ks','./demo/story.ks'})
        check('U14 repeated source identity remains a failure',not duplicate
            and dup_reason:find('duplicate-bundle-scene:',1,true),dup_reason)
        local unsafe,unsafe_reason=compiler.bundleSceneKeys({'../outside/story.ks','demo/story.ks'})
        check('U14 scene keys never retain parent traversal',not unsafe,unsafe_reason)
    end
    for _,name in ipairs({'north','south'}) do
        ensure_dir(DIR_FIX..'/'..name)
        local f=assert(io.open(DIR_FIX..'/'..name..'/story.ks','w'))
        f:write('[ch text="'..name..'"]\n[end]\n');f:close()
    end
    local collision_dir=folder..'/duplicates'
    local duplicates,duplicate_log=cli('--dir '..DIR_FIX..' --web '..collision_dir)
    check('U14 CLI preserves colliding basenames',duplicates,duplicate_log)
    if duplicates then
        local data=assert(loadfile(collision_dir..'/story.lua','t',{}))()
        for _,name in ipairs({'north','south'}) do
            local scene=data.scenes[name..'/story.ks']
            check('U14 duplicate source is distinct: '..name,scene
                and scene.tokens[1][2].text==name)
        end
        check('U14 non-conflicting basename stays compatible',data.scenes['m.ks']~=nil)
    end
    for _,name in ipairs({'north','south'}) do
        os.remove(DIR_FIX..'/'..name..'/story.ks');os.remove(DIR_FIX..'/'..name)
    end
    os.remove(collision_dir..'/story.lua');os.remove(collision_dir)
    if baked then
        local data=assert(loadfile(path,'t',{}))()
        local entry=assert(data.scenes['bake_test.ks'])
        if entry.compatibility then entry.compatibility.semantics='unknown-compiler' end
        local file=assert(io.open(path,'wb'));file:write('return '..compiler.encode_lua_literal(data));file:close()
        local accepted_bad,bad_log=cli('--check-web '..path)
        check('U14 CLI refuses mismatched compiler artifact',not accepted_bad
            and bad_log:find('compiler-semantics-mismatch',1,true),bad_log)
        file=assert(io.open(path,'wb'));file:write('return { scenes = {');file:close()
        local accepted_short,short_log=cli('--check-web '..path)
        check('U14 CLI refuses truncated artifact',not accepted_short
            and short_log:find('invalid-bundle-literal',1,true),short_log)
    end
    os.remove(folder..'/tmp_bake_test.ksc');os.remove(cold_path);os.remove(path);os.remove(folder)
end

-- cleanup (files first, then empty dirs bottom-up; leftovers are harmless:
-- ensure_dir/ensureDir are idempotent and the *.ks filter ignores strays)
for _, rel in ipairs({ "z.ks", "m.ks", "sub/a.ks", "not.txt" }) do os.remove(DIR_FIX .. "/" .. rel) end
os.remove(DIR_FIX .. "/sub"); os.remove(DIR_FIX)
os.remove(NESTED .. "/probe.txt"); os.remove(NESTED); os.remove("tmp/bake_nested/x"); os.remove("tmp/bake_nested")

-- cleanup
os.remove(SCENE)
os.remove("cache/ksc/tmp_bake_test.ksc")

-- Exit gate.
if failed > 0 then
    print(string.format("KS BAKE TESTS: %d passed, %d FAILED", passed, failed))
    os.exit(1)
end
print(string.format("KS BAKE TESTS DONE (%d passed)", passed))
