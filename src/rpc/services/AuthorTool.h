#pragma once

#include <filesystem>
#include <string>
#include <string_view>
#include <vector>

namespace Caesura::rpc::service {

struct ToolReply {
    int status = -1;
    std::string output;
};

std::string authorPath(const std::filesystem::path& path);
// root is the engine's own resource anchor, never the author's project.
// An optional input buffer goes to the child's own pipe, never the MCP stream.
ToolReply runAuthorTool(const std::filesystem::path& root, const std::vector<std::string>& arguments,
                        std::string_view input = {});

} // namespace Caesura::rpc::service
