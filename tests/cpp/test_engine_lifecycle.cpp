#include "doctest.h"
#include "../src/di/BackendRegistry.h"
#include "../src/debug/DebugManager.h"
#include "../src/job/JobSystem.h"
#include "../src/entry/Engine.h"
#include "../src/entry/EngineConfig.h"
#include "../src/render/NullRenderDevice.h"
#include "../src/audio/NullAudioBackend.h"
#include "../src/platform/NullPlatformBackend.h"
#include "../src/render/NullGpuMonitor.h"
#include "../src/script/vm/LuaManager.h"
#include "../src/input/InputRouter.h"
#include "../src/minigame/NullMiniGameBackend.h"
#include "../src/live2d/NullAnimationBackend.h"
#include "../src/steam/NullSteamBackend.h"
#include <array>
#include <limits>
#include <memory>
#include <utility>
#include <vector>

extern "C" {
#include <lua.h>
#include <lauxlib.h>
}

using namespace Caesura;

namespace {
struct ScopedEditorEvents {
    ScopedEditorEvents() { REQUIRE(SDL_InitSubSystem(SDL_INIT_EVENTS)); }
    ~ScopedEditorEvents() {
        SDL_FlushEvents(SDL_EVENT_FIRST, SDL_EVENT_LAST);
        SDL_QuitSubSystem(SDL_INIT_EVENTS);
    }
};

EngineConfig editorEventConfig(bool editor) {
    EngineConfig cfg;
    cfg.headless = true;
    cfg.editorMode = editor;
    cfg.render = new NullRenderDevice();
    cfg.audio = new NullAudioBackend();
    cfg.platform = new NullPlatformBackend();
    cfg.gpuMonitor = new NullGpuMonitor();
    return cfg;
}
}

TEST_CASE("U22 Editor: queued SDL quit stops the owned loop") {
    ScopedEditorEvents events;
    Engine engine(editorEventConfig(true));
    REQUIRE(engine.init());
    SDL_FlushEvents(SDL_EVENT_FIRST, SDL_EVENT_LAST);
    int ownerTicks = 0;
    engine.run([&] {
        if (++ownerTicks == 1) {
            SDL_Event event{};
            event.type = SDL_EVENT_QUIT;
            REQUIRE(SDL_PushEvent(&event));
        } else {
            engine.quit(); // Deterministic failure bound, not the expected stop.
        }
    });
    CHECK(ownerTicks == 1);
    CHECK_FALSE(SDL_HasEvent(SDL_EVENT_QUIT));
    engine.shutdown();
}

TEST_CASE("U22 Editor: pumping quit does not route game input") {
    ScopedEditorEvents events;
    Engine engine(editorEventConfig(true));
    REQUIRE(engine.init());
    int routed = 0;
    engine.input().registerKAGCallback([&](const SDL_Event&) { ++routed; });
    SDL_FlushEvents(SDL_EVENT_FIRST, SDL_EVENT_LAST);
    int ownerTicks = 0;
    engine.run([&] {
        if (++ownerTicks != 1) { engine.quit(); return; }
        SDL_Event event{};
        event.type = SDL_EVENT_KEY_DOWN;
        event.key.key = SDLK_W;
        event.key.down = true;
        REQUIRE(SDL_PushEvent(&event));
        event = {};
        event.type = SDL_EVENT_QUIT;
        REQUIRE(SDL_PushEvent(&event));
    });
    CHECK(ownerTicks == 1);
    CHECK(routed == 0);
    lua_getglobal(engine.lua().state(), "_GAME_KEY_W");
    CHECK_FALSE(lua_toboolean(engine.lua().state(), -1));
    lua_pop(engine.lua().state(), 1);
    engine.shutdown();
}

TEST_CASE("U22 Editor: pure headless loop leaves the SDL queue alone") {
    ScopedEditorEvents events;
    Engine engine(editorEventConfig(false));
    REQUIRE(engine.init());
    SDL_FlushEvents(SDL_EVENT_FIRST, SDL_EVENT_LAST);
    int ownerTicks = 0;
    engine.run([&] {
        if (++ownerTicks == 1) {
            SDL_Event event{};
            event.type = SDL_EVENT_QUIT;
            REQUIRE(SDL_PushEvent(&event));
        } else engine.quit();
    });
    CHECK(ownerTicks == 2);
    CHECK(SDL_HasEvent(SDL_EVENT_QUIT));
    engine.shutdown();
}

