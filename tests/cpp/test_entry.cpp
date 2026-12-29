// test_entry.cpp - entry module unit tests (R4.2, extended S3)
#include "doctest.h"
#include "entry/Engine.h"
#include "entry/EngineConfig.h"
#include "debug/DebugProtocol.h"
#include "di/BackendRegistry.h"
#include "input/InputRouter.h"
#include "render/api/IGpuMonitor.h"
#include "platform/api/IDisplayService.h"
#include "platform/SDL3PlatformBackend.h"
#include "script/vm/LuaManager.h"
#include "EntryLifecycleBackends.h"
#include "audio/SoLoudAudioEngine.h"
#include "audio/AudioFocusService.h"
#include "audio/api/IAudioFocusService.h"
#include "platform/api/ILifecycleService.h"
#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdio>
#include <string>
#include "PublisherArchives.h"
#include <SDL3/SDL.h>
#include <cstring>
#include <stdexcept>
#include <type_traits>
#include <utility>

extern "C" {
#include <lua.h>
#include <lauxlib.h>
}

using namespace Caesura;

namespace Caesura {
std::unique_ptr<IDisplayService> createDisplayService(
    const EngineConfig& config, const IPlatformBackend* platformBackend);
SDL_Window* getSDLWindow(const IPlatformBackend* platformBackend);
}

namespace {

class TestGpuMonitor : public IGpuMonitor {
public:
    explicit TestGpuMonitor(int* destructorCalls = nullptr)
        : m_destructorCalls(destructorCalls) {}
    ~TestGpuMonitor() override {
        if (m_destructorCalls) ++*m_destructorCalls;
    }

    GpuQuality update(double) override { return GpuQuality::HIGH; }
    const FrameMetrics& metrics() override { return m_metrics; }
    GpuQuality currentQuality() const override { return GpuQuality::HIGH; }
    bool isDegraded() const override { return false; }
    float resolutionScale() const override { return 1.0f; }
    bool vfxEnabled() const override { return true; }
    void reset() override {}
    void setGpuAvailable(bool) override {}

private:
    int* m_destructorCalls = nullptr;
    FrameMetrics m_metrics;
};

class TestDisplayService final : public IDisplayService {
public:
    explicit TestDisplayService(int& destructorCalls)
        : m_destructorCalls(destructorCalls) {}
    ~TestDisplayService() override { ++m_destructorCalls; }

    DisplayMetrics currentMetrics() const override { return {}; }

private:
    int& m_destructorCalls;
};

void checkEngineRegistryCleared() {
    auto& registry = BackendRegistry::instance();
    CHECK(registry.getPlatformBackend() == nullptr);
    CHECK(registry.getRenderDevice() == nullptr);
    CHECK(registry.getAudioBackend() == nullptr);
    CHECK(registry.getInputRouter() == nullptr);
    CHECK(registry.getVideoPlayer() == nullptr);
    CHECK(registry.getTextureManager() == nullptr);
    CHECK(registry.getLayerManager() == nullptr);
    CHECK(registry.getSandboxQuota() == nullptr);
    CHECK(registry.getTextureBudget() == nullptr);
    CHECK(registry.getDebugManager() == nullptr);
    CHECK(registry.getAsyncLoader() == nullptr);
    CHECK(registry.getJobSystem() == nullptr);
    CHECK(registry.getCryptoEngine() == nullptr);
    CHECK(registry.getSaveManager() == nullptr);
    CHECK(registry.getParticleSystem() == nullptr);
    CHECK(registry.getResourceGenerationTracker() == nullptr);
    CHECK(registry.getMiniGameBackend() == nullptr);
    CHECK(registry.getAnimationBackend() == nullptr);
    CHECK(registry.getSteamBackend() == nullptr);
    CHECK(registry.getLuaManager() == nullptr);
    CHECK(registry.getDisplayService() == nullptr);
    CHECK(registry.getLifecycleService() == nullptr);
    CHECK(registry.getAudioFocusService() == nullptr);
    CHECK(registry.getMeshRenderer() == nullptr);
}

} // namespace

TEST_CASE("Entry: EngineConfig default values") {
    EngineConfig cfg;
    CHECK(cfg.width == 1280);
    CHECK(cfg.height == 720);
    CHECK(cfg.title != nullptr);
    CHECK(std::strcmp(cfg.title, "Caesura (AmeKAG)") == 0);
    CHECK(cfg.headless == false);
    CHECK(cfg.editorMode == false);
    CHECK(cfg.enableDebugger == false);
}

TEST_CASE("Entry: EngineConfig pointer fields default nullptr") {
    CHECK_FALSE(std::is_copy_constructible_v<EngineConfig>);
    CHECK(std::is_move_constructible_v<EngineConfig>);
    EngineConfig cfg;
    CHECK(cfg.platform == nullptr);
    CHECK(cfg.render == nullptr);
    CHECK(cfg.audio == nullptr);
    CHECK(cfg.lua == nullptr);
    CHECK(cfg.inputRouter == nullptr);
    CHECK(cfg.gpuMonitor == nullptr);
    CHECK(cfg.videoPlayer == nullptr);
    CHECK(cfg.layerManager == nullptr);
    CHECK(cfg.sandboxQuota == nullptr);
    CHECK(cfg.miniGame == nullptr);
    CHECK(cfg.animation == nullptr);
    CHECK(cfg.steam == nullptr);
    CHECK(cfg.displayService == nullptr);
}

TEST_CASE("Entry: EngineConfig headless mode flag") {
    EngineConfig cfg;
    cfg.headless = true;
    CHECK(cfg.headless == true);
    CHECK(cfg.editorMode == false);
}

TEST_CASE("Entry: EngineConfig editor mode flag") {
    EngineConfig cfg;
    cfg.editorMode = true;
    CHECK(cfg.editorMode == true);
    CHECK(cfg.headless == false);
}

TEST_CASE("Entry: EngineConfig preserves debugger policy when moved") {
    EngineConfig cfg;
    cfg.enableDebugger = true;

    EngineConfig moved(std::move(cfg));
    CHECK(moved.enableDebugger);
}

TEST_CASE("Entry: EngineConfig frameLimit defaults to 0 (unlimited)") {
    EngineConfig cfg;
    CHECK(cfg.frameLimit == 0);
    CHECK(cfg.renderBackend == nullptr);
}

TEST_CASE("Entry: EngineConfig preserves frameLimit when moved") {
    EngineConfig cfg;
    cfg.frameLimit = 300;

    EngineConfig moved(std::move(cfg));
    CHECK(moved.frameLimit == 300);
}

TEST_CASE("Entry: EngineConfig rejects frameLimit via sane constructor path") {
    // --frames parsing lives in main.cpp; EngineConfig only carries the
    // validated value. Ensure a positive value survives the move and a
    // zero (CLI absence) means "unlimited".
    EngineConfig cfg;
    cfg.frameLimit = 1;
    EngineConfig moved(std::move(cfg));
    CHECK(moved.frameLimit == 1);
}

TEST_CASE("Entry: EngineConfig custom title") {
    EngineConfig cfg;
    CHECK(std::strlen(cfg.title) > 0);
}

TEST_CASE("Entry: EngineConfig width/height range") {
    EngineConfig cfg;
    cfg.width = 640;
    cfg.height = 480;
    CHECK(cfg.width == 640);
    CHECK(cfg.height == 480);

    cfg.width = 1920;
    cfg.height = 1080;
    CHECK(cfg.width == 1920);
    CHECK(cfg.height == 1080);
}

// S3 — Engine construction and lifecycle tests

TEST_CASE("Entry: Engine constructs in headless mode without crash") {
    EngineConfig cfg;
    cfg.headless = true;
    Engine engine(std::move(cfg));
    CHECK(true);
}

TEST_CASE("U4: Engine applies host save encryption policy after configuration move") {
    EngineConfig config;
    config.headless = true;
    config.saveEncryptionPolicy = SaveEncryptionPolicy::RequireEncrypted;
    EngineConfig moved(std::move(config));
    Engine engine(std::move(moved));
    REQUIRE(engine.init());
    auto* saves = BackendRegistry::instance().getSaveManager();
    REQUIRE(saves != nullptr);
    CHECK(saves->getEncryptionPolicy() == SaveEncryptionPolicy::RequireEncrypted);
    CHECK_FALSE(saves->isEncryptionEnabled());
    engine.shutdown();
}

TEST_CASE("Entry: Engine default construct then destruct without init") {
    Caesura::Test::LifecycleProbe platform;
    Caesura::Test::LifecycleProbe render;
    Caesura::Test::LifecycleProbe audio;
    Caesura::Test::LifecycleProbe miniGame;
    Caesura::Test::LifecycleProbe animation;
    Caesura::Test::ServiceProbe layer;
    Caesura::Test::ServiceProbe sandbox;
    int gpuMonitorDestructors = 0;

    EngineConfig cfg;
    cfg.headless = true;
    cfg.platform = new Caesura::Test::PlatformBackend(platform);
    cfg.render = new Caesura::Test::RenderDevice(render);
    cfg.audio = new Caesura::Test::AudioBackend(audio);
    cfg.miniGame = new Caesura::Test::MiniGameBackend(miniGame);
    cfg.animation = new Caesura::Test::AnimationBackend(animation);
    cfg.layerManager = new Caesura::Test::LayerManagerBackend(layer);
    cfg.sandboxQuota = new Caesura::Test::SandboxQuotaBackend(sandbox);
    cfg.gpuMonitor = new TestGpuMonitor(&gpuMonitorDestructors);
    {
        Engine engine(std::move(cfg));
        CHECK(cfg.platform == nullptr);
        CHECK(cfg.render == nullptr);
        CHECK(cfg.audio == nullptr);
        CHECK(cfg.miniGame == nullptr);
        CHECK(cfg.animation == nullptr);
        CHECK(cfg.layerManager == nullptr);
        CHECK(cfg.sandboxQuota == nullptr);
        CHECK(cfg.gpuMonitor == nullptr);
    }

    CHECK(platform.destructorCalls == 1);
    CHECK(render.destructorCalls == 1);
    CHECK(audio.destructorCalls == 1);
    CHECK(miniGame.destructorCalls == 1);
    CHECK(animation.destructorCalls == 1);
    CHECK(layer.destructorCalls == 1);
    CHECK(sandbox.destructorCalls == 1);
    CHECK(gpuMonitorDestructors == 1);
    CHECK(platform.initCalls == 0);
    CHECK(render.initCalls == 0);
    CHECK(audio.initCalls == 0);
    CHECK(platform.shutdownCalls == 0);
    CHECK(render.shutdownCalls == 0);
    CHECK(audio.shutdownCalls == 0);

    // Construct again to verify BackendRegistry state is clean
    EngineConfig cleanCfg;
    cleanCfg.headless = true;
    Engine engine2(std::move(cleanCfg));
    CHECK(true);
}

TEST_CASE("Entry: unconsumed EngineConfig releases injected ownership") {
    Caesura::Test::LifecycleProbe platform;
    Caesura::Test::LifecycleProbe render;
    Caesura::Test::LifecycleProbe audio;
    Caesura::Test::LifecycleProbe miniGame;
    Caesura::Test::LifecycleProbe animation;
    Caesura::Test::ServiceProbe layer;
    Caesura::Test::ServiceProbe sandbox;
    int gpuMonitorDestructors = 0;

    {
        EngineConfig cfg;
        cfg.platform = new Caesura::Test::PlatformBackend(platform);
        cfg.render = new Caesura::Test::RenderDevice(render);
        cfg.audio = new Caesura::Test::AudioBackend(audio);
        cfg.miniGame = new Caesura::Test::MiniGameBackend(miniGame);
        cfg.animation = new Caesura::Test::AnimationBackend(animation);
        cfg.layerManager = new Caesura::Test::LayerManagerBackend(layer);
        cfg.sandboxQuota = new Caesura::Test::SandboxQuotaBackend(sandbox);
        cfg.gpuMonitor = new TestGpuMonitor(&gpuMonitorDestructors);
    }

    CHECK(platform.destructorCalls == 1);
    CHECK(render.destructorCalls == 1);
    CHECK(audio.destructorCalls == 1);
    CHECK(miniGame.destructorCalls == 1);
    CHECK(animation.destructorCalls == 1);
    CHECK(layer.destructorCalls == 1);
    CHECK(sandbox.destructorCalls == 1);
    CHECK(gpuMonitorDestructors == 1);
    CHECK(platform.shutdownCalls == 0);
    CHECK(render.shutdownCalls == 0);
    CHECK(audio.shutdownCalls == 0);
}

TEST_CASE("Entry: injected display service transfers ownership and unregisters") {
    int displayDestructorCalls = 0;
    auto* display = new TestDisplayService(displayDestructorCalls);

    {
        EngineConfig cfg;
        cfg.headless = true;
        cfg.displayService = display;

        Engine engine(std::move(cfg));
        CHECK(engine.config().displayService == nullptr);
        REQUIRE(engine.init());
        CHECK(BackendRegistry::instance().getDisplayService() == display);

        engine.shutdown();
        CHECK(BackendRegistry::instance().getDisplayService() == nullptr);
        CHECK(displayDestructorCalls == 1);
    }

    CHECK(displayDestructorCalls == 1);
    checkEngineRegistryCleared();
}

TEST_CASE("Entry: default display service uses only SDL3 platform windows") {
    Caesura::Test::LifecycleProbe platform;
    EngineConfig cfg;
    cfg.width = 321;
    cfg.height = 123;
    cfg.headless = false;
    auto platformBackend = std::make_unique<Caesura::Test::PlatformBackend>(platform);

    // A non-SDL platform must not expose its native OS handle as SDL_Window*.
    auto display = Caesura::createDisplayService(cfg, platformBackend.get());
    REQUIRE(display != nullptr);
    DisplayMetrics metrics = display->currentMetrics();
    CHECK(metrics.logicalWidth == 321);
    CHECK(metrics.logicalHeight == 123);

    // The concrete SDL backend provides the actual SDL window accessor. An
    // uninitialized backend has no window, so metrics remain unavailable but
    // the call is safe and never casts the bgfx-native OS handle.
    SDL3PlatformBackend sdlPlatform;
    display = Caesura::createDisplayService(cfg, &sdlPlatform);
    REQUIRE(display != nullptr);
    metrics = display->currentMetrics();
    CHECK(metrics.logicalWidth == 0);
    CHECK(metrics.logicalHeight == 0);
}

TEST_CASE("Entry: Engine default construct then destruct") {
    // Test that default-constructed Engine (no init) destructs safely
    CHECK_NOTHROW({
        EngineConfig cfg;
        cfg.headless = true;
        Engine engine(std::move(cfg));
        // Destructor runs here — must not crash
    });
}

TEST_CASE("Entry: shutdown before init permanently rejects initialization") {
    Caesura::Test::LifecycleProbe platform;
    Caesura::Test::LifecycleProbe render;
    Caesura::Test::LifecycleProbe audio;

    {
        EngineConfig cfg;
        cfg.headless = true;
        cfg.platform = new Caesura::Test::PlatformBackend(platform);
        cfg.render = new Caesura::Test::RenderDevice(render);
        cfg.audio = new Caesura::Test::AudioBackend(audio);

        Engine engine(std::move(cfg));
        engine.shutdown();

        CHECK_FALSE(engine.init());
        CHECK(platform.initCalls == 0);
        CHECK(render.initCalls == 0);
        CHECK(audio.initCalls == 0);
        checkEngineRegistryCleared();
    }

    CHECK(platform.destructorCalls == 1);
    CHECK(render.destructorCalls == 1);
    CHECK(audio.destructorCalls == 1);
}

TEST_CASE("Entry: custom platform native handle is never treated as SDL window") {
    Caesura::Test::LifecycleProbe platform;
    platform.providedNativeHandle = reinterpret_cast<void*>(0x1234);
    Caesura::Test::PlatformBackend platformBackend(platform);

    CHECK(platformBackend.getNativeWindowHandle() == reinterpret_cast<void*>(0x1234));
    CHECK(Caesura::getSDLWindow(&platformBackend) == nullptr);
}

