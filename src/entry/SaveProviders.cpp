// Composition for the game and standalone storage probes. Steam availability
// and transaction lifetime are checked by SaveManager before requesting a swap.
#include "../storage/SaveManager.h"
#include "../storage/CloudSaveProvider.h"
#include "../storage/HttpCloudSaveProvider.h"
#include "../storage/LocalFileSaveProvider.h"

namespace Caesura {

std::unique_ptr<ISaveProvider> SaveManager::composeProvider(const std::string& endpoint,
                                                           ISteamBackend* steam) const {
    if (steam) return std::make_unique<CloudSaveProvider>(steam, m_player);
    if (endpoint.empty()) return std::make_unique<LocalFileSaveProvider>(m_player);
    return std::make_unique<HttpCloudSaveProvider>(endpoint, 8000, std::string{}, m_player);
}

} // namespace Caesura
