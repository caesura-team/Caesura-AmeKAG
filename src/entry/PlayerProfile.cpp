#include "PlayerProfile.h"

#include "../archive/api/ICryptoEngine.h"
#include "../storage/LocalFileSaveProvider.h"
#include "../storage/SaveManager.h"

#include <SDL3/SDL_filesystem.h>
#include <SDL3/SDL_messagebox.h>
#include <nlohmann_json.hpp>
extern "C" {
#include <lua.h>
}

#include <algorithm>
#include <array>
#include <charconv>
#include <cmath>
#include <cstdio>
#include <stdexcept>
#include <string_view>
#include <unordered_set>
#include <utility>
#include <vector>

namespace Caesura {
namespace {
namespace fs = std::filesystem;
using Json = nlohmann::json;
constexpr size_t MaxIdentity = 16 * 1024;
constexpr size_t MaxPreference = 256 * 1024;
constexpr size_t MaxSlot = 10 * 1024 * 1024;

std::string utf8(const fs::path& path) {
    const auto bytes = path.u8string();
    return {reinterpret_cast<const char*>(bytes.data()), bytes.size()};
}

void require(bool valid) {
    if (!valid) throw std::runtime_error("Invalid player data");
}

// Reject ambiguous keys and unbounded nested input before any migration.
// The save decoder receives the original bytes, not reserialized JSON.
Json parse(const std::string& bytes, int maxDepth, size_t maxValues) {
    std::vector<std::unordered_set<std::string>> objects;
    size_t values = 0;
    using Event = Json::parse_event_t;
    return Json::parse(bytes, [&](int depth, Event event, Json& value) {
        require(depth <= maxDepth);
        if (event == Event::object_start || event == Event::array_start || event == Event::value) {
            require(++values <= maxValues);
        }
        if (event == Event::object_start) objects.emplace_back();
        else if (event == Event::object_end) objects.pop_back();
        else if (event == Event::key) {
            require(!objects.empty() && objects.back().insert(value.get<std::string>()).second);
        }
        return true;
    });
}

bool validId(std::string_view id) {
    if (id.size() != 36 || id[14] != '4' || std::string_view("89ab").find(id[19]) == std::string_view::npos)
        return false;
    for (size_t i = 0; i < id.size(); ++i) {
        if (i == 8 || i == 13 || i == 18 || i == 23) {
            if (id[i] != '-') return false;
        } else if (!(id[i] >= '0' && id[i] <= '9') && !(id[i] >= 'a' && id[i] <= 'f')) {
            return false;
        }
    }
    return true;
}

bool validVersion(std::string_view version) {
    if (version.empty() || version.size() > 64) return false;
    const auto alnum = [](char ch) {
        return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9');
    };
    return alnum(version.front()) && std::all_of(version.begin(), version.end(), [&](char ch) {
        return alnum(ch) || ch == '.' || ch == '+' || ch == '_' || ch == '-';
    });
}

bool plain(std::string_view text, size_t limit) {
    if (text.empty() || text.size() > 4 * limit) return false;
    size_t characters = 0;
    for (size_t i = 0; i < text.size(); ++i) {
        const auto byte = static_cast<unsigned char>(text[i]);
        if (byte < 32 || byte == 127 ||
            (byte == 0xc2 && i + 1 < text.size() && static_cast<unsigned char>(text[i + 1]) < 0xa0)) return false;
        if ((byte & 0xc0) != 0x80) ++characters;
    }
    return characters <= limit;
}

bool validName(std::string_view name) {
    if (!plain(name, 128)) return false;
    for (const auto* space : {" ", "\xef\xbb\xbf", "\xc2\xa0", "\xe1\x9a\x80", "\xe2\x80\xa8",
                              "\xe2\x80\xa9", "\xe2\x80\xaf", "\xe2\x81\x9f", "\xe3\x80\x80"}) {
        if (name.starts_with(space) || name.ends_with(space)) return false;
    }
    auto wideSpace = [](std::string_view end) {
        return end.starts_with("\xe2\x80") && static_cast<unsigned char>(end[2]) <= 0x8a;
    };
    return name.size() < 3 || (!wideSpace(name) && !wideSpace(name.substr(name.size() - 3)));
}

std::string digest(carc::ICryptoEngine& crypto, const std::string& bytes) {
    std::array<uint8_t, 32> value{};
    crypto.sha256(reinterpret_cast<const uint8_t*>(bytes.data()), bytes.size(), value.data(), value.size());
    constexpr std::string_view hex = "0123456789abcdef";
    std::string result;
    for (auto b : value) {
        result += hex[b >> 4];
        result += hex[b & 15];
    }
    require(result != std::string(64, '0'));
    return result;
}

int slotNumber(std::string_view name) {
    if (name == "save_quick.json") return -1;
    if (name == "save_auto.json") return -2;
    require(name.starts_with("save_") && name.ends_with(".json") && name.size() >= 11 && name.size() <= 12);
    const auto digits = name.substr(5, name.size() - 10);
    int slot = -1;
    const auto end = digits.data() + digits.size();
    const auto parsed = std::from_chars(digits.data(), end, slot);
    require(parsed.ec == std::errc{} && parsed.ptr == end && slot >= 0 && slot <= 99 &&
            digits == std::to_string(slot));
    return slot;
}

bool preferenceField(std::string_view group, std::string_view key, const Json& value) {
    if (!plain(key, 128)) return false;
    if (group == "music") return value.is_boolean();
    if (key == "window_title" || key == "thumbnail_format" || key == "skip_mode") {
        return value.is_string() && plain(value.get_ref<const std::string&>(), 256);
    }
    if (key == "fullscreen" || key == "vsync" || key == "enable_skip" ||
        key == "enable_auto" || key == "show_backlog") return value.is_boolean();
    if (!value.is_number()) return false;
    const auto number = value.get<double>();
    if (!std::isfinite(number)) return false;
    if (key == "bgm_volume" || key == "se_volume" || key == "voice_volume") return number >= 0 && number <= 1;
    if (number != std::floor(number)) return false;
    if (key == "thumbnail_quality") return number >= 0 && number <= 100;
    if (key == "window_width" || key == "window_height" || key == "screen_width" || key == "screen_height") {
        return number > 0 && number <= 32768;
    }
    return (key == "text_speed" || key == "auto_speed" || key == "font_size") && number >= 0 && number <= 1000000;
}

std::string stringAt(lua_State* state, int index, size_t limit) {
    require(lua_type(state, index) == LUA_TSTRING);
    size_t length = 0;
    const auto* bytes = lua_tolstring(state, index, &length);
    require(length <= limit);
    return {bytes, length};
}

// Protected by lua_pcall below. A Lua allocation failure must not jump
// over destructors of the parsed JSON tree or strings in preference().
int pushPreferences(lua_State* state) {
    const auto& data = *static_cast<const Json*>(lua_touserdata(state, 1));
    lua_createtable(state, 0, static_cast<int>(data.size()));
    for (auto it = data.begin(); it != data.end(); ++it) {
        lua_pushlstring(state, it.key().data(), it.key().size());
        if (it->is_boolean()) lua_pushboolean(state, it->get<bool>());
        else if (it->is_number()) lua_pushnumber(state, it->get<double>());
        else {
            const auto& text = it->get_ref<const std::string&>();
            lua_pushlstring(state, text.data(), text.size());
        }
        lua_rawset(state, -3);
    }
    return 1;
}

// This API accepts fixed setting groups and flat scalar data only. Lua can
// neither choose a filesystem path nor evaluate bytes from the profile.
int preference(lua_State* state) {
    const bool writing = lua_toboolean(state, lua_upvalueindex(2)) != 0;
    const int previous = lua_gettop(state);
    try {
        auto* storage = static_cast<const PlayerDirectory*>(lua_touserdata(state, lua_upvalueindex(1)));
        require(storage && lua_checkstack(state, 6));
        const auto group = stringAt(state, 1, 16);
        require(group == "config" || group == "volume" || group == "window" ||
                group == "system" || group == "music");
        const auto file = group + ".json";
        if (writing) {
            require(lua_istable(state, 2));
            auto data = Json::object();
            size_t budget = 0;
            lua_pushnil(state);
            while (lua_next(state, 2)) {
                const auto key = stringAt(state, -2, 512);
                Json value;
                switch (lua_type(state, -1)) {
                case LUA_TBOOLEAN: value = lua_toboolean(state, -1) != 0; break;
                case LUA_TNUMBER:
                    if (lua_isinteger(state, -1)) value = lua_tointeger(state, -1);
                    else value = lua_tonumber(state, -1);
                    break;
                case LUA_TSTRING: value = stringAt(state, -1, 1024); break;
                default: throw std::runtime_error("Unsupported preference type");
                }
                budget += key.size() + (value.is_string() ? value.get_ref<const std::string&>().size() : 8);
                require(data.size() < 4096 && budget <= MaxPreference && preferenceField(group, key, value));
                data[key] = std::move(value);
                lua_pop(state, 1);
            }
            const auto bytes = data.dump();
            require(bytes.size() <= MaxPreference && storage->put(file, bytes));
            lua_pushboolean(state, true);
        } else {
            const auto bytes = storage->read(file, MaxPreference);
            require(bytes.has_value());
            auto data = parse(*bytes, 1, 4097);
            require(data.is_object() && data.size() <= 4096);
            for (const auto& [key, value] : data.items()) {
                require(preferenceField(group, key, value));
            }
            lua_pushcfunction(state, pushPreferences);
            lua_pushlightuserdata(state, &data);
            require(lua_pcall(state, 1, 1, 0) == LUA_OK);
        }
    } catch (const std::exception&) {
        lua_settop(state, previous);
        if (writing) lua_pushboolean(state, false);
        else lua_pushnil(state);
    }
    return 1;
}

} // namespace


struct PlayerProfile::State {
    std::string gameId;
    std::string displayName;
    PlayerDirectory game;
    PlayerDirectory saves;
    PlayerDirectory settings;

