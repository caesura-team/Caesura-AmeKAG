#include "doctest.h"
#include "entry/Engine.h"
#include "entry/EngineConfig.h"
#include "script/vm/LuaManager.h"
#include "entry/ApplePlayerPaths.h"
#include "TestPaths.h"
#include <fstream>
#if defined(__APPLE__)
#include "di/BackendRegistry.h"
#include "resource/api/IAssetReader.h"
#endif

#include <string>
#include <utility>
#include <cstdio>

extern "C" {
#include <lua.h>
#include <lauxlib.h>
}

using namespace Caesura;

namespace {
// [galgame-flake-H1] The init.lua require chain behaves like a single atomic
// loadScript from the caller's perspective: a failure anywhere (most likely a
// transient LUA_ERRFILE on Windows) just returns false with the VM error
// already popped. This wrapper turns that into a diagnosable assertion: on
// failure it captures which modules already made it into package.loaded (the
// failing require is the one right after the last present module) plus a
// filesystem existence probe, so a future flake can be pinned to a module.
bool loadOrCapture(LuaManager& lua, lua_State* L, const char* path) {
    if (lua.loadScript(path)) return true;

    CAPTURE(path);
    lua_getglobal(L, "package");
    lua_getfield(L, -1, "loaded");
    int count = 0;
    std::string loadedNames;
    if (lua_istable(L, -1)) {
        lua_pushnil(L);
        while (lua_next(L, -2) != 0) {
            ++count;
            if (loadedNames.size() < 512) {
                if (!loadedNames.empty()) loadedNames += ",";
                const char* name = lua_tostring(L, -2);
                loadedNames += name ? name : "?";
            }
            lua_pop(L, 1);
        }
        if (loadedNames.size() >= 512) loadedNames += ",...";
    }
    lua_pop(L, 2); // package.loaded + package
    CAPTURE(count);
    if (!loadedNames.empty()) CAPTURE(loadedNames);

    std::FILE* f = std::fopen(path, "rb");
    const bool exists = (f != nullptr);
    if (f) std::fclose(f);
    CAPTURE(exists);
    return false;
}

void configurePackagePath(lua_State* L, const std::string& scriptDir) {
    lua_getglobal(L, "package");
    lua_getfield(L, -1, "path");
    const char* current = lua_tostring(L, -1);
    std::string currentPath = current ? current : "";
    lua_pop(L, 1);

    const std::string newPath =
        scriptDir + "?.lua;" +
        scriptDir + "?/init.lua;" +
        scriptDir + "kag/?.lua;" +
        currentPath;

    lua_pushstring(L, newPath.c_str());
    lua_setfield(L, -2, "path");
    lua_pop(L, 1);
}

std::string readEntryScript(lua_State* L) {
    std::string entryScript = "game_logic.lua";
    lua_getglobal(L, "config");
    if (lua_istable(L, -1)) {
        lua_getfield(L, -1, "entry_script");
        if (lua_isstring(L, -1)) {
            entryScript = lua_tostring(L, -1);
        }
        lua_pop(L, 1);
    }
    lua_pop(L, 1);
    return entryScript;
}

int runLua(lua_State* L, const char* script) {
    int status = luaL_loadstring(L, script);
    if (status == LUA_OK) {
        status = lua_pcall(L, 0, 0, 0);
    }
    return status;
}

} // namespace

TEST_CASE("Galgame startup smoke: headless loads config, KAG init, and configured entry script") {
    EngineConfig cfg;
    cfg.headless = true;

    Engine engine(std::move(cfg));
    REQUIRE(engine.init());

    lua_State* L = engine.lua().state();
    REQUIRE(L != nullptr);

    configurePackagePath(L, "scripts/");

    REQUIRE(loadOrCapture(engine.lua(), L, "scripts/config.lua"));
    REQUIRE(loadOrCapture(engine.lua(), L, "scripts/kag/init.lua"));

    const std::string entryScript = readEntryScript(L);
    CAPTURE(entryScript);
    REQUIRE(entryScript == "../demo/entry.lua");
    REQUIRE(loadOrCapture(engine.lua(), L, ("scripts/" + entryScript).c_str()));

    const char* apiProbe =
        "assert(type(Engine) == 'table', 'Engine table missing')\n"
        "assert(type(Engine.get_backend_info) == 'function', 'Engine.get_backend_info missing')\n"
        "local info = Engine.get_backend_info()\n"
        "assert(info.render == 'NullRender', 'render=' .. tostring(info.render))\n"
        "assert(info.audio == 'NullAudio', 'audio=' .. tostring(info.audio))\n"
        "assert(info.platform == 'NullPlatform', 'platform=' .. tostring(info.platform))\n"
        "assert(type(KAG) == 'table', 'KAG table missing')\n"
        "assert(type(KAG.render_text) == 'function', 'KAG.render_text missing')\n"
        "assert(type(_KAG_onClick) == 'function', '_KAG_onClick missing after entry script')\n"
        "assert(type(engine_update) == 'function', 'engine_update missing after entry script')\n"
        "assert(type(engine_render) == 'function', 'engine_render missing after entry script')\n";

    int status = runLua(L, apiProbe);
    if (status != LUA_OK) {
        CAPTURE(lua_tostring(L, -1));
        lua_pop(L, 1);
    }
    CHECK(status == LUA_OK);
}

