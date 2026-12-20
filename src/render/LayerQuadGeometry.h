#pragma once

#include "api/IRenderDevice.h"
#include "NdcMath.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <numbers>

namespace Caesura {

struct LayerVertex { float x, y, u, v; };
using LayerVertices = std::array<LayerVertex, 4>;
enum class LayerQuadStatus { Invalid, Empty, Ready };

inline LayerQuadStatus projectLayerQuad(const RenderLayerQuad& q, float screenW, float screenH,
                                        LayerVertices& out) {
    for (float v : {screenW, screenH, q.x, q.y, q.width, q.height, q.scaleX, q.scaleY,
                    q.rotation, q.clipX, q.clipY, q.clipWidth, q.clipHeight}) {
        if (!std::isfinite(v)) return LayerQuadStatus::Invalid;
    }
    if (screenW <= 0 || screenH <= 0 || q.width < 0 || q.height < 0 ||
        q.clipWidth < 0 || q.clipHeight < 0) return LayerQuadStatus::Invalid;
    if (!q.opacity || !q.scaleX || !q.scaleY || !q.width || !q.height) return LayerQuadStatus::Empty;

    float left = 0, top = 0, right = q.width, bottom = q.height;
    if (q.clipWidth > 0 && q.clipHeight > 0) {
        left = std::max(left, q.clipX);
        top = std::max(top, q.clipY);
        right = std::min(right, q.clipX + q.clipWidth);
        bottom = std::min(bottom, q.clipY + q.clipHeight);
        if (left >= right || top >= bottom) return LayerQuadStatus::Empty;
    }

    // Preserve winding and UV correspondence for mirrored images. The
    // batch disables face culling. A clipped edge never stretches the image.
    const double radians = std::remainder(double(q.rotation), 360.0) * std::numbers::pi / 180.0;
    const float c = static_cast<float>(std::cos(radians)), s = static_cast<float>(std::sin(radians));
    LayerVertices vertices{};
    for (size_t i = 0; i < vertices.size(); ++i) {
        const float x = i == 0 || i == 3 ? left : right;
        const float y = i < 2 ? top : bottom;
        const float sx = x * q.scaleX, sy = y * q.scaleY;
        const auto p = pixelToNdc(q.x + c * sx - s * sy, q.y + s * sx + c * sy, 0, 0, screenW, screenH);
        if (!std::isfinite(p.x0) || !std::isfinite(p.y0)) return LayerQuadStatus::Invalid;
        vertices[i] = {p.x0, p.y0, x / q.width, y / q.height};
    }
    out = vertices;
    return LayerQuadStatus::Ready;
}

} // namespace Caesura
