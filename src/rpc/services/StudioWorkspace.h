#pragma once

#include <filesystem>

namespace Caesura::carc {
class ICryptoEngine;
}

namespace Caesura::rpc::service {

// Serve a single explicitly selected author project until the parent closes stdin.
int runStudioWorkspace(const std::filesystem::path& root, carc::ICryptoEngine& crypto);

} // namespace Caesura::rpc::service