TEST_CASE("Entry: debugger attaches after Lua safety hook and detaches before VM shutdown") {
    Caesura::Test::ServiceProbe sandbox;
    lua_State* observedState = nullptr;
    lua_Hook safetyHook = nullptr;
    bool safetyHookRestoredBeforeUnbind = false;

    sandbox.onSetLuaState = [&](lua_State* state) {
        if (state) {
            observedState = state;
            safetyHook = lua_gethook(state);
        } else if (observedState) {
            safetyHookRestoredBeforeUnbind =
                lua_gethook(observedState) == safetyHook;
        }
    };

    EngineConfig cfg;
    cfg.headless = true;
    cfg.enableDebugger = true;
    cfg.sandboxQuota = new Caesura::Test::SandboxQuotaBackend(sandbox);

    Engine engine(std::move(cfg));
    REQUIRE(engine.init());
    REQUIRE(engine.debugProtocol() != nullptr);
    CHECK(engine.debugProtocol()->runState() == DebugProtocol::RunState::Running);
    CHECK(lua_gethook(engine.lua().state()) != safetyHook);

    lua_getglobal(engine.lua().state(), "_CAESURA_DEBUG_IS_PAUSED");
    REQUIRE(lua_isfunction(engine.lua().state(), -1));
    REQUIRE(lua_pcall(engine.lua().state(), 0, 1, 0) == LUA_OK);
    CHECK(lua_toboolean(engine.lua().state(), -1) == 0);
    lua_pop(engine.lua().state(), 1);

    constexpr const char* debugScript =
        "local value = 1\n"
        "value = value + 1\n"
        "return value\n";
    engine.debugProtocol()->setBreakpoint("entry_debug.lua", 2);
    lua_State* coroutine = lua_newthread(engine.lua().state());
    REQUIRE(luaL_loadbuffer(coroutine, debugScript, std::strlen(debugScript),
                            "entry_debug.lua") == LUA_OK);
    int resultCount = 0;
    REQUIRE(lua_resume(coroutine, engine.lua().state(), 0, &resultCount) == LUA_YIELD);

    lua_getglobal(engine.lua().state(), "_CAESURA_DEBUG_IS_PAUSED");
    REQUIRE(lua_pcall(engine.lua().state(), 0, 1, 0) == LUA_OK);
    CHECK(lua_toboolean(engine.lua().state(), -1) != 0);
    lua_pop(engine.lua().state(), 1);

    auto commands = engine.debugProtocol()->commandSink();
    REQUIRE(commands(engine.debugProtocol()->currentPauseId(),
                     DebugProtocol::Command::Continue));
    int ownerTicks = 0;
    engine.run([&]() {
        if (++ownerTicks >= 2) engine.quit();
    });
    CHECK(engine.debugProtocol()->runState() == DebugProtocol::RunState::Running);

    engine.shutdown();
    CHECK(engine.debugProtocol() == nullptr);
    CHECK(safetyHookRestoredBeforeUnbind);
    CHECK(sandbox.setLuaStateCalls == 2);
    checkEngineRegistryCleared();
}

TEST_CASE("Entry: voice completions are deferred by debugger pause and delivered once each") {
    Caesura::Test::LifecycleProbe audio;
    audio.voicePlaying = true;

    EngineConfig cfg;
    cfg.headless = true;
    cfg.enableDebugger = true;
    cfg.audio = new Caesura::Test::AudioBackend(audio);

    Engine engine(std::move(cfg));
    REQUIRE(engine.init());
    lua_State* L = engine.lua().state();
    REQUIRE(L != nullptr);
    REQUIRE(luaL_dostring(L,
        "voice_complete_count = 0; "
        "function _onVoiceComplete() "
        "voice_complete_count = voice_complete_count + 1 end") == LUA_OK);

    DebugProtocol* protocol = engine.debugProtocol();
    REQUIRE(protocol != nullptr);
    DebugProtocol::CommandSink commands;
    DebugProtocol::PauseId pauseId = DebugProtocol::NoPause;
    int ownerTick = 0;

    engine.run([&]() {
        ++ownerTick;
        if (ownerTick == 2) {
            constexpr const char* debugScript =
                "local value = 1\n"
                "value = value + 1\n"
                "return value\n";
            protocol->setBreakpoint("voice_debug.lua", 2);
            lua_State* coroutine = lua_newthread(L);
            REQUIRE(luaL_loadbuffer(coroutine, debugScript,
                                    std::strlen(debugScript),
                                    "voice_debug.lua") == LUA_OK);
            int resultCount = 0;
            REQUIRE(lua_resume(coroutine, L, 0, &resultCount) == LUA_YIELD);
            pauseId = protocol->currentPauseId();
            commands = protocol->commandSink();
            audio.voicePlaying = false;
            audio.voiceCompletions = 1;
        } else if (ownerTick == 3) {
            lua_getglobal(L, "voice_complete_count");
            CHECK(lua_tointeger(L, -1) == 0);
            lua_pop(L, 1);
            REQUIRE(pauseId != DebugProtocol::NoPause);
            REQUIRE(commands(pauseId, DebugProtocol::Command::Continue));
        } else if (ownerTick == 4) {
            lua_getglobal(L, "voice_complete_count");
            CHECK(lua_tointeger(L, -1) == 0);
            lua_pop(L, 1);
            audio.voicePlaying = true;
        } else if (ownerTick == 5) {
            lua_getglobal(L, "voice_complete_count");
            CHECK(lua_tointeger(L, -1) == 1);
            lua_pop(L, 1);
            lua_getglobal(L, "_CAESURA_VOICE_COMPLETE");
            CHECK(lua_toboolean(L, -1) == 0);
            lua_pop(L, 1);
            audio.voicePlaying = false;
            audio.voiceCompletions = 1;
        } else if (ownerTick >= 6) {
            engine.quit();
        }
    });

    lua_getglobal(L, "voice_complete_count");
    CHECK(lua_tointeger(L, -1) == 2);
    lua_pop(L, 1);
    lua_getglobal(L, "_CAESURA_VOICE_COMPLETE");
    CHECK(lua_toboolean(L, -1) != 0);
    lua_pop(L, 1);
    CHECK(audio.isVoicePlayingCalls >= 3);
    CHECK(audio.audioUpdateCalls >= 6);

    engine.shutdown();
    checkEngineRegistryCleared();
}

TEST_CASE("Entry: non-string voice callback errors are contained") {
    Caesura::Test::LifecycleProbe audio;
    EngineConfig cfg;
    cfg.headless = true;
    cfg.audio = new Caesura::Test::AudioBackend(audio);

    Engine engine(std::move(cfg));
    REQUIRE(engine.init());
    lua_State* L = engine.lua().state();
    REQUIRE(L != nullptr);
    REQUIRE(luaL_dostring(L,
        "voice_callback_entered = false; "
        "function _onVoiceComplete() "
        "voice_callback_entered = true; error({reason='test'}) end") == LUA_OK);

    audio.voiceCompletions = 1;
    int ownerTick = 0;
    CHECK_NOTHROW(engine.run([&]() {
        if (++ownerTick >= 2) engine.quit();
    }));

    lua_getglobal(L, "voice_callback_entered");
    CHECK(lua_toboolean(L, -1) != 0);
    lua_pop(L, 1);
    CHECK(audio.voiceCompletions == 0);

    engine.shutdown();
    checkEngineRegistryCleared();
}

TEST_CASE("Entry: real Lua allocator exhaustion stops frame execution safely") {
    EngineConfig cfg;
    cfg.headless = true;
    cfg.frameLimit = 3;
    Engine engine(std::move(cfg));
    REQUIRE(engine.init());
    lua_State* L = engine.lua().state();
    REQUIRE(L != nullptr);
    struct AllocationFailure {
        lua_State* state;
        lua_Alloc previous;
        void* userdata;
        bool armed = false;
        int attempts = 0;
        int rejected = 0;
        ~AllocationFailure() { lua_setallocf(state, previous, userdata); }
    } failure{L, nullptr, nullptr};
    failure.previous = lua_getallocf(L, &failure.userdata);
    lua_setallocf(L, [](void* data, void* ptr, size_t oldSize, size_t newSize) -> void* {
        auto& f = *static_cast<AllocationFailure*>(data);
        if (f.armed && newSize > 0 && (!ptr || newSize > oldSize)) {
            ++f.rejected;
            return nullptr;
        }
        return f.previous(f.userdata, ptr, oldSize, newSize);
    }, &failure);
    lua_pushlightuserdata(L, &failure);
    lua_pushcclosure(L, [](lua_State* state) -> int {
        auto& f = *static_cast<AllocationFailure*>(lua_touserdata(state, lua_upvalueindex(1)));
        ++f.attempts;
        f.armed = f.attempts == 1;
        lua_newtable(state); // Actual Lua allocation and LUA_ERRMEM, not error("OOM").
        return 0;
    }, 1);
    lua_setglobal(L, "engine_update");
    const int stackTop = lua_gettop(L);
    int ownerTicks = 0;
    engine.run([&] {
        ++ownerTicks;
        // Let an unfixed engine finish naturally: continued owner pumping is
        // observable failure, and cleanup never requires an exhausted VM.
        if (ownerTicks > 1) failure.armed = false;
    });
    failure.armed = false;
    CHECK(failure.rejected >= 1);
    CHECK(failure.attempts == 1);
    CHECK(ownerTicks == 1);
    CHECK(lua_gettop(L) == stackTop);
    // Restore before Engine shuts down and destroys this Lua state.
    lua_setallocf(L, failure.previous, failure.userdata);
    // Engine's destructor runs after the allocator guard's destructor.
}

TEST_CASE("Entry: consecutive engines own independent HotReload state") {
    {
        EngineConfig cfg;
        cfg.headless = true;
        Engine engine(std::move(cfg));
        REQUIRE(engine.init());

        lua_State* L = engine.lua().state();
        REQUIRE(L != nullptr);
        const int firstReloadSetup = luaL_dostring(L,
            "engine_reload_marker = 0; package.loaded['kag'] = {}; "
            "package.preload['kag'] = function() engine_reload_marker = 1; return {} end");
        REQUIRE(firstReloadSetup == LUA_OK);
        CHECK(engine.reloadScriptsNow());
        lua_getglobal(L, "engine_reload_marker");
        CHECK(lua_tointeger(L, -1) == 1);
        lua_pop(L, 1);
        CHECK_NOTHROW(engine.quit());
    }

    {
        EngineConfig cfg;
        cfg.headless = true;
        Engine engine(std::move(cfg));
        REQUIRE(engine.init());

        lua_State* L = engine.lua().state();
        REQUIRE(L != nullptr);
        const int secondReloadSetup = luaL_dostring(L,
            "engine_reload_marker = 0; package.loaded['kag'] = {}; "
            "package.preload['kag'] = function() engine_reload_marker = 2; return {} end");
        REQUIRE(secondReloadSetup == LUA_OK);
        CHECK(engine.reloadScriptsNow());
        lua_getglobal(L, "engine_reload_marker");
        CHECK(lua_tointeger(L, -1) == 2);
        lua_pop(L, 1);
    }
}

TEST_CASE("Entry: Engine headless init uses safe default backends") {
    SUBCASE("default adapters initialize and register") {
        EngineConfig cfg;
        cfg.headless = true;

        Engine engine(std::move(cfg));

        REQUIRE(engine.init());
        CHECK(BackendRegistry::instance().getRenderDevice() != nullptr);
        CHECK(BackendRegistry::instance().getAudioBackend() != nullptr);
        CHECK(BackendRegistry::instance().getPlatformBackend() != nullptr);
        CHECK(BackendRegistry::instance().getMiniGameBackend() != nullptr);
        CHECK(BackendRegistry::instance().getLayerManager() != nullptr);
        CHECK(BackendRegistry::instance().getSandboxQuota() != nullptr);
    }

    SUBCASE("injected adapters initialize once and shut down once") {
        Caesura::Test::LifecycleProbe platform;
        Caesura::Test::LifecycleProbe render;
        Caesura::Test::LifecycleProbe audio;
        bool meshReleasedBeforeRenderShutdown = false;
        render.onShutdown = [&] {
            meshReleasedBeforeRenderShutdown =
                BackendRegistry::instance().getMeshRenderer() == nullptr;
        };
        platform.providedNativeHandle = reinterpret_cast<void*>(0x1234);
        {
            EngineConfig cfg;
            cfg.headless = true;
            cfg.platform = new Caesura::Test::PlatformBackend(platform);
            cfg.render = new Caesura::Test::RenderDevice(render);
            cfg.audio = new Caesura::Test::AudioBackend(audio);

            Engine engine(std::move(cfg));
            REQUIRE(engine.init());
            CHECK_FALSE(engine.init());
            CHECK(platform.initCalls == 1);
            CHECK(render.initCalls == 1);
            CHECK(audio.initCalls == 1);
            CHECK(render.observedNativeHandle == nullptr);
            CHECK(engine.config().platform == nullptr);
            CHECK(engine.config().render == nullptr);
            CHECK(engine.config().audio == nullptr);
        }

        CHECK(platform.shutdownCalls == 1);
        CHECK(render.beginShutdownCalls == 1);
        CHECK(render.flushCalls == 1);
        CHECK(render.advanceCalls == 2);
        CHECK(render.shutdownCalls == 1);
        CHECK(meshReleasedBeforeRenderShutdown);
        CHECK(audio.shutdownCalls == 1);
        CHECK(platform.destructorCalls == 1);
        CHECK(render.destructorCalls == 1);
        CHECK(audio.destructorCalls == 1);
    }

    SUBCASE("owned layer and sandbox services register and unbind") {
        Caesura::Test::LifecycleProbe audio;
        Caesura::Test::LifecycleProbe animation;
        Caesura::Test::ServiceProbe layer;
        Caesura::Test::ServiceProbe sandbox;
        bool layerUnregisteredBeforeSandboxUnbind = false;
        bool audioReleasedBeforeSandboxUnbind = false;
        bool animationReleasedBeforeTextureAndSandbox = false;
        ISandboxQuota* configuredSandbox = nullptr;
        audio.onShutdown = [&] {
            audioReleasedBeforeSandboxUnbind =
                BackendRegistry::instance().getSandboxQuota() == configuredSandbox &&
                sandbox.lastLuaState != nullptr;
        };
        animation.onShutdown = [&] {
            auto& registry = BackendRegistry::instance();
            const bool quotaAvailable = registry.tryAlloc("textures");
            if (quotaAvailable) registry.release("textures");
            animationReleasedBeforeTextureAndSandbox =
                quotaAvailable &&
                registry.getTextureManager() != nullptr &&
                registry.getSandboxQuota() == configuredSandbox &&
                sandbox.lastLuaState != nullptr;
        };
        sandbox.onSetLuaState = [&](lua_State* L) {
            if (!L) {
                layerUnregisteredBeforeSandboxUnbind =
                    BackendRegistry::instance().getLayerManager() == nullptr &&
                    BackendRegistry::instance().getAnimationBackend() == nullptr &&
                    BackendRegistry::instance().getTextureManager() == nullptr &&
                    audio.shutdownCalls == 1 &&
                    animation.shutdownCalls == 1;
            }
        };
        {
            EngineConfig cfg;
            cfg.headless = true;
            auto* configuredLayer = new Caesura::Test::LayerManagerBackend(layer);
            configuredSandbox = new Caesura::Test::SandboxQuotaBackend(sandbox);
            cfg.audio = new Caesura::Test::AudioBackend(audio);
            cfg.animation = new Caesura::Test::AnimationBackend(animation);
            cfg.layerManager = configuredLayer;
            cfg.sandboxQuota = configuredSandbox;

            Engine engine(std::move(cfg));
            REQUIRE(engine.init());
            CHECK(cfg.layerManager == nullptr);
            CHECK(cfg.sandboxQuota == nullptr);
            CHECK(BackendRegistry::instance().getLayerManager() == configuredLayer);
            CHECK(BackendRegistry::instance().getSandboxQuota() == configuredSandbox);
            CHECK(layer.initCalls == 1);
            CHECK(sandbox.setLuaStateCalls == 1);
            CHECK(sandbox.lastLuaState == engine.lua().state());
        }

        CHECK(layer.shutdownCalls == 1);
        CHECK(layer.destructorCalls == 1);
        CHECK(sandbox.setLuaStateCalls == 2);
        CHECK(sandbox.lastLuaState == nullptr);
        CHECK(sandbox.destructorCalls == 1);
        CHECK(audio.shutdownCalls == 1);
        CHECK(animation.initCalls == 1);
        CHECK(animation.shutdownCalls == 1);
        CHECK(animation.destructorCalls == 1);
        CHECK(sandbox.tryAllocCalls == 1);
        CHECK(sandbox.releaseCalls == 1);
        CHECK(audioReleasedBeforeSandboxUnbind);
        CHECK(animationReleasedBeforeTextureAndSandbox);
        CHECK(layerUnregisteredBeforeSandboxUnbind);
        checkEngineRegistryCleared();
    }

    SUBCASE("platform failure rolls back without touching uninitialized adapters") {
        Caesura::Test::LifecycleProbe platform;
        Caesura::Test::LifecycleProbe render;
        Caesura::Test::LifecycleProbe audio;
        Caesura::Test::ServiceProbe layer;
        Caesura::Test::ServiceProbe sandbox;
        platform.initResult = false;
        {
            EngineConfig cfg;
            cfg.headless = true;
            cfg.platform = new Caesura::Test::PlatformBackend(platform);
            cfg.render = new Caesura::Test::RenderDevice(render);
            cfg.audio = new Caesura::Test::AudioBackend(audio);
            cfg.layerManager = new Caesura::Test::LayerManagerBackend(layer);
            cfg.sandboxQuota = new Caesura::Test::SandboxQuotaBackend(sandbox);

            Engine engine(std::move(cfg));
            CHECK_FALSE(engine.init());
            CHECK_FALSE(engine.init());
            CHECK(platform.initCalls == 1);
            CHECK(render.initCalls == 0);
            CHECK(audio.initCalls == 0);
            CHECK(platform.shutdownCalls == 0);
            CHECK(render.beginShutdownCalls == 0);
            CHECK(render.shutdownCalls == 0);
            CHECK(layer.initCalls == 0);
            CHECK(layer.shutdownCalls == 0);
            CHECK(sandbox.setLuaStateCalls == 0);
            CHECK_THROWS_AS(engine.renderDevice(), std::logic_error);
            CHECK_THROWS_AS(engine.audio(), std::logic_error);
            CHECK_THROWS_AS(engine.platform(), std::logic_error);
            CHECK_NOTHROW(engine.renderOneFrame());
            CHECK(engine.captureFrameForRpc(1, 1).empty());
            checkEngineRegistryCleared();
        }

        CHECK(platform.destructorCalls == 1);
        CHECK(render.destructorCalls == 1);
        CHECK(audio.destructorCalls == 1);
        CHECK(layer.initCalls == 0);
        CHECK(layer.shutdownCalls == 0);
        CHECK(layer.destructorCalls == 1);
        CHECK(sandbox.setLuaStateCalls == 0);
        CHECK(sandbox.destructorCalls == 1);
        checkEngineRegistryCleared();
    }

    SUBCASE("render failure shuts down only the initialized platform") {
        Caesura::Test::LifecycleProbe platform;
        Caesura::Test::LifecycleProbe render;
        Caesura::Test::LifecycleProbe audio;
        render.initResult = false;
        {
            EngineConfig cfg;
            cfg.headless = true;
            cfg.platform = new Caesura::Test::PlatformBackend(platform);
            cfg.render = new Caesura::Test::RenderDevice(render);
            cfg.audio = new Caesura::Test::AudioBackend(audio);

            Engine engine(std::move(cfg));
            CHECK_FALSE(engine.init());
            CHECK(platform.shutdownCalls == 1);
            CHECK(render.initCalls == 1);
            CHECK(render.beginShutdownCalls == 0);
            CHECK(render.flushCalls == 0);
            CHECK(render.advanceCalls == 0);
            CHECK(render.shutdownCalls == 0);
            CHECK(audio.initCalls == 0);
            checkEngineRegistryCleared();
        }
    }

    SUBCASE("audio failure degrades to the silent backend and keeps running (t56)") {
        Caesura::Test::LifecycleProbe platform;
        Caesura::Test::LifecycleProbe render;
        Caesura::Test::LifecycleProbe audio;
        audio.initResult = false;
        {
            EngineConfig cfg;
            cfg.headless = true;
            cfg.platform = new Caesura::Test::PlatformBackend(platform);
            cfg.render = new Caesura::Test::RenderDevice(render);
            cfg.audio = new Caesura::Test::AudioBackend(audio);

            Engine engine(std::move(cfg));
            // t56: a failing real audio backend must NOT kill startup -- the
            // engine degrades to the silent backend and keeps the run alive
            // (macOS vendored-SoLoud no-backend regression).
            CHECK(engine.init());
            CHECK(platform.initCalls == 1);
            CHECK(render.initCalls == 1);
            CHECK(audio.initCalls == 1);
            CHECK(audio.shutdownCalls == 0);   // failed backend replaced, not shutdown
            CHECK(BackendRegistry::instance().getAudioBackend() != nullptr);
            engine.shutdown();
            checkEngineRegistryCleared();      // shutdown still drains everything
        }
    }

    SUBCASE("editor mode without injected GPU backends is rejected") {
        EngineConfig cfg;
        cfg.headless = true;
        cfg.editorMode = true;

        Engine engine(std::move(cfg));
        CHECK_FALSE(engine.init());
        checkEngineRegistryCleared();
    }

    SUBCASE("failed optional adapters are cleaned before fallback replacement") {
        Caesura::Test::LifecycleProbe miniGame;
        Caesura::Test::LifecycleProbe animation;
        miniGame.initResult = false;
        animation.initResult = false;

        EngineConfig cfg;
        cfg.headless = true;
        cfg.miniGame = new Caesura::Test::MiniGameBackend(miniGame);
        cfg.animation = new Caesura::Test::AnimationBackend(animation);

        Engine engine(std::move(cfg));
        REQUIRE(engine.init());
        CHECK(miniGame.initCalls == 1);
        CHECK(miniGame.shutdownCalls == 1);
        CHECK(miniGame.destructorCalls == 1);
        CHECK(animation.initCalls == 1);
        CHECK(animation.shutdownCalls == 1);
        CHECK(animation.destructorCalls == 1);
        CHECK(engine.config().miniGame == nullptr);
        CHECK(engine.config().animation == nullptr);
    }
}

