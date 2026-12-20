// ===========================================================================
//  Caesura (AmeKAG) -- SaveManager.h
//  Spec [6.1]: JSON save/load system with schema versioning.
//  Uses nlohmann/json v3.11.3 — structured save data, nested objects,
//  robust serialization of complex game state (Live2D, MiniGame, Editor).
// ===========================================================================

#pragma once

#include <string>
#include <vector>
#include <cstdint>
#include <functional>
#include <unordered_map>
#include "api/ISaveManager.h"
#include "api/ICloudSaveCoordinator.h"

struct lua_State;

namespace Caesura {
namespace detail { struct CloudCoordinatorState; }
struct PlayerSaveLocation;
class ISteamBackend;

class SaveManager : public ISaveManager, public ICloudSaveCoordinator {
public:
    SaveManager();
    ~SaveManager() override;
    static const char* ENGINE_VERSION;

    SaveManager(const SaveManager&) = delete;
    SaveManager& operator=(const SaveManager&) = delete;

    void init(const std::string& saveDir) override;

    // Save a structured JSON object (engine wraps it with metadata)
    bool save(int slot, const json& gameData,
              const std::string& sceneName,
              int tokenIndex,
              const std::string& thumbnailPng = "") override;

    // Load returns the data value, or null JSON on failure. Failed schema
    // validation/migration leaves caller metadata and the stored bytes intact.
    json load(int slot, SaveMeta* outMeta = nullptr) override;
    json loadLegacyPlaintext(int slot, SaveMeta* outMeta = nullptr) override;
    // Validate a selected, byte-stable legacy player snapshot using the
    // same schema/migration path as load. Never reads or rewrites its origin.
    bool canImportPlayerSlot(int slot, const std::string& contents);

    std::vector<SaveMeta> listSaves() override;
    bool slotExists(int slot) override;
    bool deleteSlot(int slot) override;

    // Migration
    void registerMigration(int fromVersion, int toVersion, MigrationFn fn) override;
    // A successful migration must reach currentSchemaVersion within 64 steps.
    json migrate(const json& data, int fromVersion);

    int currentSchemaVersion() const override { return m_currentSchemaVersion; }

    // Encryption (AES-256-GCM via CryptoEngine)
    static constexpr uint32_t ENCRYPT_MAGIC = 0x53454143;
    void setEncryptionKey(const uint8_t key[32]) override;
    void clearEncryptionKey() override;
    bool isEncryptionEnabled() const override { return m_keySet; }
    void setEncryptionPolicy(SaveEncryptionPolicy policy) override;
    SaveEncryptionPolicy getEncryptionPolicy() const override { return m_encryptionPolicy; }

    // Pluggable storage provider (SU-6) — default: LocalFileSaveProvider
    void setSaveProvider(std::unique_ptr<class ISaveProvider> provider) override;
    ISaveProvider* getSaveProvider() const override { return m_saveProvider.get(); }
    bool configureCloudSync(const std::string& endpoint) override;
    bool pushSlotToCloud(int slot) override;
    bool pullSlotFromCloud(int slot) override;

    // Optional owner-thread preparation and historical recovery capability.
    CloudCoordinatorBindResult bindCloudCoordinator(const CloudCoordinatorBinding& binding) override;
    CloudPrepareResult prepareCloudSync(int slot, const std::string& operationToken) override;
    CloudPrepareResult reopenCloudPreparation(const CloudPreparationRef& expected) override;
    CloudPreparationList listCloudPreparations(int slot) override;
    CloudHistoryExportResult exportCloudHistory(const CloudHistorySelection& selection,
                                               const std::string& exportToken) override;
    CloudPublicationCheck checkCloudPublication(const CloudHistorySelection& selection,
                                                CloudSide destination) override;


private:
    std::unique_ptr<detail::CloudCoordinatorState> m_coordinator;
    bool validateCloudBytes(int slot, const std::string& bytes);
    std::string m_saveDir;
    int m_currentSchemaVersion = 1;
    bool m_keySet = false;
    SaveEncryptionPolicy m_encryptionPolicy = SaveEncryptionPolicy::Compatible;
    uint8_t m_encryptKey[32] = {0};
    std::unique_ptr<ISaveProvider> m_saveProvider;
    std::shared_ptr<const PlayerSaveLocation> m_player;
    std::unique_ptr<ISaveProvider> composeProvider(const std::string& endpoint, ISteamBackend* steam = nullptr) const;
    std::unordered_map<int, std::pair<int, MigrationFn>> m_migrations;

    std::string slotPath(int slot) const;
    std::string readRawFile(const std::string& path);
    bool writeRawFile(const std::string& path, const std::string& bytes);
    std::string readFile(const std::string& path);
    std::string decodeSaveBytes(const std::string& bytes);
    bool writeFile(const std::string& path, const std::string& content);
    bool encodeSave(const std::string& content, std::string& bytes);
    json loadContents(int slot, const std::string& contents, SaveMeta* outMeta);
    void registerBuiltinMigrations();
};

} // namespace Caesura
