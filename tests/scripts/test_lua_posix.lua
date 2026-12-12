-- Run this with the CMake lua_cli product before applying the game sandbox.
-- Desktop POSIX builds must supply native process/loader capabilities; using
-- a system Lua here would conceal missing platform definitions in our build.
local pipe = assert(io.popen("printf 'caesura-native-posix'", "r"))
local output = pipe:read("*a")
local closed, reason, status = pipe:close()
assert(output == "caesura-native-posix", "io.popen must read the actual child output")
assert(closed == true and reason == "exit" and status == 0,
       "io.popen must report a successful POSIX child exit")

local failed = assert(io.popen("exit 7", "r"))
local ok, failure_reason, failure_status = failed:close()
assert(ok == nil and failure_reason == "exit" and failure_status == 7,
       "io.popen must preserve the failing child exit code")

local executed, execute_reason, execute_status = os.execute("exit 9")
assert(executed == nil and execute_reason == "exit" and execute_status == 9,
       "os.execute must decode the POSIX wait status")

local loader, message, stage = package.loadlib(
    arg[0] .. ".missing-native-module", "luaopen_caesura_missing")
assert(loader == nil and type(message) == "string" and stage == "open",
       "package.loadlib must attempt the native loader instead of reporting absent")
local cli = require("tests.scripts.lua_cli_path")
local sample = [[Caesura(AmeKAG) / 测试 / it's "$HOME" \ path.lua]]
local literal = assert(io.popen("printf '%s' " .. cli.argument(sample)))
local actual = literal:read("*a")
assert(literal:close() and actual == sample, "POSIX shell must preserve literal path bytes")
local child = assert(io.popen(cli.interpreter(arg[-1]) .. " -e " .. cli.argument("io.write(_VERSION)")))
local version = child:read("*a")
assert(child:close() and version == _VERSION, "invoke the active CMake Lua in a child process")
print("LUA POSIX BUILD TESTS: 7 passed")
