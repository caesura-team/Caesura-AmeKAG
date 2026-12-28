#pragma once

#include <filesystem>
#include <fstream>
#include <nlohmann_json.hpp>
#include <string>
#include <system_error>
#include <vector>

namespace Caesura {

namespace detail {
inline void requireAppleDirectory(const std::filesystem::path& path) {
    namespace fs = std::filesystem;
    if (!fs::is_directory(fs::symlink_status(path))) {
        throw fs::filesystem_error("Missing or redirected application directory", path,
                                   std::make_error_code(std::errc::not_a_directory));
    }
}

inline void requireAppleResource(const std::filesystem::path& path) {
    namespace fs = std::filesystem;
    if (!fs::is_regular_file(fs::symlink_status(path)) || fs::file_size(path) == 0) {
        throw fs::filesystem_error("Missing or invalid application resource", path,
                                   std::make_error_code(std::errc::invalid_argument));
    }
}

struct GameLaunch {
    std::string id, archive;
};

inline GameLaunch requireAppleGame(const std::filesystem::path& content) {
    namespace fs = std::filesystem;
    const auto manifest = content.parent_path() / "CaesuraPlayer.json";
    const auto invalid = [&] {
        throw fs::filesystem_error("Invalid authored game launch metadata", manifest,
                                   std::make_error_code(std::errc::invalid_argument));
    };
    for (const auto& path : {content.parent_path(), content, content / "assets", content / "assets/fonts",
                             content / "scripts", content / "scripts/kag", content / "projects"}) {
        requireAppleDirectory(path);
    }
    for (const auto* name : {"scripts/config.lua", "scripts/kag/init.lua", "caesura.game.json", "BUILD-INFO.json",
                             "assets/fonts/NotoSansCJKsc-Regular.otf"}) {
        requireAppleResource(content / name);
    }
    requireAppleResource(manifest);
    try {
        using Json = nlohmann::json;
        if (fs::file_size(manifest) > 16384) invalid();
        std::ifstream input(manifest, std::ios::binary);
        size_t keys = 0;
        const auto launch = Json::parse(input, [&](int depth, Json::parse_event_t event, Json&) {
            if (depth > 1) invalid();
            if (event == Json::parse_event_t::key) ++keys;
            return true;
        });
        if (keys != 5 || !launch.is_object() || launch.size() != 5 ||
            !launch.at("schema").is_number_unsigned() || launch.at("schema") != 1) invalid();
        auto id = launch.at("gameId").get<std::string>();
        auto digest = launch.at("sourceSha256").get<std::string>();
        if (id.size() != 36 || id.find_first_not_of("0123456789abcdef-") != std::string::npos ||
            digest.size() != 64 || digest.find_first_not_of("0123456789abcdef") != std::string::npos) invalid();
        const auto resource = [&](const char* field) {
            const auto text = launch.at(field).get<std::string>();
            if (!text.starts_with("projects/") || text.find_first_of("\\:") != std::string::npos ||
                text.find('\0') != std::string::npos || text.find("//") != std::string::npos) invalid();
            const auto relative = fs::u8path(text);
            auto parent = content;
            for (const auto& component : relative.parent_path()) {
                if (component.empty() || component == "." || component == "..") invalid();
                parent /= component;
                requireAppleDirectory(parent);
            }
            requireAppleResource(content / relative);
            return relative;
        };
        const auto boot = resource("boot");
        const auto entry = resource("entry");
        const auto withinProject = entry.lexically_relative(boot.parent_path());
        if (boot.filename() != "caesura-boot.lua" || boot.parent_path().parent_path() != "projects" ||
            withinProject.empty() || *withinProject.begin() == "..") invalid();
        return {std::move(id), std::move(digest)};
    } catch (const nlohmann::json::exception&) {
        throw fs::filesystem_error("Invalid authored game launch JSON", manifest,
                                   std::make_error_code(std::errc::invalid_argument));
    }
}
} // namespace detail

// The same installed Mach-O runs both from the portable kit and as the
// Finder application. The caller supplies the actual dyld image path, not
// argv[0]. Never interpret a damaged application as a portable installation.
inline std::filesystem::path macApplicationContent(const std::filesystem::path& executable) {
    namespace fs = std::filesystem;
    const auto bin = executable.parent_path();
    const auto contents = bin.parent_path();
    if (bin.filename() != "MacOS" || contents.filename() != "Contents" ||
        contents.parent_path().extension() != ".app") {
        return {};
    }
    const auto resources = contents / "Resources";
    const auto content = resources / "CaesuraContent";
    const auto game = resources / "CaesuraGame";
    if (fs::exists(fs::symlink_status(game)) || fs::exists(fs::symlink_status(resources / "CaesuraPlayer.json"))) {
        if (fs::exists(fs::symlink_status(content))) {
            throw fs::filesystem_error("Ambiguous application contents", resources,
                                       std::make_error_code(std::errc::invalid_argument));
        }
        detail::requireAppleGame(game);
        return game;
    }
    for (const auto& dir : {resources, content, content / "scripts", content / "scripts/kag",
                            content / "demo", content / "assets", content / "assets/fonts"}) {
        detail::requireAppleDirectory(dir);
    }
    for (const char* name : {"scripts/config.lua", "scripts/kag/init.lua", "demo/entry.lua", "demo/galgame_demo.Ksn",
                             "assets/fonts/NotoSansCJKsc-Regular.otf"}) {
        detail::requireAppleResource(content / name);
    }
    return content;
}

inline std::filesystem::path macCliResourceRoot(const std::filesystem::path& executable,
                                                const std::filesystem::path& launch) {
    namespace fs = std::filesystem;
    const auto hasRuntime = [](const fs::path& dir) {
        std::error_code ec;
        return fs::is_directory(dir / "assets", ec) &&
               fs::is_regular_file(dir / "scripts/config.lua", ec) &&
               fs::is_regular_file(dir / "scripts/kag/init.lua", ec);
    };
    const auto installed = executable.parent_path();
    if (fs::exists(fs::symlink_status(installed / "caesura.game.json"))) return installed;
    // CLI developers can launch from a project or its subdirectory. A bare
    // assets/ in an unrelated home folder must not shadow the portable kit.
    auto probe = launch;
    for (int i = 0; i < 6; ++i) {
        if (hasRuntime(probe)) return probe;
        if (probe == probe.root_path()) break;
        probe = probe.parent_path();
    }
    return hasRuntime(installed) ? installed : launch;
}

// Authored bundles never borrow the demonstration player's writable tree.
// Select the already validated game profile, then isolate runtime caches by
// the byte identity of the original ZIP. Saves live above these build roots.
inline std::filesystem::path prepareAppleGameRoot(const std::filesystem::path& content,
                                                  const std::filesystem::path& profile) {
    namespace fs = std::filesystem;
    const auto launch = detail::requireAppleGame(content);
    detail::requireAppleDirectory(profile);
    if (!profile.is_absolute() || profile.filename() != launch.id || !content.is_absolute()) {
        throw fs::filesystem_error("Authored game profile mismatch", profile,
                                   std::make_error_code(std::errc::invalid_argument));
    }
    const auto runtime = profile / "runtime" / launch.archive;
    for (const auto& dir : {profile / "runtime", runtime, runtime / "logs", runtime / "mods",
                            runtime / "cache", runtime / "cache/ksc"}) {
        fs::create_directory(dir);
        detail::requireAppleDirectory(dir);
    }
    for (const char* name : {"assets", "scripts", "projects", "shaders"}) {
        const auto source = content / name;
        const auto link = runtime / name;
        if (source.filename() == "shaders" && !fs::exists(fs::symlink_status(source))) continue;
        detail::requireAppleDirectory(source);
        const auto status = fs::symlink_status(link);
        if (fs::is_symlink(status)) {
            if (fs::read_symlink(link) == source) continue;
            fs::remove(link); // Only replace a stale link after the app moved.
        } else if (fs::exists(status)) {
            throw fs::filesystem_error("Reserved authored game path occupied", link,
                                       std::make_error_code(std::errc::file_exists));
        }
        fs::create_directory_symlink(source, link);
    }
    if (fs::exists(fs::symlink_status(content / "cache"))) {
        detail::requireAppleDirectory(content / "cache");
        detail::requireAppleDirectory(content / "cache/ksc");
        for (const auto& item : fs::directory_iterator(content / "cache/ksc")) {
            const auto target = runtime / "cache/ksc" / item.path().filename();
            detail::requireAppleResource(item.path());
            if (item.path().extension() != ".ksc") {
                throw fs::filesystem_error("Unexpected game cache entry", item.path(),
                                           std::make_error_code(std::errc::invalid_argument));
            }
            if (fs::exists(fs::symlink_status(target))) detail::requireAppleResource(target);
            else fs::copy_file(item.path(), target);
        }
    }
    return runtime;
}

// The engine resolves scripts, assets and saves relative to one working
// directory. Keep the writable tree in Application Support and point the
// immutable subtrees at the signed bundle. iOS changes the bundle
// container path on upgrade. Never replace an author's real directory.
inline void prepareApplePlayerRoot(const std::filesystem::path& resources,
                                   std::filesystem::path writable, bool desktopEditor = false) {
    namespace fs = std::filesystem;
    // SDL returns a trailing slash. Check the directory entry itself.
    if (!writable.has_filename()) writable = writable.parent_path();
    if (!resources.is_absolute() || !writable.is_absolute() ||
        writable == writable.root_path() || fs::is_symlink(writable) ||
        !fs::is_directory(writable) || fs::is_symlink(resources) ||
        fs::equivalent(resources, writable)) {
        throw fs::filesystem_error("Invalid Apple player roots", resources, writable,
                                   std::make_error_code(std::errc::invalid_argument));
    }
    std::vector<const char*> immutable = {"scripts", "demo", "assets"};
    std::vector<const char*> profile = {"mods", "settings", "saves", "logs", "cache", "cache/ksc"};
    if (desktopEditor) {
        for (const char* name : {"tools", "tools/project_templates", "web-editor", "web-editor/dist"})
            detail::requireAppleDirectory(resources / name);
        detail::requireAppleResource(resources / "web-editor/dist/index.html");
        immutable.push_back("tools");
        profile.push_back("projects");
    }
    for (const char* name : immutable) {
        const auto source = resources / name;
        const auto link = writable / name;
        detail::requireAppleDirectory(source);
        const auto status = fs::symlink_status(link);
        if (fs::exists(status) && !fs::is_symlink(status)) {
            throw fs::filesystem_error("Reserved player path already exists", link,
                                       std::make_error_code(std::errc::file_exists));
        }
    }
    // Create parents before children. Never traverse a redirected cache or
    // overwrite an existing file while preparing first-run state.
    for (const char* name : profile) {
        const auto directory = writable / name;
        if (fs::is_symlink(directory)) {
            throw fs::filesystem_error("Redirected player directory", directory,
                                       std::make_error_code(std::errc::invalid_argument));
        }
        fs::create_directory(directory);
    }
    for (const char* name : immutable) {
        const auto source = resources / name;
        const auto link = writable / name;
        if (fs::is_symlink(link)) {
            if (fs::read_symlink(link) == source) continue;
            fs::remove(link); // Only the stale link, never the old bundle.
        }
        fs::create_directory_symlink(source, link);
    }
}

} // namespace Caesura