TEST_CASE("Entry: Engine uses configured GPU monitor") {
    EngineConfig cfg;
    cfg.headless = true;
    auto* configured = new TestGpuMonitor();
    cfg.gpuMonitor = configured;

    Engine engine(std::move(cfg));

    REQUIRE(engine.init());
    CHECK(&engine.gpuMonitor() == configured);
}

TEST_CASE("Entry: Engine headless backend info reports actual null adapters") {
    EngineConfig cfg;
    cfg.headless = true;

    Engine engine(std::move(cfg));

    REQUIRE(engine.init());

    lua_State* L = engine.lua().state();
    REQUIRE(L != nullptr);

    const char* script =
        "local info = Engine.get_backend_info()\n"
        "assert(info.render == 'NullRender', 'render=' .. tostring(info.render))\n"
        "assert(info.audio == 'NullAudio', 'audio=' .. tostring(info.audio))\n"
        "assert(info.platform == 'NullPlatform', 'platform=' .. tostring(info.platform))\n";

    int luaStatus = luaL_loadstring(L, script);
    if (luaStatus == LUA_OK) {
        luaStatus = lua_pcall(L, 0, 0, 0);
    }
    if (luaStatus != LUA_OK) {
        CAPTURE(lua_tostring(L, -1));
        lua_pop(L, 1);
    }
    CHECK(luaStatus == LUA_OK);
}

TEST_CASE("Entry: Engine headless Lua registry services back KAG bindings") {
    EngineConfig cfg;
    cfg.headless = true;

    Engine engine(std::move(cfg));
    REQUIRE(engine.init());

    lua_State* L = engine.lua().state();
    REQUIRE(L != nullptr);

    const char* registryKeys[] = {
        "Caesura.RenderDevice",
        "Caesura.AudioBackend",
        "Caesura.PlatformBackend",
        "Caesura.InputRouter",
        "Caesura.VideoPlayer",
        "Caesura.TextureManager",
        "Caesura.AsyncLoader",
        "Caesura.DebugManager",
        "Caesura.MiniGameBackend",
    };

    for (const char* key : registryKeys) {
        lua_getfield(L, LUA_REGISTRYINDEX, key);
        CAPTURE(key);
        CHECK(lua_islightuserdata(L, -1));
        lua_pop(L, 1);
    }

    auto runLuaBoolean = [&](const char* script) {
        INFO(script);
        int luaStatus = luaL_loadstring(L, script);
        if (luaStatus == LUA_OK) {
            luaStatus = lua_pcall(L, 0, 1, 0);
        }
        if (luaStatus != LUA_OK) {
            CAPTURE(lua_tostring(L, -1));
            lua_pop(L, 1);
            return false;
        }
        const bool ok = lua_toboolean(L, -1) != 0;
        lua_pop(L, 1);
        return ok;
    };

    CHECK(runLuaBoolean("return KAG.set_bus_volume('bgm', 0.5)"));
    CHECK(runLuaBoolean("return type(KAG.get_bus_volume('bgm')) == 'number'"));
    CHECK(runLuaBoolean("return KAG.render_text('registry probe', 1, 2, 255, 255, 255, 255)"));
    CHECK(runLuaBoolean("return type(KAG.save_game) == 'function'"));
    CHECK(runLuaBoolean("return type(KAG.load_game) == 'function'"));
    CHECK(runLuaBoolean("return type(KAG.list_saves) == 'function'"));
}

TEST_CASE("Entry: mobile adapter registered, lifecycle callbacks work, unregistered on shutdown") {
    EngineConfig cfg;
    cfg.headless = true;
    Engine engine(std::move(cfg));
    REQUIRE(engine.init());

    // Adapter is registered via BackendRegistry (interface access).
    auto* adapter = BackendRegistry::instance().getMobileAdapter();
    REQUIRE(adapter != nullptr);
    CHECK_FALSE(adapter->isPaused());

    // Lifecycle callbacks through the interface drive the pause state.
    // (SDL app-lifecycle events are delivered via event watches and are
    // not pushable from tests; the Engine::appLifecycleWatch bridge is
    // verified by review.)
    adapter->onPause(nullptr);
    CHECK(adapter->isPaused());
    adapter->onResume(nullptr);
    CHECK_FALSE(adapter->isPaused());

    engine.shutdown();
    CHECK(BackendRegistry::instance().getMobileAdapter() == nullptr);
}

TEST_CASE("Entry: Engine::handleAppLifecycle maps SDL app events to adapter callbacks") {
    EngineConfig cfg;
    cfg.headless = true;
    Engine engine(std::move(cfg));
    REQUIRE(engine.init());
    auto* adapter = BackendRegistry::instance().getMobileAdapter();
    REQUIRE(adapter != nullptr);

    // Pure static mapping — no SDL event push needed (app events are
    // watch-delivered only and cannot be queued from tests).
    CHECK_FALSE(adapter->isPaused());
    Engine::handleAppLifecycle(adapter, nullptr, SDL_EVENT_WILL_ENTER_BACKGROUND);
    CHECK(adapter->isPaused());
    Engine::handleAppLifecycle(adapter, nullptr, SDL_EVENT_DID_ENTER_FOREGROUND);
    CHECK_FALSE(adapter->isPaused());

    // Unrelated event types and null adapter are safe no-ops.
    Engine::handleAppLifecycle(adapter, nullptr, SDL_EVENT_KEY_DOWN);
    CHECK_FALSE(adapter->isPaused());
    Engine::handleAppLifecycle(nullptr, nullptr, SDL_EVENT_WILL_ENTER_BACKGROUND);

    engine.shutdown();
}

TEST_CASE("U8: EngineConfig preserves publisher policy and value-owned key across moves") {
    Caesura::Test::PublisherArchives files;
    EngineConfig config;
    config.archiveTrustMode = ArchiveTrustMode::PinnedPublisher;
    config.archivePublisherKey = files.trustedKey;
    EngineConfig moved(std::move(config));
    CHECK(moved.archiveTrustMode == ArchiveTrustMode::PinnedPublisher);
    REQUIRE(moved.archivePublisherKey.has_value());
    CHECK(*moved.archivePublisherKey == files.trustedKey);
    config.archivePublisherKey = files.attackerKey;
    CHECK(*moved.archivePublisherKey == files.trustedKey);
    Engine engine(std::move(moved));
    CHECK(engine.config().archiveTrustMode == ArchiveTrustMode::PinnedPublisher);
    CHECK(engine.config().archivePublisherKey == files.trustedKey);
}

TEST_CASE("U8: strict Engine init fails closed and rolls back every registered service") {
    Caesura::Test::PublisherArchives files;
    bool provideKey = true;
    SUBCASE("missing host key even with no archives") { provideKey = false; }
    SUBCASE("untrusted patch blocks base and loose fallback") {
        files.mount("base.carc", true);
        files.mount("patch.carc", false);
        std::ofstream(files.root / "u8_publisher_payload.txt") << "loose fallback";
    }
    SUBCASE("corrupt package blocks a previously staged trusted patch") {
        files.mount("patch.carc", true);
        std::ofstream(files.root / "base.carc", std::ios::binary) << "corrupt";
    }
    Caesura::Test::ScopedWorkingDirectory workingDirectory(files.root);
    EngineConfig config;
    config.headless = true;
    config.archiveTrustMode = ArchiveTrustMode::PinnedPublisher;
    if (provideKey) config.archivePublisherKey = files.trustedKey;
    Engine engine(std::move(config));
    CHECK_FALSE(engine.init());
    CHECK_FALSE(engine.init());
    CHECK_THROWS_AS(engine.lua(), std::logic_error);
    CHECK_THROWS_AS(engine.jobSystem(), std::logic_error);
    checkEngineRegistryCleared();
    CHECK_NOTHROW(engine.shutdown());
}

TEST_CASE("U8: strict Engine init accepts trusted archives before Lua startup configuration") {
    Caesura::Test::PublisherArchives files;
    files.mount("base.carc", true);
    files.mount("patch.carc", true);
    Caesura::Test::ScopedWorkingDirectory workingDirectory(files.root);
    EngineConfig config;
    config.headless = true;
    config.archiveTrustMode = ArchiveTrustMode::PinnedPublisher;
    config.archivePublisherKey = files.trustedKey;
    Engine engine(std::move(config));
    REQUIRE(engine.init());
    REQUIRE(luaL_dostring(engine.lua().state(),
        "config = { carc_verify_on_startup = false }") == LUA_OK);
    CHECK(engine.config().archiveTrustMode == ArchiveTrustMode::PinnedPublisher);
    CHECK(engine.config().archivePublisherKey == files.trustedKey);
    engine.shutdown();
    checkEngineRegistryCleared();
}

TEST_CASE("U17 Entry: overlapping pause reasons resume audio only when all clear") {
    Caesura::Test::LifecycleProbe audio;
    EngineConfig cfg;
    cfg.headless = true;
    cfg.audio = new Caesura::Test::AudioBackend(audio);
    Engine engine(std::move(cfg));
    REQUIRE(engine.init());
    auto* L = engine.lua().state();
    REQUIRE(luaL_dostring(L,
        "pauses=0; resumes=0; function onPause() pauses=pauses+1 end; "
        "function onResume() resumes=resumes+1 end") == LUA_OK);

    engine.onLifecycleEvent(LifecycleEvent::Background);
    CHECK(audio.audioSuspendCalls == 1);
    engine.onAudioFocusEvent(AudioFocusEvent::FocusLost);
    CHECK(audio.audioSuspendCalls == 1);
    engine.onLifecycleEvent(LifecycleEvent::Foreground);
    CHECK(audio.audioResumeCalls == 0);
    engine.onAudioFocusEvent(AudioFocusEvent::InterruptionBegin);
    CHECK(audio.audioSuspendCalls == 1);
    engine.onAudioFocusEvent(AudioFocusEvent::FocusGained);
    CHECK(audio.audioResumeCalls == 0);
    engine.onAudioFocusEvent(AudioFocusEvent::InterruptionEnd);
    CHECK(audio.audioResumeCalls == 1);
    engine.onLifecycleEvent(LifecycleEvent::Foreground);
    engine.onAudioFocusEvent(AudioFocusEvent::InterruptionEnd);
    CHECK(audio.audioResumeCalls == 1);

    engine.onLifecycleEvent(LifecycleEvent::Pause);
    engine.onLifecycleEvent(LifecycleEvent::Background);
    CHECK(audio.audioSuspendCalls == 2);
    engine.onLifecycleEvent(LifecycleEvent::Resume);
    CHECK(audio.audioResumeCalls == 1);
    engine.onLifecycleEvent(LifecycleEvent::Foreground);
    CHECK(audio.audioResumeCalls == 2);
    REQUIRE(luaL_dostring(L, "assert(pauses == 2 and resumes == 2)") == LUA_OK);
    engine.shutdown();
    checkEngineRegistryCleared();
}

namespace {
class U17ScopedSDLHint {
public:
    U17ScopedSDLHint(const char* name, const char* value) : m_name(name) {
        if (const char* old = SDL_GetHint(name)) { m_hadValue = true; m_value = old; }
        REQUIRE(SDL_SetHintWithPriority(name, value, SDL_HINT_OVERRIDE));
    }
    ~U17ScopedSDLHint() {
        if (m_hadValue) SDL_SetHintWithPriority(m_name, m_value.c_str(), SDL_HINT_OVERRIDE);
        else SDL_ResetHint(m_name);
    }
private:
    const char* m_name;
    bool m_hadValue = false;
    std::string m_value;
};

class U17PreparedFont final : public IPreparedFontState {
public:
    explicit U17PreparedFont(FontRestoreState value) : state(std::move(value)) {}
    const FontRestoreState& description() const override { return state; }
private:
    FontRestoreState state;
};
class U17LogicalRender final : public Caesura::Test::RenderDevice {
public:
    using Caesura::Test::RenderDevice::RenderDevice;
    int getBackbufferWidth() const override { return 200; }
    int getBackbufferHeight() const override { return 100; }
    // Explicit Small bitmap (16px) state for the no-GPU SDL/IME fixture. Production
    // FontRestore C functions still prepare/apply/consume their real tickets.
    FontRestoreState captureFontState() const override { return font; }
    FontRestoreState defaultFontState() const override { return {true,FontId::Small,"",16}; }
    std::unique_ptr<IPreparedFontState> prepareFontState(const FontRestoreState& value,
                                                       const uint8_t*, size_t) override {
        if (!value.active || value.font!=FontId::Small || !value.assetPath.empty()
            || !std::isfinite(value.pixelSize) || value.pixelSize!=16) return {};
        return std::make_unique<U17PreparedFont>(value);
    }
    bool applyFontState(std::unique_ptr<IPreparedFontState> value) override {
        if (!value) return false;
        font=value->description(); return true;
    }
    void clearFontState() override { font={}; }
private:
    FontRestoreState font{true,FontId::Small,"",16};
};
}

