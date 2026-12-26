// ===========================================================================
//  Caesura (AmeKAG) — ISaveProvider.cpp
//  Local filesystem save provider implementation.
// ===========================================================================

#include "LocalFileSaveProvider.h"
#include "AtomicSaveFile.h"
#include "CloudSaveSnapshot.h"
#include <vector>
#include <algorithm>
#include <atomic>
#include <cerrno>
#include <exception>
#include <iterator>
#include <stdexcept>

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#else
#include <fcntl.h>
#include <unistd.h>
#include <sys/stat.h>
#if defined(__linux__)
#include <sys/syscall.h>
#elif defined(__APPLE__)
#include <stdio.h>
#include <TargetConditionals.h>
#endif
#endif
#include <fstream>
#include <cstdio>
#include <filesystem>

namespace Caesura {

namespace {
namespace fs = std::filesystem;
constexpr size_t PlayerFileLimit = 10u * 1024u * 1024u;

std::string utf8(const fs::path& path) {
    const auto value = path.u8string();
    return {reinterpret_cast<const char*>(value.data()), value.size()};
}

std::string playerLeaf(const PlayerDirectory& directory, const std::string& path) {
    const auto input = fs::u8path(path);
    return input.parent_path() == directory.path() ? utf8(input.filename()) : std::string{};
}
} // namespace

std::string PlayerSaveLocation::cloudKey(const std::string& slotPath) const {
    const auto pos = slotPath.find_last_of("/\\");
    const auto leaf = pos == std::string::npos ? slotPath : slotPath.substr(pos + 1);
    if (gameId.size() != 36 || gameId.find_first_not_of("0123456789abcdef-") != std::string::npos ||
        !leaf.starts_with("save_") || !leaf.ends_with(".json")) return {};
    const auto slot = leaf.substr(5, leaf.size() - 10);
    if (slot != "quick" && slot != "auto" && (slot.empty() || slot.size() > 2 ||
        (slot.size() == 2 && slot.front() == '0') || slot.find_first_not_of("0123456789") != std::string::npos)) {
        return {};
    }
    return "caesura.game." + gameId + "." + leaf;
}

std::string LocalFileSaveProvider::readFile(const std::string& path) {
    if (m_player) {
        try {
            const auto& directory = m_player->directory;
            return directory.read(playerLeaf(directory, path), PlayerFileLimit).value_or("");
        } catch (const std::exception&) { return {}; }
    }
    std::ifstream in(path, std::ios::binary);
    if (!in) return "";
    in.seekg(0, std::ios::end);
    auto sz = in.tellg();
    if (sz <= 0 || static_cast<size_t>(sz) > 10 * 1024 * 1024) return "";
    std::string content(static_cast<size_t>(sz), '\0');
    in.seekg(0, std::ios::beg);
    in.read(&content[0], sz);
    if (!in.good()) return "";
    return content;
}

namespace detail {
namespace {

thread_local SaveWriteTestHook saveWriteHook;
std::atomic<unsigned long long> temporarySequence{0};

bool proceedWith(SaveWriteStage stage, const std::filesystem::path& temporary) {
    return !saveWriteHook.checkpoint ||
           saveWriteHook.checkpoint(stage, temporary, saveWriteHook.context);
}

unsigned long saveProcessId() {
#ifdef _WIN32
    return GetCurrentProcessId();
#else
    return static_cast<unsigned long>(getpid());
#endif
}

class TemporarySaveFile {
public:
    TemporarySaveFile() = default;
    TemporarySaveFile(const TemporarySaveFile&) = delete;
    TemporarySaveFile& operator=(const TemporarySaveFile&) = delete;

    ~TemporarySaveFile() {
        close();
        if (m_owned) {
#ifndef _WIN32
            if (m_directory >= 0) {
                ::unlinkat(m_directory, m_relative.c_str(), 0);
                return;
            }
#endif
            std::error_code ignored;
            std::filesystem::remove(m_path, ignored);
        }
    }

