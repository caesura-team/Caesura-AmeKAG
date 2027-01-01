#include "StudioWorkspace.h"

#include "../RpcServer.h"
#include "archive/api/ICryptoEngine.h"

#include <nlohmann_json.hpp>

#include <algorithm>
#include <array>
#include <cerrno>
#include <chrono>
#include <thread>
#include <cstddef>
#include <cstdio>
#include <cstdint>
#include <memory>
#include <new>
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
#include <sys/file.h>
#if defined(__linux__)
#include <sys/syscall.h>
#endif
#if defined(__APPLE__)
#include <stdio.h>
#endif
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
constexpr auto TextTransactionMarker = ".caesura-studio-transaction";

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
    return extension == ".ksn" || extension == ".ks" || extension == ".lua";
}

bool isTransactionComponent(std::string_view component) {
    if (!component.starts_with('.')) return false;
    const auto lower = asciiLower(component);
    return lower == TextTransactionMarker || lower.starts_with(".caesura-studio-tx-");
}

bool isPortableComponent(std::string_view component) {
    if (component.empty() || component.back() == '.' || component.back() == ' ' ||
        isTransactionComponent(component)) return false;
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

void rejectTransactionAlias(const fs::path& path) {
    // A short Windows spelling such as CAESUR~1.KS may alias a recovery
    // file whose long name was excluded from the visible inventory.
    if (path.filename().native().find(L'~') == std::wstring::npos) return;
    WIN32_FIND_DATAW data{};
    const auto search = FindFirstFileW(path.c_str(), &data);
    if (search == INVALID_HANDLE_VALUE) openFailed();
    FindClose(search);
    if (isTransactionComponent(utf8(fs::path(data.cFileName)))) badPath();
}
#endif

struct FileKey {
    std::uint64_t device, object;
    bool operator==(const FileKey&) const = default;
};

bool hiddenBySystem([[maybe_unused]] const Handle& handle) {
#if defined(_WIN32)
    return (attributes(handle) & FILE_ATTRIBUTE_HIDDEN) != 0;
#elif defined(__APPLE__)
    struct stat status{};
    if (::fstat(handle.get(), &status) != 0) openFailed();
    return (status.st_flags & UF_HIDDEN) != 0;
#else
    return false;
#endif
}

FileKey fileKey(NativeHandle handle, bool singleLink = false) {
#if defined(_WIN32)
    BY_HANDLE_FILE_INFORMATION info{};
    if (!GetFileInformationByHandle(handle, &info)) openFailed();
    if (singleLink && info.nNumberOfLinks != 1) badPath();
    return {info.dwVolumeSerialNumber,
            (static_cast<std::uint64_t>(info.nFileIndexHigh) << 32) | info.nFileIndexLow};
#else
    struct stat info{};
    if (::fstat(handle, &info) != 0) openFailed();
    if (singleLink && info.st_nlink != 1) badPath();
    return {static_cast<std::uint64_t>(info.st_dev), static_cast<std::uint64_t>(info.st_ino)};
#endif
}

[[noreturn]] void assetChanged() {
    throw Failure("ASSET_CHANGED", "The selected or existing asset changed. Review the conflict again.");
}

std::string keyText(FileKey key) {
    return std::to_string(key.device) + ":" + std::to_string(key.object);
}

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
    void forEachChild(Visitor visit, [[maybe_unused]] bool omitHidden = false) const {
#if defined(_WIN32)
        for (const auto& entry : fs::directory_iterator(m_path, fs::directory_options::skip_permission_denied)) {
            const DWORD attr = GetFileAttributesW(entry.path().c_str());
            if (attr == INVALID_FILE_ATTRIBUTES || (attr & FILE_ATTRIBUTE_REPARSE_POINT) != 0) continue;
            if (omitHidden && (attr & FILE_ATTRIBUTE_HIDDEN) != 0) continue;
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
#if defined(__APPLE__)
            if (omitHidden && (status.st_flags & UF_HIDDEN) != 0) continue;
#endif
            if (S_ISDIR(status.st_mode) || S_ISREG(status.st_mode)) {
                visit(fs::path(entry->d_name), S_ISDIR(status.st_mode));
            }
        }
#endif
    }

    Handle openFile(const fs::path& leaf, bool sharedWrite = true) const {
#if defined(_WIN32)
        return openWindowsFile(leaf, GENERIC_READ, FILE_SHARE_READ | (sharedWrite ? FILE_SHARE_WRITE : 0));
#else
        static_cast<void>(sharedWrite);
        Handle file(::openat(descriptor(), leaf.c_str(),
                             O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC));
        if (!file) openFailed();
        return file;
#endif
    }

    // A reverse lookup needs to validate the leaf, never its media bytes.
    bool singleRegularFile(const fs::path& leaf) const {
        // This directory pins every component below the selected root,
        // including assets/ and its category, which precede collectAssets.
        if (std::any_of(m_handles.begin(), m_handles.end(), hiddenBySystem)) return false;
#if defined(_WIN32)
        const auto file = openWindowsFile(leaf, FILE_READ_ATTRIBUTES,
                                         FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE);
        fileKey(file.get(), true);
        return !hiddenBySystem(file);
#else
        struct stat info{};
        if (::fstatat(descriptor(), leaf.c_str(), &info, AT_SYMLINK_NOFOLLOW) != 0) return false;
#if defined(__APPLE__)
        if ((info.st_flags & UF_HIDDEN) != 0) return false;
#endif
        return S_ISREG(info.st_mode) && info.st_nlink == 1;
#endif
    }

    Handle openForReplace(const fs::path& leaf) const {
#if defined(_WIN32)
        // Readers denying delete can outlive the revision read but release
        // just before MoveFileEx. Wait for them first, then keep writers and
        // renames out while validating the exact handle we acquired.
        return openWindowsFile(leaf, GENERIC_READ | DELETE, FILE_SHARE_READ);
#else
        return openFile(leaf);
#endif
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

    // Keep the final document revision check and rename in a single critical
    // section across Studio and MCP processes, without leaving lock files.
    Handle saveMutex() const {
#if defined(_WIN32)
        const auto key = identity();
        const std::wstring name = L"Local\\CaesuraStudioSave-" + std::to_wstring(key.device) +
                                  L"-" + std::to_wstring(key.object);
        const auto handle = CreateMutexW(nullptr, FALSE, name.c_str());
        return Handle(handle ? handle : InvalidHandle);
#else
        return Handle(::openat(descriptor(), ".", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
#endif
    }

    FileKey identity() const {
#if defined(_WIN32)
        return fileKey(m_handles.back().get());
#else
        return fileKey(descriptor());
#endif
    }

    bool occupied(const fs::path& leaf) const {
#if defined(_WIN32)
        if (GetFileAttributesW((m_path / leaf).c_str()) != INVALID_FILE_ATTRIBUTES) return true;
        if (GetLastError() == ERROR_FILE_NOT_FOUND) return false;
#else
        struct stat info{};
        if (::fstatat(descriptor(), leaf.c_str(), &info, AT_SYMLINK_NOFOLLOW) == 0) return true;
        if (errno == ENOENT) return false;
#endif
        openFailed();
    }

    bool owns(const fs::path& leaf, FileKey key) const noexcept {
        try {
            const auto file = openFile(leaf);
            return fileKey(file.get()) == key;
        } catch (...) {
            return false;
        }
    }

    // Publish exactly the bytes just reviewed. Windows lets a handle deny
    // edits and moves throughout the last read and the no-replace rename.
    template <class Check>
    bool publishAsset(const fs::path& staged, const fs::path& destination, Check check) const {
#if defined(_WIN32)
        const auto temporary = m_path / staged;
        Handle file(CreateFileW(temporary.c_str(), GENERIC_READ | DELETE, FILE_SHARE_READ, nullptr,
                                OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
        if (!file) openFailed();
        if ((attributes(file) & FILE_ATTRIBUTE_DIRECTORY) != 0 || GetFileType(file.get()) != FILE_TYPE_DISK) {
            badPath();
        }
        check(file);
        const auto target = m_path / destination;
        const auto& name = target.native();
        const auto length = name.size() * sizeof(wchar_t);
        const auto size = sizeof(FILE_RENAME_INFO) + length;
        auto storage = std::make_unique<std::byte[]>(size);
        auto* rename = new (storage.get()) FILE_RENAME_INFO{};
        rename->ReplaceIfExists = FALSE;
        rename->FileNameLength = static_cast<DWORD>(length);
        std::copy(name.begin(), name.end(), rename->FileName);
        if (SetFileInformationByHandle(file.get(), FileRenameInfo, rename, static_cast<DWORD>(size))) return true;
        const auto error = GetLastError();
        if (error == ERROR_ALREADY_EXISTS || error == ERROR_FILE_EXISTS || occupied(destination)) return false;
        throw Failure("WRITE_FAILED", "The new asset could not be published.");
#else
        const auto file = openFile(staged, false);
        check(file);
        if (!publishNew(staged, destination)) return false;
        if (!owns(destination, fileKey(file.get()))) assetChanged();
        return true;
#endif
    }

    // An ordinary overwrite can destroy an edit arriving between the last
    // revision check and publication. Exchange the names, then inspect the
    // displaced file before releasing it. The caller also checks the bytes.
    template <class Matches>
    void replaceAsset(const fs::path& staged, const fs::path& destination,
                      [[maybe_unused]] const fs::path& backupName, Matches matches) const {
#if defined(_WIN32)
        const auto backup = m_path / backupName;
        if (!CreateDirectoryW(backup.c_str(), nullptr)) {
            throw Failure("WRITE_FAILED", "An exclusive asset backup could not be created.");
        }
        struct EmptyDirectory {
            const fs::path& path;
            ~EmptyDirectory() { RemoveDirectoryW(path.c_str()); }
        } cleanup{backup};
        const Directory pinned(*this, backupName);
        const auto previous = backupName / "original";
        const auto exchange = [&](const fs::path& replacement, const fs::path& displaced) {
            if (occupied(displaced)) return false;
            if (ReplaceFileW((m_path / destination).c_str(), (m_path / replacement).c_str(),
                             (m_path / displaced).c_str(), 0, nullptr, nullptr)) return true;
            // ReplaceFile can fail after moving the old file. Never overwrite
            // a new occupant while attempting to put it back.
            if (!occupied(destination) && occupied(displaced)) publishNew(displaced, destination);
            return false;
        };
#else
        const auto& previous = staged;
        const auto exchange = [&]([[maybe_unused]] const fs::path& replacement, const fs::path&) {
#if defined(__linux__) && defined(SYS_renameat2)
            return ::syscall(SYS_renameat2, descriptor(), replacement.c_str(),
                             descriptor(), destination.c_str(), 2u /* RENAME_EXCHANGE */) == 0;
#elif defined(__APPLE__) && defined(RENAME_SWAP)
            return ::renameatx_np(descriptor(), replacement.c_str(), descriptor(),
                                  destination.c_str(), RENAME_SWAP) == 0;
#else
            return false;
#endif
        };
#endif
        if (!exchange(staged, previous)) {
            throw Failure("WRITE_FAILED", "Safe asset replacement failed. Check permissions and recovery files.");
        }
        if (matches(destination, true)) {
            if (matches(previous, false)) {
                remove(previous);
                return;
            }
            if (matches(destination, true) && exchange(previous, staged)) assetChanged();
        }
        // The destination is no longer our upload, or rollback could not
        // complete. Keep the displaced bytes for manual recovery.
        throw Failure("WRITE_FAILED", "Keep the .caesura-studio- recovery files and check the destination.");
    }

    ReplaceResult replace(const fs::path& staged, const fs::path& destination, Handle& checked) const {
#if defined(_WIN32)
        const auto source = m_path / staged;
        const auto target = m_path / destination;
        // MoveFileEx requires that even our own destination handle be closed.
        if (!checked.close()) return ReplaceResult::Failed;
        if (MoveFileExW(source.c_str(), target.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
            return ReplaceResult::Published;
        }
        return replacementBusy(GetLastError()) ? ReplaceResult::Busy : ReplaceResult::Failed;
#else
        static_cast<void>(checked);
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
    static bool replacementBusy(DWORD error) {
        return error == ERROR_SHARING_VIOLATION || error == ERROR_LOCK_VIOLATION || error == ERROR_ACCESS_DENIED;
    }

    Handle openWindowsFile(const fs::path& leaf, DWORD access, DWORD sharing) const {
        const auto path = m_path / leaf;
        Handle file(CreateFileW(path.c_str(), access, sharing,
                                nullptr, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
        if (!file) {
            if ((access & DELETE) && replacementBusy(GetLastError())) return file;
            openFailed();
        }
        if ((attributes(file) & FILE_ATTRIBUTE_DIRECTORY) != 0 ||
            GetFileType(file.get()) != FILE_TYPE_DISK) badPath();
        rejectTransactionAlias(path);
        return file;
    }

    void openDirectory(const fs::path& path, bool forCreation = false) {
        // Attribute-only access does not enforce deny-delete sharing on a
        // Windows directory. Keep the path fixed until publication completes.
        Handle folder(CreateFileW(path.c_str(), FILE_READ_ATTRIBUTES | FILE_LIST_DIRECTORY,
                                  FILE_SHARE_READ | FILE_SHARE_WRITE,
                                  nullptr, OPEN_EXISTING,
                                  FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS, nullptr));
        if (!folder) openFailed();
        const auto attrs = attributes(folder);
        if ((attrs & FILE_ATTRIBUTE_DIRECTORY) == 0) badPath();
        rejectTransactionAlias(path);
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

class SaveGuard {
public:
    explicit SaveGuard(const Directory& root) : m_lock(root.saveMutex()) {
        if (m_lock) {
#if defined(_WIN32)
            const auto status = WaitForSingleObject(m_lock.get(), 5000);
            if (status == WAIT_OBJECT_0 || status == WAIT_ABANDONED) return;
#else
            using namespace std::chrono_literals;
            const auto deadline = std::chrono::steady_clock::now() + 5s;
            do {
                if (::flock(m_lock.get(), LOCK_EX | LOCK_NB) == 0) return;
                if (errno != EWOULDBLOCK && errno != EINTR) break;
                std::this_thread::sleep_for(10ms);
            } while (std::chrono::steady_clock::now() < deadline);
#endif
        }
        throw Failure("WRITE_FAILED", "The project is busy or does not support safe concurrent saves.");
    }

    ~SaveGuard() {
#if defined(_WIN32)
        ReleaseMutex(m_lock.get());
#endif
        // Closing the independent POSIX file description releases flock.
    }

private:
    Handle m_lock;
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

Document readFile(const Handle& file) {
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

Document readFile(const Directory& folder, const fs::path& leaf) {
    return readFile(folder.openFile(leaf));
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
        // A failed exchange may have left somebody else's original under
        // the staging name. Never unlink an asset just because of its name.
        if (m_owned && (!m_asset || m_folder.owns(m_leaf, *m_asset))) m_folder.remove(m_leaf);
    }

    FileKey trackAsset() {
        m_asset = fileKey(m_file.get(), true);
        return *m_asset;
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

    ReplaceResult publish(const fs::path& destination, Handle& checked) {
        if (!m_owned) return ReplaceResult::Failed;
        const auto result = m_folder.replace(m_leaf, destination, checked);
        if (result == ReplaceResult::Published) m_owned = false;
        return result;
    }

private:
    const Directory& m_folder;
    fs::path m_leaf;
    Handle m_file;
    bool m_owned = true;
    std::optional<FileKey> m_asset;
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
                      std::vector<std::string>& names, std::size_t& inventoryBytes, bool visibleOnly = false,
                      bool omitHidden = false) {
    constexpr std::size_t maxInventoryBytes = 2 * 1024 * 1024;
    folder.forEachChild([&](const fs::path& leaf, bool directory) {
        const auto name = utf8(leaf);
        if (!isPortableComponent(name) || !isUtf8(name) || name == ".git" || name == "node_modules" ||
            (visibleOnly && name.starts_with("."))) {
            return;
        }
        if (directory) {
            if (depth >= MaxWorkspaceDepth) {
                throw Failure("TOO_LARGE", "The project folder structure is too deeply nested.");
            }
            try {
                collectDocuments(Directory(folder, leaf), relative / leaf, depth + 1,
                                 names, inventoryBytes, visibleOnly, omitHidden);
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
    }, omitHidden);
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
    if (hasDocument("story.Ksn")) return "story.Ksn";
    if (hasDocument("story.ks")) return "story.ks";
    std::string entry;
    for (const auto& path : documents) {
        const auto lower = asciiLower(path);
        if (!lower.ends_with(".ksn") && !lower.ends_with(".ks")) continue;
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

// Same signature boundary as Studio's asset-preview.cjs. Decoding remains
// the image/audio backend's job.
bool assetSignature(const fs::path& name, std::string_view bytes) {
    const auto ext = asciiLower(utf8(name.extension()));
    if (ext == ".png") return bytes.starts_with("\x89PNG\r\n\x1a\n");
    if (ext == ".jpg" || ext == ".jpeg") return bytes.starts_with("\xff\xd8\xff");
    if (ext == ".wav") return bytes.size() >= 12 && bytes.substr(8, 4) == "WAVE" &&
        (bytes.starts_with("RIFF") || bytes.starts_with("RIFX") || bytes.starts_with("RF64"));
    if (ext == ".ogg") return bytes.starts_with("OggS");
    if (ext == ".flac") return bytes.starts_with("fLaC");
    if (ext == ".mp3") return bytes.starts_with("ID3") || (bytes.size() >= 2 &&
        static_cast<unsigned char>(bytes[0]) == 0xff && (static_cast<unsigned char>(bytes[1]) & 0xe0) == 0xe0);
    return false;
}

struct AssetVersion {
    FileKey key;
    FileInfo info;
    std::string stamp, sha256;

    bool same(const AssetVersion& other) const {
        return key == other.key && stamp == other.stamp && sha256 == other.sha256;
    }
};

AssetVersion inspectAsset(carc::ICryptoEngine& crypto, const Handle& file, const fs::path& name,
                          StagedFile* copy = nullptr, bool singleLink = true) {
    const auto stamp = assetFileStamp(file);
    const auto info = fileInfo(file);
    const auto key = fileKey(file.get(), singleLink);
    if (info.size > MaxAssetBytes) throw Failure("TOO_LARGE", "Studio imports are limited to 64 MiB.");
    // ICryptoEngine hashes a single span. Keep only one bounded file in
    // memory and release it before checking the other asset or the stage.
    std::string bytes(static_cast<std::size_t>(info.size), '\0');
    seekAssetFile(file, 0);
    std::span<char> pending(bytes);
    while (!pending.empty()) {
        const auto count = readSome(file, pending);
        if (!count) assetChanged();
        pending = pending.subspan(count);
    }
    if (!assetSignature(name, bytes)) {
        throw Failure("INVALID_ASSET", "The file signature does not match its image or audio format.");
    }
    AssetVersion result{key, info, revision(crypto, stamp), revision(crypto, bytes)};
    if (result.stamp.find_first_not_of('0') == std::string::npos ||
        result.sha256.find_first_not_of('0') == std::string::npos) {
        throw Failure("READ_FAILED", "The selected asset could not be hashed.");
    }
    if (copy && !copy->append(bytes)) {
        throw Failure("WRITE_FAILED", "The selected asset could not be staged.");
    }
    if (assetFileStamp(file) != stamp) assetChanged();
    return result;
}

bool isUnavailablePath(const Failure& error) {
    const std::string_view code(error.code);
    return code == "NOT_FOUND" || code == "INVALID_PATH" || code == "READ_FAILED";
}

void collectAssets(const Directory& folder, const fs::path& relative, std::string_view kind,
                   std::size_t depth, std::vector<Asset>& assets, std::size_t& inventoryBytes, bool visibleOnly) {
    folder.forEachChild([&](const fs::path& leaf, bool directory) {
        auto name = utf8(leaf);
        if (!isPortableComponent(name) || !isUtf8(name) || (visibleOnly && name.starts_with("."))) return;
        const auto localPath = relative / leaf;
        if (directory) {
            if (depth + 2 >= MaxWorkspaceDepth) {
                throw Failure("TOO_LARGE", "The asset folder structure is too deeply nested.");
            }
            try {
                collectAssets(Directory(folder, leaf), localPath, kind, depth + 1, assets, inventoryBytes, visibleOnly);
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

struct Manifest {
    std::string name;
    std::optional<std::string> entry;
    bool present = false;
    std::string version;
};

Manifest readManifest(const Directory& folder, const fs::path& root, bool singleLink = false,
                      bool omitHidden = false) {
    Manifest result;
    result.name = utf8(root.filename());
    if (result.name.empty()) result.name = utf8(root);
    try {
        auto handle = folder.openFile("caesura.project.json");
        if (omitHidden && hiddenBySystem(handle)) badPath();
        if (singleLink) fileKey(handle.get(), true);
        const auto manifest = Json::parse(readFile(handle).text, nullptr, false);
        if (!manifest.is_object()) {
            throw Failure("INVALID_MANIFEST", "caesura.project.json must contain a JSON object.");
        }
        result.present = true;
        if (manifest.contains("version") && manifest["version"].is_string()) {
            const auto& version = manifest["version"].get_ref<const std::string&>();
            if (version.size() <= 128) result.version = version;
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

class Workspace {
public:
    Workspace(fs::path root, carc::ICryptoEngine& crypto, bool agent = false)
        : m_root(std::move(root)), m_directory(m_root), m_crypto(crypto), m_agent(agent) {}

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

    // A second window can begin a batch while an ordinary save is staged
    // or waiting for a reader. Check both at dispatch and before publishing.
    // Only the host's recovery service may interpret or remove this marker.
    void requireWritable(const Directory* parent = nullptr, const fs::path& relative = {}) const {
        if (m_directory.occupied(TextTransactionMarker)) {
            throw Failure("TEXT_RECOVERY_REQUIRED", "Review the pending multi-file save before writing.");
        }
        const Directory current(m_root);
        if (current.identity() != m_directory.identity() ||
            (parent && !relative.empty() && Directory(current, relative).identity() != parent->identity())) {
            throw Failure("PROJECT_CHANGED", "The selected project directory changed. Reopen the project.");
        }
    }

    Json dispatch(std::string_view method, const Json& params) {
        if (m_agent && Directory(m_root).identity() != m_directory.identity()) {
            throw Failure("PROJECT_CHANGED", "The selected project directory changed. Reopen the project.");
        }
        if (method == "document.save" || method == "document.create" || method == "assets.import") {
            requireWritable();
        }
        if (method == "workspace.info") {
            const bool references = m_agent && params.value("sceneInventory", false);
            auto result = info(references);
            if (m_agent) {
                result["folderId"] = revision(m_crypto, keyText(m_directory.identity()));
                if (references) {
                    // Author analysis must see the same sorted, confined KAG
                    // files as the native workspace. Separate names with NUL.
                    std::string inventory;
                    for (const auto& doc : result.at("documents")) {
                        const auto& name = doc.get_ref<const std::string&>();
                        if (!asciiLower(name).ends_with(".lua")) {
                            inventory.append(name);
                            inventory.push_back('\0');
                        }
                    }
                    result["sceneInventory"] = revision(m_crypto, inventory);
                }
            }
            return result;
        }
        if (method == "assets.list") return assets();
        if (m_agent && method == "assets.referenceable") {
            const auto& path = stringArgument(params, "path");
            const auto listed = assets();
            const auto& items = listed.at("assets");
            if (std::none_of(items.begin(), items.end(), [&](const Json& item) {
                    return item.at("path") == path;
                })) return false;
            const auto relative = relativePath(path);
            try {
                const Directory parent(m_directory, relative.parent_path());
                return parent.singleRegularFile(relative.filename());
            } catch (const Failure& error) {
                if (isUnavailablePath(error)) return false;
                throw;
            }
        }
        if (method == "assets.inspectImport" || method == "assets.inspectSource" || method == "assets.import") {
            return importAsset(params, method);
        }
        if (method == "assets.read") return readAsset(params);
        if (method == "document.read" || method == "document.save" || method == "document.create") {
            const auto& path = stringArgument(params, "path");
            const auto relative = relativePath(path);
            if (!isDocument(relative)) badPath();
            if (method == "document.create") return create(params, relative, path);
            if (method == "document.save") return save(params, relative, path);

            const Directory folder(m_directory, relative.parent_path());
            auto handle = folder.openFile(relative.filename());
            if (m_agent) fileKey(handle.get(), true);
            auto document = readFile(handle);
            auto digest = revision(m_crypto, document.text);
            return {{"path", path}, {"text", std::move(document.text)}, {"revision", std::move(digest)}};
        }
        throw Failure("UNKNOWN_METHOD", "This workspace operation is unavailable.");
    }

    Json info(bool references = false) {
        std::vector<std::string> documents;
        std::size_t inventoryBytes = 0;
        collectDocuments(m_directory, {}, 0, documents, inventoryBytes, m_agent, references);
        std::sort(documents.begin(), documents.end());
        auto manifest = readManifest(m_directory, m_root, m_agent, references);
        std::string entry;
        if (references && manifest.entry && !std::binary_search(documents.begin(), documents.end(), *manifest.entry)) {
            // A valid explicit entry can itself be OS-hidden. Validate it
            // against the ordinary inventory without loading the document.
            std::vector<std::string> ordinary;
            std::size_t bytes = 0;
            collectDocuments(m_directory, {}, 0, ordinary, bytes, m_agent);
            std::sort(ordinary.begin(), ordinary.end());
            chooseWorkspaceEntry(ordinary, manifest.entry);
        } else {
            entry = chooseWorkspaceEntry(documents, manifest.entry);
        }
        const char* mode = !manifest.present ? "unmanaged" : manifest.entry ? "explicit" : "inferred";
        return {{"root", utf8(m_root)}, {"name", std::move(manifest.name)}, {"entry", std::move(entry)},
                {"compatibility", {{"entryMode", mode}, {"version", std::move(manifest.version)}}},
                {"documents", documents}};
    }

    Json assets() const {
        std::vector<Asset> assets;
        std::size_t inventoryBytes = 0;
        for (const std::string_view kind : AssetKinds) {
            const fs::path path = fs::path("assets") / std::string(kind);
            try {
                collectAssets(Directory(m_directory, path), path, kind, 0, assets, inventoryBytes, m_agent);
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

    Json importAsset(const Json& params, std::string_view method) const {
        const bool inspect = method != "assets.import";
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

        validateNewDocument(leaf);
        const bool reviewed = params.contains("resolution");
        const auto action = reviewed ? stringArgument(params, "resolution") : std::string{};
        const bool replace = action == "replace";
        const bool copy = action == "copy";
        if ((reviewed && (inspect || (!replace && !copy && action != "rename"))) ||
            (copy && (params.contains("existingSha256") || params.contains("existingRevision"))) ||
            (!reviewed && (params.contains("name") || params.contains("sourceRevision") ||
                           params.contains("existingRevision") || params.contains("sourceSha256") ||
                           params.contains("existingSha256")))) {
            throw Failure("INVALID_REQUEST", "Review the asset conflict before choosing a resolution.");
        }
        const auto& output = reviewed ? stringArgument(params, "name") : name;
        if (output.find('/') != std::string::npos || !isPortableComponent(output)) badPath();
        const auto target = fromUtf8(output);
        validateNewDocument(target);
        if (asciiLower(utf8(target.extension())) != asciiLower(utf8(leaf.extension())) ||
            (reviewed && (replace != (output == name))) || (copy && asciiLower(output) == asciiLower(name))) {
            throw Failure("INVALID_ASSET", "Use the original name for replacement or a new name with the same extension.");
        }
        const auto category = fs::path("assets") / kind;
        auto result = Asset{utf8(category / target), kind, output}.json();
        const auto collision = [] {
            throw Failure("ASSET_EXISTS", "An asset with this name already exists.");
        };
        if (!inspect && !reviewed) {
            // Keep the original collision contract, even if the incoming
            // media is invalid. This probe never authorizes an overwrite.
            try {
                if (Directory(m_directory, category, true).occupied(leaf)) collision();
            } catch (const Failure& error) {
                if (std::string_view(error.code) != "NOT_FOUND") throw;
            }
        }

        // A dialog may use a native alias for the containing folder (e.g.
        // /var on macOS). The selected leaf itself is always opened no-follow.
        const auto sourceFolder = fs::canonical(source.parent_path());
        for (const auto& component : sourceFolder) {
            if (isTransactionComponent(utf8(component))) badPath();
        }
        const Directory outside(sourceFolder);
        const auto file = outside.openFile(leaf, false);
        const auto selected = inspectAsset(m_crypto, file, leaf, nullptr, false);
        if (method == "assets.inspectSource") {
            result["sourceRevision"] = selected.stamp;
            result["sourceSha256"] = selected.sha256;
            return result;
        }
        if (copy && (stringArgument(params, "sourceRevision") != selected.stamp ||
                     stringArgument(params, "sourceSha256") != selected.sha256)) assetChanged();
        const bool mustExist = inspect || (reviewed && !copy);
        if (!inspect) requireWritable();
        const auto assetRoot = mustExist ? Directory(m_directory, "assets", true) : m_directory.ensureChild("assets", true);
        const auto destination = mustExist ? Directory(assetRoot, kind, true) : assetRoot.ensureChild(kind, true);
        std::optional<AssetVersion> existing;
        if (mustExist) {
            existing = inspectAsset(m_crypto, destination.openFile(leaf, false), leaf);
            // Case and 8.3 aliases must not silently change the reviewed name.
            bool exact = false;
            destination.forEachChild([&](const fs::path& child, bool isDirectory) {
                if (!isDirectory && child.native() == leaf.native()) exact = true;
            });
            if (!exact) badPath();
            if (inspect) {
                result["sourceRevision"] = selected.stamp;
                result["existingRevision"] = existing->stamp;
                result["sourceSha256"] = selected.sha256;
                result["existingSha256"] = existing->sha256;
                return result;
            }
            if (stringArgument(params, "sourceRevision") != selected.stamp ||
                stringArgument(params, "existingRevision") != existing->stamp ||
                stringArgument(params, "sourceSha256") != selected.sha256 ||
                stringArgument(params, "existingSha256") != existing->sha256) assetChanged();
            if (replace && existing->info.readOnly) throw Failure("READ_ONLY", "The asset is read-only.");
            if (replace && existing->key == selected.key) throw Failure("INVALID_ASSET", "Select a different source.");
        }
        if (!replace && destination.occupied(target)) collision();
        const fs::path scratch = stagingName();
        requireWritable(&destination, category);
        StagedFile staged(destination, scratch);
        const auto stagedKey = staged.trackAsset();
        if (!selected.same(inspectAsset(m_crypto, file, leaf, &staged, false))) assetChanged();
        if (!staged.finish(replace ? existing->info.permissions : 0)) {
            throw Failure("WRITE_FAILED", "The staged asset could not be flushed.");
        }
        const auto matches = [&](const fs::path& path, bool uploaded) noexcept {
            try {
                const auto actual = inspectAsset(m_crypto, destination.openFile(path, false), leaf);
                return uploaded ? actual.key == stagedKey && actual.sha256 == selected.sha256
                                : actual.key == existing->key && actual.sha256 == existing->sha256;
            } catch (...) {
                return false;
            }
        };
        const Directory sourceNow(fs::canonical(source.parent_path()));
        if (outside.identity() != sourceNow.identity() ||
            !selected.same(inspectAsset(m_crypto, sourceNow.openFile(leaf, false), leaf, nullptr, false))) assetChanged();
        if (existing && !existing->same(inspectAsset(m_crypto, destination.openFile(leaf, false), leaf))) assetChanged();
        const Directory rootNow(m_root);
        if (rootNow.identity() != m_directory.identity() ||
            Directory(rootNow, category, true).identity() != destination.identity()) assetChanged();
        if (replace) {
            auto backup = scratch;
            backup.replace_extension(".bak");
            if (!matches(scratch, true)) assetChanged();
            requireWritable();
            destination.replaceAsset(scratch, target, backup, matches);
            // Content is already committed. Do not invite another write if
            // the system was unable to remove a temporary recovery entry.
            try {
                if (destination.occupied(backup) || destination.occupied(scratch)) result["recoveryPending"] = true;
            } catch (const Failure&) {
                result["recoveryPending"] = true;
            }
        } else if (!destination.publishAsset(scratch, target, [&](const Handle& pending) {
            const auto actual = inspectAsset(m_crypto, pending, leaf);
            if (actual.key != stagedKey || actual.sha256 != selected.sha256) assetChanged();
            requireWritable(&destination, category);
        })) collision();
        return result;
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
        collectDocuments(m_directory, {}, 0, documents, inventoryBytes, m_agent);

        Json result = {{"path", path}, {"text", text}, {"revision", revision(m_crypto, text)}};
        const auto publish = [&](const Directory& folder) {
            requireWritable(&folder, relative.parent_path());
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
                const auto explicitEntry = readManifest(m_directory, m_root, m_agent).entry;
                documents.clear();
                inventoryBytes = path.size() + 3;
                collectDocuments(m_directory, {}, 0, documents, inventoryBytes, m_agent);
                std::sort(documents.begin(), documents.end());
                if (chooseWorkspaceEntry(documents, explicitEntry) != expected) {
                    throw Failure("PROJECT_CHANGED", "The project entry changed before creating the copy.");
                }
                documents.insert(std::lower_bound(documents.begin(), documents.end(), path), path);
                if (chooseWorkspaceEntry(documents, explicitEntry) != expected) {
                    throw Failure("ENTRY_WOULD_CHANGE", "The new filename would change the project entry.");
                }
            }
            requireWritable(&folder, relative.parent_path());
            if (!staged.publishNew(relative.filename())) {
                throw Failure("DOCUMENT_EXISTS", "A project file with this name already exists.");
            }
        };
        const auto parent = relative.parent_path();
        if (parent == fs::path("assets") / "script") {
            // Empty templates lack the canonical destination of [call] and
            // [jump]. Keep both parent handles alive through publication.
            requireWritable();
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
        if (text.find('\0') != std::string::npos) {
            throw Failure("INVALID_REQUEST", "Studio scripts cannot contain a NUL byte.");
        }
        if (expected.size() != 64 ||
            expected.find_first_not_of("0123456789abcdef") != std::string::npos) {
            throw Failure("INVALID_REQUEST", "The document revision must be a SHA-256 digest.");
        }
        const Directory folder(m_directory, relative.parent_path());
        const auto leaf = relative.filename();
        const SaveGuard guard(m_directory);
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
            requireWritable(&folder, relative.parent_path());
            StagedFile staged(folder, stagingName());
            if (!staged.append(text) || !staged.finish(current.info.permissions)) {
                throw Failure("WRITE_FAILED", "The staged document could not be written.");
            }
            auto target = folder.openForReplace(leaf);
            if (!target) return ReplaceResult::Busy;
            if (m_agent) fileKey(target.get(), true);
            checkRevision(readFile(target));
            requireWritable(&folder, relative.parent_path());
            return staged.publish(leaf, target);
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
    const bool m_agent;
};

} // namespace

std::string studioFolderKey(const fs::path& root) {
    try {
        return keyText(Directory(root).identity());
    } catch (const std::exception&) {
        return {};
    }
}

std::optional<StudioProjectInfo> inspectStudioProject(const fs::path& root, bool readEntry) {
    try {
        Directory folder(root);
        std::vector<std::string> documents;
        std::size_t bytes = 0;
        collectDocuments(folder, {}, 0, documents, bytes);
        std::sort(documents.begin(), documents.end());
        StudioProjectInfo info;
        info.folderKey = keyText(folder.identity());
        info.entry = chooseWorkspaceEntry(documents, readManifest(folder, root).entry);
        info.legacyKs = std::any_of(documents.begin(), documents.end(), [](const auto& path) {
            const auto lower = asciiLower(path);
            return lower.ends_with(".ks") || (lower.ends_with(".ksn") && !path.ends_with(".Ksn"));
        });
        if (readEntry && !info.entry.empty()) {
            const auto relative = relativePath(info.entry);
            const Directory parent(folder, relative.parent_path());
            info.text = readFile(parent, relative.filename()).text;
            if (!isUtf8(info.text)) return std::nullopt;
        }
        return info;
    } catch (const std::exception&) {
        return std::nullopt;
    }
}

int runMcpWorkspace(const fs::path& root, const fs::path& tools,
                    carc::ICryptoEngine& crypto, std::string_view version, bool writable, LabelParser parseLabels) {
    try {
        if (!root.is_absolute() || !fs::is_directory(root)) {
            fprintf(stderr, "[MCP] Select an existing absolute project directory.\n");
            return 1;
        }
        Workspace workspace(fs::canonical(root), crypto, true);
        return serveMcp(tools, version, writable, [&workspace](std::string_view line) {
            return workspace.request(line);
        }, parseLabels);
    } catch (const std::exception&) {
        fprintf(stderr, "[MCP] The selected workspace could not be opened.\n");
        return 1;
    }
}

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
