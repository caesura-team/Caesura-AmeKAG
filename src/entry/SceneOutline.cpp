#include "SceneOutline.h"
#include "CaesuraOutlineGrammar.h"

extern "C" {
#include <lua.h>
#include <lauxlib.h>
#include <lualib.h>
}

#include <cstdlib>
#include <memory>
#include <stdexcept>

namespace Caesura {
namespace {

struct Budget {
    static constexpr std::size_t MaxBytes = 64 * 1024 * 1024;
    static constexpr int Interval = 4096;
    std::chrono::steady_clock::time_point deadline;
    std::size_t used = 0;
    int ticks = 12'000;

    bool exhausted() const {
        return ticks <= 0 || std::chrono::steady_clock::now() >= deadline;
    }
};

void* allocate(void* context, void* block, std::size_t previous, std::size_t requested) {
    auto& budget = *static_cast<Budget*>(context);
    // On a fresh allocation Lua uses the old-size argument for a type tag.
    const auto remaining = budget.used - (block ? previous : 0);
    if (!requested) {
        std::free(block);
        budget.used = remaining;
        return nullptr;
    }
    if (requested > Budget::MaxBytes - remaining) return nullptr;
    void* result = std::realloc(block, requested);
    if (result) budget.used = remaining + requested;
    return result;
}

void count(lua_State* state, lua_Debug*) {
    void* context = nullptr;
    lua_getallocf(state, &context);
    auto& budget = *static_cast<Budget*>(context);
    --budget.ticks;
    if (budget.exhausted()) luaL_error(state, "outline limit");
}

// Only trusted chunks are compiled. Project bytes are a string argument,
// never source for Lua. No package loaders, file or process APIs are exposed.
int requirePeg(lua_State* state) {
    if (luaL_checkstring(state, 1) != std::string_view("lpeg")) return luaL_error(state, "unknown module");
    lua_pushvalue(state, lua_upvalueindex(1));
    return 1;
}

void load(lua_State* state, int env, const char* name, const void* bytes, std::size_t size) {
    if (luaL_loadbufferx(state, static_cast<const char*>(bytes), size, name, "t") != LUA_OK) lua_error(state);
    lua_pushvalue(state, env);
    lua_setupvalue(state, -2, 1);
}

// The offset API can return a prefix for incomplete input. Check the full
// parse first and compare only labels: empty dialogue blocks have different
// token counts in the two views. No macro expansion or expression evaluation.
constexpr char Collect[] = R"lua(
local tokenizer, source = ...
local bom = source:sub(1,3) == "\239\187\191" and 3 or 0
local names = {}
for _, token in ipairs(tokenizer.parse(source)) do
    if token.type == "label" then names[#names+1] = token.name end
end
local result, seen, depth = {}, 0, 0
for _, token in ipairs(tokenizer.parse_with_offsets(source)) do
    local cmd = token.cmd
    local start = bom + token.offset
    if cmd == "iscript" or cmd == "endscript"
        or (token.type == "text" and source:sub(start, start+2) == '"""') then
        return nil
    elseif cmd == "macro" then
        depth = depth + 1
    elseif cmd == "endmacro" then
        if depth == 0 then return nil end
        depth = depth - 1
    elseif token.type == "label" then
        seen = seen + 1
        if names[seen] ~= token.name then return nil end
        if depth == 0 then
            result[#result+1] = start
            result[#result+1] = bom + token.end_offset
        end
    end
end
if seen ~= #names or depth ~= 0 then return nil end
return result
)lua";

// Keep allocation and module setup inside lua_pcall. No C++ owner may
// straddle an unprotected Lua error (the bundled library uses longjmp).
int collect(lua_State* state) {
    const auto* source = static_cast<const std::string_view*>(lua_touserdata(state, 1));
    luaopen_base(state);
    lua_newtable(state);
    const int env = lua_gettop(state);
    for (const char* key : {"type", "getmetatable", "setmetatable", "rawget", "error",
                            "ipairs", "pairs", "next", "tostring"}) {
        lua_getglobal(state, key);
        lua_setfield(state, env, key);
    }
    luaopen_string(state);
    lua_setfield(state, env, "string");
    luaopen_math(state);
    lua_setfield(state, env, "math");
    luaopen_table(state);
    lua_setfield(state, env, "table");

    load(state, env, "=outline", Collect, sizeof(Collect) - 1);
    load(state, env, "=lpeg", OutlineLpeg, sizeof(OutlineLpeg));
    lua_call(state, 0, 1);
    lua_pushcclosure(state, requirePeg, 1);
    lua_setfield(state, env, "require");
    load(state, env, "=tokenizer", OutlineTokenizer, sizeof(OutlineTokenizer));
    lua_call(state, 0, 1);
    lua_pushlstring(state, source->data(), source->size());
    lua_call(state, 2, 1);
    return 1;
}

} // namespace

std::vector<std::pair<std::size_t, std::size_t>> sceneLabelRanges(
    std::string_view source, std::chrono::steady_clock::time_point deadline) {
    Budget budget{deadline};
    std::unique_ptr<lua_State, decltype(&lua_close)> vm(lua_newstate(allocate, &budget), lua_close);
    if (!vm) throw std::length_error("outline memory");
    auto* state = vm.get();
    lua_sethook(state, count, LUA_MASKCOUNT, Budget::Interval);
    lua_pushcfunction(state, collect);
    lua_pushlightuserdata(state, &source);
    const int status = lua_pcall(state, 1, 1, 0);
    // The count hook does not run inside a native string operation.
    // Recheck the deadline even if the final operation returned normally.
    if (status == LUA_ERRMEM || budget.exhausted()) throw std::length_error("outline limit");
    if (status != LUA_OK || !lua_istable(state, -1)) throw std::invalid_argument("incomplete scene");

    const auto size = lua_rawlen(state, -1);
    if (size % 2 || size > source.size()) throw std::invalid_argument("invalid positions");
    std::vector<std::pair<std::size_t, std::size_t>> labels;
    labels.reserve(size / 2);
    for (std::size_t i = 1; i < size; i += 2) {
        lua_rawgeti(state, -1, static_cast<lua_Integer>(i));
        lua_rawgeti(state, -2, static_cast<lua_Integer>(i + 1));
        const auto begin = static_cast<std::size_t>(lua_tointeger(state, -2));
        const auto end = static_cast<std::size_t>(lua_tointeger(state, -1));
        lua_pop(state, 2);
        if (!begin || begin >= end || end > source.size() || source[begin - 1] != '*' ||
            (!labels.empty() && begin <= labels.back().second)) {
            throw std::invalid_argument("invalid label span");
        }
        labels.emplace_back(begin, end);
    }
    return labels;
}

} // namespace Caesura
