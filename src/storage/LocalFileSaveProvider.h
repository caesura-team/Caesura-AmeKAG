#pragma once

#include "api/ISaveProvider.h"
#include <filesystem>
#include <memory>
#include <optional>
#include <utility>

namespace Caesura {

// A host-selected player directory. Unlike a path supplied by a script,
// this is opened once without following redirects and stays bound across IO.
class PlayerDirectory {
public:
    explicit PlayerDirectory(std::filesystem::path path, bool createLast = false);
    const std::filesystem::path& path() const;
    std::optional<std::string> read(const std::string& leaf, size_t limit) const;
    bool put(const std::string& leaf, const std::string& bytes, bool exclusive = false) const;
    bool erase(const std::string& leaf) const;
private:
    struct State;
    std::shared_ptr<State> m_state;
};

// The directory and namespace travel together when changing providers.
// No endpoint may derive a cloud key from the installation or profile path.
struct PlayerSaveLocation {
    PlayerDirectory directory;
    std::string gameId;
    std::string cloudKey(const std::string& slotPath) const;
};

class LocalFileSaveProvider final : public ISaveProvider {
public:
    LocalFileSaveProvider() = default;
    explicit LocalFileSaveProvider(std::shared_ptr<const PlayerSaveLocation> player) : m_player(std::move(player)) {}
    std::shared_ptr<const PlayerSaveLocation> player() const { return m_player; }
    std::string readFile(const std::string& path) override;
    bool writeFile(const std::string& path, const std::string& content) override;
    bool deleteFile(const std::string& path) override;
    std::vector<std::string> listFiles(const std::string& pattern) override;
    bool pushToCloud(const std::string& slotPath) override;
    bool pullFromCloud(const std::string& slotPath) override;
    bool supportsCloudSync() const override { return false; }

private:
    std::shared_ptr<const PlayerSaveLocation> m_player;
};

} // namespace Caesura