TEST_CASE("U17 Platform: SDL window dimensions follow external resize without backend polling") {
    REQUIRE((SDL_WasInit(SDL_INIT_VIDEO) & SDL_INIT_VIDEO) == 0);
    U17ScopedSDLHint video(SDL_HINT_VIDEO_DRIVER, "dummy");
    U17ScopedSDLHint audio(SDL_HINT_AUDIO_DRIVER, "dummy");
    SDL3PlatformBackend backend;
    REQUIRE(backend.init("U17 dummy SDL dimensions", 400, 200));
    REQUIRE(std::strcmp(SDL_GetCurrentVideoDriver(), "dummy") == 0);
    REQUIRE(SDL_SetWindowSize(backend.window(), 800, 400));
    REQUIRE(SDL_SyncWindow(backend.window()));
    int actualWidth = 0, actualHeight = 0;
    REQUIRE(SDL_GetWindowSize(backend.window(), &actualWidth, &actualHeight));
    REQUIRE(actualWidth == 800);
    REQUIRE(actualHeight == 400);
    // Engine, not this backend's pollEvent(), owns the event pump.
    CHECK(backend.getWindowWidth() == actualWidth);
    CHECK(backend.getWindowHeight() == actualHeight);
    backend.shutdown();
}

TEST_CASE("Entry: only a player may show its SDL window during initialization") {
    REQUIRE((SDL_WasInit(SDL_INIT_VIDEO) & SDL_INIT_VIDEO) == 0);
    U17ScopedSDLHint video(SDL_HINT_VIDEO_DRIVER, "dummy");
    U17ScopedSDLHint audioDriver(SDL_HINT_AUDIO_DRIVER, "dummy");
    Caesura::Test::LifecycleProbe render, audio;
    EngineConfig cfg;
    bool preinitialized = false;
    SUBCASE("hidden editor and Studio preview") { cfg.editorMode = true; }
    SUBCASE("editor adopts an existing player window") {
        cfg.editorMode = true;
        preinitialized = true;
    }
    SUBCASE("editor with headless flag still owns a hidden window") {
        cfg.editorMode = true;
        cfg.headless = true;
    }
    SUBCASE("pure headless has no window") { cfg.headless = true; }
    SUBCASE("normal player is visible") {}
    const bool editor = cfg.editorMode;
    const bool noWindow = cfg.headless && !editor;
    auto* platform = noWindow ? nullptr : new SDL3PlatformBackend;
    cfg.platform = platform;
    SDL_Window* existing = nullptr;
    if (preinitialized) {
        REQUIRE(platform->init("existing window", cfg.width, cfg.height));
        existing = platform->window();
        REQUIRE(existing != nullptr);
        REQUIRE((SDL_GetWindowFlags(existing) & SDL_WINDOW_HIDDEN) == 0);
    }
    cfg.render = new U17LogicalRender(render);
    cfg.audio = new Caesura::Test::AudioBackend(audio);
    cfg.gpuMonitor = new TestGpuMonitor;
    Engine engine(std::move(cfg));
    {
        // Final flags alone miss a show followed immediately by a hide.
        struct WindowWatch {
            std::atomic<SDL_WindowID> shown{0};
            std::atomic<SDL_WindowID> lastWindowEvent{0};
            static bool SDLCALL observe(void* data, SDL_Event* event) {
                if (event->type >= SDL_EVENT_WINDOW_FIRST && event->type <= SDL_EVENT_WINDOW_LAST)
                    static_cast<WindowWatch*>(data)->lastWindowEvent.store(event->window.windowID);
                if (event->type == SDL_EVENT_WINDOW_SHOWN)
                    static_cast<WindowWatch*>(data)->shown.store(event->window.windowID);
                return true;
            }
            WindowWatch() { REQUIRE(SDL_AddEventWatch(observe, this)); }
            ~WindowWatch() { SDL_RemoveEventWatch(observe, this); }
        } watch;
        REQUIRE(engine.init());
        if (noWindow) {
            CHECK(SDL_WasInit(SDL_INIT_VIDEO) == 0);
            CHECK(watch.lastWindowEvent.load() == 0);
            CHECK(getSDLWindow(BackendRegistry::instance().getPlatformBackend()) == nullptr);
        } else {
            REQUIRE(std::strcmp(SDL_GetCurrentVideoDriver(), "dummy") == 0);
            REQUIRE(platform->window() != nullptr);
            if (existing) CHECK(platform->window() == existing);
            const auto id = SDL_GetWindowID(platform->window());
            REQUIRE(id != 0);
            CHECK(((SDL_GetWindowFlags(platform->window()) & SDL_WINDOW_HIDDEN) != 0) == editor);
            CHECK(watch.shown.load() == (editor ? 0u : id));
        }
        CHECK(render.initCalls == 1);
    }
    engine.shutdown();
    checkEngineRegistryCleared();
}

TEST_CASE("Entry: editor honours virtual SDL initialization without leaking visibility into restarts") {
    REQUIRE(SDL_WasInit(SDL_INIT_VIDEO) == 0);
    U17ScopedSDLHint video(SDL_HINT_VIDEO_DRIVER, "dummy");
    U17ScopedSDLHint audioDriver(SDL_HINT_AUDIO_DRIVER, "dummy");
    struct InjectedSDL final : SDL3PlatformBackend {
        int calls = 0;
        bool reject = false;
        bool initiallyHidden = false;
        bool init(const char* title, int width, int height) override {
            ++calls;
            if (reject || !SDL3PlatformBackend::init(title, width, height)) return false;
            initiallyHidden = (SDL_GetWindowFlags(window()) & SDL_WINDOW_HIDDEN) != 0;
            return true;
        }
    };
    Caesura::Test::LifecycleProbe render, audio;
    EngineConfig cfg;
    cfg.editorMode = true;
    auto* platform = new InjectedSDL;
    cfg.platform = platform;
    cfg.render = new U17LogicalRender(render);
    cfg.audio = new Caesura::Test::AudioBackend(audio);
    cfg.gpuMonitor = new TestGpuMonitor;
    SUBCASE("override fails before SDL initialization") { platform->reject = true; }
    SUBCASE("override delegates to SDL") {}
    Engine engine(std::move(cfg));
    REQUIRE(engine.init() == !platform->reject);
    CHECK(platform->calls == 1);
    if (platform->reject) {
        CHECK(platform->window() == nullptr);
        CHECK(render.initCalls == 0);
    } else {
        auto* window = platform->window();
        REQUIRE(window != nullptr);
        CHECK(platform->initiallyHidden);
        REQUIRE(platform->init("already initialized", 128, 64));
        CHECK(platform->window() == window);
        CHECK((SDL_GetWindowFlags(window) & SDL_WINDOW_HIDDEN) != 0);
    }
    engine.shutdown();
    // Engine still owns the injected backend until destruction.
    U17ScopedSDLHint restartVideo(SDL_HINT_VIDEO_DRIVER, "dummy");
    U17ScopedSDLHint restartAudio(SDL_HINT_AUDIO_DRIVER, "dummy");
    platform->reject = false;
    REQUIRE(platform->init("new player window", 128, 64));
    REQUIRE(std::strcmp(SDL_GetCurrentVideoDriver(), "dummy") == 0);
    CHECK((SDL_GetWindowFlags(platform->window()) & SDL_WINDOW_HIDDEN) == 0);
    platform->shutdown();
    checkEngineRegistryCleared();
}

TEST_CASE("U17 Entry: queued click keeps its event coordinates after resize and later motion") {
    REQUIRE((SDL_WasInit(SDL_INIT_VIDEO) & SDL_INIT_VIDEO) == 0);
    U17ScopedSDLHint video(SDL_HINT_VIDEO_DRIVER, "dummy");
    U17ScopedSDLHint audioDriver(SDL_HINT_AUDIO_DRIVER, "dummy");
    Caesura::Test::LifecycleProbe render, audio;
    EngineConfig cfg;
    cfg.width = 400; cfg.height = 200; cfg.frameLimit = 2;
    auto* platform = new SDL3PlatformBackend;
    cfg.platform = platform;
    cfg.render = new U17LogicalRender(render);
    cfg.audio = new Caesura::Test::AudioBackend(audio);
    cfg.gpuMonitor = new TestGpuMonitor;
    Engine engine(std::move(cfg));
    REQUIRE(engine.init());
    REQUIRE(std::strcmp(SDL_GetCurrentVideoDriver(), "dummy") == 0);
    lua_State* L = engine.lua().state();
    REQUIRE(luaL_dostring(L,
        "input_calls=0; function _KAG_onClick() input_calls=input_calls+1; "
        "click_x=_GAME_MOUSE_X; click_y=_GAME_MOUSE_Y end") == LUA_OK);
    SDL_FlushEvents(SDL_EVENT_FIRST, SDL_EVENT_LAST);
    int ticks = 0;
    engine.run([&] {
        if (++ticks != 1) { engine.quit(); return; }
        REQUIRE(SDL_SetWindowSize(platform->window(), 800, 400));
        REQUIRE(SDL_SyncWindow(platform->window()));
        const SDL_WindowID window = SDL_GetWindowID(platform->window());
        SDL_Event event{};
        event.type = SDL_EVENT_MOUSE_BUTTON_DOWN;
        event.button.windowID = window;
        event.button.button = SDL_BUTTON_LEFT;
        event.button.down = true;
        event.button.x = 400; event.button.y = 200;
        REQUIRE(SDL_PushEvent(&event));
        event = {};
        event.type = SDL_EVENT_MOUSE_MOTION;
        event.motion.windowID = window;
        event.motion.state = SDL_BUTTON_LMASK;
        event.motion.x = 600; event.motion.y = 300;
        REQUIRE(SDL_PushEvent(&event));
        event = {};
        event.type = SDL_EVENT_MOUSE_BUTTON_UP;
        event.button.windowID = window;
        event.button.button = SDL_BUTTON_LEFT;
        event.button.down = false;
        event.button.x = 600; event.button.y = 300;
        REQUIRE(SDL_PushEvent(&event));
    });
    const auto number = [&](const char* name) {
        lua_getglobal(L, name);
        const double result = lua_tonumber(L, -1);
        lua_pop(L, 1);
        return result;
    };
    CHECK(number("input_calls") == 1);
    CHECK(number("click_x") == 100);
    CHECK(number("click_y") == 50);
    CHECK(number("_GAME_MOUSE_X") == 150);
    CHECK(number("_GAME_MOUSE_Y") == 75);
    lua_getglobal(L, "_GAME_MOUSE_DOWN");
    CHECK_FALSE(lua_toboolean(L, -1));
    lua_pop(L, 1);
    engine.shutdown();
    checkEngineRegistryCleared();
}

TEST_CASE("Apple player: window points must not replace the story canvas during a touch") {
    U17ScopedSDLHint video(SDL_HINT_VIDEO_DRIVER, "dummy");
    U17ScopedSDLHint audioDriver(SDL_HINT_AUDIO_DRIVER, "dummy");
    Caesura::Test::LifecycleProbe render, audio;
    EngineConfig cfg;
    cfg.width = 1280; cfg.height = 720; cfg.frameLimit = 8;
    int width = 844, height = 390;
    SUBCASE("phone landscape keeps its canvas") { cfg.fixedCanvas = true; }
    SUBCASE("tablet landscape keeps its canvas") {
        cfg.fixedCanvas = true;
        width = 1024; height = 768;
    }
    SUBCASE("desktop still follows its window") { cfg.fixedCanvas = false; }
    const bool fixed = cfg.fixedCanvas;
    auto* platform = new SDL3PlatformBackend;
    auto* renderer = new Caesura::Test::RenderDevice(render);
    cfg.platform = platform;
    cfg.render = renderer;
    cfg.audio = new Caesura::Test::AudioBackend(audio);
    cfg.gpuMonitor = new TestGpuMonitor;
    Engine engine(std::move(cfg));
    REQUIRE(engine.init());
    lua_State* L = engine.lua().state();
    REQUIRE(luaL_dostring(L, "clicks=0; function _KAG_onClick() clicks=clicks+1; cx=_GAME_MOUSE_X; cy=_GAME_MOUSE_Y end") == LUA_OK);
    SDL_FlushEvents(SDL_EVENT_FIRST, SDL_EVENT_LAST);
    int tick = 0;
    engine.run([&] {
        if (++tick > 6) { engine.quit(); return; }
        if (tick == 1) {
            REQUIRE(SDL_SetWindowSize(platform->window(), width, height));
            REQUIRE(SDL_SyncWindow(platform->window()));
        }
        SDL_Event event{};
        if (tick >= 5) {
            if (!fixed) return;
            // Start just outside the image. A short move into the scene
            // must not be interpreted as a tap at the release point.
            event.type = tick == 5 ? SDL_EVENT_FINGER_DOWN : SDL_EVENT_FINGER_UP;
            event.tfinger.windowID = SDL_GetWindowID(platform->window());
            event.tfinger.touchID = 42; event.tfinger.fingerID = 8;
            event.tfinger.x = height == 768 ? 0.25f : (tick == 5 ? 71.0f : 79.0f) / width;
            event.tfinger.y = height == 768 ? (tick == 5 ? 92.0f : 100.0f) / height : 0.625f;
            REQUIRE(SDL_PushEvent(&event));
            return;
        }
        if (tick >= 3) {
            if (!fixed) return;
            // A click in the side (phone) or top (tablet) bar cannot advance a story.
            event.type = tick == 3 ? SDL_EVENT_MOUSE_BUTTON_DOWN : SDL_EVENT_MOUSE_BUTTON_UP;
            event.button.windowID = SDL_GetWindowID(platform->window());
            event.button.button = SDL_BUTTON_LEFT;
            event.button.x = 12.0f; event.button.y = 12.0f;
            REQUIRE(SDL_PushEvent(&event));
            return;
        }
        event.type = tick == 1 ? SDL_EVENT_FINGER_DOWN : SDL_EVENT_FINGER_UP;
        event.tfinger.windowID = SDL_GetWindowID(platform->window());
        event.tfinger.touchID = 42; event.tfinger.fingerID = 7;
        event.tfinger.x = 0.25f; event.tfinger.y = 0.625f;
        REQUIRE(SDL_PushEvent(&event));
    });
    CHECK(renderer->getBackbufferWidth() == (fixed ? 1280 : width));
    CHECK(renderer->getBackbufferHeight() == (fixed ? 720 : height));
    lua_getglobal(L, "clicks");
    CHECK(lua_tointeger(L, -1) == 1);
    lua_pop(L, 1);
    // 844x390 has a centered 693x390 viewport, 1024x768 has a 1024x576 one.
    const bool tablet = height == 768;
    const double expectedX = !fixed ? 211.0 : (tablet ? 320.0 : 136.0 * 1280 / 693);
    const double expectedY = !fixed ? 243.75 : (tablet ? 480.0 : 450.0);
    lua_getglobal(L, "cx");
    CHECK(lua_tonumber(L, -1) == doctest::Approx(expectedX).epsilon(0.005));
    lua_pop(L, 1);
    lua_getglobal(L, "cy");
    CHECK(lua_tonumber(L, -1) == doctest::Approx(expectedY).epsilon(0.005));
    lua_pop(L, 1);
    engine.shutdown();
    checkEngineRegistryCleared();
}

TEST_CASE("Apple player: recovering a resized story restores the drawable separately") {
    U17ScopedSDLHint video(SDL_HINT_VIDEO_DRIVER, "dummy");
    U17ScopedSDLHint audioDriver(SDL_HINT_AUDIO_DRIVER, "dummy");
    struct RecoveryRenderer final : Caesura::Test::RenderDevice {
        using Caesura::Test::RenderDevice::RenderDevice;
        bool lost = false;
        unsigned surfaceWidth = 0, surfaceHeight = 0;
        void setPresentSize(uint32_t width, uint32_t height) override {
            if (lost) return;
            surfaceWidth = width; surfaceHeight = height;
        }
        bool consumeDeviceLost() override { return lost; }
        bool recoverDevice(void* handle, int width, int height) override {
            lost = false;
            surfaceWidth = surfaceHeight = 0;
            return RenderDevice::recoverDevice(handle, width, height);
        }
    };
    Caesura::Test::LifecycleProbe render, audio;
    auto* platform = new SDL3PlatformBackend;
    auto* renderer = new RecoveryRenderer(render);
    EngineConfig cfg;
    cfg.width = 1280; cfg.height = 720; cfg.frameLimit = 2;
    cfg.fixedCanvas = true;
    cfg.platform = platform;
    cfg.render = renderer;
    cfg.audio = new Caesura::Test::AudioBackend(audio);
    cfg.gpuMonitor = new TestGpuMonitor;
    Engine engine(std::move(cfg));
    REQUIRE(engine.init());
    renderer->resize(960, 540);
    renderer->lost = true;
    REQUIRE(SDL_SetWindowSize(platform->window(), 1024, 768));
    REQUIRE(SDL_SyncWindow(platform->window()));
    int ticks = 0;
    engine.run([&] { if (++ticks > 2) engine.quit(); });
    CHECK_FALSE(renderer->lost);
    CHECK(renderer->getBackbufferWidth() == 960);
    CHECK(renderer->getBackbufferHeight() == 540);
    CHECK(renderer->surfaceWidth == 1024);
    CHECK(renderer->surfaceHeight == 768);
    engine.shutdown();
    checkEngineRegistryCleared();
}