TEST_CASE("U22 Editor: ordinary SDL events are discarded between owner cycles") {
    ScopedEditorEvents events;
    Engine engine(editorEventConfig(true));
    REQUIRE(engine.init());
    int routed = 0;
    engine.input().registerKAGCallback([&](const SDL_Event&) { ++routed; });
    SDL_FlushEvents(SDL_EVENT_FIRST, SDL_EVENT_LAST);
    int ownerTicks = 0;
    engine.run([&] {
        ++ownerTicks;
        if (ownerTicks == 2 || ownerTicks == 3) {
            CHECK_FALSE(SDL_HasEvent(SDL_EVENT_KEY_DOWN));
            CHECK(routed == 0);
        }
        if (ownerTicks <= 2) {
            for (int i = 0; i < 128; ++i) {
                SDL_Event event{};
                event.type = SDL_EVENT_KEY_DOWN;
                event.key.key = SDLK_W;
                event.key.down = true;
                REQUIRE(SDL_PushEvent(&event));
            }
        } else if (ownerTicks == 3) {
            SDL_Event event{};
            event.type = SDL_EVENT_QUIT;
            REQUIRE(SDL_PushEvent(&event));
        } else engine.quit(); // Bound failure if a later quit cannot stop it.
    });
    CHECK(ownerTicks == 3);
    CHECK(routed == 0);
    lua_getglobal(engine.lua().state(), "_GAME_KEY_W");
    CHECK_FALSE(lua_toboolean(engine.lua().state(), -1));
    lua_pop(engine.lua().state(), 1);
    CHECK_FALSE(SDL_HasEvent(SDL_EVENT_QUIT));
    engine.shutdown();
}

// Engine lifecycle integration tests

TEST_CASE("BackendRegistry::singleton") {
    auto& a = Caesura::BackendRegistry::instance();
    auto& b = Caesura::BackendRegistry::instance();
    CHECK(&a == &b);
}

TEST_CASE("BackendRegistry::null backends at startup") {
    auto& reg = Caesura::BackendRegistry::instance();
    CHECK(reg.getRenderDevice() == nullptr);
    CHECK(reg.getAudioBackend() == nullptr);
}

TEST_CASE("BackendRegistry::miniGame null initially") {
    auto& reg = Caesura::BackendRegistry::instance();
    CHECK(reg.getMiniGameBackend() == nullptr);
}

TEST_CASE("DebugManager::singleton") {
    auto& a = Caesura::DebugManager::instance();
    auto& b = Caesura::DebugManager::instance();
    CHECK(&a == &b);
}

TEST_CASE("JobSystem instances are independently owned") {
    Caesura::JobSystem a;
    Caesura::JobSystem b;
    CHECK(&a != &b);
    CHECK_FALSE(a.isRunning());
    CHECK_FALSE(b.isRunning());
}

// Engine lifecycle guards (audit): double-init, shutdown-without-init,
// and double-shutdown must be safe no-ops, and service access before
// init must throw (requireInitialized).

static EngineConfig makeConfig() {
    EngineConfig cfg;
    cfg.headless = true;
    return cfg;
}

TEST_CASE("Engine: double init is rejected") {
    Engine engine(makeConfig());
    CHECK(engine.init());
    CHECK_FALSE(engine.init());  // second call refused
    engine.shutdown();
}

TEST_CASE("Engine: shutdown without init is safe + double shutdown idempotent") {
    Engine engine(makeConfig());
    engine.shutdown();          // never initialized
    CHECK_NOTHROW(engine.shutdown());  // again -- must not throw/crash
}

TEST_CASE("Engine: service access before init throws") {
    Engine engine(makeConfig());
    bool threw = false;
    try {
        (void)engine.renderDevice();
    } catch (const std::logic_error&) {
        threw = true;
    }
    CHECK(threw);
}

// t56: a real audio backend whose init() fails must degrade to the silent
// Null backend instead of killing engine startup (macOS vendored-SoLoud
// no-backend regression: 'Audio backend init failed.' -> hard exit).
// Exercise the failure through the same EngineConfig::audio seam main.cpp
// uses for SoLoudAudioEngine; headless defaults supply platform/render
// nulls, so no GPU or display is needed.
namespace {
struct FailingAudioBackend : IAudioBackend {
    VoiceLevelSnapshot getVoiceLevel() override { return {}; }
    AudioBackendSnapshot getSnapshot() override { return {}; }
    bool init() override { return false; }
    void shutdown() override {}
    bool isPlaybackAvailable() const override { return false; }
    void update(float) override {}
    void suspend() override {}
    void resume() override {}
    unsigned int playBGM(const std::string&, float) override { return 0; }
    unsigned int playBGM(const std::string&, const AudioPlaybackOptions&) override { return 0; }
    void stopBGM(float) override {}
    unsigned int playVoice(const std::string&) override { return 0; }
    unsigned int playVoice(const std::string&, const AudioPlaybackOptions&) override { return 0; }
    void stopVoice() override {}
    unsigned int playSE(const std::string&) override { return 0; }
    unsigned int playSE(const std::string&, const AudioPlaybackOptions&) override { return 0; }
    unsigned int playRawPCM(const float*, unsigned int, unsigned int,
                            unsigned int) override { return 0; }
    unsigned int playSE3D(const std::string&, float, float, float) override { return 0; }
    unsigned int playSE3D(const std::string&, float, float, float, const AudioPlaybackOptions&) override { return 0; }
    void stopSE() override {}
    void stopSE(float) override {}
    void setSEVolume(unsigned int, float) override {}
    float getSEVolume(unsigned int) override { return 0.0f; }
    void stopSEHandle(unsigned int) override {}
    void update3dListener(float, float, float, float, float, float,
                          float, float, float) override {}
    void setGlobalVolume(float) override {}
    float getGlobalVolume() const override { return 1.0f; }
    void setBusVolume(const char*, float) override {}
    float getBusVolume(const char*) const override { return 0.0f; }
    void flushWaveCache() override {}
    unsigned int consumeVoiceCompletions() override { return 0; }
    bool isVoicePlaying() override { return false; }
    bool isBGMPlaying() override { return false; }
    bool isSEPlaying() override { return false; }
    int activeVoiceCount() override { return 0; }
    float getPosition(const char*) override { return 0.0f; }
    float getLength(const char*) override { return 0.0f; }
    void fadeVolume(const char*, float, float) override {}
    const char* getBackendName() const override { return "FailingAudio"; }
};
} // namespace

