#include "AuthorTool.h"

#include <SDL3/SDL_process.h>
#include <SDL3/SDL_properties.h>
#include <SDL3/SDL_stdinc.h>
#include <SDL3/SDL_timer.h>

#include <cstdlib>
#include <sstream>
#include <string_view>
#include <vector>

namespace Caesura::rpc::service {
namespace fs = std::filesystem;

namespace {

fs::path pythonFor(const fs::path& root) {
#ifdef _WIN32
    constexpr auto executable = "python.exe";
    constexpr auto portable = "toolchain/python/python.exe";
    constexpr wchar_t separator = L';';
    // The SDL environment snapshot can use "Path" on Windows. The wide
    // process API respects case-insensitive names and non-ASCII directories.
    const auto* path = _wgetenv(L"PATH");
#else
    constexpr auto executable = "python3";
    constexpr auto portable = "toolchain/python/bin/python3";
    constexpr char separator = ':';
    const auto* path = SDL_getenv("PATH");
#endif
    const auto decode = [](std::string_view input) {
        return fs::path(std::u8string_view(reinterpret_cast<const char8_t*>(input.data()), input.size()));
    };
    const auto regular = [](const fs::path& file) {
        std::error_code ec;
        return file.is_absolute() && fs::is_regular_file(file, ec);
    };
    if (const auto* overridePath = SDL_getenv("CAESURA_PYTHON"); overridePath && *overridePath) {
        const auto selected = decode(overridePath);
        return regular(selected) ? selected : fs::path{};
    }
    // A Studio installation has a sibling toolchain. Do not search a project's
    // working directory for interpreters, even when PATH contains empty entries.
    const auto bundled = root.parent_path() / portable;
    if (root.filename() == "engine" && regular(bundled)) return bundled;
    if (path) {
        std::basic_istringstream<fs::path::value_type> paths(path);
        fs::path::string_type part;
        while (std::getline(paths, part, separator)) {
            const auto candidate = fs::path(part) / executable;
            if (regular(candidate)) return candidate;
        }
    }
    return {};
}

// The helper consumes the entire input before writing its first response.
// Pipes can be nonblocking, and a valid inventory can exceed the pipe buffer.
bool sendInput(SDL_Process* process, std::string_view input) {
    auto* stream = SDL_GetProcessInput(process);
    if (!stream) return false;
    const auto deadline = SDL_GetTicks() + 15000;
    while (!input.empty() && SDL_GetTicks() < deadline) {
        const auto written = SDL_WriteIO(stream, input.data(), input.size());
        if (written) {
            input.remove_prefix(written);
        } else if (SDL_GetIOStatus(stream) == SDL_IO_STATUS_NOT_READY) {
            SDL_Delay(1);
        } else {
            break;
        }
    }
    return SDL_CloseIO(stream) && input.empty();
}

} // namespace

std::string authorPath(const fs::path& path) {
    const auto name = path.generic_u8string();
    return {reinterpret_cast<const char*>(name.data()), name.size()};
}

ToolReply runAuthorTool(const fs::path& root, const std::vector<std::string>& arguments,
                        std::string_view input) {
    const auto python = pythonFor(root);
    const auto cli = root / "scripts" / "caesura.py";
    std::error_code ec;
    if (python.empty() || !root.is_absolute() || !fs::is_regular_file(cli, ec)) return {};
    const std::string program = authorPath(python);
    const std::string script = authorPath(cli);
    std::vector<const char*> argv = {program.c_str(), "-I", "-B", "-X", "utf8", script.c_str()};
    for (const auto& arg : arguments) {
        if (arg.find('\0') != std::string::npos) return {};
        argv.push_back(arg.c_str());
    }
    argv.push_back(nullptr);

    // No shell and no inherited stdin. The tool cannot consume protocol frames.
    const auto props = SDL_CreateProperties();
    if (!props) return {};
    const bool ready = SDL_SetPointerProperty(props, SDL_PROP_PROCESS_CREATE_ARGS_POINTER, argv.data()) &&
        SDL_SetNumberProperty(props, SDL_PROP_PROCESS_CREATE_STDIN_NUMBER,
                              input.empty() ? SDL_PROCESS_STDIO_NULL : SDL_PROCESS_STDIO_APP) &&
        SDL_SetNumberProperty(props, SDL_PROP_PROCESS_CREATE_STDOUT_NUMBER, SDL_PROCESS_STDIO_APP);
    auto* process = ready ? SDL_CreateProcessWithProperties(props) : nullptr;
    SDL_DestroyProperties(props);
    if (!process) return {};
    if (!input.empty() && !sendInput(process, input)) {
        SDL_KillProcess(process, true);
        SDL_WaitProcess(process, true, nullptr);
        SDL_DestroyProcess(process);
        return {};
    }
    ToolReply reply;
    std::size_t length = 0;
    void* bytes = SDL_ReadProcess(process, &length, &reply.status);
    SDL_DestroyProcess(process);
    if (bytes) {
        if (length <= 4 * 1024 * 1024) reply.output.assign(static_cast<const char*>(bytes), length);
        SDL_free(bytes);
    }
    return reply;
}

} // namespace Caesura::rpc::service