namespace {
// Real SDL queue and Engine event loop; only the GPU/audio devices are replaced.
struct U17InputHarness {
    U17ScopedSDLHint video{SDL_HINT_VIDEO_DRIVER, "dummy"};
    U17ScopedSDLHint audioDriver{SDL_HINT_AUDIO_DRIVER, "dummy"};
    Caesura::Test::LifecycleProbe renderProbe, audioProbe;
    SDL3PlatformBackend* platform = nullptr;
    std::unique_ptr<Engine> engine;
    lua_State* L = nullptr;
    explicit U17InputHarness(bool fixedCanvas = false) {
        REQUIRE((SDL_WasInit(SDL_INIT_VIDEO) & SDL_INIT_VIDEO) == 0);
        EngineConfig cfg;
        cfg.width = 400; cfg.height = 200; cfg.frameLimit = 16;
        cfg.fixedCanvas = fixedCanvas;
        cfg.platform = platform = new SDL3PlatformBackend;
        cfg.render = new U17LogicalRender(renderProbe);
        cfg.audio = new Caesura::Test::AudioBackend(audioProbe);
        cfg.gpuMonitor = new TestGpuMonitor;
        engine = std::make_unique<Engine>(std::move(cfg));
        REQUIRE(engine->init());
        REQUIRE(std::strcmp(SDL_GetCurrentVideoDriver(), "dummy") == 0);
        L = engine->lua().state();
        REQUIRE(luaL_dostring(L,
            "clicks=0; rights=0; updates=0; "
            "function _KAG_onClick() clicks=clicks+1; cx=_GAME_MOUSE_X; cy=_GAME_MOUSE_Y end; "
            "function _KAG_onRightClick() rights=rights+1 end; "
            "function engine_update() updates=updates+1 end") == LUA_OK);
        SDL_FlushEvents(SDL_EVENT_WINDOW_FIRST, SDL_EVENT_WINDOW_LAST);
        SDL_FlushEvents(SDL_EVENT_MOUSE_MOTION, SDL_EVENT_MOUSE_WHEEL);
        SDL_FlushEvents(SDL_EVENT_FINGER_DOWN, SDL_EVENT_FINGER_CANCELED);
    }
    ~U17InputHarness() { engine->shutdown(); }
    static void holdThroughLongPress() {
        // Observe the same elapsed clock as Engine::pumpGestures. A host
        // sleep alone need not advance SDL's clock by the requested time.
        const auto start = SDL_GetTicks();
        constexpr auto hold = Uint64(GestureDetector::kLongPressMs + 25);
        SDL_DelayPrecise(SDL_MS_TO_NS(hold));
        REQUIRE(SDL_GetTicks() - start >= Uint64(GestureDetector::kLongPressMs));
    }
    double number(const char* key) {
        lua_getglobal(L, key); const auto result = lua_tonumber(L, -1); lua_pop(L, 1); return result;
    }
    void finger(Uint32 type, SDL_TouchID touch, SDL_FingerID id, float x=.25f, float y=.5f) {
        SDL_Event event{}; event.type = type;
        event.tfinger.windowID = SDL_GetWindowID(platform->window());
        event.tfinger.touchID = touch; event.tfinger.fingerID = id;
        event.tfinger.x=x; event.tfinger.y=y;
        REQUIRE(SDL_PushEvent(&event));
    }
    void mouse(SDL_MouseID which=0) {
        SDL_Event event{}; event.type=SDL_EVENT_MOUSE_BUTTON_DOWN;
        event.button.windowID=SDL_GetWindowID(platform->window());
        event.button.which=which; event.button.button=SDL_BUTTON_LEFT;
        event.button.down=true; event.button.x=100; event.button.y=100;
        REQUIRE(SDL_PushEvent(&event));
    }
    void windowEvent(Uint32 type, SDL_WindowID id=0) {
        SDL_Event event{}; event.type=type;
        event.window.windowID = id ? id : SDL_GetWindowID(platform->window());
        REQUIRE(SDL_PushEvent(&event));
    }
};
}

TEST_CASE("Studio player stops on SDL quit and owned window close before further input") {
    U17InputHarness h;
    const auto window = SDL_GetWindowID(h.platform->window());
    bool globalQuit = false;
    SUBCASE("application quit") { globalQuit = true; }
    SUBCASE("own window close") {}
    int ticks = 0;
    h.engine->run([&] {
        switch (++ticks) {
        case 1:
            h.windowEvent(SDL_EVENT_WINDOW_CLOSE_REQUESTED, window + 1);
            h.mouse();
            break;
        case 2:
            CHECK(h.number("clicks") == 1);
            if (globalQuit) {
                SDL_Event quit{};
                quit.type = SDL_EVENT_QUIT;
                REQUIRE(SDL_PushEvent(&quit));
            } else h.windowEvent(SDL_EVENT_WINDOW_CLOSE_REQUESTED);
            h.mouse();
            break;
        default: h.engine->quit();
        }
    });
    CHECK(ticks == 2);
    CHECK(h.number("clicks") == 1);
    CHECK(h.number("updates") == 1);
}

TEST_CASE("Apple player: a mouse drag must start inside the fixed canvas") {
    U17InputHarness h(true);
    REQUIRE(SDL_SetWindowSize(h.platform->window(), 400, 300));
    REQUIRE(SDL_SyncWindow(h.platform->window()));
    const auto window = SDL_GetWindowID(h.platform->window());
    auto button = [&](Uint32 type, float y) {
        SDL_Event event{};
        event.type = type;
        event.button.windowID = window;
        event.button.button = SDL_BUTTON_LEFT;
        event.button.down = type == SDL_EVENT_MOUSE_BUTTON_DOWN;
        event.button.x = 200; event.button.y = y;
        REQUIRE(SDL_PushEvent(&event));
    };
    auto drag = [&](float y) {
        SDL_Event event{};
        event.type = SDL_EVENT_MOUSE_MOTION;
        event.motion.windowID = window;
        event.motion.state = SDL_BUTTON_LMASK;
        event.motion.x = 200; event.motion.y = y;
        REQUIRE(SDL_PushEvent(&event));
    };
    auto held = [&] {
        lua_getglobal(h.L, "_GAME_MOUSE_DOWN");
        const bool down = lua_toboolean(h.L, -1);
        lua_pop(h.L, 1);
        return down;
    };
    int tick = 0;
    h.engine->run([&] {
        switch (++tick) {
        case 1: button(SDL_EVENT_MOUSE_BUTTON_DOWN, 20); drag(100); break;
        case 2:
            CHECK_FALSE(held()); CHECK(h.number("clicks") == 0);
            button(SDL_EVENT_MOUSE_BUTTON_UP, 100); break;
        case 3: button(SDL_EVENT_MOUSE_BUTTON_DOWN, 100); drag(20); break;
        case 4:
            CHECK(held()); CHECK(h.number("clicks") == 1);
            button(SDL_EVENT_MOUSE_BUTTON_UP, 20); break;
        case 5: CHECK_FALSE(held()); h.engine->quit(); break;
        }
    });
    CHECK(tick == 5);
}

TEST_CASE("Apple player: orientation follows the display event rather than display zero") {
    U17InputHarness h;
    REQUIRE(luaL_dostring(h.L,
        "function onOrientationChanged(name) orientation_name=name end") == LUA_OK);
    SDL_Event change{};
    change.type = SDL_EVENT_DISPLAY_ORIENTATION;
    change.display.displayID = SDL_GetDisplayForWindow(h.platform->window());
    change.display.data1 = SDL_ORIENTATION_LANDSCAPE_FLIPPED;
    REQUIRE(SDL_PushEvent(&change));
    lua_getglobal(h.L, "orientation_name");
    REQUIRE(lua_isstring(h.L, -1));
    CHECK(std::string(lua_tostring(h.L, -1)) == "landscape_flipped");
    lua_pop(h.L, 1);
}

TEST_CASE("U17 SDL route: full touch identifiers retain a short tap until release") {
    U17InputHarness h;
    constexpr SDL_TouchID device = (SDL_TouchID(1) << 42) + 13;
    constexpr SDL_FingerID finger = (SDL_FingerID(1) << 41) + 79;
    int tick=0;
    h.engine->run([&] {
        switch (++tick) {
        case 1: h.finger(SDL_EVENT_FINGER_DOWN, device, finger); break;
        case 2:
            CHECK(h.number("clicks") == 0);
            CHECK(BackendRegistry::instance().getMobileAdapter()->activeTouchCount() == 1);
            h.finger(SDL_EVENT_FINGER_UP, device, finger, .275f, .5f); break;
        case 3:
            CHECK(h.number("clicks") == 1); CHECK(h.number("cx") == doctest::Approx(55));
            CHECK(h.number("cy") == doctest::Approx(50));
            CHECK(BackendRegistry::instance().getMobileAdapter()->activeTouchCount() == 0);
            h.engine->quit(); break;
        }
    });
}

TEST_CASE("U17 SDL route: equal finger IDs from different devices cannot collapse into a tap") {
    U17InputHarness h;
    int tick=0;
    h.engine->run([&] {
        switch (++tick) {
        case 1:
            h.finger(SDL_EVENT_FINGER_DOWN, 3, 0); h.finger(SDL_EVENT_FINGER_DOWN, 4, 0); break;
        case 2:
            CHECK(h.number("clicks") == 0);
            CHECK(BackendRegistry::instance().getMobileAdapter()->activeTouchCount() == 2);
            h.finger(SDL_EVENT_FINGER_CANCELED, 9, 0); // Unknown device cannot cancel either owner.
            break;
        case 3:
            CHECK(BackendRegistry::instance().getMobileAdapter()->activeTouchCount() == 2);
            h.finger(SDL_EVENT_FINGER_UP, 3, 0); h.finger(SDL_EVENT_FINGER_UP, 4, 0); break;
        case 4:
            CHECK(h.number("clicks") == 0); CHECK(h.number("rights") == 1);
            CHECK(BackendRegistry::instance().getMobileAdapter()->activeTouchCount() == 0);
            h.engine->quit(); break;
        }
    });
}

TEST_CASE("U17 SDL route: canceled contact and automatic touch mouse never advance KAG") {
    U17InputHarness h;
    int tick=0;
    h.engine->run([&] {
        switch (++tick) {
        case 1:
            h.finger(SDL_EVENT_FINGER_DOWN, 3, 0);
            h.finger(SDL_EVENT_FINGER_CANCELED, 3, 0);
            h.mouse(SDL_TOUCH_MOUSEID); break;
        case 2:
            CHECK(h.number("clicks") == 0);
            CHECK(BackendRegistry::instance().getMobileAdapter()->activeTouchCount() == 0);
            h.finger(SDL_EVENT_FINGER_UP, 3, 0);
            h.finger(SDL_EVENT_FINGER_DOWN, 3, 0); h.finger(SDL_EVENT_FINGER_UP, 3, 0); break;
        case 3: CHECK(h.number("clicks") == 1); h.engine->quit(); break;
        }
    });
}

TEST_CASE("U17 SDL route: elapsed long press is classified before its queued release") {
    U17InputHarness h;
    int tick=0;
    h.engine->run([&] {
        switch (++tick) {
        case 1: h.finger(SDL_EVENT_FINGER_DOWN, 3, 0); break;
        case 2:
            CHECK(h.number("clicks") == 0);
            // Exercise the real duration clock, with a margin above the specified
            // threshold. This is a timed gesture, not an async race assumption.
            h.holdThroughLongPress();
            h.finger(SDL_EVENT_FINGER_UP, 3, 0); break;
        case 3:
            CHECK(h.number("clicks") == 0); CHECK(h.number("rights") == 1);
            h.engine->quit(); break;
        }
    });
}

TEST_CASE("U17 SDL route: focus round trip invalidates the accepted click and held pointer") {
    U17InputHarness h;
    bool changed=false;
    h.engine->input().registerKAGCallback([&](const SDL_Event& e) {
        if (e.type == SDL_EVENT_MOUSE_BUTTON_DOWN && !changed) {
            changed=true;
            h.engine->input().setFocus(InputFocus::GAME);
            h.engine->input().setFocus(InputFocus::KAG);
        }
    });
    int tick=0;
    h.engine->run([&] {
        switch (++tick) {
        case 1: h.mouse(); break;
        case 2:
            CHECK(changed); CHECK(h.number("clicks") == 0);
            lua_getglobal(h.L, "_GAME_MOUSE_DOWN"); CHECK_FALSE(lua_toboolean(h.L,-1)); lua_pop(h.L,1);
            h.mouse(); break;
        case 3: CHECK(h.number("clicks") == 1); h.engine->quit(); break;
        }
    });
}

TEST_CASE("U17 SDL route: window loss and lifecycle reasons pause updates without replaying inputs") {
    U17InputHarness h;
    int tick=0; double pausedUpdates=0;
    h.engine->run([&] {
        switch (++tick) {
        case 1:
            h.windowEvent(SDL_EVENT_WINDOW_FOCUS_LOST, SDL_GetWindowID(h.platform->window())+100);
            break; // Foreign window is irrelevant.
        case 2:
            CHECK(h.number("updates") == 1);
            pausedUpdates=h.number("updates");
            h.mouse(); h.windowEvent(SDL_EVENT_WINDOW_FOCUS_LOST); break;
        case 3:
            CHECK(h.number("updates") == pausedUpdates); CHECK(h.number("clicks") == 0);
            CHECK(h.audioProbe.audioSuspendCalls == 1);
            h.engine->onLifecycleEvent(LifecycleEvent::Pause);
            h.engine->onLifecycleEvent(LifecycleEvent::Background);
            h.windowEvent(SDL_EVENT_WINDOW_FOCUS_GAINED); break;
        case 4:
            CHECK(h.number("updates") == pausedUpdates);
            CHECK(h.audioProbe.audioResumeCalls == 0);
            h.engine->onLifecycleEvent(LifecycleEvent::Resume); break;
        case 5:
            CHECK(h.number("updates") == pausedUpdates);
            h.engine->onLifecycleEvent(LifecycleEvent::Foreground); break;
        case 6:
            CHECK(h.number("updates") == pausedUpdates+1); CHECK(h.number("clicks") == 0);
            CHECK(h.audioProbe.audioResumeCalls == 1);
            h.engine->onAudioFocusEvent(AudioFocusEvent::FocusLost); break;
        case 7:
            CHECK(h.number("updates") == pausedUpdates+2); // Audio focus alone leaves game logic running.
            h.engine->onAudioFocusEvent(AudioFocusEvent::FocusGained);
            h.engine->quit(); break;
        }
    });
}

TEST_CASE("U17 SDL route: GAME preserves immediate touch drag and raw contact delivery") {
    U17InputHarness h;
    h.engine->input().setFocus(InputFocus::GAME);
    int rawDown=0, rawMove=0, rawUp=0, mouseDown=0, mouseMove=0, mouseUp=0;
    h.engine->input().registerGameCallback([&](const SDL_Event& event) {
        if (event.type == SDL_EVENT_FINGER_DOWN) ++rawDown;
        if (event.type == SDL_EVENT_FINGER_MOTION) ++rawMove;
        if (event.type == SDL_EVENT_FINGER_UP) ++rawUp;
        if (event.type == SDL_EVENT_MOUSE_BUTTON_DOWN) ++mouseDown;
        if (event.type == SDL_EVENT_MOUSE_MOTION) {
            ++mouseMove; CHECK((event.motion.state & SDL_BUTTON_LMASK) != 0);
        }
        if (event.type == SDL_EVENT_MOUSE_BUTTON_UP) ++mouseUp;
    });
    int tick=0;
    h.engine->run([&] {
        switch (++tick) {
        case 1: h.finger(SDL_EVENT_FINGER_DOWN, 3, (SDL_FingerID(1)<<39)+100); break;
        case 2:
            CHECK(mouseDown == 1); CHECK(rawDown == 1); CHECK(h.number("clicks") == 0);
            h.finger(SDL_EVENT_FINGER_MOTION, 3, (SDL_FingerID(1)<<39)+100, .5f, .5f); break;
        case 3:
            CHECK(mouseMove == 1); CHECK(rawMove == 1);
            lua_getglobal(h.L,"_GAME_MOUSE_DOWN"); CHECK(lua_toboolean(h.L,-1)); lua_pop(h.L,1);
            h.finger(SDL_EVENT_FINGER_UP, 3, (SDL_FingerID(1)<<39)+100, .5f, .5f); break;
        case 4:
            CHECK(mouseUp == 1); CHECK(rawUp == 1); CHECK(h.number("clicks") == 0);
            h.engine->input().setFocus(InputFocus::KAG);
            h.finger(SDL_EVENT_FINGER_DOWN, 3, 0); h.finger(SDL_EVENT_FINGER_UP, 3, 0); break;
        case 5: CHECK(h.number("clicks") == 1); h.engine->quit(); break;
        }
    });
}