TEST_CASE("Engine: failing real audio init degrades to NullAudio (t56)") {
    auto& reg = BackendRegistry::instance();
    EngineConfig cfg = makeConfig();          // headless defaults: Null platform/render
    cfg.audio = new FailingAudioBackend();    // real-backend failure seam
    Engine engine(std::move(cfg));
    CHECK(engine.init());                     // must NOT be killed by the audio failure
    CHECK(reg.getAudioBackend() != nullptr);
    CHECK(dynamic_cast<NullAudioBackend*>(reg.getAudioBackend()) != nullptr);
    // the muted engine remains fully serviceable
    CHECK(engine.audio().getBackendName() != nullptr);
    engine.shutdown();
}

// ============================================================================
// Engine lifecycle boundary tests (task): clean round-trip, defaults,
// explicit backend overrides, and destroy-after-shutdown safety.
// ============================================================================

// (a) construct + init + shutdown completes cleanly with no crash / no
// double-free. shutdown() is idempotent after a successful init.
TEST_CASE("Engine: clean construct+init+shutdown roundtrip") {
    Engine engine(makeConfig());
    REQUIRE(engine.init());
    engine.shutdown();
    CHECK_NOTHROW(engine.shutdown());  // second shutdown must be a no-op
}

// (f) destroy after shutdown -- the documented lifecycle order -- must be
// safe. The destructor observes m_shutdownComplete and must NOT re-enter
// shutdown (no double-free of the owned backends).
TEST_CASE("Engine: destroy after shutdown is safe") {
    auto engine = std::make_unique<Engine>(makeConfig());
    REQUIRE(engine->init());
    engine->shutdown();
    engine.reset();  // destructor runs with m_shutdownComplete already set
    CHECK(true);     // reaching here means destroy-after-shutdown is safe
}

// (f-alt) destroying an initialized but never-shutdown Engine is also safe:
// the destructor must auto-shutdown (idempotent), freeing all owned backends.
TEST_CASE("Engine: destroy after init (no explicit shutdown) is safe") {
    auto engine = std::make_unique<Engine>(makeConfig());
    REQUIRE(engine->init());
    engine.reset();  // destructor triggers shutdown()
    CHECK(true);
}

// (d-i) EngineConfig carries sane defaults and leaves all backend pointers
// null, so the Engine's composition root fills in placeholder backends.
TEST_CASE("EngineConfig: defaults yield a working minimal config") {
    EngineConfig cfg;
    CHECK(cfg.title == std::string("Caesura (AmeKAG)"));
    CHECK(cfg.width == 1280);
    CHECK(cfg.height == 720);
    CHECK_FALSE(cfg.headless);
    CHECK_FALSE(cfg.editorMode);
    CHECK(cfg.frameLimit == 0);
    CHECK(cfg.fixedStepMs == 0);
    CHECK(cfg.render == nullptr);
    CHECK(cfg.audio == nullptr);
    CHECK(cfg.platform == nullptr);
    CHECK(cfg.gpuMonitor == nullptr);
    CHECK(cfg.miniGame == nullptr);
    CHECK(cfg.animation == nullptr);

    // With no explicit backends the engine still builds a minimal, working
    // config: init succeeds and the registry is populated with placeholder
    // (Null) backends.
    Engine engine(makeConfig());
    REQUIRE(engine.init());
    auto& reg = BackendRegistry::instance();
    CHECK(reg.getRenderDevice() != nullptr);
    CHECK(reg.getAudioBackend() != nullptr);
    CHECK(reg.getPlatformBackend() != nullptr);
    CHECK(reg.getMiniGameBackend() != nullptr);
    CHECK(reg.getAnimationBackend() != nullptr);
    CHECK(reg.getJobSystem() != nullptr);
    engine.shutdown();
    // After shutdown the registry must be unregistered again.
    CHECK(reg.getRenderDevice() == nullptr);
    CHECK(reg.getAudioBackend() == nullptr);
}

