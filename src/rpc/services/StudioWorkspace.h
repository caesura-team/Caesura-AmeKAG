#pragma once

#include "McpServer.h"

#include <filesystem>
#include <optional>
#include <string>
#include <string_view>

namespace Caesura::carc {
class ICryptoEngine;
}

namespace Caesura::rpc::service {

struct StudioProjectInfo {
    std::string entry;
    std::string text;
    std::string folderKey;
    bool legacyKs = false;
};

// Use the same document inventory and confined reads as the desktop editor.
std::string studioFolderKey(const std::filesystem::path& root);
std::optional<StudioProjectInfo> inspectStudioProject(const std::filesystem::path& root, bool readEntry = false);

// Serve a single explicitly selected author project until the parent closes stdin.
int runMcpWorkspace(const std::filesystem::path& root, const std::filesystem::path& tools,
                    carc::ICryptoEngine& crypto, std::string_view version, bool writable, LabelParser parseLabels);
int runStudioWorkspace(const std::filesystem::path& root, carc::ICryptoEngine& crypto);

} // namespace Caesura::rpc::service