TEST_CASE("U17 SDL route: text and shortcut callbacks follow KAG focus and window ownership") {
    U17InputHarness h;
    REQUIRE(h.platform->startTextInput());
    REQUIRE(luaL_dostring(h.L,
        "texts=0; edits=0; keys=0; shortcuts=0; wheels=0; "
        "function _KAG_onTextInput(t) texts=texts+1; committed=t end; "
        "function _KAG_onTextEditing(t,s,n) edits=edits+1; composed=t; cs=s; cn=n end; "
        "function _KAG_onKeyDown() keys=keys+1 end; "
        "function _KAG_onCtrlDown() shortcuts=shortcuts+1 end; "
        "function _KAG_onKeySpace() shortcuts=shortcuts+1 end; "
        "function _KAG_onKeyPageUp() shortcuts=shortcuts+1 end; "
        "function _KAG_onMouseWheel() wheels=wheels+1; wheel_y=_KAG_MOUSE_WHEEL_Y end") == LUA_OK);
    const auto send = [&](SDL_WindowID window) {
        SDL_Event event{};
        event.type=SDL_EVENT_TEXT_EDITING; event.edit.windowID=window;
        event.edit.text="漢字"; event.edit.start=1; event.edit.length=1;
        REQUIRE(SDL_PushEvent(&event));
        event={}; event.type=SDL_EVENT_TEXT_INPUT; event.text.windowID=window;
        event.text.text="名字"; REQUIRE(SDL_PushEvent(&event));
        event={}; event.type=SDL_EVENT_MOUSE_WHEEL; event.wheel.windowID=window;
        event.wheel.y=-2.0f; REQUIRE(SDL_PushEvent(&event));
        for (const auto key : {SDLK_BACKSPACE, SDLK_RETURN, SDLK_ESCAPE, SDLK_LCTRL, SDLK_SPACE, SDLK_PAGEUP}) {
            event={}; event.type=SDL_EVENT_KEY_DOWN; event.key.windowID=window;
            event.key.key=key; event.key.down=true; REQUIRE(SDL_PushEvent(&event));
        }
    };
    const auto checkCounts = [&](int expected) {
        CHECK(h.number("texts") == expected); CHECK(h.number("edits") == expected);
        CHECK(h.number("keys") == 3*expected); CHECK(h.number("shortcuts") == 3*expected);
        CHECK(h.number("wheels") == expected); CHECK(h.number("wheel_y") == -2.0);
    };
    int tick=0;
    h.engine->run([&] {
        switch (++tick) {
        case 1: send(SDL_GetWindowID(h.platform->window())); break;
        case 2:
            checkCounts(1);
            CHECK(h.number("cs") == 1); CHECK(h.number("cn") == 1);
            REQUIRE(luaL_dostring(h.L,"assert(committed=='名字' and composed=='漢字')") == LUA_OK);
            h.engine->input().setFocus(InputFocus::GAME);
            send(SDL_GetWindowID(h.platform->window())); break;
        case 3:
            checkCounts(1);
            h.engine->input().setFocus(InputFocus::KAG);
            send(SDL_GetWindowID(h.platform->window())+100); break;
        case 4:
            checkCounts(1);
            send(SDL_GetWindowID(h.platform->window())); break;
        case 5: checkCounts(2); h.platform->stopTextInput(); h.engine->quit(); break;
        }
    });
}