// (e) Explicit backend overrides injected through EngineConfig are wired
// through to the registry (verified by pointer equality). Engine takes
// ownership of the injected objects, so the test must NOT free them.
TEST_CASE("Engine: explicit backend overrides wire through to registry") {
    auto* injectedRender   = new NullRenderDevice();
    auto* injectedAudio    = new NullAudioBackend();
    auto* injectedPlatform = new NullPlatformBackend();
    auto* injectedMiniGame = new NullMiniGameBackend();

    EngineConfig cfg;
    cfg.headless   = true;
    cfg.render     = injectedRender;
    cfg.audio      = injectedAudio;
    cfg.platform   = injectedPlatform;
    cfg.miniGame   = injectedMiniGame;

    {
        Engine engine(std::move(cfg));  // ownership transfers to Engine
        REQUIRE(engine.init());
        BackendRegistry& reg = BackendRegistry::instance();
        CHECK(reg.getRenderDevice() == injectedRender);
        CHECK(reg.getAudioBackend() == injectedAudio);
        CHECK(reg.getPlatformBackend() == injectedPlatform);
        CHECK(reg.getMiniGameBackend() == injectedMiniGame);
        engine.shutdown();
    }  // ~Engine frees the injected backends it now owns (no double-free)
    CHECK(BackendRegistry::instance().getRenderDevice() == nullptr);
}

// ============================================================================
// EngineConfig / Engine launch-parameter boundary tests (round 81+5 follow-up).
// Coverage: restart round-trip, registry-cleared integrity, headless-vs-explicit
// backend precedence, partial/all-Null backend injection, invalid-dimension
// acceptance, and end-of-init field passthrough.
// ============================================================================

// (4a) init -> shutdown -> init again is REFUSED: init() is once-per-instance
// (m_initAttempted guards re-entry). A restart therefore requires a fresh
// Engine. After the refused re-init the registry must still be empty and
// service access must still throw.
TEST_CASE("Engine: init->shutdown->re-init refused (once per instance)") {
    Engine engine(makeConfig());
    REQUIRE(engine.init());
    engine.shutdown();

    auto& reg = BackendRegistry::instance();
    CHECK(reg.getRenderDevice() == nullptr);
    CHECK(reg.getAudioBackend() == nullptr);

    // Re-init on the same instance is refused after shutdown; service access
    // is still guarded (m_initialized is false).
    bool threw = false;
    try {
        (void)engine.renderDevice();
    } catch (const std::logic_error&) {
        threw = true;
    }
    CHECK(threw);               // access still guarded
    CHECK_FALSE(engine.init()); // restart round-trip not supported in-place

    // Registry untouched (still cleared) and shutdown remains idempotent.
    CHECK(reg.getRenderDevice() == nullptr);
    CHECK_NOTHROW(engine.shutdown());
}

// (4b) Dedicated full-registry integrity check: after shutdown every backend
// slot the engine owns is unregistered, not just the headline render/audio
// pair that round 81 verified inline. Locks the full set.
TEST_CASE("Engine: shutdown clears the entire owned registry") {
    {
        Engine engine(makeConfig());
        REQUIRE(engine.init());
        BackendRegistry& reg = BackendRegistry::instance();
        CHECK(reg.getRenderDevice() != nullptr);
        CHECK(reg.getAudioBackend() != nullptr);
        CHECK(reg.getAudioRestore() != nullptr);
        CHECK(reg.getPlatformBackend() != nullptr);
        CHECK(reg.getMiniGameBackend() != nullptr);
        CHECK(reg.getAnimationBackend() != nullptr);
        CHECK(reg.getJobSystem() != nullptr);
        CHECK(reg.getCryptoEngine() != nullptr);
        CHECK(reg.getAssetReader() != nullptr);
        CHECK(reg.getImageDecoder() != nullptr);
        engine.shutdown();
    }
    BackendRegistry& reg = BackendRegistry::instance();
    CHECK(reg.getRenderDevice() == nullptr);
    CHECK(reg.getAudioBackend() == nullptr);
    CHECK(reg.getAudioRestore() == nullptr);
    CHECK(reg.getPlatformBackend() == nullptr);
    CHECK(reg.getMiniGameBackend() == nullptr);
    CHECK(reg.getAnimationBackend() == nullptr);
    CHECK(reg.getJobSystem() == nullptr);
    CHECK(reg.getCryptoEngine() == nullptr);
    CHECK(reg.getAssetReader() == nullptr);
    CHECK(reg.getImageDecoder() == nullptr);
}

// (2a) headless=true selects Null (no-GPU) adapters in the registry. The
// registry pointers are non-null but the concrete types report the Null
// backend name -- locked via the interface (no GPU resources in CI).
TEST_CASE("Engine: headless mode registers Null (no-GPU) backends") {
    Engine engine(makeConfig());  // headless=true
    REQUIRE(engine.init());
    BackendRegistry& reg = BackendRegistry::instance();
    REQUIRE(reg.getRenderDevice() != nullptr);
    REQUIRE(reg.getAudioBackend() != nullptr);
    REQUIRE(reg.getPlatformBackend() != nullptr);
    CHECK(std::string(reg.getRenderDevice()->getBackendName()) == "NullRender");
    CHECK(std::string(reg.getAudioBackend()->getBackendName())   == "NullAudio");
    CHECK(std::string(reg.getPlatformBackend()->getBackendName())== "NullPlatform");
    engine.shutdown();
}