TEST_CASE("macOS desktop: renamed applications select their own resources or fail closed") {
    namespace fs = std::filesystem;
    TestPaths::ScopedTempDir scope("apple-finder");
    const auto app = fs::canonical(scope.path()) / fs::path(u8"改名 后.app");
    const auto executable = app / "Contents/MacOS/CaesuraAmeKAG";
    const auto content = app / "Contents/Resources/CaesuraContent";
    fs::create_directories(executable.parent_path());
    std::ofstream(executable) << "engine";
    for (const char* relative : {"scripts/config.lua", "scripts/kag/init.lua",
                                 "demo/entry.lua", "demo/galgame_demo.ks", "assets/fonts/NotoSansCJKsc-Regular.otf"}) {
        fs::create_directories((content / relative).parent_path());
        std::ofstream(content / relative) << "resource";
    }

    SUBCASE("bundle name is independent of binary and volume names") {
        CHECK(macApplicationContent(executable) == content);
    }
    SUBCASE("the launcher cannot fall through to another project when its KAG entry is missing") {
        fs::remove(content / "scripts/kag/init.lua");
        CHECK_THROWS_AS(macApplicationContent(executable), fs::filesystem_error);
    }
    SUBCASE("a directory posing as the font is not a valid resource") {
        const auto font = content / "assets/fonts/NotoSansCJKsc-Regular.otf";
        fs::remove(font);
        fs::create_directory(font);
        CHECK_THROWS_AS(macApplicationContent(executable), fs::filesystem_error);
    }
    SUBCASE("a missing or empty initial scene cannot silently open a blank window") {
        fs::resize_file(content / "demo/galgame_demo.ks", 0);
        CHECK_THROWS_AS(macApplicationContent(executable), fs::filesystem_error);
        fs::remove(content / "demo/galgame_demo.ks");
        CHECK_THROWS_AS(macApplicationContent(executable), fs::filesystem_error);
    }
    SUBCASE("an incomplete editor must not resolve templates from outside the app") {
        const auto profile = scope.path() / "profile";
        fs::create_directory(profile);
        fs::create_directory(content / "tools");
        CHECK_THROWS_AS(prepareApplePlayerRoot(content, profile, true), fs::filesystem_error);
        CHECK(fs::is_empty(profile));
    }
#ifndef _WIN32
    SUBCASE("the HTTP editor keeps projects writable without changing signed templates") {
        const auto profile = scope.path() / "profile";
        fs::create_directory(profile);
        fs::create_directories(content / "tools/project_templates");
        fs::create_directories(content / "web-editor/dist");
        std::ofstream(content / "web-editor/dist/index.html") << "editor";
        prepareApplePlayerRoot(content, profile / "", true);
        CHECK(fs::equivalent(profile / "tools/project_templates", content / "tools/project_templates"));
        CHECK(fs::is_directory(profile / "projects"));
        CHECK_FALSE(fs::is_symlink(profile / "projects"));
        CHECK_FALSE(fs::exists(content / "projects"));
    }
    SUBCASE("the Resources directory cannot redirect the player outside the app") {
        const auto other = scope.path() / "elsewhere";
        fs::rename(content.parent_path(), other);
        fs::create_directory_symlink(other, content.parent_path());
        CHECK_THROWS_AS(macApplicationContent(executable), fs::filesystem_error);
    }
#endif
}

TEST_CASE("macOS desktop: a portable CLI can launch from an unrelated folder or an author project") {
    namespace fs = std::filesystem;
    TestPaths::ScopedTempDir scope("mac-portable");
    const auto installed = fs::canonical(scope.path()) / "Developer kit";
    const auto executable = installed / "CaesuraAmeKAG";
    const auto project = fs::canonical(scope.path()) / "work";
    const auto launch = project / "nested";
    fs::create_directories(launch / "assets");
    fs::create_directories(installed / "assets");
    fs::create_directories(installed / "scripts/kag");
    std::ofstream(executable) << "engine";
    std::ofstream(installed / "scripts/config.lua") << "config";
    std::ofstream(installed / "scripts/kag/init.lua") << "init";
    CHECK(macApplicationContent(executable).empty());
    CHECK(macCliResourceRoot(executable, launch) == installed);

    fs::create_directories(project / "assets");
    fs::create_directories(project / "scripts/kag");
    std::ofstream(project / "scripts/config.lua") << "config";
    std::ofstream(project / "scripts/kag/init.lua") << "init";
    CHECK(macCliResourceRoot(executable, launch) == project);
}