    bool create(const std::filesystem::path& target, [[maybe_unused]] int directory = -1) {
        // Exclusive creation, not the name alone, establishes ownership.
        constexpr int maxAttempts = 128;
        for (int attempt = 0; attempt < maxAttempts; ++attempt) {
            const auto sequence = temporarySequence.fetch_add(1, std::memory_order_relaxed);
            m_path = target.parent_path() /
                (".caesura-save-tmp-" + std::to_string(saveProcessId()) + "-" + std::to_string(sequence));
#ifdef _WIN32
            // A digest-named backup directory can leave just enough space for
            // save_0.json. Keep the sibling within the same 11 UTF-16 units.
            // CREATE_NEW still arbitrates collisions, including counter wrap.
            if (m_path.native().size() >= MAX_PATH && target.native().size() < MAX_PATH) {
                const auto ticket = static_cast<DWORD>(sequence + saveProcessId() * maxAttempts);
                const auto prefix = target.filename().native().starts_with(L"~") ? L"." : L"~";
                m_path = target.parent_path() / (prefix + std::to_wstring(ticket));
            }
#endif
            if (!proceedWith(SaveWriteStage::CreateTemporary, m_path)) return false;
#ifdef _WIN32
            m_handle = CreateFileW(m_path.c_str(), GENERIC_WRITE, 0, nullptr,
                                   CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
            if (m_handle != INVALID_HANDLE_VALUE) {
                m_owned = true;
                return true;
            }
            const DWORD error = GetLastError();
            // CREATE_NEW reports ACCESS_DENIED for a directory collision.
            // It is still someone else's name, so retry without removing it.
            if (error == ERROR_ACCESS_DENIED) {
                const DWORD attributes = GetFileAttributesW(m_path.c_str());
                if (attributes != INVALID_FILE_ATTRIBUTES &&
                    (attributes & FILE_ATTRIBUTE_DIRECTORY) != 0) continue;
            }
            if (error != ERROR_FILE_EXISTS && error != ERROR_ALREADY_EXISTS) return false;
#else
            m_directory = directory;
            m_relative = m_path.filename();
            m_handle = directory >= 0
                ? ::openat(directory, m_relative.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600)
                : ::open(m_path.c_str(), O_WRONLY | O_CREAT | O_EXCL, 0600);
            if (m_handle >= 0) {
                m_owned = true;
                return true;
            }
            if (errno != EEXIST) return false;
#endif
        }
        return false;
    }

    bool write(const std::string& bytes) {
        if (!proceedWith(SaveWriteStage::Write, m_path)) return false;
        size_t offset = 0;
        while (offset < bytes.size()) {
            constexpr size_t writeChunkBytes = 64 * 1024;
            const size_t count = std::min(writeChunkBytes, bytes.size() - offset);
#ifdef _WIN32
            DWORD written = 0;
            if (!WriteFile(m_handle, bytes.data() + offset,
                           static_cast<DWORD>(count), &written, nullptr) ||
                written == 0) return false;
#else
            const auto written = ::write(m_handle, bytes.data() + offset, count);
            if (written < 0 && errno == EINTR) continue;
            if (written <= 0) return false;
#endif
            offset += static_cast<size_t>(written);
            if (!proceedWith(SaveWriteStage::WriteProgress, m_path)) return false;
        }
        return true;
    }

    bool flush() {
        if (!proceedWith(SaveWriteStage::Flush, m_path)) return false;
#ifdef _WIN32
        return FlushFileBuffers(m_handle) != 0;
#else
        int result = 0;
        do { result = ::fsync(m_handle); } while (result < 0 && errno == EINTR);
        return result == 0;
#endif
    }

    bool closeForCommit() {
        return proceedWith(SaveWriteStage::Close, m_path) && close();
    }

    bool commit(const std::filesystem::path& target, bool exclusive = false) {
        if (!proceedWith(SaveWriteStage::Replace, m_path)) return false;
#ifdef _WIN32
        // Do not use COPY_ALLOWED or a remove-then-rename fallback. Both paths
        // would discard the single filesystem publication point.
        const auto flags = MOVEFILE_WRITE_THROUGH | (exclusive ? 0u : MOVEFILE_REPLACE_EXISTING);
        const bool published = MoveFileExW(m_path.c_str(), target.c_str(), flags) != 0;
#else
        if (m_directory >= 0) {
            const auto leaf = target.filename();
            if (exclusive) {
                // Never check-then-rename onto another process's save.
#if defined(__linux__) && defined(SYS_renameat2)
                if (::syscall(SYS_renameat2, m_directory, m_relative.c_str(), m_directory,
                              leaf.c_str(), 1u /* RENAME_NOREPLACE */) != 0) return false;
#elif defined(__APPLE__) && defined(RENAME_EXCL)
                if (::renameatx_np(m_directory, m_relative.c_str(), m_directory, leaf.c_str(),
                                   RENAME_EXCL) != 0) return false;
#else
                if (::linkat(m_directory, m_relative.c_str(), m_directory, leaf.c_str(), 0) != 0) return false;
                if (::unlinkat(m_directory, m_relative.c_str(), 0) != 0) return false;
#endif
            } else if (::renameat(m_directory, m_relative.c_str(), m_directory, leaf.c_str()) != 0) {
                return false;
            }
            m_owned = false;
            return ::fsync(m_directory) == 0;
        }
        if (exclusive) return false;
        const bool published = ::rename(m_path.c_str(), target.c_str()) == 0;
#endif
        if (published) m_owned = false;
        return published;
    }

private:
    bool close() noexcept {
#ifdef _WIN32
        if (m_handle == INVALID_HANDLE_VALUE) return true;
        const HANDLE handle = m_handle;
        m_handle = INVALID_HANDLE_VALUE;
        return CloseHandle(handle) != 0;
#else
        if (m_handle < 0) return true;
        const int handle = m_handle;
        m_handle = -1;
        // Retrying close after EINTR may close a reused descriptor.
        return ::close(handle) == 0;
#endif
    }

    std::filesystem::path m_path;
    bool m_owned = false;
#ifdef _WIN32
    HANDLE m_handle = INVALID_HANDLE_VALUE;
#else
    int m_handle = -1;
    int m_directory = -1;
    std::filesystem::path m_relative;
#endif
};

} // namespace

ScopedSaveWriteTestHook::ScopedSaveWriteTestHook(SaveWriteTestHook hook) noexcept
    : m_previous(saveWriteHook) {
    saveWriteHook = hook;
}

ScopedSaveWriteTestHook::~ScopedSaveWriteTestHook() {
    saveWriteHook = m_previous;
}

bool writeSaveFileAtomically(const std::string& path, const std::string& bytes) {
    constexpr size_t maxSaveBytes = 10 * 1024 * 1024;
    if (bytes.size() > maxSaveBytes) return false;
    try {
        const std::filesystem::path target(path);
        TemporarySaveFile temporary;
        return temporary.create(target) && temporary.write(bytes) &&
               temporary.flush() && temporary.closeForCommit() &&
               temporary.commit(target);
    } catch (const std::exception&) {
        // All fallible work precedes publication; RAII cleans only our own
        // temporary. A failed write must never delete the destination.
        return false;
    }
}

static CloudSnapshot readSnapshotAt(const std::string& rawPath, [[maybe_unused]] int directory) {
    constexpr size_t limit = 10u * 1024u * 1024u;
    CloudSnapshot snapshot;
    auto fail = [&](CloudReadState state, CloudReadError error) {
        snapshot.state = state;
        snapshot.error = error;
        snapshot.bytes.clear();
        return snapshot;
    };
    if (rawPath.empty() || rawPath.find('\0') != std::string::npos)
        return fail(CloudReadState::Invalid, CloudReadError::InvalidPath);
    try {
        namespace fs = std::filesystem;
        const auto input = fs::u8path(rawPath);
        // Do not normalize away an unchecked directory or link before '..'.
        for (const auto& part : input.relative_path())
            if (part.empty() || part == "." || part == "..")
                return fail(CloudReadState::Invalid, CloudReadError::InvalidPath);
        const auto path = fs::absolute(input);
        std::vector<fs::path> parts;
        for (const auto& part : path.relative_path()) parts.push_back(part);
        if (parts.empty()) return fail(CloudReadState::Invalid, CloudReadError::NotRegularFile);

#ifdef _WIN32
        struct Handles {
            std::vector<HANDLE> values;
            ~Handles() { for (const auto value : values) CloseHandle(value); }
        } handles;
        handles.values.reserve(parts.size() + 1);
        auto openError = [&](DWORD error, bool leaf) {
            if (leaf && error == ERROR_FILE_NOT_FOUND)
                return fail(CloudReadState::Missing, CloudReadError::None);
            if (error == ERROR_ACCESS_DENIED || error == ERROR_SHARING_VIOLATION || error == ERROR_LOCK_VIOLATION)
                return fail(CloudReadState::Failed, CloudReadError::ReadDenied);
            if (error == ERROR_PATH_NOT_FOUND || error == ERROR_DIRECTORY || error == ERROR_INVALID_NAME)
                return fail(CloudReadState::Invalid, CloudReadError::InvalidPath);
            return fail(CloudReadState::Failed, CloudReadError::Io);
        };
        fs::path current = path.root_path();
        auto openDirectory = [&](const fs::path& directory) -> bool {
            // Retain each ancestor without write/delete sharing, preventing
            // replacement or reparse-point mutation during the leaf read.
            const auto handle = CreateFileW(directory.c_str(), FILE_READ_ATTRIBUTES,
                FILE_SHARE_READ, nullptr, OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
            if (handle == INVALID_HANDLE_VALUE) {
                snapshot = openError(GetLastError(), false); return false;
            }
            handles.values.push_back(handle);
            BY_HANDLE_FILE_INFORMATION info{};
            if (!GetFileInformationByHandle(handle, &info)) {
                snapshot = fail(CloudReadState::Failed, CloudReadError::Io); return false;
            }
            if ((info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) ||
                !(info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) {
                snapshot = fail(CloudReadState::Invalid, CloudReadError::InvalidPath); return false;
            }
            return true;
        };
        if (!openDirectory(current)) return snapshot;
        for (size_t i = 0; i + 1 < parts.size(); ++i) {
            if (parts[i].native().find(L':') != std::wstring::npos)
                return fail(CloudReadState::Invalid, CloudReadError::InvalidPath);
            current /= parts[i];
            if (!openDirectory(current)) return snapshot;
        }
        if (parts.back().native().find(L':') != std::wstring::npos)
            return fail(CloudReadState::Invalid, CloudReadError::InvalidPath);
        current /= parts.back();
        const auto attributes = GetFileAttributesW(current.c_str());
        if (attributes != INVALID_FILE_ATTRIBUTES &&
            (attributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)))
            return fail(CloudReadState::Invalid, CloudReadError::NotRegularFile);
        const auto file = CreateFileW(current.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr,
            OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
        if (file == INVALID_HANDLE_VALUE) return openError(GetLastError(), true);
        handles.values.push_back(file);
        BY_HANDLE_FILE_INFORMATION before{}, after{};
        if (!GetFileInformationByHandle(file, &before))
            return fail(CloudReadState::Failed, CloudReadError::Io);
        if (GetFileType(file) != FILE_TYPE_DISK ||
            (before.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)))
            return fail(CloudReadState::Invalid, CloudReadError::NotRegularFile);
        const uint64_t size = (uint64_t(before.nFileSizeHigh) << 32) | before.nFileSizeLow;
        if (size > limit) return fail(CloudReadState::Invalid, CloudReadError::TooLarge);
        snapshot.bytes.resize(static_cast<size_t>(size));
        while (snapshot.observedBytes < size) {
            DWORD count = 0;
            if (!ReadFile(file, snapshot.bytes.data() + static_cast<size_t>(snapshot.observedBytes),
                          static_cast<DWORD>(size - snapshot.observedBytes), &count, nullptr))
                return fail(CloudReadState::Failed, CloudReadError::Io);
            if (!count) return fail(CloudReadState::Failed, CloudReadError::Truncated);
            snapshot.observedBytes += count;
        }
        if (!GetFileInformationByHandle(file, &after))
            return fail(CloudReadState::Failed, CloudReadError::Io);
        if (before.dwVolumeSerialNumber != after.dwVolumeSerialNumber ||
            before.nFileIndexHigh != after.nFileIndexHigh || before.nFileIndexLow != after.nFileIndexLow ||
            before.nFileSizeHigh != after.nFileSizeHigh || before.nFileSizeLow != after.nFileSizeLow ||
            CompareFileTime(&before.ftLastWriteTime, &after.ftLastWriteTime) != 0)
            return fail(CloudReadState::Failed, CloudReadError::ChangedDuringRead);
#else
        struct Handles {
            std::vector<int> values;
            ~Handles() { for (const int value : values) ::close(value); }
        } handles;
        handles.values.reserve(parts.size() + 1);
        auto openError = [&](int error, bool leaf) {
            if (leaf && error == ENOENT) return fail(CloudReadState::Missing, CloudReadError::None);
            if (error == EACCES || error == EPERM)
                return fail(CloudReadState::Failed, CloudReadError::ReadDenied);
            if (error == ELOOP || error == ENOTDIR || error == ENOENT)
                return fail(CloudReadState::Invalid, CloudReadError::InvalidPath);
            return fail(CloudReadState::Failed, CloudReadError::Io);
        };
        // A player already owns a checked directory descriptor. In
        // particular, an app sandbox may allow traversal of /data but
        // forbid opening it for enumeration.
        if (directory >= 0) parts = {path.filename()};
        const int root = directory >= 0 ? ::fcntl(directory, F_DUPFD_CLOEXEC, 0)
            : ::open(path.root_path().c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW);
        if (root < 0) return openError(errno, false);
        handles.values.push_back(root);
        for (size_t i = 0; i + 1 < parts.size(); ++i) {
            const int next = ::openat(handles.values.back(), parts[i].c_str(),
                                      O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW);
            if (next < 0) return openError(errno, false);
            handles.values.push_back(next);
        }
        const int parent = handles.values.back();
        const int file = ::openat(parent, parts.back().c_str(), O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK);
        if (file < 0) {
            const int error = errno;
            if (error == ENOENT) {
                for (size_t i = 0; i + 1 < parts.size(); ++i) {
                    struct stat named{}, held{};
                    if (::fstatat(handles.values[i], parts[i].c_str(), &named, AT_SYMLINK_NOFOLLOW) != 0 ||
                        ::fstat(handles.values[i + 1], &held) != 0 || named.st_dev != held.st_dev ||
                        named.st_ino != held.st_ino || !S_ISDIR(named.st_mode))
                        return fail(CloudReadState::Failed, CloudReadError::ChangedDuringRead);
                }
            }
            return openError(error, true);
        }
        handles.values.push_back(file);
        struct stat before{}, after{};
        if (::fstat(file, &before) != 0) return fail(CloudReadState::Failed, CloudReadError::Io);
        if (!S_ISREG(before.st_mode)) return fail(CloudReadState::Invalid, CloudReadError::NotRegularFile);
        if (before.st_size < 0) return fail(CloudReadState::Failed, CloudReadError::Io);
        const auto size = static_cast<uint64_t>(before.st_size);
        if (size > limit) return fail(CloudReadState::Invalid, CloudReadError::TooLarge);
        snapshot.bytes.resize(static_cast<size_t>(size));
        while (snapshot.observedBytes < size) {
            const auto count = ::read(file, snapshot.bytes.data() + static_cast<size_t>(snapshot.observedBytes),
                                      static_cast<size_t>(size - snapshot.observedBytes));
            if (count < 0) {
                if (errno == EINTR) continue;
                return fail(CloudReadState::Failed, CloudReadError::Io);
            }
            if (!count) return fail(CloudReadState::Failed, CloudReadError::Truncated);
            snapshot.observedBytes += static_cast<uint64_t>(count);
        }
        if (::fstat(file, &after) != 0) return fail(CloudReadState::Failed, CloudReadError::Io);
        auto sameObject = [](const struct stat& a, const struct stat& b) {
            return a.st_dev == b.st_dev && a.st_ino == b.st_ino && a.st_mode == b.st_mode;
        };
#ifdef __APPLE__
        const bool sameTimes = before.st_mtimespec.tv_sec == after.st_mtimespec.tv_sec &&
            before.st_mtimespec.tv_nsec == after.st_mtimespec.tv_nsec &&
            before.st_ctimespec.tv_sec == after.st_ctimespec.tv_sec && before.st_ctimespec.tv_nsec == after.st_ctimespec.tv_nsec;
#else
        const bool sameTimes = before.st_mtim.tv_sec == after.st_mtim.tv_sec &&
            before.st_mtim.tv_nsec == after.st_mtim.tv_nsec &&
            before.st_ctim.tv_sec == after.st_ctim.tv_sec && before.st_ctim.tv_nsec == after.st_ctim.tv_nsec;
#endif
        if (!sameObject(before, after) || before.st_size != after.st_size || !sameTimes)
            return fail(CloudReadState::Failed, CloudReadError::ChangedDuringRead);
        // Directory FDs pin traversal but do not prevent rename on POSIX.
        // Re-observe every parent/name binding, including the actual leaf.
        for (size_t i = 0; i < parts.size(); ++i) {
            struct stat named{}, held{};
            if (::fstatat(handles.values[i], parts[i].c_str(), &named, AT_SYMLINK_NOFOLLOW) != 0 ||
                ::fstat(handles.values[i + 1], &held) != 0 || !sameObject(named, held))
                return fail(CloudReadState::Failed, CloudReadError::ChangedDuringRead);
        }
#endif
        snapshot.state = CloudReadState::Present;
        return snapshot;
    } catch (const std::filesystem::filesystem_error&) {
        return fail(CloudReadState::Invalid, CloudReadError::InvalidPath);
    } catch (const std::exception&) {
        return fail(CloudReadState::Failed, CloudReadError::Io);
    }
}

CloudSnapshot readLocalCloudSnapshot(const std::string& rawPath) {
    return readSnapshotAt(rawPath, -1);
}

} // namespace detail

struct PlayerDirectory::State {
    fs::path folder;
    int descriptor = -1;
#ifdef _WIN32
    std::vector<HANDLE> handles;
#endif