// (2b) headless + explicit backend conflict: the explicitly injected backend
// WINS. In init(), the headless Null defaults are created only when the slot
// is still empty, so an injected render device is never replaced.
TEST_CASE("Engine: explicit backend wins over headless null default") {
    auto* injectedRender = new NullRenderDevice();
    EngineConfig cfg;
    cfg.headless = true;              // conflicting signal on purpose
    cfg.render   = injectedRender;    // explicit backend intent
    {
        Engine engine(std::move(cfg));
        REQUIRE(engine.init());
        CHECK(BackendRegistry::instance().getRenderDevice() == injectedRender);
        engine.shutdown();
    }
    CHECK(BackendRegistry::instance().getRenderDevice() == nullptr);
}

// (3a) Partial backend injection: supply only a render device (and platform)
// and leave the rest null. In headless mode the audio slot is auto-filled with
// a Null default, while the injected pointers pass straight through.
TEST_CASE("Engine: partial backend injection fills missing with null defaults") {
    auto* injectedRender   = new NullRenderDevice();
    auto* injectedPlatform = new NullPlatformBackend();
    EngineConfig cfg;
    cfg.headless = true;
    cfg.render   = injectedRender;
    cfg.platform = injectedPlatform;  // audio + minigame intentionally omitted
    {
        Engine engine(std::move(cfg));
        REQUIRE(engine.init());
        BackendRegistry& reg = BackendRegistry::instance();
        CHECK(reg.getRenderDevice() == injectedRender);
        CHECK(reg.getPlatformBackend() == injectedPlatform);
        // Missing slot auto-filled by headless Null default (not dangling).
        REQUIRE(reg.getAudioBackend() != nullptr);
        CHECK(std::string(reg.getAudioBackend()->getBackendName()) == "NullAudio");
        // miniGame is default-filled by initOptionalPhase.
        REQUIRE(reg.getMiniGameBackend() != nullptr);
        engine.shutdown();
    }
    CHECK(BackendRegistry::instance().getRenderDevice() == nullptr);
}

// (3b) All-Null injection: every core slot explicitly supplied as a Null
// backend registers by pointer equality (no double-ownership, no leak).
TEST_CASE("Engine: all-Null injection wires through to registry") {
    auto* injectedRender   = new NullRenderDevice();
    auto* injectedAudio    = new NullAudioBackend();
    auto* injectedPlatform = new NullPlatformBackend();
    auto* injectedMiniGame = new NullMiniGameBackend();
    EngineConfig cfg;
    cfg.headless = true;
    cfg.render   = injectedRender;
    cfg.audio    = injectedAudio;
    cfg.platform = injectedPlatform;
    cfg.miniGame = injectedMiniGame;
    {
        Engine engine(std::move(cfg));
        REQUIRE(engine.init());
        BackendRegistry& reg = BackendRegistry::instance();
        CHECK(reg.getRenderDevice()  == injectedRender);
        CHECK(reg.getAudioBackend()  == injectedAudio);
        CHECK(reg.getPlatformBackend()== injectedPlatform);
        CHECK(reg.getMiniGameBackend()== injectedMiniGame);
        engine.shutdown();
    }
    CHECK(BackendRegistry::instance().getRenderDevice() == nullptr);
}

// (1a) Launch parameters pass through to config() after a full init -- the
// engine never rewrites the caller's width/height/title/frameLimit.
TEST_CASE("Engine: field values pass through to config() after init") {
    EngineConfig cfg;
    cfg.title       = "Boundary Test Title";
    cfg.width       = 960;
    cfg.height      = 540;
    cfg.headless    = true;
    cfg.editorMode  = false;
    cfg.frameLimit  = 5;
    Engine engine(std::move(cfg));
    REQUIRE(engine.init());
    const EngineConfig& c = engine.config();
    CHECK(std::string(c.title) == "Boundary Test Title");
    CHECK(c.width == 960);
    CHECK(c.height == 540);
    CHECK(c.headless);
    CHECK_FALSE(c.editorMode);
    CHECK(c.frameLimit == 5);
    engine.shutdown();
}

// (1b) Negative window dimensions on the config are ACCEPTED (not clamped or
// rejected): in headless mode the NullPlatformBackend stores and reports the
// raw value verbatim. This locks the current no-clamp behavior; a future clamp
// would need to update this test. (Record-only note: the engine does NOT
// validate dimensions today -- main.cpp is the actual guard for real windows.)
TEST_CASE("Engine: negative dimensions accepted with no clamp (headless)") {
    EngineConfig cfg;
    cfg.headless = true;
    cfg.width  = -1;
    cfg.height = -2;
    Engine engine(std::move(cfg));
    REQUIRE(engine.init());  // must not throw / crash on negative dims
    CHECK(engine.platform().getWindowWidth()  == -1);
    CHECK(engine.platform().getWindowHeight() == -2);
    engine.shutdown();
}


