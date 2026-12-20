#pragma once

#include <filesystem>
#include <functional>
#include <memory>
#include <string>

struct lua_State;
struct SDL_Window;

namespace Caesura {
class ISaveProvider;
namespace carc { class ICryptoEngine; }

// The host chooses the profile once, before any game Lua executes. Only
// stable UUIDs select player data. Names, versions and install paths do not.
class PlayerProfile {
public:
    static std::shared_ptr<const PlayerProfile> open(
        const std::filesystem::path& resources, std::filesystem::path dataRoot);

    const std::string& name() const;
    std::string saveDirectory() const;
    std::unique_ptr<ISaveProvider> createSaveProvider() const;
    void installPreferences(lua_State* state) const;

    enum class Import { Imported, AlreadyImported, Cancelled, Invalid, Conflict, Failed };
    Import reviewLegacy(const std::filesystem::path& selected, carc::ICryptoEngine& crypto,
                        const std::function<bool(const std::string&)>& confirm) const;

    // A null window is used only for an explicit CLI import. Drag/drop
    // always supplies the active player window and requires confirmation.
    bool importLegacy(const std::filesystem::path& selected, carc::ICryptoEngine& crypto,
                      SDL_Window* window = nullptr) const;

private:
    struct State;
    explicit PlayerProfile(std::shared_ptr<const State> state);
    std::shared_ptr<const State> m_state;
};
} // namespace Caesura