    ~State() {
#ifdef _WIN32
        for (auto handle : handles) CloseHandle(handle);
#else
        if (descriptor >= 0) ::close(descriptor);
#endif
    }

    void open(const fs::path& path, bool create) {
        if (!path.is_absolute() || path == path.root_path() || !path.has_filename()) {
            throw std::runtime_error("Invalid player directory");
        }
        folder = path;
#ifdef _WIN32
        if (path.root_name().native().starts_with(L"\\\\")) throw std::runtime_error("Invalid player drive");
        handles.reserve(static_cast<size_t>(std::distance(path.begin(), path.end())) + 1);
        auto bind = [&](const fs::path& dir) {
            const auto handle = CreateFileW(dir.c_str(), FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES,
                FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
            if (handle == INVALID_HANDLE_VALUE) throw std::runtime_error("Cannot open player directory");
            handles.push_back(handle);
            BY_HANDLE_FILE_INFORMATION info{};
            if (!GetFileInformationByHandle(handle, &info) ||
                (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) ||
                !(info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) {
                throw std::runtime_error("Invalid player directory");
            }
        };
        fs::path current = path.root_path();
        bind(current);
#endif
#if defined(__ANDROID__) || (defined(__APPLE__) && TARGET_OS_IPHONE)
        // The host supplies the app's own resource directory or private
        // data root. Retain it directly, then open/create only one plain
        // child at a time without needing access to other apps' parents.
        const auto anchor = create ? path.parent_path() : path;
        descriptor = ::open(anchor.c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW);
        if (descriptor < 0) throw std::runtime_error("Cannot open app-private directory");
        if (!create) return;
        const auto parts = path.filename();
#else
#ifndef _WIN32
        descriptor = ::open(path.root_path().c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW);
        if (descriptor < 0) throw std::runtime_error("Cannot open player root");
#endif
        const auto parts = path.relative_path();
#endif
        for (auto it = parts.begin(); it != parts.end(); ++it) {
            if (it->empty() || *it == "." || *it == "..") throw std::runtime_error("Invalid player path");
            const bool make = create && std::next(it) == parts.end();
#ifdef _WIN32
            if (it->native().find(L':') != std::wstring::npos) throw std::runtime_error("Invalid player path");
            current /= *it;
            if (make && !CreateDirectoryW(current.c_str(), nullptr) && GetLastError() != ERROR_ALREADY_EXISTS) {
                throw std::runtime_error("Cannot create player directory");
            }
            bind(current);
#else
            if (make && ::mkdirat(descriptor, it->c_str(), 0700) && errno != EEXIST) {
                throw std::runtime_error("Cannot create player directory");
            }
            const int child = ::openat(descriptor, it->c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW);
            if (child < 0) throw std::runtime_error("Cannot open player directory");
            ::close(descriptor);
            descriptor = child;
#endif
        }
    }

    fs::path checked(const std::string& leaf, bool& present) const {
        if (leaf.empty() || leaf.size() > 255 || leaf == "." || leaf == ".." ||
            leaf.find_first_of("/\\:") != std::string::npos || leaf.find('\0') != std::string::npos) {
            throw std::runtime_error("Invalid player filename");
        }
        const auto target = folder / fs::u8path(leaf);
#ifdef _WIN32
        const auto attrs = GetFileAttributesW(target.c_str());
        present = attrs != INVALID_FILE_ATTRIBUTES;
        if ((!present && GetLastError() != ERROR_FILE_NOT_FOUND) ||
            (present && ((attrs & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) ||
                         fs::hard_link_count(target) != 1))) {
            throw std::runtime_error("Unsafe player file");
        }
#else
        struct stat held{}, named{}, item{};
        if (::fstat(descriptor, &held) || ::lstat(folder.c_str(), &named) || !S_ISDIR(named.st_mode) ||
            held.st_dev != named.st_dev || held.st_ino != named.st_ino) {
            throw std::runtime_error("Player directory changed");
        }
        present = ::fstatat(descriptor, leaf.c_str(), &item, AT_SYMLINK_NOFOLLOW) == 0;
        if ((!present && errno != ENOENT) || (present && (!S_ISREG(item.st_mode) || item.st_nlink != 1))) {
            throw std::runtime_error("Unsafe player file");
        }
#endif
        return target;
    }
};

PlayerDirectory::PlayerDirectory(fs::path path, bool createLast) : m_state(std::make_shared<State>()) {
    if (!path.has_filename()) path = path.parent_path();
    m_state->open(path, createLast);
}

const fs::path& PlayerDirectory::path() const { return m_state->folder; }

std::optional<std::string> PlayerDirectory::read(const std::string& leaf, size_t limit) const {
    bool present;
    const auto target = m_state->checked(leaf, present);
    if (!present) return std::nullopt;
    if (fs::file_size(target) > limit) throw std::runtime_error("Player file exceeds size limit");
    auto result = detail::readSnapshotAt(utf8(target), m_state->descriptor);
    m_state->checked(leaf, present);
    if (!present || result.state != CloudReadState::Present || result.bytes.size() > limit) {
        throw std::runtime_error("Player file could not be read consistently");
    }
    return std::move(result.bytes);
}

bool PlayerDirectory::put(const std::string& leaf, const std::string& bytes, bool exclusive) const {
    if (bytes.empty() || bytes.size() > PlayerFileLimit) return false;
    try {
        bool present;
        const auto target = m_state->checked(leaf, present);
        if (exclusive && present) return false;
        detail::TemporarySaveFile temporary;
        if (!temporary.create(target, m_state->descriptor) || !temporary.write(bytes) ||
            !temporary.flush() || !temporary.closeForCommit()) return false;
        m_state->checked(leaf, present);
        return temporary.commit(target, exclusive);
    } catch (const std::exception&) { return false; }
}

bool PlayerDirectory::erase(const std::string& leaf) const {
    try {
        bool present;
        const auto target = m_state->checked(leaf, present);
        if (!present) return false;
#ifdef _WIN32
        return DeleteFileW(target.c_str()) != 0;
#else
        return ::unlinkat(m_state->descriptor, target.filename().c_str(), 0) == 0;
#endif
    } catch (const std::exception&) { return false; }
}

bool LocalFileSaveProvider::writeFile(const std::string& path, const std::string& content) {
    if (m_player) {
        const auto& directory = m_player->directory;
        return directory.put(playerLeaf(directory, path), content);
    }
    return detail::writeSaveFileAtomically(path, content);
}

bool LocalFileSaveProvider::deleteFile(const std::string& path) {
    if (m_player) {
        const auto& directory = m_player->directory;
        return directory.erase(playerLeaf(directory, path));
    }
    return std::remove(path.c_str()) == 0;
}

std::vector<std::string> LocalFileSaveProvider::listFiles(const std::string& pattern) {
    std::vector<std::string> result;
    std::string p = pattern;
    auto slash = p.find_last_of("/\\");
    std::string dirPath = (slash != std::string::npos) ? p.substr(0, slash) : ".";
    std::string glob = (slash != std::string::npos) ? p.substr(slash + 1) : pattern;
    bool matchAll = (glob == "*" || glob == "*.*");

    try {
        const auto directory = m_player ? fs::u8path(dirPath) : fs::path(dirPath);
        if (m_player && directory != m_player->directory.path()) return result;
        for (const auto& entry : std::filesystem::directory_iterator(directory)) {
            if (!entry.is_regular_file()) continue;
            std::string fn = m_player ? utf8(entry.path().filename()) : entry.path().filename().string();
            if (matchAll || fn == glob) {
                if (m_player && !m_player->directory.read(fn, PlayerFileLimit)) continue;
                result.push_back(m_player ? utf8(entry.path()) : entry.path().string());
            }
        }
    } catch (const std::exception&) {
        // Directory may not exist — return empty
    }
    return result;
}

bool LocalFileSaveProvider::pushToCloud(const std::string&) {
    return false;
}

bool LocalFileSaveProvider::pullFromCloud(const std::string&) {
    return false;
}

} // namespace Caesura