TEST_CASE("Host U27 snapshot: state remains readable outside the initialized lifetime") {
    bool editor = false;
    SUBCASE("headless direct drain") {}
    SUBCASE("editor direct drain with injected Null backends") { editor = true; }
    ScopedEditorEvents events;
    Engine engine(editorEventConfig(editor));
    const IEngineHostSnapshot& api = engine;
    const auto before = api.getHostSnapshot();
    CHECK(before.supported);
    CHECK_FALSE(before.initialized);
    CHECK_FALSE(before.running);
    CHECK_FALSE(before.luaPaused);
    CHECK(before.completedOwnerFrames == 0);
    CHECK(before.deferredAsyncPayloads == 0);
    CHECK(before.drainingAsyncPayloads == 0);
    CHECK(before.dispatchingAsyncPayloads == 0);
    REQUIRE(engine.init());
    const auto ready = api.getHostSnapshot();
    CHECK(ready.supported);
    CHECK(ready.initialized);
    CHECK_FALSE(ready.running); // init does not start the main loop.
    CHECK_FALSE(ready.luaPaused);
    CHECK(ready.delivery == AsyncHostDelivery::DirectDrain);
    CHECK(ready.asyncOwnershipComplete);
    CHECK(ready.completedOwnerFrames == 0);
    CHECK(ready.deferredAsyncPayloads == 0);
    CHECK(ready.drainingAsyncPayloads == 0);
    CHECK(ready.dispatchingAsyncPayloads == 0);
    engine.shutdown();
    engine.shutdown();
    const auto stopped = api.getHostSnapshot();
    CHECK(stopped.supported);
    CHECK_FALSE(stopped.initialized);
    CHECK_FALSE(stopped.running);
    CHECK(stopped.completedOwnerFrames == 0);
    CHECK(stopped.deferredAsyncPayloads == 0);
    CHECK(stopped.drainingAsyncPayloads == 0);
    CHECK(stopped.dispatchingAsyncPayloads == 0);
}

namespace {
struct OwnerLoopClockTrace {
    std::vector<float> audioDt;
    std::vector<double> gpuDt;
    std::vector<float> animationDt;
    unsigned int presentations = 0;
    unsigned int audioShutdowns = 0;
    unsigned int platformShutdowns = 0;
    unsigned int audioDestructions = 0;
    unsigned int platformDestructions = 0;
};

// Only the host clock/window boundary is substituted. In particular, run(),
// updateLuaFrame(), render(), frame-limit handling and shutdown are production.
class OwnerLoopClockPlatform final : public IPlatformBackend {
public:
    explicit OwnerLoopClockPlatform(OwnerLoopClockTrace& trace) : m_trace(trace) {}
    ~OwnerLoopClockPlatform() override { ++m_trace.platformDestructions; }

