#include "StudioWorkspace.h"

#include "../RpcServer.h"
#include "archive/api/ICryptoEngine.h"

#include <nlohmann_json.hpp>

#include <algorithm>
#include <array>
#include <cerrno>
#include <cstdio>
#include <cstdint>
#include <memory>
#include <optional>
#include <span>
#include <stdexcept>
#include <string_view>
#include <utility>
#include <vector>

#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <Windows.h>
#else
#include <dirent.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace Caesura::rpc::service {
namespace {

namespace fs = std::filesystem;
using Json = nlohmann::json;
constexpr std::size_t MaxDocumentBytes = 2 * 1024 * 1024;
constexpr std::size_t MaxAssetBytes = 64 * 1024 * 1024;
constexpr std::size_t MaxAssetChunkBytes = 256 * 1024;
constexpr std::array AssetKinds = {"bg", "fg", "bgm", "se", "voice"};
constexpr std::size_t MaxRelativePathBytes = 4096;
constexpr std::size_t MaxWorkspaceDepth = 64;

struct Failure : std::runtime_error {
    Failure(const char* value, const char* message) : std::runtime_error(message), code(value) {}
    const char* code;
};

enum class ReplaceResult { Published, Busy, Failed };

[[noreturn]] void badPath() {
    throw Failure("INVALID_PATH", "Use a regular project-relative path with forward slashes.");
}

std::string utf8(const fs::path& path) {
    const auto bytes = path.generic_u8string();
    return {reinterpret_cast<const char*>(bytes.data()), bytes.size()};
}

fs::path fromUtf8(std::string_view text) {
    return fs::path(std::u8string_view(reinterpret_cast<const char8_t*>(text.data()), text.size()));
}

std::string asciiLower(std::string_view text) {
    std::string result(text);
    for (char& ch : result) {
        if (ch >= 'A' && ch <= 'Z') ch += ('a' - 'A');
    }
    return result;
}

bool isDocument(const fs::path& path) {
    const auto extension = asciiLower(utf8(path.extension()));
    return extension == ".ks" || extension == ".lua";
}

bool isPortableComponent(std::string_view component) {
    if (component.empty() || component.back() == '.' || component.back() == ' ') return false;
    for (const unsigned char ch : component) {
        if (ch < 32 || std::string_view("\\:\"?*<>|").find(ch) != std::string_view::npos) {
            return false;
        }
    }
    // These are device names even with an extension on Windows.
    const auto stem = asciiLower(component.substr(0, component.find('.')));
    if (stem == "con" || stem == "prn" || stem == "aux" || stem == "nul" ||
        stem == "conin$" || stem == "conout$") {
        return false;
    }
    if (stem.starts_with("com") || stem.starts_with("lpt")) {
        const auto suffix = std::string_view(stem).substr(3);
        if ((suffix.size() == 1 && suffix[0] >= '0' && suffix[0] <= '9') ||
            suffix == "\xc2\xb9" || suffix == "\xc2\xb2" || suffix == "\xc2\xb3") return false;
    }
    return true;
}

fs::path relativePath(std::string_view text) {
    if (text.size() > MaxRelativePathBytes ||
        static_cast<std::size_t>(std::count(text.begin(), text.end(), '/')) > MaxWorkspaceDepth) {
        badPath();
    }
    fs::path path;
    for (;;) {
        const auto slash = text.find('/');
        const auto component = text.substr(0, slash);
        if (!isPortableComponent(component)) badPath();
        path /= fromUtf8(component);
        if (slash == std::string_view::npos) break;
        text.remove_prefix(slash + 1);
    }
    return path;
}

// Creation is deliberately stricter than opening an existing author file.
// Keep the inventory's exclusions and Windows device-name rules on all hosts.
void validateNewDocument(const fs::path& relative) {
    for (const auto& part : relative) {
        const auto name = utf8(part);
        const auto stem = std::string_view(name).substr(0, name.find('.'));
        if (name.empty() || name.size() > 255 || name.front() == '.' || name.front() == ' ' ||
            name.find('\x7f') != std::string::npos || asciiLower(name) == "node_modules" ||
            !isPortableComponent(stem) || asciiLower(stem) == "clock$") {
            badPath();
        }
    }
}

#if defined(_WIN32)
using NativeHandle = HANDLE;
const NativeHandle InvalidHandle = INVALID_HANDLE_VALUE;
#else
using NativeHandle = int;
constexpr NativeHandle InvalidHandle = -1;
#endif

class Handle {
public:
    explicit Handle(NativeHandle value = InvalidHandle) : m_value(value) {}
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
    Handle(Handle&& other) noexcept : m_value(std::exchange(other.m_value, InvalidHandle)) {}
    ~Handle() { close(); }
    NativeHandle get() const { return m_value; }
    explicit operator bool() const { return m_value != InvalidHandle; }