TEST_CASE("U17 IME command: SDL composition keys do not prematurely finish the real input command") {
    bool cancel=false;
    SUBCASE("composition commit then independent form commit") { cancel=false; }
    SUBCASE("composition cancel then independent form cancel") { cancel=true; }
    U17InputHarness h;
    // This fixture owns a real SDL window/event route, not a bgfx renderer.
    // Record only logical UI allocations; platform calls forward unchanged to
    // the real DevCore C functions. Do not make production tolerate no font.
    REQUIRE(luaL_dostring(h.L, R"lua(
        u17_visual={textures={},viewports={},next=1000,allocations=0,releases=0}
        local prior=rawget(_G,'_CAESURA_BACKEND')
        u17_visual.restore=function() _CAESURA_BACKEND=prior end
        assert(debug.getinfo(DevCore.set_text_input_rect,'S').what=='C')
        assert(debug.getinfo(DevCore.start_text_input,'S').what=='C')
        assert(debug.getinfo(DevCore.stop_text_input,'S').what=='C')
        _CAESURA_BACKEND={
            platform=function(method,...) return assert(DevCore[method],method)(...) end,
            render=function(method,...)
                local values={...}
                if method=='create_solid_texture' or method=='create_viewport' then
                    if method=='create_solid_texture' then
                        assert(#values==4)
                        for _,v in ipairs(values) do assert(type(v)=='number' and v>=0 and v<=255 and v%1==0) end
                    else assert(#values==2 and values[1]>=1 and values[2]>=1) end
                    u17_visual.next=u17_visual.next+1
                    local owned=method=='create_solid_texture' and u17_visual.textures or u17_visual.viewports
                    owned[u17_visual.next]=values;u17_visual.allocations=u17_visual.allocations+1
                    return u17_visual.next
                elseif method=='destroy_texture' or method=='destroy_viewport' then
                    local owned=method=='destroy_texture' and u17_visual.textures or u17_visual.viewports
                    assert(owned[values[1]],'unknown or double UI release')
                    owned[values[1]]=nil;u17_visual.releases=u17_visual.releases+1;return true
                end
                error('Unexpected U17 graphics operation: '..tostring(method))
            end,
        }
        local font=assert(Restore.capture_font())
        assert(font.version==1 and font.active and font.font==0 and font.path=='' and font.size==16, 'fixture must provide a complete valid Small bitmap description')
    )lua") == LUA_OK);
    const int startResult = luaL_dostring(h.L,
        "package.path='scripts/?.lua;scripts/?/init.lua;'..package.path; "
        "ime_ctx={f={name='unchanged'},sf={},tf={},mp={},_session_active=true}; "
        "ime_co=coroutine.create(function() require('kag.commands.text').input(ime_ctx, "
        "{name='f.name',default='初',maxlen=4,btn_cancel='Cancel'}) end); "
        "local ok,err=coroutine.resume(ime_co); assert(ok,err); assert(ime_ctx._inputMode)");
    INFO("input startup: " << (startResult == LUA_OK ? "ok" : lua_tostring(h.L,-1)));
    if (startResult != LUA_OK) std::fprintf(stderr,"U17 input startup error: %s\n", lua_tostring(h.L,-1));
    REQUIRE(startResult == LUA_OK);
    REQUIRE(h.platform->isTextInputActive());
    const auto key = [&](SDL_Keycode code) {
        SDL_Event event{}; event.type=SDL_EVENT_KEY_DOWN;
        event.key.windowID=SDL_GetWindowID(h.platform->window());
        event.key.key=code; event.key.down=true; REQUIRE(SDL_PushEvent(&event));
    };
    int tick=0;
    h.engine->run([&] {
        switch (++tick) {
        case 1: {
            SDL_Event event{}; event.type=SDL_EVENT_TEXT_EDITING;
            event.edit.windowID=SDL_GetWindowID(h.platform->window());
            event.edit.text="候选"; event.edit.start=0; event.edit.length=2;
            REQUIRE(SDL_PushEvent(&event)); key(cancel ? SDLK_ESCAPE : SDLK_RETURN); break;
        }
        case 2: {
            CHECK(luaL_dostring(h.L,"assert(ime_ctx._inputMode and ime_ctx.waiting_input and ime_ctx.f.name=='unchanged')") == LUA_OK);
            if (lua_gettop(h.L) > 0) lua_settop(h.L,0);
            CHECK(h.platform->isTextInputActive());
            if (!cancel) {
                SDL_Event event{}; event.type=SDL_EVENT_TEXT_INPUT;
                event.text.windowID=SDL_GetWindowID(h.platform->window());
                event.text.text="中文"; REQUIRE(SDL_PushEvent(&event));
            }
            key(cancel ? SDLK_ESCAPE : SDLK_RETURN); break;
        }
        case 3:
            CHECK(luaL_dostring(h.L, cancel
                ? "assert(not ime_ctx._inputMode and not ime_ctx.waiting_input and ime_ctx.f.name=='unchanged')"
                : "assert(not ime_ctx._inputMode and not ime_ctx.waiting_input and ime_ctx.f.name=='初中文')") == LUA_OK);
            if (lua_gettop(h.L) > 0) lua_settop(h.L,0);
            CHECK_FALSE(h.platform->isTextInputActive());
            REQUIRE(luaL_dostring(h.L,"assert(coroutine.resume(ime_co)); assert(coroutine.status(ime_co)=='dead')") == LUA_OK);
            CHECK(luaL_dostring(h.L,
                "assert(next(u17_visual.textures)==nil and next(u17_visual.viewports)==nil); "
                "assert(u17_visual.allocations==2 and u17_visual.releases==2); "
                "local font=assert(Restore.capture_font()); assert(font.version==1 and font.active and font.font==0 and font.path=='' and font.size==16); "
                "u17_visual.restore()") == LUA_OK);
            h.engine->quit(); break;
        }
    });
}

TEST_CASE("U17 review regression: Android transient focus loss and gain resume their own reason") {
    Caesura::Test::LifecycleProbe audio;
    EngineConfig cfg; cfg.headless=true;
    cfg.audio=new Caesura::Test::AudioBackend(audio);
    Engine engine(std::move(cfg)); REQUIRE(engine.init());
    auto* service=BackendRegistry::instance().getAudioFocusService(); REQUIRE(service);
    int cycles=0;
    for (const int lost : {-1,-2,-3}) {
        service->post(audioFocusEventForAndroidChange(lost));
        CHECK(audio.audioSuspendCalls == cycles+1);
        service->post(audioFocusEventForAndroidChange(1));
        ++cycles;
        CHECK(audio.audioResumeCalls == cycles);
        CHECK(service->currentState() == AudioFocusState::Normal);
    }
    service->post(AudioFocusEvent::InterruptionBegin);
    service->post(audioFocusEventForAndroidChange(-2));
    service->post(audioFocusEventForAndroidChange(1));
    CHECK(audio.audioResumeCalls == cycles);
    CHECK(service->currentState() == AudioFocusState::Interrupted);
    service->post(AudioFocusEvent::InterruptionEnd);
    CHECK(audio.audioResumeCalls == cycles+1);
    engine.shutdown();
}

TEST_CASE("U17 review regression: GAME receives balancing release during lifecycle cancellation") {
    U17InputHarness h;
    h.engine->input().setFocus(InputFocus::GAME);
    int downs=0, ups=0; bool held=false;
    h.engine->input().registerGameCallback([&](const SDL_Event& event) {
        if (event.type==SDL_EVENT_MOUSE_BUTTON_DOWN) { ++downs; held=true; }
        if (event.type==SDL_EVENT_MOUSE_BUTTON_UP) { ++ups; held=false; }
    });
    int tick=0;
    h.engine->run([&] {
        switch(++tick) {
        case 1: h.finger(SDL_EVENT_FINGER_DOWN, 3, 7); break;
        case 2:
            CHECK(downs==1); CHECK(held);
            h.engine->onLifecycleEvent(LifecycleEvent::Pause);
            CHECK(ups==1); CHECK_FALSE(held);
            h.finger(SDL_EVENT_FINGER_DOWN, 3, 8); break; // Background input is still blocked.
        case 3:
            CHECK(downs==1);
            h.engine->onLifecycleEvent(LifecycleEvent::Resume);
            h.finger(SDL_EVENT_FINGER_UP, 3, 7);
            h.finger(SDL_EVENT_FINGER_DOWN, 3, 9); h.finger(SDL_EVENT_FINGER_UP, 3, 9); break;
        case 4:
            CHECK(downs==2); CHECK(ups==2); CHECK_FALSE(held); h.engine->quit(); break;
        }
    });
}

TEST_CASE("U17 review regression: multi-contact hold never decays to one-finger long press") {
    int fingers=2;
    SUBCASE("two contact hold") { fingers=2; }
    SUBCASE("three contact hold") { fingers=3; }
    U17InputHarness h;
    REQUIRE(luaL_dostring(h.L,"skips=0; function _KAG_onCtrlDown() skips=skips+1 end") == LUA_OK);
    int tick=0;
    h.engine->run([&] {
        switch(++tick) {
        case 1:
            for(int i=0;i<fingers;++i) h.finger(SDL_EVENT_FINGER_DOWN, 3, i, .2f+.1f*i, .5f);
            break;
        case 2:
            h.holdThroughLongPress();
            for(int i=0;i<fingers;++i) h.finger(SDL_EVENT_FINGER_UP, 3, i, .2f+.1f*i, .5f);
            break;
        case 3:
            CHECK(h.number("clicks")==0); CHECK(h.number("rights")==0);
            CHECK(h.number("skips")== (fingers==3 ? 1 : 0));
            h.finger(SDL_EVENT_FINGER_DOWN, 3, 0); h.finger(SDL_EVENT_FINGER_UP, 3, 0); break;
        case 4: CHECK(h.number("clicks")==1); h.engine->quit(); break;
        }
    });
}

TEST_CASE("U17 review reentry: GAME release callback resume cannot publish a stale lifecycle pause") {
    U17InputHarness h;
    h.engine->input().setFocus(InputFocus::GAME);
    REQUIRE(luaL_dostring(h.L,"pauses=0; resumes=0; function onPause() pauses=pauses+1 end; function onResume() resumes=resumes+1 end") == LUA_OK);
    int releases=0;
    h.engine->input().registerGameCallback([&](const SDL_Event& event) {
        if(event.type==SDL_EVENT_MOUSE_BUTTON_UP) {
            ++releases;
            h.engine->onLifecycleEvent(LifecycleEvent::Resume);
        }
    });
    int tick=0;
    h.engine->run([&] {
        switch(++tick) {
        case 1: h.finger(SDL_EVENT_FINGER_DOWN, 3, 0); break;
        case 2:
            h.engine->onLifecycleEvent(LifecycleEvent::Pause);
            CHECK(releases==1);
            CHECK_FALSE(BackendRegistry::instance().getMobileAdapter()->isPaused());
            CHECK(h.number("pauses")==0); CHECK(h.number("resumes")==0);
            CHECK(h.audioProbe.audioSuspendCalls==0); CHECK(h.audioProbe.audioResumeCalls==0);
            break;
        case 3:
            CHECK(h.number("updates")==2);
            h.engine->onLifecycleEvent(LifecycleEvent::Pause);
            CHECK(h.number("pauses")==1);
            h.engine->onLifecycleEvent(LifecycleEvent::Resume);
            CHECK(h.number("resumes")==1);
            CHECK_FALSE(BackendRegistry::instance().getMobileAdapter()->isPaused());
            h.engine->quit(); break;
        }
    });
}

// Real SoLoud NULLDRIVER mix, no window/GPU/output-device or speaker evidence.

namespace {
constexpr unsigned u17MixRate = 48000;
constexpr unsigned u17MixChannels = 2;
constexpr unsigned u17MixBlock = 1024;
constexpr unsigned u17MixFrameLimit = 640;

// Observation only: each override forwards exactly once to the real backend.
// The Lua KAG.play_voice binding intentionally returns bool, not a voice handle.
// Record the actual handle here without adding a production getter or replacing
// KAGBinding, the mixer, culling, or Engine's completion consumer.
class U17ObservedManualMix final : public SoLoudAudioEngine {
public:
    U17ObservedManualMix() : SoLoudAudioEngine(OutputMode::ManualMix) {}
    unsigned int playVoice(const std::string& path) override {
        const auto handle = SoLoudAudioEngine::playVoice(path);
        lastVoice = handle;
        if (handle != 0) ++successfulPlays;
        return handle;
    }
    void stopVoice() override {
        ++voiceStops;
        SoLoudAudioEngine::stopVoice();
    }
    unsigned int consumeVoiceCompletions() override {
        const auto result = SoLoudAudioEngine::consumeVoiceCompletions();
        consumedNaturalCompletions += result;
        return result;
    }
    unsigned lastVoice = 0, successfulPlays = 0, voiceStops = 0;
    unsigned consumedNaturalCompletions = 0;
};

void u17MixLua(Engine& engine, const char* code) {
    auto& vm = engine.lua();
    vm.resetInstructionBudget();
    lua_State* state = vm.state();
    REQUIRE(state != nullptr);
    const int top = lua_gettop(state);
    const int status = luaL_dostring(state, code);
    std::string error;
    if (status != LUA_OK) {
        const char* message = lua_tostring(state, -1);
        error = message ? message : "non-string Lua error";
    }
    lua_settop(state, top);
    INFO(error);
    REQUIRE(status == LUA_OK);
}

lua_Integer u17MixInteger(lua_State* state, const char* name) {
    lua_getglobal(state, name);
    const bool integer = lua_isinteger(state, -1);
    const lua_Integer value = lua_tointeger(state, -1);
    lua_pop(state, 1);
    INFO(name);
    REQUIRE(integer);
    return value;
}

struct U17PcmObservation {
    unsigned blocks = 0;
    double energy = 0, peak = 0, maxPositionDrift = 0;
    bool finite = true, handleAlive = true, runnerHeld = true;
    void add(const std::array<float, u17MixBlock * u17MixChannels>& samples) {
        ++blocks;
        for (float sample : samples) {
            finite = finite && std::isfinite(sample);
            energy += double(sample) * sample;
            peak = (std::max)(peak, double(std::abs(sample)));
        }
    }
    void print(const char* phase) const {
        const double count = double(blocks) * u17MixBlock * u17MixChannels;
        std::printf("U17 ManualMix phase=%s frames=%u peak=%.9g rms=%.9g max_voice_position_drift=%.12g\n",
            phase, blocks * u17MixBlock, peak, count ? std::sqrt(energy / count) : 0,
            maxPositionDrift);
    }
};
} // namespace

TEST_CASE("U17 Entry: real ManualMix voice_wait and audio lifecycle (NULLDRIVER)") {
    bool explicitStop = false;
    SUBCASE("all overlapping reasons hold actual PCM and voice progress") {}
    SUBCASE("explicit stop has no completion; successor naturally completes") { explicitStop = true; }

    EngineConfig config;
    config.headless = true;
    config.frameLimit = u17MixFrameLimit;
    auto* audio = new U17ObservedManualMix;
    config.audio = audio; // Engine owns this real backend.
    Engine engine(std::move(config));
    REQUIRE(engine.init());
    auto& registry = BackendRegistry::instance();
    REQUIRE(registry.getAudioBackend() == audio); // Reject silent fallback.
    REQUIRE(registry.getAudioRestore() == audio);
    auto* lifecycle = registry.getLifecycleService();
    auto* focus = registry.getAudioFocusService();
    REQUIRE(lifecycle != nullptr);
    REQUIRE(focus != nullptr);
    REQUIRE(audio->soloud().getBackendId() == SoLoud::Soloud::NULLDRIVER);
    REQUIRE(audio->soloud().getBackendString() != nullptr);
    REQUIRE(audio->soloud().getBackendSamplerate() == u17MixRate);
    REQUIRE(audio->soloud().getBackendChannels() == u17MixChannels);
    std::printf("U17 ManualMix host=Engine audio_backend_id=%u audio_backend=%s rate=%u channels=%u block=%u headless=1 speaker_evidence=0\n",
        audio->soloud().getBackendId(), audio->soloud().getBackendString(),
        audio->soloud().getBackendSamplerate(), audio->soloud().getBackendChannels(), u17MixBlock);
    audio->setGlobalVolume(1);
    audio->setBusVolume("voice", 1);
    u17MixLua(engine, R"lua(
        package.path = 'scripts/?.lua;scripts/?/init.lua;' .. package.path
        local runner = require('kag_runner')
        u17_done, u17_beyond, u17_waiting, u17_updates = 0, 0, 0, 0
        u17_completions, u17_pause_callbacks, u17_resume_callbacks = 0, 0, 0
        function _onVoiceComplete() u17_completions = u17_completions + 1 end
        function onPause() u17_pause_callbacks = u17_pause_callbacks + 1 end
        function onResume() u17_resume_callbacks = u17_resume_callbacks + 1 end
        function u17_start_voice(replace)
            assert(runner.start('assets/script/tests/u17_voice_wait_manualmix.ks', {replace=replace}))
            local ctx = assert(runner.get_ctx())
            assert(ctx.f.u17_entered == 1 and ctx.f.u17_done == nil)
            ctx.auto_mode, ctx.skip_mode = false, nil
            u17_done, u17_beyond, u17_waiting = 0, 0, 0
            -- Session creation must precede play: session cleanup can stop audio.
            assert(KAG.play_voice('assets/voice/line01.wav'))
        end
        function engine_update(dt)
            u17_updates = u17_updates + 1
            runner.update(dt) -- Actual Engine callback; no test-side wait loop.
            local ctx = runner.get_ctx()
            u17_done = ctx and ctx.f.u17_done or 0
            u17_beyond = ctx and ctx.f.u17_beyond_page or 0
            u17_waiting = ctx and ctx.waiting_input and 1 or 0
        end
        u17_start_voice(false)
    )lua");
    lua_State* state = engine.lua().state();
    const unsigned firstVoice = audio->lastVoice;
    REQUIRE(firstVoice != 0);
    REQUIRE(audio->soloud().isValidVoiceHandle(firstVoice));
    REQUIRE(audio->isVoicePlaying());
    const unsigned initialStops = audio->voiceStops;

    unsigned ticks = 0, nativeEndTick = 0, doneTick = 0, heldAfterDone = 0;
    double pausedPosition = 0, resumedPosition = 0;
    bool stopHadNoCompletion = true, stoppedWaitReleased = false, oldHandleRetired = false;
    U17PcmObservation active, successor;
    std::array<U17PcmObservation, 4> held;
    std::array<float, u17MixBlock * u17MixChannels> samples{};

    engine.run([&] {
        ++ticks;
        if (ticks == 25) {
            CHECK(u17MixInteger(state, "u17_done") == 0);
            CHECK(u17MixInteger(state, "u17_waiting") == 1);
            REQUIRE(audio->soloud().isValidVoiceHandle(firstVoice));
            pausedPosition = audio->soloud().getStreamPosition(firstVoice);
            CHECK(pausedPosition > 0);
            if (explicitStop) {
                u17MixLua(engine, "KAG.stop_voice()");
                CHECK(audio->voiceStops == initialStops + 1);
            } else {
                lifecycle->post(LifecycleEvent::Background);
                lifecycle->post(LifecycleEvent::Pause);
                focus->post(AudioFocusEvent::FocusLost);
            }
        }
        if (!explicitStop) {
            if (ticks == 33) lifecycle->post(LifecycleEvent::Foreground);
            if (ticks == 41) lifecycle->post(LifecycleEvent::Resume);
            if (ticks == 49) {
                focus->post(AudioFocusEvent::InterruptionBegin);
                focus->post(AudioFocusEvent::FocusGained);
            }
            if (ticks == 57) focus->post(AudioFocusEvent::InterruptionEnd);
        } else {
            if (ticks >= 25 && ticks < 200) {
                stopHadNoCompletion = stopHadNoCompletion
                    && audio->consumedNaturalCompletions == 0
                    && u17MixInteger(state, "u17_completions") == 0;
            }
            if (ticks == 40) {
                stoppedWaitReleased = u17MixInteger(state, "u17_done") == 1
                    && u17MixInteger(state, "u17_waiting") == 1
                    && u17MixInteger(state, "u17_beyond") == 0;
                oldHandleRetired = !audio->soloud().isValidVoiceHandle(firstVoice);
            }
            if (ticks == 200) {
                CHECK(stopHadNoCompletion);
                CHECK(audio->consumedNaturalCompletions == 0);
                CHECK(u17MixInteger(state, "u17_completions") == 0);
                u17MixLua(engine, "u17_start_voice(true)");
                REQUIRE(audio->lastVoice != 0);
                REQUIRE(audio->lastVoice != firstVoice);
                nativeEndTick = doneTick = heldAfterDone = 0;
            }
        }

        // Only this owner-pump call advances the actual NULLDRIVER mixer.
        // Engine subsequently runs Lua, audio.update/culling and its real
        // completion delivery. Never call consumeVoiceCompletions here.
        audio->soloud().mix(samples.data(), u17MixBlock);
        if (!explicitStop && ticks >= 25 && ticks <= 56) {
            auto& phase = held[(ticks - 25) / 8];
            phase.add(samples);
            phase.maxPositionDrift = (std::max)(phase.maxPositionDrift,
                std::abs(audio->soloud().getStreamPosition(firstVoice) - pausedPosition));
            phase.handleAlive = phase.handleAlive && audio->soloud().isValidVoiceHandle(firstVoice);
            phase.runnerHeld = phase.runnerHeld && u17MixInteger(state, "u17_done") == 0
                && u17MixInteger(state, "u17_completions") == 0;
        } else active.add(samples);
        if (explicitStop && ticks >= 200) successor.add(samples);
        if (!explicitStop && ticks == 70)
            resumedPosition = audio->soloud().getStreamPosition(firstVoice);

        const bool finalVoice = !explicitStop || ticks >= 200;
        if (finalVoice && !audio->soloud().isValidVoiceHandle(audio->lastVoice) && nativeEndTick == 0)
            nativeEndTick = ticks;
        if (finalVoice && u17MixInteger(state, "u17_done") == 1) {
            if (doneTick == 0) doneTick = ticks;
            if (++heldAfterDone >= 4) engine.quit();
        }
    });

    active.print(explicitStop ? "active-and-stopped-tail" : "active-before-and-after-resume");
    CHECK(active.finite);
    CHECK(active.peak > 0.00001);
    CHECK(active.energy > 0.00000001);
    CHECK(ticks < u17MixFrameLimit);
    CHECK(nativeEndTick != 0);
    CHECK(doneTick >= nativeEndTick);
    CHECK(doneTick - nativeEndTick <= 3); // Scheduler return + following [set].
    CHECK(u17MixInteger(state, "u17_done") == 1);
    CHECK(u17MixInteger(state, "u17_waiting") == 1);
    CHECK(u17MixInteger(state, "u17_beyond") == 0);
    CHECK(u17MixInteger(state, "u17_completions") == 1);
    CHECK(audio->consumedNaturalCompletions == 1);
    CHECK_FALSE(audio->isVoicePlaying());
    if (explicitStop) {
        successor.print("successor-active");
        CHECK(successor.finite);
        CHECK(successor.peak > 0.00001);
        CHECK(successor.energy > 0.00000001);
        CHECK(stopHadNoCompletion);
        CHECK(stoppedWaitReleased);
        CHECK(oldHandleRetired);
        CHECK(audio->successfulPlays == 2);
    } else {
        const char* labels[] = {"background-pause-focus", "pause-focus", "focus-only", "interruption-only"};
        for (size_t i = 0; i < held.size(); ++i) {
            INFO(labels[i]);
            held[i].print(labels[i]);
            CHECK(held[i].blocks == 8);
            CHECK(held[i].finite);
            CHECK(held[i].peak <= 0.0000001);
            CHECK(held[i].maxPositionDrift <= 0.000000001);
            CHECK(held[i].handleAlive);
            CHECK(held[i].runnerHeld);
        }
        CHECK(resumedPosition > pausedPosition);
        CHECK(audio->successfulPlays == 1);
        CHECK(audio->voiceStops == initialStops);
        CHECK(u17MixInteger(state, "u17_pause_callbacks") == 1);
        CHECK(u17MixInteger(state, "u17_resume_callbacks") == 1);
    }
    std::printf("U17 ManualMix outcome explicit_stop=%d ticks=%u native_end_tick=%u command_done_tick=%u natural_completions=%u prefix_position=%.9g resumed_position=%.9g\n",
        int(explicitStop), ticks, nativeEndTick, doneTick, audio->consumedNaturalCompletions,
        pausedPosition, resumedPosition);
    engine.shutdown();
    checkEngineRegistryCleared();
}

TEST_CASE("U17 Entry: cached voice completions cannot cross a replaced runner owner") {
    EngineConfig cfg;
    cfg.headless = true;
    cfg.enableDebugger = true;
    auto* audio = new U17ObservedManualMix;
    cfg.audio = audio;
    Engine engine(std::move(cfg));
    REQUIRE(engine.init());
    REQUIRE(BackendRegistry::instance().getAudioBackend() == audio);
    REQUIRE(audio->soloud().getBackendId() == SoLoud::Soloud::NULLDRIVER);
    lua_State* L = engine.lua().state();
    u17MixLua(engine, R"lua(
        package.path = 'scripts/?.lua;scripts/?/init.lua;' .. package.path
        local runner = require('kag_runner')
        assert(runner.start('assets/script/tests/u17_voice_wait_manualmix.ks'))
        assert(KAG.play_voice('assets/voice/line01.wav'))
        u17_old_owner = runner.get_ctx()
        u17_old_owner.f.callbacks = 0
        function engine_update(dt) runner.update(dt) end
        function _onVoiceComplete()
            local owner = assert(runner.get_ctx())
            owner.f.callbacks = (owner.f.callbacks or 0) + 1
        end
    )lua");
    const auto finishCurrentVoice = [&] {
        std::array<float, u17MixBlock * u17MixChannels> samples{};
        REQUIRE(audio->soloud().isValidVoiceHandle(audio->lastVoice));
        for (unsigned block = 0; block < 120; ++block)
            audio->soloud().mix(samples.data(), u17MixBlock);
        REQUIRE_FALSE(audio->soloud().isValidVoiceHandle(audio->lastVoice));
    };
    auto* protocol = engine.debugProtocol();
    REQUIRE(protocol != nullptr);
    DebugProtocol::CommandSink commands;
    DebugProtocol::PauseId pause = DebugProtocol::NoPause;
    const auto callbacks = [&](const char* owner) {
        lua_getglobal(L, owner);
        REQUIRE(lua_istable(L, -1));
        lua_getfield(L, -1, "f");
        lua_getfield(L, -1, "callbacks");
        const auto count = lua_tointeger(L, -1);
        lua_pop(L, 3);
        return count;
    };
    unsigned tick = 0;
    engine.run([&] {
        ++tick;
        if (tick == 2) {
            constexpr const char* source = "local value=1\nvalue=value+1\nreturn value\n";
            protocol->setBreakpoint("u17_voice_owner_debug.lua", 2);
            lua_State* paused = lua_newthread(L);
            REQUIRE(luaL_loadbuffer(paused, source, std::strlen(source), "u17_voice_owner_debug.lua") == LUA_OK);
            int results = 0;
            REQUIRE(lua_resume(paused, L, 0, &results) == LUA_YIELD);
            pause = protocol->currentPauseId();
            commands = protocol->commandSink();
            finishCurrentVoice(); // Actual natural completion collected while paused.
        } else if (tick == 3) {
            CHECK(callbacks("u17_old_owner") == 0);
            CHECK(audio->consumedNaturalCompletions == 1); // Already consumed by Engine.
            u17MixLua(engine, R"lua(
                local runner = require('kag_runner')
                assert(runner.stop())
            )lua");
        } else if (tick == 4) {
            REQUIRE(pause != DebugProtocol::NoPause);
            REQUIRE(commands(pause, DebugProtocol::Command::Continue));
        } else if (tick == 5) {
            // A start during debugger pause is correctly rejected. The owner
            // may start B after resume, before this frame's completion drain.
            u17MixLua(engine, R"lua(
                local runner = require('kag_runner')
                assert(runner.start('assets/script/tests/u17_voice_wait_manualmix.ks'))
                assert(KAG.play_voice('assets/voice/line01.wav'))
                u17_new_owner = runner.get_ctx()
                assert(u17_new_owner ~= u17_old_owner)
                u17_new_owner.f.callbacks = 0
            )lua");
        } else if (tick == 6) {
            CHECK(callbacks("u17_new_owner") == 0);
            finishCurrentVoice(); // A legal new-owner natural completion.
        } else if (tick >= 7) {
            engine.quit();
        }
    });
    CHECK(callbacks("u17_old_owner") == 0);
    CHECK(callbacks("u17_new_owner") == 1);
    CHECK(audio->consumedNaturalCompletions == 2);
    engine.shutdown();
    checkEngineRegistryCleared();
}


namespace {
struct U27HostAudioObservation {
    int tag = 0;
    EngineHostSnapshot host, repeatedHost;
    AudioBackendSnapshot backend;
};

struct U27HostAudioObservations {
    Engine* engine = nullptr;
    std::array<U27HostAudioObservation, 16> values{};
    size_t count = 0;
    bool overflow = false;
    bool quitRequested = false;

    // Never throw a doctest assertion through a Lua C frame. Copy fixed-size
    // public observations here, then check them after the protected Lua call.
    static int capture(lua_State* state) {
        auto& self = *static_cast<U27HostAudioObservations*>(
            lua_touserdata(state, lua_upvalueindex(1)));
        if (self.count == self.values.size()) {
            self.overflow = true;
            return 0;
        }
        auto& value = self.values[self.count++];
        value.tag = static_cast<int>(lua_tointeger(state, 1));
        value.host = self.engine->getHostSnapshot();
        value.repeatedHost = self.engine->getHostSnapshot();
        if (auto* backend = BackendRegistry::instance().getAudioBackend())
            value.backend = backend->getSnapshot();
        return 0;
    }

    static int requestQuit(lua_State* state) {
        auto& self = *static_cast<U27HostAudioObservations*>(
            lua_touserdata(state, lua_upvalueindex(1)));
        self.quitRequested = true;
        self.engine->quit(); // Only request exit; never destroy the live Lua VM.
        return 0;
    }
};

void u27CheckHostAudio(const EngineHostSnapshot& value, uint64_t pending,
                     uint64_t active, uint64_t ownerRefs) {
    CHECK(value.supported);
    CHECK(value.audioCompletionTrackingSupported);
    CHECK(value.audioCompletionsPending == pending);
    CHECK(value.audioCompletionsActive == active);
    CHECK(value.audioCompletionOwnerRefs == ownerRefs);
}

void u27CheckVoiceDispatch(const U27HostAudioObservation& value, int tag,
                          uint64_t pending) {
    CHECK(value.tag == tag);
    u27CheckHostAudio(value.host, pending, 1, 1);
    u27CheckHostAudio(value.repeatedHost, pending, 1, 1);
    CHECK(value.backend.supported);
    CHECK(value.backend.running);
    CHECK(value.backend.outputMode == AudioOutputMode::ManualMix);
    CHECK(value.backend.voiceCompletionsPending == 0);
}

struct U27HostAudioFixture {
    U17ObservedManualMix* audio;
    // Engine is destroyed before this log; Lua closures cannot outlive it.
    U27HostAudioObservations observations;
    Engine engine;
    std::array<unsigned, 2> voices{};
    unsigned voiceCount = 0;
    DebugProtocol::CommandSink commands;
    DebugProtocol::PauseId pause = DebugProtocol::NoPause;

    static EngineConfig configuration(U17ObservedManualMix* audio) {
        EngineConfig cfg;
        cfg.headless = true;
        cfg.enableDebugger = true;
        cfg.frameLimit = 32; // Fixed finite safety limit, never a sleep/retry.
        cfg.audio = audio;
        return cfg;
    }

    U27HostAudioFixture()
        : audio(new U17ObservedManualMix), engine(configuration(audio)) {
        observations.engine = &engine;
    }

    void init() {
        REQUIRE(engine.init());
        REQUIRE(BackendRegistry::instance().getAudioBackend() == audio);
        REQUIRE(audio->soloud().getBackendId() == SoLoud::Soloud::NULLDRIVER);
        REQUIRE(audio->soloud().getBackendSamplerate() == u17MixRate);
        REQUIRE(audio->soloud().getBackendChannels() == u17MixChannels);
        REQUIRE(audio->getSnapshot().supported);
        REQUIRE(audio->getSnapshot().outputMode == AudioOutputMode::ManualMix);
        auto* state = engine.lua().state();
        REQUIRE(state != nullptr);
        lua_pushlightuserdata(state, &observations);
        lua_pushcclosure(state, &U27HostAudioObservations::capture, 1);
        lua_setglobal(state, "u27_host_audio_observe");
        lua_pushlightuserdata(state, &observations);
        lua_pushcclosure(state, &U27HostAudioObservations::requestQuit, 1);
        lua_setglobal(state, "u27_host_audio_request_quit");
        u17MixLua(engine, R"lua(
            package.path = 'scripts/?.lua;scripts/?/init.lua;' .. package.path
            local runner = require('kag_runner')
            assert(runner.start('assets/script/tests/u17_voice_wait_manualmix.ks'))
            u27_callbacks = 0
            function engine_update(dt) runner.update(dt) end
            function _onVoiceComplete()
                u27_callbacks = u27_callbacks + 1
                u27_host_audio_observe(u27_callbacks)
            end
        )lua");
    }

    void play(unsigned count) {
        REQUIRE(count >= 1);
        REQUIRE(count <= voices.size());
        voiceCount = count;
        for (unsigned i = 0; i < count; ++i) {
            u17MixLua(engine, "assert(KAG.play_voice('assets/voice/line01.wav'))");
            voices[i] = audio->lastVoice;
            REQUIRE(voices[i] != 0);
            REQUIRE(audio->soloud().isValidVoiceHandle(voices[i]));
        }
        if (count == 2) REQUIRE(voices[0] != voices[1]);
    }

    void mixFixed() {
        std::array<float, u17MixBlock * u17MixChannels> samples{};
        for (unsigned block = 0; block < 120; ++block)
            audio->soloud().mix(samples.data(), u17MixBlock);
    }

    void finishNaturally() {
        for (unsigned i = 0; i < voiceCount; ++i)
            REQUIRE(audio->soloud().isValidVoiceHandle(voices[i]));
        mixFixed(); // Actual PCM clock advances, never a synthetic completion.
        for (unsigned i = 0; i < voiceCount; ++i)
            REQUIRE_FALSE(audio->soloud().isValidVoiceHandle(voices[i]));
    }

    void pauseLua() {
        auto* protocol = engine.debugProtocol();
        REQUIRE(protocol != nullptr);
        constexpr const char* code = "local value=1\nvalue=value+1\nreturn value\n";
        protocol->setBreakpoint("u27_host_voice_debug.lua", 2);
        lua_State* state = engine.lua().state();
        lua_State* coroutine = lua_newthread(state); // Keep it rooted on stack.
        REQUIRE(luaL_loadbuffer(coroutine, code, std::strlen(code),
                               "u27_host_voice_debug.lua") == LUA_OK);
        int results = 0;
        REQUIRE(lua_resume(coroutine, state, 0, &results) == LUA_YIELD);
        pause = protocol->currentPauseId();
        commands = protocol->commandSink();
        REQUIRE(pause != DebugProtocol::NoPause);
    }

    void resumeLua() {
        REQUIRE(pause != DebugProtocol::NoPause);
        REQUIRE(commands(pause, DebugProtocol::Command::Continue));
    }

    void checkEmpty() {
        u27CheckHostAudio(engine.getHostSnapshot(), 0, 0, 0);
        u27CheckHostAudio(engine.getHostSnapshot(), 0, 0, 0);
        CHECK_FALSE(observations.overflow);
    }
};

static_assert(std::is_same_v<decltype(EngineHostSnapshot{}.audioCompletionsPending), uint64_t>);
static_assert(std::is_same_v<decltype(EngineHostSnapshot{}.audioCompletionsActive), uint64_t>);
static_assert(std::is_same_v<decltype(EngineHostSnapshot{}.audioCompletionOwnerRefs), uint64_t>);
} // namespace

TEST_CASE("Host U27 audio debt: paused real notifications transfer and dispatch once") {
    U27HostAudioFixture f;
    f.init();
    f.play(2);
    unsigned tick = 0;
    f.engine.run([&] {
        ++tick;
        if (tick == 2) {
            f.pauseLua();
            f.finishNaturally();
        } else if (tick == 3) {
            CHECK(f.audio->consumedNaturalCompletions == 2);
            CHECK(f.audio->getSnapshot().voiceCompletionsPending == 0);
            CHECK(f.observations.count == 0);
            const auto paused = f.engine.getHostSnapshot();
            CHECK(paused.luaPaused);
            u27CheckHostAudio(paused, 2, 0, 1);
            u27CheckHostAudio(f.engine.getHostSnapshot(), 2, 0, 1);
            f.resumeLua();
        } else if (tick == 4) {
            CHECK(f.observations.count == 0); // Resume frame still defers Lua.
            u27CheckHostAudio(f.engine.getHostSnapshot(), 2, 0, 1);
        } else if (tick >= 5) {
            f.checkEmpty();
            f.engine.quit();
        }
    });
    CHECK(tick == 5);
    CHECK(f.audio->consumedNaturalCompletions == 2);
    CHECK(u17MixInteger(f.engine.lua().state(), "u27_callbacks") == 2);
    REQUIRE(f.observations.count == 2);
    u27CheckVoiceDispatch(f.observations.values[0], 1, 1);
    u27CheckVoiceDispatch(f.observations.values[1], 2, 0);
    f.engine.shutdown();
    f.checkEmpty();
    checkEngineRegistryCleared();
}

TEST_CASE("Host U27 audio debt: real Lua error and absent callback unwind debt") {
    enum class Callback { StringError, TableError, Absent };
    Callback callback = Callback::StringError;
    SUBCASE("string error preserves the next actual notification") {}
    SUBCASE("non-string error preserves the next actual notification") { callback = Callback::TableError; }
    SUBCASE("absent callback disposes then a fresh real voice dispatches") { callback = Callback::Absent; }
    U27HostAudioFixture f;
    f.init();
    if (callback == Callback::Absent) {
        u17MixLua(f.engine, "_onVoiceComplete = nil");
    } else {
        u17MixLua(f.engine, callback == Callback::TableError
            ? "u27_error_value = { reason = 'u27-real-voice' }"
            : "u27_error_value = 'u27-real-voice'");
        u17MixLua(f.engine, R"lua(
            function _onVoiceComplete()
                u27_callbacks = u27_callbacks + 1
                u27_host_audio_observe(u27_callbacks)
                if u27_callbacks == 1 then error(u27_error_value) end
            end
        )lua");
    }
    f.play(2);
    unsigned tick = 0;
    CHECK_NOTHROW(f.engine.run([&] {
        ++tick;
        if (tick == 2) f.finishNaturally();
        else if (tick == 3) {
            CHECK(f.audio->consumedNaturalCompletions == 2);
            f.checkEmpty();
            if (callback == Callback::Absent) {
                CHECK(f.observations.count == 0);
                u17MixLua(f.engine, R"lua(
                    function _onVoiceComplete()
                        u27_callbacks = u27_callbacks + 1
                        u27_host_audio_observe(u27_callbacks)
                    end
                )lua");
                f.play(1);
            } else f.engine.quit();
        } else if (tick == 4) f.finishNaturally();
        else if (tick >= 5) f.engine.quit();
    }));
    f.checkEmpty();
    if (callback == Callback::Absent) {
        CHECK(tick == 5);
        CHECK(f.audio->consumedNaturalCompletions == 3);
        CHECK(u17MixInteger(f.engine.lua().state(), "u27_callbacks") == 1);
        REQUIRE(f.observations.count == 1);
        u27CheckVoiceDispatch(f.observations.values[0], 1, 0);
    } else {
        CHECK(tick == 3);
        CHECK(u17MixInteger(f.engine.lua().state(), "u27_callbacks") == 2);
        REQUIRE(f.observations.count == 2);
        u27CheckVoiceDispatch(f.observations.values[0], 1, 1);
        u27CheckVoiceDispatch(f.observations.values[1], 2, 0);
    }
    f.engine.shutdown();
    f.checkEmpty();
    checkEngineRegistryCleared();
}

TEST_CASE("Host U27 audio debt: stopped paused owner stays visible until disposal") {
    U27HostAudioFixture f;
    f.init();
    u17MixLua(f.engine, "u27_old_owner = require('kag_runner').get_ctx()");
    f.play(1);
    unsigned tick = 0;
    f.engine.run([&] {
        ++tick;
        if (tick == 2) {
            f.pauseLua();
            f.finishNaturally();
        } else if (tick == 3) {
            CHECK(f.audio->consumedNaturalCompletions == 1);
            CHECK(f.audio->getSnapshot().voiceCompletionsPending == 0);
            u27CheckHostAudio(f.engine.getHostSnapshot(), 1, 0, 1);
            u17MixLua(f.engine, "assert(require('kag_runner').stop())");
            // Stopping the backend/runner does not yet dispose Engine's pin.
            u27CheckHostAudio(f.engine.getHostSnapshot(), 1, 0, 1);
            CHECK(f.observations.count == 0);
        } else if (tick == 4) {
            f.checkEmpty(); // The preceding frame's real owner check disposed it.
            f.resumeLua();
        } else if (tick == 5) {
            u17MixLua(f.engine, R"lua(
                local runner = require('kag_runner')
                assert(runner.start('assets/script/tests/u17_voice_wait_manualmix.ks'))
                assert(runner.get_ctx() ~= u27_old_owner)
            )lua");
            f.play(1);
        } else if (tick == 6) {
            CHECK(f.observations.count == 0);
            f.finishNaturally();
        } else if (tick >= 7) f.engine.quit();
    });
    CHECK(tick == 7);
    CHECK(f.audio->consumedNaturalCompletions == 2);
    CHECK(u17MixInteger(f.engine.lua().state(), "u27_callbacks") == 1);
    REQUIRE(f.observations.count == 1);
    u27CheckVoiceDispatch(f.observations.values[0], 1, 0);
    f.checkEmpty();
    f.engine.shutdown();
    f.checkEmpty();
    checkEngineRegistryCleared();
}

TEST_CASE("Host U27 audio debt: callback replacement retains current debt and cancels tail") {
    U27HostAudioFixture f;
    f.init();
    u17MixLua(f.engine, R"lua(
        function _onVoiceComplete()
            u27_callbacks = u27_callbacks + 1
            if u27_callbacks == 1 then
                local runner = require('kag_runner')
                local old = runner.get_ctx()
                u27_host_audio_observe(10)
                assert(runner.stop())
                u27_host_audio_observe(11)
                assert(runner.start('assets/script/tests/u17_voice_wait_manualmix.ks'))
                assert(runner.get_ctx() ~= old)
                u27_host_audio_observe(12)
            else u27_host_audio_observe(20) end
        end
    )lua");
    f.play(2);
    unsigned tick = 0;
    f.engine.run([&] {
        ++tick;
        if (tick == 2) f.finishNaturally();
        else if (tick == 3) {
            CHECK(u17MixInteger(f.engine.lua().state(), "u27_callbacks") == 1);
            CHECK(f.audio->consumedNaturalCompletions == 2);
            CHECK(f.observations.count == 3);
            f.checkEmpty();
            f.play(1); // Genuine successor positive control, not an old callback.
        } else if (tick == 4) f.finishNaturally();
        else if (tick >= 5) f.engine.quit();
    });
    CHECK(tick == 5);
    CHECK(f.audio->consumedNaturalCompletions == 3);
    CHECK(u17MixInteger(f.engine.lua().state(), "u27_callbacks") == 2);
    REQUIRE(f.observations.count == 4);
    u27CheckVoiceDispatch(f.observations.values[0], 10, 1);
    u27CheckVoiceDispatch(f.observations.values[1], 11, 1);
    u27CheckVoiceDispatch(f.observations.values[2], 12, 1);
    u27CheckVoiceDispatch(f.observations.values[3], 20, 0);
    f.checkEmpty();
    f.engine.shutdown();
    f.checkEmpty();
    checkEngineRegistryCleared();
}

TEST_CASE("Host U27 audio debt: safe shutdown after paused debt or callback unwind") {
    bool callbackQuit = false;
    SUBCASE("paused notifications are cancelled only by safe owner shutdown") {}
    SUBCASE("callback requests quit and Lua returns before shutdown") { callbackQuit = true; }
    U27HostAudioFixture f;
    f.checkEmpty();
    CHECK_FALSE(f.engine.getHostSnapshot().initialized);
    f.init();
    f.checkEmpty();
    if (callbackQuit) {
        u17MixLua(f.engine, R"lua(
            function _onVoiceComplete()
                u27_callbacks = u27_callbacks + 1
                u27_host_audio_observe(1)
                u27_host_audio_request_quit()
                u27_host_audio_observe(2)
            end
        )lua");
    }
    f.play(callbackQuit ? 1 : 2);
    unsigned tick = 0;
    f.engine.run([&] {
        ++tick;
        if (tick == 2) {
            if (!callbackQuit) f.pauseLua();
            f.finishNaturally();
        } else if (tick >= 3) {
            if (!callbackQuit) {
                u27CheckHostAudio(f.engine.getHostSnapshot(), 2, 0, 1);
                CHECK(f.observations.count == 0);
            }
            f.engine.quit();
        }
    });
    // No Lua call is live here. The owner invokes shutdown only after run returns.
    REQUIRE(f.audio->getSnapshot().running);
    if (callbackQuit) {
        CHECK(tick == 2);
        CHECK(f.observations.quitRequested);
        CHECK(u17MixInteger(f.engine.lua().state(), "u27_callbacks") == 1);
        REQUIRE(f.observations.count == 2);
        u27CheckVoiceDispatch(f.observations.values[0], 1, 0);
        u27CheckVoiceDispatch(f.observations.values[1], 2, 0);
        CHECK_FALSE(f.observations.values[1].host.running);
        f.checkEmpty();
    } else {
        CHECK(tick == 3);
        CHECK(f.audio->consumedNaturalCompletions == 2);
        CHECK(u17MixInteger(f.engine.lua().state(), "u27_callbacks") == 0);
        u27CheckHostAudio(f.engine.getHostSnapshot(), 2, 0, 1);
    }
    f.engine.shutdown();
    f.checkEmpty();
    CHECK_FALSE(f.engine.getHostSnapshot().initialized);
    CHECK_FALSE(f.engine.getHostSnapshot().running);
    CHECK_FALSE(f.audio->getSnapshot().running);
    const auto observationsBefore = f.observations.count;
    f.engine.shutdown();
    f.checkEmpty();
    CHECK(f.observations.count == observationsBefore);
    checkEngineRegistryCleared();
}

TEST_CASE("Host U27 audio debt: explicit real stop creates no natural notification") {
    U27HostAudioFixture f;
    f.init();
    f.play(1);
    const unsigned stopped = f.voices[0];
    unsigned tick = 0;
    f.engine.run([&] {
        ++tick;
        if (tick == 1) {
            u17MixLua(f.engine, "KAG.stop_voice()");
            f.mixFixed(); // Drain the real stop fade; do not synthesize an end.
            REQUIRE_FALSE(f.audio->soloud().isValidVoiceHandle(stopped));
            CHECK(f.audio->getSnapshot().voiceCompletionsPending == 0);
        } else if (tick == 2) {
            CHECK(f.audio->consumedNaturalCompletions == 0);
            CHECK(f.observations.count == 0);
            f.checkEmpty();
            f.play(1);
            REQUIRE(f.voices[0] != stopped);
        } else if (tick == 3) f.finishNaturally();
        else if (tick >= 4) f.engine.quit();
    });
    CHECK(tick == 4);
    CHECK(f.audio->successfulPlays == 2);
    CHECK(f.audio->voiceStops >= 1);
    CHECK(f.audio->consumedNaturalCompletions == 1);
    CHECK(u17MixInteger(f.engine.lua().state(), "u27_callbacks") == 1);
    REQUIRE(f.observations.count == 1);
    u27CheckVoiceDispatch(f.observations.values[0], 1, 0);
    f.checkEmpty();
    f.engine.shutdown();
    f.checkEmpty();
    checkEngineRegistryCleared();
}