    uint64_t ticks = 1000;
    bool init(const char* title, int width, int height) override {
        return m_null.init(title, width, height);
    }
    void shutdown() override { ++m_trace.platformShutdowns; m_null.shutdown(); }
    bool pollEvent() override { return m_null.pollEvent(); }
    MouseState getMouseState() const override { return m_null.getMouseState(); }
    uint64_t getTicksMs() const override { return ticks; }
    void* getNativeWindowHandle() const override { return nullptr; }
    void postFrame() override { ++m_trace.presentations; }
    int getWindowWidth() const override { return m_null.getWindowWidth(); }
    int getWindowHeight() const override { return m_null.getWindowHeight(); }
    void setFullscreen(bool value) override { m_null.setFullscreen(value); }
    void resizeWindow(int width, int height) override { m_null.resizeWindow(width, height); }
    const char* getBackendName() const override { return "OwnerLoopClockPlatform"; }
    bool startTextInput() override { return m_null.startTextInput(); }
    bool stopTextInput() override { return m_null.stopTextInput(); }
    bool setTextInputRect(int x, int y, int width, int height, int cursor) override {
        return m_null.setTextInputRect(x, y, width, height, cursor);
    }
    bool isTextInputActive() const override { return m_null.isTextInputActive(); }

private:
    OwnerLoopClockTrace& m_trace;
    NullPlatformBackend m_null;
};

class OwnerLoopClockAudio final : public NullAudioBackend {
public:
    explicit OwnerLoopClockAudio(OwnerLoopClockTrace& trace) : m_trace(trace) {}
    ~OwnerLoopClockAudio() override { ++m_trace.audioDestructions; }
    void update(float dt) override { m_trace.audioDt.push_back(dt); }
    void shutdown() override { ++m_trace.audioShutdowns; NullAudioBackend::shutdown(); }
private:
    OwnerLoopClockTrace& m_trace;
};

class OwnerLoopClockGpuMonitor final : public NullGpuMonitor {
public:
    explicit OwnerLoopClockGpuMonitor(OwnerLoopClockTrace& trace) : m_trace(trace) {}
    GpuQuality update(double dt) override {
        m_trace.gpuDt.push_back(dt);
        return GpuQuality::HIGH;
    }
private:
    OwnerLoopClockTrace& m_trace;
};

class OwnerLoopClockAnimation final : public NullAnimationBackend {
public:
    explicit OwnerLoopClockAnimation(OwnerLoopClockTrace& trace) : m_trace(trace) {}
    void render(float dt) override { m_trace.animationDt.push_back(dt); }
private:
    OwnerLoopClockTrace& m_trace;
};

EngineConfig ownerLoopClockConfig(OwnerLoopClockTrace& trace) {
    EngineConfig cfg;
    // Ordinary mode uses IPlatformBackend ticks and exercises render(dt).
    // Explicit Null boundaries need neither a window/GPU nor an audio device;
    // headless/editor modes would introduce their production 16 ms sleep.
    cfg.render = new NullRenderDevice();
    cfg.platform = new OwnerLoopClockPlatform(trace);
    cfg.audio = new OwnerLoopClockAudio(trace);
    cfg.gpuMonitor = new OwnerLoopClockGpuMonitor(trace);
    cfg.animation = new OwnerLoopClockAnimation(trace);
    cfg.miniGame = new NullMiniGameBackend();
    cfg.steam = new NullSteamBackend();
    cfg.frameLimit = 4;
    return cfg;
}

void checkOwnerLoopRegistryCleared() {
    auto& registry = BackendRegistry::instance();
    CHECK(registry.getPlatformBackend() == nullptr);
    CHECK(registry.getRenderDevice() == nullptr);
    CHECK(registry.getAudioBackend() == nullptr);
    CHECK(registry.getAudioRestore() == nullptr);
    CHECK(registry.getAnimationBackend() == nullptr);
    CHECK(registry.getLuaManager() == nullptr);
    CHECK(registry.getJobSystem() == nullptr);
}

void checkOwnerLoopClock(uint32_t fixedStepMs, const std::array<float, 4>& expectedDt) {
    ScopedEditorEvents events;
    OwnerLoopClockTrace trace;
    {
        EngineConfig cfg = ownerLoopClockConfig(trace);
        auto* clock = static_cast<OwnerLoopClockPlatform*>(cfg.platform);
        cfg.fixedStepMs = fixedStepMs;
        EngineConfig moved(std::move(cfg));
        CHECK(moved.fixedStepMs == fixedStepMs);
        Engine engine(std::move(moved));
        REQUIRE(engine.init());
        CHECK(engine.config().fixedStepMs == fixedStepMs);
        lua_State* L = engine.lua().state();
        REQUIRE(L != nullptr);
        REQUIRE(luaL_dostring(L,
            "owner_loop_dts = {}; function engine_update(dt) "
            "owner_loop_dts[#owner_loop_dts + 1] = dt end") == LUA_OK);
        SDL_FlushEvents(SDL_EVENT_FIRST, SDL_EVENT_LAST);

        // Stationary, short, over-clamp and ordinary host intervals. A fixed
        // step must ignore these; realtime must retain their distinct values.
        const std::array<uint64_t, 4> ticks{1000, 1007, 1507, 1523};
        size_t ownerPumps = 0;
        bool forcedStop = false;
        engine.run([&] {
            if (ownerPumps == ticks.size()) {
                forcedStop = true;
                engine.shutdown(); // Bound a broken frame-limit regression.
                return;
            }
            clock->ticks = ticks[ownerPumps++];
        });

        CHECK_FALSE(forcedStop);
        CHECK(ownerPumps == ticks.size());
        const auto stopped = engine.getHostSnapshot();
        CHECK(stopped.initialized); // Frame-limit exit leaves normal teardown to the owner.
        CHECK_FALSE(stopped.running);
        CHECK(stopped.completedOwnerFrames == ticks.size());
        CHECK(trace.presentations == ticks.size());
        REQUIRE(trace.audioDt.size() == expectedDt.size());
        REQUIRE(trace.gpuDt.size() == expectedDt.size());
        REQUIRE(trace.animationDt.size() == expectedDt.size());
        // Query the actual Lua function's observations after production pcall.
        REQUIRE_FALSE(forcedStop); // A defensive shutdown has already closed Lua.
        lua_getglobal(L, "owner_loop_dts");
        REQUIRE(lua_istable(L, -1));
        CHECK(lua_rawlen(L, -1) == expectedDt.size());
        for (size_t i = 0; i < expectedDt.size(); ++i) {
            CAPTURE(i);
            lua_rawgeti(L, -1, static_cast<lua_Integer>(i + 1));
            CHECK(lua_isnumber(L, -1));
            CHECK(lua_tonumber(L, -1) == doctest::Approx(expectedDt[i]));
            lua_pop(L, 1);
            CHECK(trace.audioDt[i] == doctest::Approx(expectedDt[i]));
            CHECK(trace.gpuDt[i] == doctest::Approx(expectedDt[i]));
            CHECK(trace.animationDt[i] == doctest::Approx(expectedDt[i]));
        }
        lua_pop(L, 1);
        engine.shutdown();
        CHECK_NOTHROW(engine.shutdown());
        CHECK_FALSE(engine.getHostSnapshot().initialized);
        CHECK(engine.getHostSnapshot().completedOwnerFrames == ticks.size());
        CHECK(trace.audioShutdowns == 1);
        CHECK(trace.platformShutdowns == 1);
        checkOwnerLoopRegistryCleared();
    }
    CHECK(trace.audioDestructions == 1);
    CHECK(trace.platformDestructions == 1);
}
} // namespace

