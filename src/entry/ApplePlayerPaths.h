#pragma once

#include <filesystem>
#include <system_error>

namespace Caesura {

// The engine resolves scripts, assets and saves relative to one working
// directory. Keep the writable tree in Application Support and point only
// the three immutable subtrees at the signed bundle. iOS changes the bundle
// container path on upgrade. Never replace an author's real directory.
inline void prepareApplePlayerRoot(const std::filesystem::path& resources,
                                   std::filesystem::path writable) {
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
    for (const char* name : {"scripts", "demo", "assets"}) {
        const auto source = resources / name;
        const auto link = writable / name;
        if (!fs::is_directory(source) || fs::is_symlink(source)) {
            throw fs::filesystem_error("Missing bundle directory", source,
                                       std::make_error_code(std::errc::not_a_directory));
        }
        const auto status = fs::symlink_status(link);
        if (fs::exists(status) && !fs::is_symlink(status)) {
            throw fs::filesystem_error("Reserved player path already exists", link,
                                       std::make_error_code(std::errc::file_exists));
        }
    }
    // Create parents before children. Never traverse a redirected cache or
    // overwrite an existing file while preparing first-run state.
    for (const char* name : {"mods", "settings", "saves", "logs", "cache", "cache/ksc"}) {
        const auto directory = writable / name;
        if (fs::is_symlink(directory)) {
            throw fs::filesystem_error("Redirected player directory", directory,
                                       std::make_error_code(std::errc::invalid_argument));
        }
        fs::create_directory(directory);
    }
    for (const char* name : {"scripts", "demo", "assets"}) {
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
