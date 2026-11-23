#!/usr/bin/env bash
# Assembly and smoke test for an explicitly uploaded, tracked source snapshot.
set -Eeuo pipefail

root="$PWD"
result="$root/studio-candidate-evidence"
mkdir -p "$result"
work="$(mktemp -d)/studio-macos"
mkdir -p "$work/source" "$work/tools"
[[ "$(uname -s)-$(uname -m)" == Darwin-arm64 ]]
[[ "${CAESURA_STUDIO_SOURCE:?}" =~ ^[a-f0-9]{40}$ ]]
[[ "${CAESURA_STUDIO_ARCHIVE:?}" =~ ^[a-f0-9]{64}$ ]]
printf '%s  studio-source.tar.gz\n' "$CAESURA_STUDIO_ARCHIVE" | shasum -a 256 -c -
printf 'source %s\narchive %s\n' "$CAESURA_STUDIO_SOURCE" "$CAESURA_STUDIO_ARCHIVE" > "$result/inputs.txt"
tar -xzf studio-source.tar.gz -C "$work/source"

echo "::group::Prepare arm64 author tools"
if ! command -v cmake >/dev/null || ! brew --prefix openssl@3 >/dev/null 2>&1; then
    brew install cmake openssl@3
fi
curl --fail --location --retry 3 -o "$work/tools/node.tar.gz" https://nodejs.org/dist/v22.23.2/node-v22.23.2-darwin-arm64.tar.gz
curl --fail --location --retry 3 -o "$work/tools/node-shas.txt" https://nodejs.org/dist/v22.23.2/SHASUMS256.txt
(cd "$work/tools" && awk '$2 == "node-v22.23.2-darwin-arm64.tar.gz" { print $1 "  node.tar.gz"; found=1 } END { if (!found) exit 1 }' node-shas.txt | shasum -a 256 -c -)
tar -xzf "$work/tools/node.tar.gz" -C "$work/tools"
node_root="$work/tools/node-v22.23.2-darwin-arm64"
export PATH="$node_root/bin:$PATH"

curl --fail --location --retry 3 -o "$work/tools/python.tar.gz" \
    'https://github.com/astral-sh/python-build-standalone/releases/download/20261110/cpython-3.12.16%2B20261110-aarch64-apple-darwin-install_only.tar.gz'
(cd "$work/tools" && printf '%s  python.tar.gz\n' e956e60bc9465d577ef8062059aa05cd3a2665b4b8678a2ed24e432368330b8f | shasum -a 256 -c -)
tar -xzf "$work/tools/python.tar.gz" -C "$work/tools"
python_root="$work/tools/python"
python="$python_root/bin/python3"
node --version >> "$result/inputs.txt"
"$python" --version >> "$result/inputs.txt"
echo "::endgroup::"

echo "::group::Build the native engine"
curl --fail --location --retry 3 -o "$work/tools/sdl.tar.gz" https://github.com/libsdl-org/SDL/releases/download/release-3.2.0/SDL3-3.2.0.tar.gz
tar -xzf "$work/tools/sdl.tar.gz" -C "$work/tools"
cmake -S "$work/tools/SDL3-3.2.0" -B "$work/sdl-build" -DCMAKE_BUILD_TYPE=Release \
    -DSDL_TESTS=OFF -DSDL_EXAMPLES=OFF -DCMAKE_INSTALL_PREFIX="$work/sdl"
cmake --build "$work/sdl-build" --parallel "$(sysctl -n hw.logicalcpu)"
cmake --install "$work/sdl-build"
cd "$work/source"
cmake -S . -B build/macos-studio -DCMAKE_BUILD_TYPE=Release -DCAESURA_ENABLE_FFMPEG=OFF \
    -DSDL3_DIR="$work/sdl/lib/cmake/SDL3" -DCMAKE_PREFIX_PATH="$(brew --prefix openssl@3)" \
    -DPython3_EXECUTABLE="$python"
cmake --build build/macos-studio --target CaesuraAmeKAG lua_cli --parallel "$(sysctl -n hw.logicalcpu)"
cmake --install build/macos-studio --prefix "$work/engine"
otool -L "$work/engine/CaesuraAmeKAG" > "$result/native-loader.txt"
echo "::endgroup::"

echo "::group::Assemble the offline DMG"
npm --prefix web ci --no-audit --no-fund
"$work/engine/external/lua/lua" scripts/ks_bake.lua --dir demo --web cache/story
npm --prefix web run build
npm --prefix editor ci --no-audit --no-fund
"$python" scripts/package_studio.py --engine "$work/engine" --python "$python_root" --node "$node_root" \
    --web-dist web/dist --out "$work/delivery" --unsigned
dmg=("$work"/delivery/*.dmg)
[[ ${#dmg[@]} == 1 && -f "${dmg[0]}" ]]
hdiutil verify "${dmg[0]}" > "$result/dmg-verify.txt"
cp "${dmg[0]}" "$result/"
(cd "$result" && shasum -a 256 ./*.dmg > SHA256SUMS.txt)
mount="$work/mount"
mkdir "$mount"
trap 'hdiutil detach "$mount" >/dev/null 2>&1 || true' EXIT
hdiutil attach "${dmg[0]}" -readonly -nobrowse -mountpoint "$mount"
exe="$mount/Caesura Studio.app/Contents/MacOS/Caesura Studio"
file "$exe" > "$result/studio-binary.txt"
node scripts/studio_desktop_smoke.mjs "$exe" "$result/desktop"
echo "::endgroup::"