TEST_CASE("Engine: fixed simulation step shares owner-loop dt and exits normally") {
    uint32_t stepMs = 16;
    float dt = 0.016f;
    SUBCASE("one millisecond lower boundary") { stepMs = 1; dt = 0.001f; }
    SUBCASE("sixteen millisecond playback step") {}
    SUBCASE("250 millisecond upper boundary") { stepMs = 250; dt = 0.250f; }
    checkOwnerLoopClock(stepMs, {dt, dt, dt, dt});
}

TEST_CASE("Engine: default realtime owner loop retains host ticks and the 250 ms clamp") {
    checkOwnerLoopClock(0, {0.0f, 0.007f, 0.250f, 0.016f});
}

TEST_CASE("Engine: opt-in Studio timings see a slow script and do not change the simulation clock") {
    ScopedEditorEvents events;
    OwnerLoopClockTrace trace;
    auto config = ownerLoopClockConfig(trace);
    bool enabled = true;
    SUBCASE("sampling enabled") {}
    SUBCASE("sampling disabled") { enabled = false; }
    config.recordFrameTimings = enabled;
    config.fixedStepMs = 16;
    config.frameLimit = 4;
    Engine engine(std::move(config));
    REQUIRE(engine.init());
    auto* L = engine.lua().state();
    REQUIRE(L != nullptr);
    lua_pushcfunction(L, [](lua_State*) -> int { SDL_Delay(4); return 0; });
    lua_setglobal(L, "test_slow_step");
    REQUIRE(luaL_dostring(L, "function engine_update(dt) test_slow_step() end") == LUA_OK);
    const auto initial = engine.getHostSnapshot();
    CHECK(initial.frameTimings.samples == 0);
    engine.run();
    const auto observed = engine.getHostSnapshot();
    CHECK(observed.completedOwnerFrames == 4);
    CHECK(observed.frameTimings.samples == (enabled ? 4 : 0));
    CHECK(observed.frameTimings.frameMs >= observed.frameTimings.scriptMs);
    if (enabled) {
        CHECK(observed.frameTimings.scriptMs >= 8.0);
        CHECK(observed.frameTimings.slowestScriptMs >= 2.0);
        CHECK(observed.frameTimings.slowestFrameMs >= observed.frameTimings.slowestScriptMs);
    } else {
        CHECK(observed.frameTimings.frameMs == 0.0);
        CHECK(observed.frameTimings.scriptMs == 0.0);
        CHECK(observed.frameTimings.slowestFrameMs == 0.0);
    }
    REQUIRE(trace.audioDt.size() == 4);
    for (const auto dt : trace.audioDt) CHECK(dt == doctest::Approx(0.016f));
    engine.shutdown();
    CHECK(engine.getHostSnapshot().frameTimings.samples == observed.frameTimings.samples);
}

TEST_CASE("Engine: invalid fixed simulation step rejects init and releases owned backends") {
    uint32_t stepMs = 251;
    SUBCASE("first invalid value") {}
    SUBCASE("maximum uint32 value") { stepMs = std::numeric_limits<uint32_t>::max(); }
    ScopedEditorEvents events;
    OwnerLoopClockTrace trace;
    {
        EngineConfig cfg = ownerLoopClockConfig(trace);
        cfg.fixedStepMs = stepMs;
        Engine engine(std::move(cfg));
        CHECK_FALSE(engine.init());
        CHECK_FALSE(engine.init());
        CHECK_FALSE(engine.getHostSnapshot().initialized);
        unsigned int ownerPumps = 0;
        engine.run([&] { ++ownerPumps; engine.shutdown(); });
        CHECK(ownerPumps == 0);
        CHECK_FALSE(engine.getHostSnapshot().running);
        CHECK(engine.getHostSnapshot().completedOwnerFrames == 0);
        CHECK(trace.audioDt.empty());
        CHECK(trace.gpuDt.empty());
        CHECK(trace.animationDt.empty());
        CHECK(trace.presentations == 0);
        CHECK_NOTHROW(engine.shutdown());
        CHECK_NOTHROW(engine.shutdown());
        checkOwnerLoopRegistryCleared();
    }
    CHECK(trace.audioDestructions == 1);
    CHECK(trace.platformDestructions == 1);
    checkOwnerLoopRegistryCleared();
}
