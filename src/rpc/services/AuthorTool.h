#pragma once

#include <filesystem>
#include <string>
#include <vector>

namespace Caesura::rpc::service {

struct ToolReply {
    int status = -1;
    std::string output;
};

std::string authorPath(const std::filesystem::path& path);
// root is the engine's own resource anchor, never the author's project.
ToolReply runAuthorTool(const std::filesystem::path& root, const std::vector<std::string>& arguments);

} // namespace Caesura::rpc::service