    bool close() {
        if (!*this) return true;
        const auto value = std::exchange(m_value, InvalidHandle);
#if defined(_WIN32)
        return CloseHandle(value) != 0;
#else
        return ::close(value) == 0;
#endif
    }

private:
    NativeHandle m_value;
};

[[noreturn]] void openFailed() {
#if defined(_WIN32)
    const auto code = GetLastError();
    if (code == ERROR_FILE_NOT_FOUND || code == ERROR_PATH_NOT_FOUND) {
#else
    const auto code = errno;
    if (code == ENOENT) {
#endif
        throw Failure("NOT_FOUND", "The project path no longer exists.");
    }
#if !defined(_WIN32)
    if (code == ELOOP || code == ENOTDIR) badPath();
#endif
    throw Failure("READ_FAILED", "The project path could not be opened.");
}

#if defined(_WIN32)
DWORD attributes(const Handle& handle) {
    BY_HANDLE_FILE_INFORMATION info{};
    if (!GetFileInformationByHandle(handle.get(), &info)) openFailed();
    if ((info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0) badPath();
    return info.dwFileAttributes;
}
#endif

// Pin the workspace root and each directory used in a write. Windows handles
// deny rename/delete while held. POSIX opens every child relative to a parent
// descriptor and publishes with renameat on the pinned directory.
class Directory {
public:
    explicit Directory(const fs::path& root)
#if defined(_WIN32)
        : m_path(root)
#endif
    {
#if defined(_WIN32)
        openDirectory(m_path);
#else
        Handle rootHandle(::open(root.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
        if (!rootHandle) openFailed();
        m_handles.push_back(std::move(rootHandle));
#endif
    }

    Directory(const Directory& parent, const fs::path& relative, [[maybe_unused]] bool forCreation = false)
#if defined(_WIN32)
        : m_path(parent.m_path)
#else
        : m_parent(parent.descriptor())
#endif
    {
        for (const auto& component : relative) {
#if defined(_WIN32)
            m_path /= component;
            openDirectory(m_path, forCreation);
#else
            Handle child(::openat(descriptor(), component.c_str(),
                                  O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
            if (!child) openFailed();
#if defined(__APPLE__)
            if (forCreation) {
                struct stat status{};
                if (::fstat(child.get(), &status) != 0) openFailed();
                if ((status.st_flags & UF_HIDDEN) != 0) badPath();
            }
#endif
            m_handles.push_back(std::move(child));
#endif
        }
    }

    template <class Visitor>
    void forEachChild(Visitor visit) const {
#if defined(_WIN32)
        for (const auto& entry : fs::directory_iterator(m_path, fs::directory_options::skip_permission_denied)) {
            const DWORD attr = GetFileAttributesW(entry.path().c_str());
            if (attr == INVALID_FILE_ATTRIBUTES || (attr & FILE_ATTRIBUTE_REPARSE_POINT) != 0) continue;
            visit(entry.path().filename(), (attr & FILE_ATTRIBUTE_DIRECTORY) != 0);
        }
#else
        // A new open has its own directory offset. Repeated inventories must
        // start at the beginning without changing the pinned root descriptor.
        const auto fd = ::openat(descriptor(), ".", O_RDONLY | O_DIRECTORY | O_CLOEXEC);
        if (fd < 0) openFailed();
        DIR* raw = ::fdopendir(fd);
        if (!raw) {
            const int error = errno;
            ::close(fd);
            errno = error;
            openFailed();
        }
        const auto closeScan = [](DIR* dir) { ::closedir(dir); };
        const std::unique_ptr<DIR, decltype(closeScan)> scan(raw, closeScan);
        for (;;) {
            errno = 0;
            const auto* entry = ::readdir(scan.get());
            if (!entry) {
                if (errno != 0) openFailed();
                break;
            }
            const std::string_view name(entry->d_name);
            if (name == "." || name == "..") continue;
            struct stat status{};
            if (::fstatat(descriptor(), entry->d_name, &status, AT_SYMLINK_NOFOLLOW) != 0) continue;
            if (S_ISDIR(status.st_mode) || S_ISREG(status.st_mode)) {
                visit(fs::path(entry->d_name), S_ISDIR(status.st_mode));
            }
        }
#endif
    }

    Handle openFile(const fs::path& leaf, bool sharedWrite = true) const {
#if defined(_WIN32)
        const auto path = m_path / leaf;
        const auto sharing = FILE_SHARE_READ | (sharedWrite ? FILE_SHARE_WRITE : 0);
        Handle file(CreateFileW(path.c_str(), GENERIC_READ, sharing,
                                nullptr, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
        if (!file) openFailed();
        if ((attributes(file) & FILE_ATTRIBUTE_DIRECTORY) != 0 ||
            GetFileType(file.get()) != FILE_TYPE_DISK) badPath();
#else
        static_cast<void>(sharedWrite);
        Handle file(::openat(descriptor(), leaf.c_str(),
                             O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC));
        if (!file) openFailed();
#endif
        return file;
    }

    Handle createTemporary(const fs::path& leaf) const {
#if defined(_WIN32)
        return Handle(CreateFileW((m_path / leaf).c_str(), GENERIC_WRITE, 0, nullptr,
                                  CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr));
#else
        return Handle(::openat(descriptor(), leaf.c_str(),
                               O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600));
#endif
    }

    ReplaceResult replace(const fs::path& staged, const fs::path& destination) const {
#if defined(_WIN32)
        const auto source = m_path / staged;
        const auto target = m_path / destination;
        if (MoveFileExW(source.c_str(), target.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
            return ReplaceResult::Published;
        }
        const DWORD error = GetLastError();
        if (error == ERROR_SHARING_VIOLATION || error == ERROR_LOCK_VIOLATION || error == ERROR_ACCESS_DENIED) {
            return ReplaceResult::Busy;
        }
        return ReplaceResult::Failed;
#else
        const auto parent = descriptor();
        return ::renameat(parent, staged.c_str(), parent, destination.c_str()) == 0
            ? ReplaceResult::Published : ReplaceResult::Failed;
#endif
    }

    Directory ensureChild(const fs::path& leaf, bool forCreation = false) const {
#if defined(_WIN32)
        const bool created = CreateDirectoryW((m_path / leaf).c_str(), nullptr) != 0;
        const bool exists = !created && GetLastError() == ERROR_ALREADY_EXISTS;
#else
        const bool created = ::mkdirat(descriptor(), leaf.c_str(), 0755) == 0;
        const bool exists = !created && errno == EEXIST;
#endif
        if (!created && !exists) {
            throw Failure("WRITE_FAILED", "The project directory could not be created.");
        }
        return Directory(*this, leaf, forCreation);
    }

    // Return false only for an occupied destination. Never check then replace.
    bool publishNew(const fs::path& staged, const fs::path& destination) const {
#if defined(_WIN32)
        const auto path = m_path / destination;
        if (MoveFileExW((m_path / staged).c_str(), path.c_str(), MOVEFILE_WRITE_THROUGH)) return true;
        const DWORD error = GetLastError();
        if (error == ERROR_ALREADY_EXISTS || error == ERROR_FILE_EXISTS ||
            GetFileAttributesW(path.c_str()) != INVALID_FILE_ATTRIBUTES) {
#else
        const auto parent = descriptor();
        // linkat installs the new name atomically and fails if it already
        // exists. The owned staging name is then removed by its RAII guard.
        if (::linkat(parent, staged.c_str(), parent, destination.c_str(), 0) == 0) return true;
        if (errno == EEXIST) {
#endif
            return false;
        }
        throw Failure("WRITE_FAILED", "The new project file could not be published.");
    }

    void remove(const fs::path& leaf) const noexcept {
#if defined(_WIN32)
        try {
            DeleteFileW((m_path / leaf).c_str());
        } catch (...) {}
#else
        ::unlinkat(descriptor(), leaf.c_str(), 0);
#endif
    }

private:
#if defined(_WIN32)
    void openDirectory(const fs::path& path, bool forCreation = false) {
        Handle folder(CreateFileW(path.c_str(), FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE,
                                  nullptr, OPEN_EXISTING,
                                  FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS, nullptr));
        if (!folder) openFailed();
        const auto attrs = attributes(folder);
        if ((attrs & FILE_ATTRIBUTE_DIRECTORY) == 0) badPath();
        if (forCreation) {
            if ((attrs & FILE_ATTRIBUTE_HIDDEN) != 0) badPath();
            // An 8.3 alias may resolve to a hidden or excluded directory.
            // Require the long spelling returned by workspace.info.
            WIN32_FIND_DATAW data{};
            const auto search = FindFirstFileW(path.c_str(), &data);
            if (search == INVALID_HANDLE_VALUE) openFailed();
            FindClose(search);
            if (path.filename().native() != data.cFileName) badPath();
        }
        m_handles.push_back(std::move(folder));
    }

    fs::path m_path;
#else
    NativeHandle descriptor() const {
        return m_handles.empty() ? m_parent : m_handles.back().get();
    }

    NativeHandle m_parent = InvalidHandle;
#endif
    std::vector<Handle> m_handles;
};

struct FileInfo {
    std::uintmax_t size = 0;
    unsigned permissions = 0;
    bool readOnly = false;
};

FileInfo fileInfo(const Handle& file) {
#if defined(_WIN32)
    LARGE_INTEGER bytes{};
    if (!GetFileSizeEx(file.get(), &bytes)) openFailed();
    return {static_cast<std::uintmax_t>(bytes.QuadPart), 0,
            (attributes(file) & FILE_ATTRIBUTE_READONLY) != 0};
#else
    struct stat info{};
    if (::fstat(file.get(), &info) != 0) openFailed();
    if (!S_ISREG(info.st_mode)) badPath();
    return {static_cast<std::uintmax_t>(info.st_size),
            static_cast<unsigned>(info.st_mode & 0777), (info.st_mode & 0222) == 0};
#endif
}

std::size_t readSome(const Handle& file, std::span<char> chunk) {
#if defined(_WIN32)
    DWORD size = 0;
    if (!ReadFile(file.get(), chunk.data(), static_cast<DWORD>(chunk.size()), &size, nullptr)) {
        openFailed();
    }
#else
    ssize_t size;
    do {
        size = ::read(file.get(), chunk.data(), chunk.size());
    } while (size < 0 && errno == EINTR);
    if (size < 0) openFailed();
#endif
    return static_cast<std::size_t>(size);
}

// The preview revision identifies the opened file and its observed write
// state. No per-chunk full asset read is needed for large audio on the timeline.
std::string assetFileStamp(const Handle& file) {
    const auto join = [](auto... value) {
        return ((std::to_string(value) + ":") + ...);
    };
#if defined(_WIN32)
    BY_HANDLE_FILE_INFORMATION identity{};
    FILE_BASIC_INFO times{};
    if (!GetFileInformationByHandle(file.get(), &identity) ||
        !GetFileInformationByHandleEx(file.get(), FileBasicInfo, &times, sizeof(times))) {
        openFailed();
    }
    return join(identity.dwVolumeSerialNumber, identity.nFileIndexHigh, identity.nFileIndexLow,
                identity.nFileSizeHigh, identity.nFileSizeLow, times.CreationTime.QuadPart,
                times.ChangeTime.QuadPart, times.LastWriteTime.QuadPart);
#else
    struct stat info{};
    if (::fstat(file.get(), &info) != 0) openFailed();
#if defined(__APPLE__)
    const auto modified = info.st_mtimespec;
    const auto changed = info.st_ctimespec;
#else
    const auto modified = info.st_mtim;
    const auto changed = info.st_ctim;
#endif
    return join(info.st_dev, info.st_ino, info.st_size, modified.tv_sec, modified.tv_nsec,
                changed.tv_sec, changed.tv_nsec);
#endif
}

void seekAssetFile(const Handle& file, std::size_t offset) {
#if defined(_WIN32)
    LARGE_INTEGER distance{};
    distance.QuadPart = static_cast<LONGLONG>(offset);
    if (!SetFilePointerEx(file.get(), distance, nullptr, FILE_BEGIN)) openFailed();
#else
    if (::lseek(file.get(), static_cast<off_t>(offset), SEEK_SET) < 0) openFailed();
#endif
}

std::string encodeAssetChunk(std::string_view bytes) {
    constexpr char alphabet[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string encoded;
    encoded.reserve(((bytes.size() + 2) / 3) * 4);
    for (std::size_t i = 0; i < bytes.size(); i += 3) {
        const auto remaining = bytes.size() - i;
        const uint32_t first = static_cast<uint8_t>(bytes[i]);
        const uint32_t second = remaining > 1 ? static_cast<uint8_t>(bytes[i + 1]) : 0;
        const uint32_t third = remaining > 2 ? static_cast<uint8_t>(bytes[i + 2]) : 0;
        encoded.push_back(alphabet[first >> 2]);
        encoded.push_back(alphabet[((first & 3) << 4) | (second >> 4)]);
        encoded.push_back(remaining > 1 ? alphabet[((second & 15) << 2) | (third >> 6)] : '=');
        encoded.push_back(remaining > 2 ? alphabet[third & 63] : '=');
    }
    return encoded;
}

struct Document {
    std::string text;
    FileInfo info;
};

Document readFile(const Directory& folder, const fs::path& leaf) {
    const auto file = folder.openFile(leaf);
    Document document;
    document.info = fileInfo(file);
    if (document.info.size > MaxDocumentBytes) {
        throw Failure("TOO_LARGE", "Studio documents are limited to 2 MiB.");
    }
    char chunk[16384];
    while (const auto bytes = readSome(file, chunk)) {
        if (document.text.size() + bytes > MaxDocumentBytes) {
            throw Failure("TOO_LARGE", "Studio documents are limited to 2 MiB.");
        }
        document.text.append(chunk, bytes);
    }
    return document;
}

std::string hex(std::span<const uint8_t> bytes) {
    constexpr char digits[] = "0123456789abcdef";
    std::string result;
    result.reserve(bytes.size() * 2);
    for (const auto byte : bytes) {
        result.push_back(digits[byte >> 4]);
        result.push_back(digits[byte & 15]);
    }
    return result;
}

std::string revision(carc::ICryptoEngine& crypto, std::string_view text) {
    std::array<uint8_t, 32> digest{};
    crypto.sha256(reinterpret_cast<const uint8_t*>(text.data()), text.size(), digest.data(), digest.size());
    return hex(digest);
}

class StagedFile {
public:
    StagedFile(const Directory& folder, fs::path leaf)
        : m_folder(folder), m_leaf(std::move(leaf)), m_file(m_folder.createTemporary(m_leaf)) {
        if (!m_file) throw Failure("WRITE_FAILED", "A staging file could not be created.");
    }

    ~StagedFile() {
        m_file.close();
        if (m_owned) m_folder.remove(m_leaf);
    }

    bool append(std::string_view text) {
        while (!text.empty()) {
#if defined(_WIN32)
            DWORD size = 0;
            if (!WriteFile(m_file.get(), text.data(), static_cast<DWORD>(text.size()), &size, nullptr)) {
                return false;
            }
#else
            const auto size = ::write(m_file.get(), text.data(), text.size());
            if (size < 0 && errno == EINTR) continue;
            if (size < 0) return false;
#endif
            if (size == 0) return false;
            text.remove_prefix(static_cast<std::size_t>(size));
        }
        return true;
    }

    bool finish(unsigned originalPermissions = 0) {
#if defined(_WIN32)
        static_cast<void>(originalPermissions);
        return FlushFileBuffers(m_file.get()) && m_file.close();
#else
        return (originalPermissions == 0 || ::fchmod(m_file.get(), originalPermissions) == 0) &&
               ::fsync(m_file.get()) == 0 && m_file.close();
#endif
    }

    bool publishNew(const fs::path& destination) {
        if (!m_folder.publishNew(m_leaf, destination)) return false;
#if defined(_WIN32)
        m_owned = false;
#endif
        return true;
    }

    ReplaceResult publish(const fs::path& destination) {
        if (!m_owned) return ReplaceResult::Failed;
        const auto result = m_folder.replace(m_leaf, destination);
        if (result == ReplaceResult::Published) m_owned = false;
        return result;
    }

private:
    const Directory& m_folder;
    fs::path m_leaf;
    Handle m_file;
    bool m_owned = true;
};

bool isUtf8(const std::string& text) {
    try {
        static_cast<void>(Json(text).dump());
        return true;
    } catch (const Json::type_error&) {
        return false;
    }
}

void collectDocuments(const Directory& folder, const fs::path& relative, std::size_t depth,
                      std::vector<std::string>& names, std::size_t& inventoryBytes) {
    constexpr std::size_t maxInventoryBytes = 2 * 1024 * 1024;
    folder.forEachChild([&](const fs::path& leaf, bool directory) {
        const auto name = utf8(leaf);
        if (!isPortableComponent(name) || !isUtf8(name) || name == ".git" || name == "node_modules") {
            return;
        }
        if (directory) {
            if (depth >= MaxWorkspaceDepth) {
                throw Failure("TOO_LARGE", "The project folder structure is too deeply nested.");
            }
            try {
                collectDocuments(Directory(folder, leaf), relative / leaf, depth + 1,
                                 names, inventoryBytes);
            } catch (const Failure& error) {
                // A linked, removed or inaccessible subdirectory can never
                // contribute documents to this snapshot of the project tree.
                const std::string_view code(error.code);
                if (code != "INVALID_PATH" && code != "NOT_FOUND" && code != "READ_FAILED") throw;
            }
            return;
        }
        if (!isDocument(leaf)) return;
        auto path = utf8(relative / leaf);
        if (path.size() > MaxRelativePathBytes) return;
        inventoryBytes += path.size() + 3;
        if (inventoryBytes > maxInventoryBytes) {
            throw Failure("TOO_LARGE", "The project contains too many script paths to display.");
        }
        names.push_back(std::move(path));
    });
}

// Use the sorted, project-confined inventory for both real and proposed
// workspaces. Never resolve an untrusted manifest path against the host.
std::string chooseWorkspaceEntry(const std::vector<std::string>& documents,
                                 const std::optional<std::string>& explicitEntry) {
    const auto hasDocument = [&documents](const auto& path) {
        return std::binary_search(documents.begin(), documents.end(), path);
    };
    if (explicitEntry) {
        if (!hasDocument(*explicitEntry)) {
            throw Failure("INVALID_ENTRY", "caesura.project.json entry must name an existing project script.");
        }
        return *explicitEntry;
    }
    if (hasDocument("story.ks")) return "story.ks";
    std::string entry;
    for (const auto& path : documents) {
        if (!asciiLower(path).ends_with(".ks")) continue;
        if (entry.empty() || std::count(path.begin(), path.end(), '/') <
                             std::count(entry.begin(), entry.end(), '/')) {
            entry = path;
        }
    }
    if (entry.empty() && hasDocument("entry.lua")) entry = "entry.lua";
    if (entry.empty() && !documents.empty()) entry = documents.front();
    return entry;
}

struct Asset {
    std::string path;
    std::string kind;
    std::string name;

    Json json() const { return {{"path", path}, {"kind", kind}, {"name", name}}; }
};

bool isAssetKind(std::string_view kind) {
    return std::find(AssetKinds.begin(), AssetKinds.end(), kind) != AssetKinds.end();
}

bool isAssetFormat(const fs::path& path, std::string_view kind) {
    const auto extension = asciiLower(utf8(path.extension()));
    if (kind == "bg" || kind == "fg") {
        return extension == ".png" || extension == ".jpg" || extension == ".jpeg";
    }
    return extension == ".wav" || extension == ".ogg" || extension == ".mp3" || extension == ".flac";
}

bool isUnavailablePath(const Failure& error) {
    const std::string_view code(error.code);
    return code == "NOT_FOUND" || code == "INVALID_PATH" || code == "READ_FAILED";
}

void collectAssets(const Directory& folder, const fs::path& relative, std::string_view kind,
                   std::size_t depth, std::vector<Asset>& assets, std::size_t& inventoryBytes) {
    folder.forEachChild([&](const fs::path& leaf, bool directory) {
        auto name = utf8(leaf);
        if (!isPortableComponent(name) || !isUtf8(name)) return;
        const auto localPath = relative / leaf;
        if (directory) {
            if (depth + 2 >= MaxWorkspaceDepth) {
                throw Failure("TOO_LARGE", "The asset folder structure is too deeply nested.");
            }
            try {
                collectAssets(Directory(folder, leaf), localPath, kind, depth + 1, assets, inventoryBytes);
            } catch (const Failure& error) {
                if (!isUnavailablePath(error)) throw;
            }
            return;
        }
        if (!isAssetFormat(leaf, kind)) return;
        auto path = utf8(localPath);
        if (path.size() > MaxRelativePathBytes) return;
        inventoryBytes += path.size() + name.size() + 64;
        if (assets.size() >= 4096 || inventoryBytes > 1024 * 1024) {
            throw Failure("TOO_LARGE", "The project contains too many asset paths to display.");
        }
        assets.push_back({std::move(path), std::string(kind), std::move(name)});
    });
}

const std::string& stringArgument(const Json& params, const char* key) {
    if (!params.contains(key) || !params[key].is_string()) {
        throw Failure("INVALID_REQUEST", "A required string parameter is missing.");
    }
    return params[key].get_ref<const std::string&>();
}

std::size_t rangeArgument(const Json& params, const char* key, std::size_t limit) {
    if (!params.contains(key) || !params[key].is_number_unsigned()) {
        throw Failure("INVALID_RANGE", "Use a nonnegative integer for asset ranges.");
    }
    const auto value = params[key].get<std::uint64_t>();
    if (value > limit) throw Failure("INVALID_RANGE", "The asset range exceeds the request limit.");
    return static_cast<std::size_t>(value);
}

class Workspace {
public:
    Workspace(fs::path root, carc::ICryptoEngine& crypto)
        : m_root(std::move(root)), m_directory(m_root), m_crypto(crypto) {}

    std::string request(std::string_view line) {
        Json id;
        try {
            const auto message = Json::parse(line, nullptr, false);
            if (!message.is_object() || !message.contains("id") ||
                !(message["id"].is_number_integer() || message["id"].is_string())) {
                throw Failure("INVALID_REQUEST", "A Studio request requires an ID.");
            }
            id = message["id"];
            if (!message.contains("method") || !message["method"].is_string() ||
                !message.contains("params") || !message["params"].is_object()) {
                throw Failure("INVALID_REQUEST", "A Studio request requires a method and a parameter object.");
            }
            const auto& method = message["method"].get_ref<const std::string&>();
            const auto& params = message["params"];
            return Json{{"id", id}, {"result", dispatch(method, params)}}.dump();
        } catch (const Failure& error) {
            return replyError(id, error.code, error.what());
        } catch (const Json::type_error& error) {
            if (error.id == 316) return replyError(id, "INVALID_UTF8", "The file must contain UTF-8 text.");
            return replyError(id, "INVALID_REQUEST", "Invalid type in Studio request.");
        } catch (const fs::filesystem_error&) {
            return replyError(id, "READ_FAILED", "The project filesystem operation failed.");
        } catch (const std::exception&) {
            return replyError(id, "INTERNAL_ERROR", "The project operation could not be completed.");
        }
    }

private:
    static std::string replyError(const Json& id, const char* code, const char* message) {
        return Json{{"id", id}, {"error", {{"code", code}, {"message", message}}}}.dump();
    }

    Json dispatch(std::string_view method, const Json& params) {
        if (method == "workspace.info") return info();
        if (method == "assets.list") return assets();
        if (method == "assets.import") return importAsset(params);
        if (method == "assets.read") return readAsset(params);
        if (method == "document.read" || method == "document.save" || method == "document.create") {
            const auto& path = stringArgument(params, "path");
            const auto relative = relativePath(path);
            if (!isDocument(relative)) badPath();
            if (method == "document.create") return create(params, relative, path);
            if (method == "document.save") return save(params, relative, path);

            const Directory folder(m_directory, relative.parent_path());
            auto document = readFile(folder, relative.filename());
            auto digest = revision(m_crypto, document.text);
            return {{"path", path}, {"text", std::move(document.text)}, {"revision", std::move(digest)}};
        }
        throw Failure("UNKNOWN_METHOD", "This workspace operation is unavailable.");
    }

    struct Manifest {
        std::string name;
        std::optional<std::string> entry;
    };

    Manifest readManifest() const {
        Manifest result;
        result.name = utf8(m_root.filename());
        if (result.name.empty()) result.name = utf8(m_root);
        try {
            const auto manifest = Json::parse(readFile(m_directory, "caesura.project.json").text,
                                              nullptr, false);
            if (!manifest.is_object()) {
                throw Failure("INVALID_MANIFEST", "caesura.project.json must contain a JSON object.");
            }
            if (manifest.contains("name") && manifest["name"].is_string()) {
                result.name = manifest["name"].get<std::string>();
            }
            if (manifest.contains("entry")) {
                if (!manifest["entry"].is_string()) {
                    throw Failure("INVALID_ENTRY", "caesura.project.json entry must be a script path string.");
                }
                result.entry = manifest["entry"].get<std::string>();
            }
        } catch (const Failure& error) {
            if (std::string_view(error.code) != "NOT_FOUND") throw;
        }
        return result;
    }

    Json info() {
        std::vector<std::string> documents;
        std::size_t inventoryBytes = 0;
        collectDocuments(m_directory, {}, 0, documents, inventoryBytes);
        std::sort(documents.begin(), documents.end());
        auto manifest = readManifest();
        auto entry = chooseWorkspaceEntry(documents, manifest.entry);
        return {{"root", utf8(m_root)}, {"name", std::move(manifest.name)}, {"entry", std::move(entry)},
                {"documents", documents}};
    }

    Json assets() const {
        std::vector<Asset> assets;
        std::size_t inventoryBytes = 0;
        for (const std::string_view kind : AssetKinds) {
            const fs::path path = fs::path("assets") / std::string(kind);
            try {
                collectAssets(Directory(m_directory, path), path, kind, 0, assets, inventoryBytes);
            } catch (const Failure& error) {
                // Projects may omit a category. A linked category is never
                // traversed, and an explicit import into it reports the error.
                if (!isUnavailablePath(error)) throw;
            }
        }
        std::sort(assets.begin(), assets.end(), [](const auto& first, const auto& second) {
            return first.path < second.path;
        });
        auto items = Json::array();
        for (const auto& asset : assets) items.push_back(asset.json());
        return {{"assets", std::move(items)}};
    }

    Json importAsset(const Json& params) const {
        const auto& kind = stringArgument(params, "kind");
        if (!isAssetKind(kind)) {
            throw Failure("INVALID_ASSET", "Select a supported asset category.");
        }

        const auto& chosen = stringArgument(params, "source");
        if (chosen.size() > MaxRelativePathBytes || chosen.find('\0') != std::string::npos) {
            throw Failure("INVALID_PATH", "Select a regular source file.");
        }
        const auto source = fromUtf8(chosen);
        if (!source.is_absolute() || source.empty()) {
            throw Failure("INVALID_PATH", "Select an absolute source file path.");
        }
        const auto leaf = source.filename();
        const auto name = utf8(leaf);
        if (!isPortableComponent(name) || !isAssetFormat(leaf, kind)) {
            throw Failure("INVALID_ASSET", "The selected file format does not match the asset category.");
        }

        // The dialog may use a native alias for the containing folder (for
        // example /var on macOS). The selected file itself is opened no-follow.
        const Directory outside(fs::canonical(source.parent_path()));
        const auto file = outside.openFile(leaf);
        const auto length = fileInfo(file).size;
        if (length > MaxAssetBytes) throw Failure("TOO_LARGE", "Studio imports are limited to 64 MiB.");
        if (length == 0) throw Failure("INVALID_ASSET", "The selected asset is empty.");

        const auto assetRoot = m_directory.ensureChild("assets");
        const auto destination = assetRoot.ensureChild(kind);
        StagedFile staged(destination, stagingName());
        char buffer[65536];
        std::size_t copied = 0;
        while (const auto count = readSome(file, buffer)) {
            copied += count;
            if (copied > MaxAssetBytes) throw Failure("TOO_LARGE", "Studio imports are limited to 64 MiB.");
            if (!staged.append({buffer, count})) {
                throw Failure("WRITE_FAILED", "The selected asset could not be staged.");
            }
        }
        if (copied != length) throw Failure("READ_FAILED", "The selected asset changed while being imported.");
        if (!staged.finish()) throw Failure("WRITE_FAILED", "The staged asset could not be flushed.");
        if (!staged.publishNew(leaf)) {
            throw Failure("ASSET_EXISTS", "An asset with this name already exists.");
        }
        return Asset{utf8(fs::path("assets") / kind / leaf), kind, name}.json();
    }

    Json readAsset(const Json& params) const {
        const auto& path = stringArgument(params, "path");
        const auto relative = relativePath(path);
        auto parts = relative.begin();
        if (parts == relative.end() || *parts != "assets") badPath();
        if (++parts == relative.end()) badPath();
        const auto kind = utf8(*parts);
        if (!isAssetKind(kind) || ++parts == relative.end() || !isAssetFormat(relative.filename(), kind)) {
            badPath();
        }

        const auto offset = rangeArgument(params, "offset", MaxAssetBytes);
        const auto length = rangeArgument(params, "length", MaxAssetChunkBytes);
        const auto& expected = params.contains("expectedRevision")
            ? stringArgument(params, "expectedRevision") : std::string{};

        const Directory folder(m_directory, relative.parent_path());
        const auto file = folder.openFile(relative.filename(), false);
        const auto stamp = assetFileStamp(file);
        const auto version = revision(m_crypto, stamp);
        if (!expected.empty() && expected != version) {
            throw Failure("ASSET_CHANGED", "The asset changed. Reload the preview to continue.");
        }
        const auto bytes = fileInfo(file).size;
        if (bytes > MaxAssetBytes) throw Failure("TOO_LARGE", "Studio previews are limited to 64 MiB.");
        if (offset > bytes) throw Failure("INVALID_RANGE", "The asset offset is past the end of the file.");
        std::string chunk(std::min(length, static_cast<std::size_t>(bytes) - offset), '\0');
        if (!chunk.empty()) seekAssetFile(file, offset);
        std::span<char> remaining(chunk);
        while (!remaining.empty()) {
            const auto count = readSome(file, remaining);
            if (count == 0) throw Failure("ASSET_CHANGED", "The asset changed while reading the preview.");
            remaining = remaining.subspan(count);
        }
        if (assetFileStamp(file) != stamp) {
            throw Failure("ASSET_CHANGED", "The asset changed while reading the preview.");
        }
        return {{"path", path}, {"kind", kind}, {"size", bytes}, {"revision", version},
                {"bytes", encodeAssetChunk(chunk)}};
    }

    std::string stagingName() const {
        std::array<uint8_t, 16> random{};
        m_crypto.generateNonce(random.data(), random.size());
        return ".caesura-studio-" + hex(random) + ".tmp";
    }

    Json create(const Json& params, const fs::path& relative, const std::string& path) const {
        validateNewDocument(relative);
        const auto& text = stringArgument(params, "text");
        if (text.size() > MaxDocumentBytes) {
            throw Failure("TOO_LARGE", "Studio documents are limited to 2 MiB.");
        }
        if (text.find('\0') != std::string::npos) {
            throw Failure("INVALID_REQUEST", "Studio scripts cannot contain a NUL byte.");
        }
        // Reserve space under the same inventory limit used by workspace.info.
        std::vector<std::string> documents;
        std::size_t inventoryBytes = path.size() + 3;
        collectDocuments(m_directory, {}, 0, documents, inventoryBytes);

        Json result = {{"path", path}, {"text", text}, {"revision", revision(m_crypto, text)}};
        const auto publish = [&](const Directory& folder) {
            StagedFile staged(folder, stagingName());
            if (!staged.append(text) || !staged.finish()) {
                throw Failure("WRITE_FAILED", "The new script could not be written.");
            }
            if (params.contains("expectedEntry")) {
                // Recovery copies are part of the script inventory. Re-evaluate
                // the fallback with the proposed file before publishing it.
                const auto& expected = stringArgument(params, "expectedEntry");
                // Native games also load a root entry.lua before the scene.
                // Protect its portable spelling even on case-sensitive hosts.
                if (asciiLower(path) == "entry.lua") {
                    throw Failure("ENTRY_WOULD_CHANGE", "A copy cannot install a game bootstrap script.");
                }
                const auto explicitEntry = readManifest().entry;
                documents.clear();
                inventoryBytes = path.size() + 3;
                collectDocuments(m_directory, {}, 0, documents, inventoryBytes);
                std::sort(documents.begin(), documents.end());
                if (chooseWorkspaceEntry(documents, explicitEntry) != expected) {
                    throw Failure("PROJECT_CHANGED", "The project entry changed before creating the copy.");
                }
                documents.insert(std::lower_bound(documents.begin(), documents.end(), path), path);
                if (chooseWorkspaceEntry(documents, explicitEntry) != expected) {
                    throw Failure("ENTRY_WOULD_CHANGE", "The new filename would change the project entry.");
                }
            }
            if (!staged.publishNew(relative.filename())) {
                throw Failure("DOCUMENT_EXISTS", "A project file with this name already exists.");
            }
        };
        const auto parent = relative.parent_path();
        if (parent == fs::path("assets") / "script") {
            // Empty templates lack the canonical destination of [call] and
            // [jump]. Keep both parent handles alive through publication.
            const auto assets = m_directory.ensureChild("assets", true);
            const auto scripts = assets.ensureChild("script", true);
            publish(scripts);
        } else {
            publish(Directory(m_directory, parent, true));
        }
        return result;
    }

    Json save(const Json& params, const fs::path& relative, const std::string& path) {
        const auto& text = stringArgument(params, "text");
        const auto& expected = stringArgument(params, "expectedRevision");
        if (text.size() > MaxDocumentBytes) {
            throw Failure("TOO_LARGE", "Studio documents are limited to 2 MiB.");
        }
        if (expected.size() != 64 ||
            expected.find_first_not_of("0123456789abcdef") != std::string::npos) {
            throw Failure("INVALID_REQUEST", "The document revision must be a SHA-256 digest.");
        }
        const Directory folder(m_directory, relative.parent_path());
        const auto leaf = relative.filename();
        const auto current = readFile(folder, leaf);
        const auto targetRevision = revision(m_crypto, text);
        Json result = {{"path", path}, {"text", text}, {"revision", targetRevision}};
        if (current.text == text) return result;

        const auto checkRevision = [this, &expected](const Document& document) {
            if (revision(m_crypto, document.text) != expected) {
                throw Failure("REVISION_CONFLICT", "The file changed on disk. Reload or compare before saving.");
            }
            if (!isUtf8(document.text)) {
                throw Failure("INVALID_UTF8", "The file must contain UTF-8 text.");
            }
            if (document.info.readOnly) throw Failure("READ_ONLY", "The file is read-only.");
        };
        checkRevision(current);

        const auto publish = [&] {
            StagedFile staged(folder, stagingName());
            if (!staged.append(text) || !staged.finish(current.info.permissions)) {
                throw Failure("WRITE_FAILED", "The staged document could not be written.");
            }
            checkRevision(readFile(folder, leaf));
            return staged.publish(leaf);
        };
        auto outcome = publish();
#if defined(_WIN32)
        // Scanners and other readers can briefly deny FILE_SHARE_DELETE.
        // Never wait with a closed staging path outstanding. Every retry
        // validates the current destination again just before replacement.
        for (const DWORD delay : {15u, 30u, 60u, 120u, 200u}) {
            if (outcome != ReplaceResult::Busy) break;
            Sleep(delay);
            outcome = publish();
        }
#endif
        if (outcome != ReplaceResult::Published) throw Failure("WRITE_FAILED", "The document could not be replaced.");
        return result;
    }

    fs::path m_root;
    Directory m_directory;
    carc::ICryptoEngine& m_crypto;
};

} // namespace

int runStudioWorkspace(const fs::path& root, carc::ICryptoEngine& crypto) {
    try {
        if (!root.is_absolute() || !fs::is_directory(root)) {
            fprintf(stderr, "[StudioWorkspace] An existing absolute project directory is required.\n");
            return 1;
        }
        Workspace workspace(fs::canonical(root), crypto);
        RpcServer server;
        if (!server.outputReady()) return 1;
        server.runWithRequestHandler([&workspace](const std::string& line) {
            return workspace.request(line);
        });
        return 0;
    } catch (const std::exception&) {
        fprintf(stderr, "[StudioWorkspace] The project directory could not be opened.\n");
        return 1;
    }
}

} // namespace Caesura::rpc::service
