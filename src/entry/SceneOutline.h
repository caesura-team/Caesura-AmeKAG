#pragma once

#include <chrono>
#include <cstddef>
#include <string_view>
#include <utility>
#include <vector>

namespace Caesura {

// Half-open byte ranges of star label names in the original UTF-8 document.
// No path, game VM or project-controlled module is available to the reader.
std::vector<std::pair<std::size_t, std::size_t>> sceneLabelRanges(
    std::string_view source, std::chrono::steady_clock::time_point deadline);

} // namespace Caesura