#if defined(__APPLE__)
TEST_CASE("Apple player: restore reads both asset aliases without exposing the profile or the executable") {
    namespace fs = std::filesystem;
    TestPaths::ScopedTempDir scope("apple-restore");
    const auto profile = scope.path() / "Application Support";
    const auto content = scope.path() / "Player.app" / "CaesuraContent";
    fs::create_directories(profile);
    for (auto name : {"scripts", "demo", "assets/bg"}) fs::create_directories(content / name);
    std::ofstream(content / "assets/bg/example.png") << "image";
    std::ofstream(content.parent_path() / "private.dat") << "outside";
    std::ofstream(profile / "private.dat") << "private";
    prepareApplePlayerRoot(content, profile);

    struct RestoreWorkingDirectory {
        fs::path previous = fs::current_path();
        ~RestoreWorkingDirectory() {
            std::error_code ignored;
            fs::current_path(previous, ignored);
        }
    } restore;
    fs::current_path(profile);
    EngineConfig cfg;
    cfg.headless = true;
    cfg.assetRoot = fs::canonical(content).string();
    Engine engine(std::move(cfg));
    REQUIRE(engine.init());
    auto* reader = BackendRegistry::instance().getAssetReader();
    REQUIRE(reader);
    for (const auto& dir : {std::string("assets/bg"), std::string("bg")}) {
        const auto bytes = reader->readAsset(dir + "/example.png", 32);
        CHECK(std::string(bytes.begin(), bytes.end()) == "image");
        const auto list = reader->listDirectory(dir, 16, 256);
        CHECK(list.status == AssetDirectoryStatus::Complete);
        CHECK(list.files == std::vector<std::string>{"example.png"});
    }
    CHECK(reader->readAsset("private.dat", 32).empty());
    CHECK(reader->readAsset("../private.dat", 32).empty());
    CHECK(reader->readAsset("assets/bg/example.png", 4).empty());
}

TEST_CASE("Apple player: upgraded bundles replace only resource links and preserve saves") {
    namespace fs = std::filesystem;
    TestPaths::ScopedTempDir scope("apple-player");
    const auto profile = scope.path() / "Application Support";
    const auto oldRoot = scope.path() / "A.app";
    const auto newRoot = scope.path() / "B.app";
    for (const auto& root : {oldRoot, newRoot}) {
        for (auto name : {"scripts", "demo", "assets"}) fs::create_directories(root / name);
    }
    fs::create_directories(profile / "saves");
    const auto save = profile / "saves/save_1.json";
    std::ofstream(save) << "retained";

    SUBCASE("app update with a dangling prior bundle path") {
        prepareApplePlayerRoot(oldRoot, profile);
        fs::rename(oldRoot, scope.path() / "relocated.app");
        prepareApplePlayerRoot(newRoot, profile);
        prepareApplePlayerRoot(newRoot, profile);
        for (auto name : {"scripts", "demo", "assets"})
            CHECK(fs::equivalent(profile / name, newRoot / name));
        CHECK_FALSE(fs::exists(newRoot / "saves"));
        for (auto name : {"settings", "saves", "logs", "mods", "cache/ksc"})
            CHECK(fs::is_directory(profile / name));
        CHECK_FALSE(fs::exists(newRoot / "mods"));
    }
    SUBCASE("a redirected cache parent cannot create folders elsewhere") {
        const auto other = scope.path() / "outside";
        fs::create_directory(other);
        fs::create_directory_symlink(other, profile / "cache");
        CHECK_THROWS_AS(prepareApplePlayerRoot(oldRoot, profile), fs::filesystem_error);
        CHECK(fs::is_empty(other));
        CHECK_FALSE(fs::is_symlink(profile / "scripts"));
    }
    SUBCASE("a redirected writable root cannot overwrite another directory") {
        const auto other = scope.path() / "author";
        fs::create_directory(other);
        const auto alias = scope.path() / "alias";
        fs::create_directory_symlink(other, alias);
        CHECK_THROWS_AS(prepareApplePlayerRoot(oldRoot, alias / ""), fs::filesystem_error);
        CHECK(fs::is_empty(other));
    }
    SUBCASE("fail closed before a conflicting directory or incomplete bundle") {
        fs::create_directory(profile / "assets");
        CHECK_THROWS_AS(prepareApplePlayerRoot(oldRoot, profile), fs::filesystem_error);
        CHECK_FALSE(fs::exists(profile / "scripts"));
        CHECK_FALSE(fs::is_symlink(profile / "assets"));
        fs::rename(profile / "assets", profile / "keep");
        fs::rename(newRoot / "demo", newRoot / "missing");
        CHECK_THROWS_AS(prepareApplePlayerRoot(newRoot, profile), fs::filesystem_error);
        CHECK_FALSE(fs::exists(profile / "scripts"));
        CHECK(fs::is_directory(profile / "keep"));
    }
    std::string saved;
    std::ifstream(save) >> saved;
    CHECK(saved == "retained");
}
#endif