    State(const fs::path& base, std::string id, std::string name)
        : gameId(std::move(id)), displayName(std::move(name)), game(base / gameId, true),
          saves(game.path() / "saves", true), settings(game.path() / "settings", true) {}
};

PlayerProfile::PlayerProfile(std::shared_ptr<const State> state) : m_state(std::move(state)) {}

std::shared_ptr<const PlayerProfile> PlayerProfile::open(const fs::path& resources, fs::path dataRoot) {
    std::string id, name;
    try {
        constexpr auto metadata = "caesura.game.json";
        const auto status = fs::symlink_status(resources / metadata);
        if (status.type() == fs::file_type::not_found) return {};
        require(fs::is_regular_file(status));
        const auto bytes = PlayerDirectory(resources).read(metadata, MaxIdentity);
        require(bytes.has_value());
        const auto info = parse(*bytes, 1, 5);
        require(info.is_object() && info.size() == 4 &&
                info.at("schema").is_number_unsigned() && info.at("schema") == 1);
        id = info.at("gameId").get<std::string>();
        name = info.at("name").get<std::string>();
        require(validId(id) && validName(name) && validVersion(info.at("version").get<std::string>()));
    } catch (const std::exception&) {
        throw std::runtime_error("INVALID_IDENTITY");
    }

    try {
        if (dataRoot.empty()) {
            std::unique_ptr<char, decltype(&SDL_free)> base(SDL_GetPrefPath("Caesura", "Games"), SDL_free);
            require(base != nullptr);
            dataRoot = fs::u8path(base.get());
        }
        const PlayerDirectory root(dataRoot);
        auto state = std::make_shared<State>(root.path(), std::move(id), std::move(name));
        return std::shared_ptr<const PlayerProfile>(new PlayerProfile(std::move(state)));
    } catch (const std::exception&) {
        throw std::runtime_error("UNSAFE_PROFILE");
    }
}

const std::string& PlayerProfile::name() const { return m_state->displayName; }
std::string PlayerProfile::saveDirectory() const { return utf8(m_state->saves.path()); }

std::unique_ptr<ISaveProvider> PlayerProfile::createSaveProvider() const {
    auto location = std::make_shared<PlayerSaveLocation>(PlayerSaveLocation{m_state->saves, m_state->gameId});
    return std::make_unique<LocalFileSaveProvider>(std::move(location));
}

void PlayerProfile::installPreferences(lua_State* state) const {
    for (bool writing : {false, true}) {
        lua_pushlightuserdata(state, const_cast<PlayerDirectory*>(&m_state->settings));
        lua_pushboolean(state, writing);
        lua_pushcclosure(state, preference, 2);
        lua_setfield(state, -2, writing ? "savePreference" : "loadPreference");
    }
    // A script can identify its own logical namespace without learning the
    // OS account name or obtaining arbitrary host filesystem access.
    lua_getglobal(state, "KAG");
    if (lua_istable(state, -1)) {
        const auto logical = "player://" + m_state->gameId + "/saves/";
        lua_pushlstring(state, logical.data(), logical.size());
        lua_pushcclosure(state, [](lua_State* lua) {
            lua_pushvalue(lua, lua_upvalueindex(1));
            return 1;
        }, 1);
        lua_setfield(state, -2, "get_save_dir");
    }
    lua_pop(state, 1);
}

PlayerProfile::Import PlayerProfile::reviewLegacy(const fs::path& selected, carc::ICryptoEngine& crypto,
                                                 const std::function<bool(const std::string&)>& confirm) const {
    std::string leaf, bytes;
    try {
        require(selected.is_absolute());
        leaf = utf8(selected.filename());
        const int slot = slotNumber(leaf);
        const PlayerDirectory source(selected.parent_path());
        require(!fs::equivalent(source.path(), m_state->saves.path()));
        auto original = source.read(leaf, MaxSlot);
        require(original.has_value());
        // Bound parse depth and reject duplicate keys before using the
        // ordinary save decoder and its real migration chain.
        const auto envelope = parse(*original, 66, 100032);
        require(envelope.is_object());
        SaveManager verifier;
        verifier.setSaveProvider(createSaveProvider());
        verifier.init(saveDirectory());
        require(verifier.canImportPlayerSlot(slot, *original));
        bytes = std::move(*original);
    } catch (const std::exception&) {
        return Import::Invalid;
    }

    try {
        const auto existing = m_state->saves.read(leaf, MaxSlot);
        if (existing && *existing != bytes) return Import::Conflict;
        if (!confirm || !confirm(leaf)) return Import::Cancelled;
        const PlayerDirectory source(selected.parent_path());
        require(source.read(leaf, MaxSlot) == bytes);
        const PlayerDirectory backups(m_state->game.path() / "legacy-backups", true);
        const PlayerDirectory backup(backups.path() / digest(crypto, bytes), true);
        if (!backup.read(leaf, MaxSlot)) backup.put(leaf, bytes, true);
        require(backup.read(leaf, MaxSlot) == bytes && source.read(leaf, MaxSlot) == bytes);
        const bool created = !existing && m_state->saves.put(leaf, bytes, true);
        const auto published = m_state->saves.read(leaf, MaxSlot);
        if (published && *published != bytes) return Import::Conflict;
        require(published && *published == bytes);
        return created ? Import::Imported : Import::AlreadyImported;
    } catch (const std::exception&) {
        return Import::Failed;
    }
}

bool PlayerProfile::importLegacy(const fs::path& selected, carc::ICryptoEngine& crypto, SDL_Window* window) const {
    const auto outcome = reviewLegacy(selected, crypto, [&](const std::string& leaf) {
        if (!window) return true; // explicit command-line selection
        const auto prompt = "将 " + leaf + " 导入《" + name() + "》？\n\n"
            "请确认存档来自这个作品。导入前会创建备份，原文件保持不变。已有的不同进度不会被覆盖。";
        constexpr SDL_MessageBoxButtonData buttons[]{
            {SDL_MESSAGEBOX_BUTTON_ESCAPEKEY_DEFAULT | SDL_MESSAGEBOX_BUTTON_RETURNKEY_DEFAULT, 0, "取消"},
            {0, 1, "备份并导入"},
        };
        const SDL_MessageBoxData question{SDL_MESSAGEBOX_INFORMATION, window, "导入旧存档",
                                          prompt.c_str(), 2, buttons, nullptr};
        int choice = -1;
        return SDL_ShowMessageBox(&question, &choice) && choice == 1;
    });
    auto report = [&](bool ok, const char* code, const char* explanation) {
        std::fprintf(stderr, "[PlayerProfile] %s\n", code);
        if (window) {
            SDL_ShowSimpleMessageBox(ok ? SDL_MESSAGEBOX_INFORMATION : SDL_MESSAGEBOX_ERROR,
                                     "导入旧存档", explanation, window);
        }
        return ok;
    };
    switch (outcome) {
    case Import::Imported:
        return report(true, "IMPORTED", "已备份并导入。请在读档界面选择该槽位，或用 F6 读取快速存档。");
    case Import::AlreadyImported:
        return report(true, "ALREADY_IMPORTED", "此存档已经导入，保留现有进度。");
    case Import::Cancelled:
        return false;
    case Import::Conflict:
        return report(false, "SLOT_CONFLICT", "该槽位已有不同进度。新旧存档都已保留，未覆盖任何一份。");
    case Import::Invalid:
        return report(false, "INVALID_LEGACY_SAVE",
                      "请选择原游戏 saves 目录中的有效存档（save_0.json 至 save_99.json、"
                      "save_quick.json 或 save_auto.json）。不支持加密存档或链接。");
    case Import::Failed:
        return report(false, "IMPORT_FAILED",
                      "无法核对备份或写入结果。请保留旧档，检查存储目录权限、文件占用和剩余空间后重试。");
    }
    return false;
}

} // namespace Caesura
