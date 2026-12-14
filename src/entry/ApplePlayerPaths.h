#pragma once

#include <filesystem>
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
    for (const auto& dir : {resources, content, content / "scripts", content / "scripts/kag",
                            content / "demo", content / "assets", content / "assets/fonts"}) {
        detail::requireAppleDirectory(dir);
    }
    for (const char* name : {"scripts/config.lua", "scripts/kag/init.lua", "demo/entry.lua", "demo/galgame_demo.ks",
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
    // CLI developers can launch from a project or its subdirectory. A bare
    // assets/ in an unrelated home folder must not shadow the portable kit.
    auto probe = launch;
    for (int i = 0; i < 6; ++i) {
        if (hasRuntime(probe)) return probe;
        if (probe == probe.root_path()) break;
        probe = probe.parent_path();
    }
    const auto installed = executable.parent_path();
    return hasRuntime(installed) ? installed : launch;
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
