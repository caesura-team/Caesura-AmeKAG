#pragma once

#include <cstddef>
#include <filesystem>
#include <functional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace Caesura::rpc::service {

// The MCP adapter only gets a scoped workspace transport. It has no general
// engine dispatcher, HTTP credential or request-controlled process to run.
using DocumentRequest = std::function<std::string(std::string_view)>;
// The composition root supplies a parser of already-authorized bytes.
// Name ranges use original byte offsets [start, end), excluding the star.
using LabelParser = std::vector<std::pair<std::size_t, std::size_t>> (*)(std::string_view);
int serveMcp(const std::filesystem::path& tools, std::string_view version,
             bool writable, DocumentRequest request, LabelParser parseLabels);

} // namespace Caesura::rpc::service
