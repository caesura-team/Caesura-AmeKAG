#pragma once

#include <filesystem>
#include <functional>
#include <string>
#include <string_view>

namespace Caesura::rpc::service {

// The MCP adapter only gets a scoped workspace transport. It has no general
// engine dispatcher, HTTP credential or request-controlled process to run.
using DocumentRequest = std::function<std::string(std::string_view)>;
int serveMcp(const std::filesystem::path& tools, std::string_view version,
             bool writable, DocumentRequest request);

} // namespace Caesura::rpc::service
