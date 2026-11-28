#!/usr/bin/env bash
# Assembly and smoke test for an exact, locally checked out Studio candidate.
set -Eeuo pipefail

source="${1:?Pass the candidate checkout}"
result="${2:?Pass the evidence output directory}"
mkdir -p "$result"
work="$(mktemp -d)/studio-macos"
mkdir -p "$work/tools"
[[ "$(uname -s)-$(uname -m)" == Darwin-arm64 ]]
[[ "${CAESURA_STUDIO_SOURCE:?}" =~ ^[a-f0-9]{40}$ ]]
[[ "${CAESURA_STUDIO_ARCHIVE:?}" =~ ^[a-f0-9]{64}$ ]]
test "$(git -C "$source" rev-parse HEAD)" = "$CAESURA_STUDIO_SOURCE"
printf 'source %s\nbundle %s\n' "$CAESURA_STUDIO_SOURCE" "$CAESURA_STUDIO_ARCHIVE" > "$result/inputs.txt"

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
cd "$source"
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
node scripts/studio_desktop_smoke.mjs "$exe" "$result/desktop" --visual --canvas --assets --timeline --graph
resources="$mount/Caesura Studio.app/Contents/Resources"
node scripts/studio_game_tasks_smoke.mjs "$resources/engine" \
    "$resources/toolchain/python/bin/python3" "$work/native-smoke" --frame
mkdir -p "$result/native"
cp "$work/native-smoke/native-preview.png" "$work/native-smoke/forest.png" "$work/native-smoke/city.png" "$result/native/"
"$resources/toolchain/python/bin/python3" -I -B -X utf8 "$resources/engine/scripts/caesura.py" duplicate \
    "$work/native-smoke/短篇工程" --out "$work/交接副本"
cmp "$work/native-smoke/短篇工程/story.ks" "$work/交接副本/story.ks"
printf 'desktop_and_native=PASS\n' >> "$result/inputs.txt"

packaged_python="$resources/toolchain/python/bin/python3"
packaged_node="$resources/toolchain/node/bin/node"
translation="$work/translation-smoke"
"$packaged_node" scripts/studio_translation_smoke.mjs "$resources/engine" "$packaged_python" "$packaged_node" \
    "$translation" | tee "$result/web-translation-export.txt"

chrome_app="/Applications/Google Chrome.app"
if [[ ! -x "$chrome_app/Contents/MacOS/Google Chrome" ]]; then
    curl --fail --location --retry 3 -o "$work/tools/chrome.dmg" \
        https://dl.google.com/chrome/mac/universal/stable/GGRO/googlechrome.dmg
    hdiutil verify "$work/tools/chrome.dmg"
    chrome_app="$work/tools/Google Chrome.app"
    (
        chrome_volume="$work/tools/google-chrome"
        mkdir "$chrome_volume"
        hdiutil attach "$work/tools/chrome.dmg" -readonly -nobrowse -mountpoint "$chrome_volume"
        trap 'hdiutil detach "$chrome_volume"' EXIT
        ditto --norsrc --noextattr "$chrome_volume/Google Chrome.app" "$chrome_app"
    )
fi
codesign --verify --deep --strict "$chrome_app"
codesign --verify --strict -R '=anchor apple generic and identifier "com.google.Chrome" and certificate leaf[subject.OU] = "EQHXZ8M8AV"' \
    "$chrome_app"
codesign -d --verbose=4 "$chrome_app" 2>&1 | grep -Fx 'TeamIdentifier=EQHXZ8M8AV' > "$result/chrome-signature.txt"
chrome="$chrome_app/Contents/MacOS/Google Chrome"
"$chrome" --version >> "$result/inputs.txt"

attempt="$work/translated-web"
status=0
mkdir -p "$result/web-translation"
CI=1 "$packaged_python" -I -B -X utf8 - "$result/web-translation-export.txt" "$attempt" \
    "$packaged_node" "$resources/engine/external/lua/lua" "$chrome" \
    "$result/web-translation/browser-actions.json" <<'PY' || status=$?
import json
import os
import subprocess
import sys
from pathlib import Path
from shutil import copyfile

report, attempt, node, lua, chrome, actions_evidence = sys.argv[1:]
export = json.loads(Path(report).read_text(encoding="utf-8"))
copyfile(export["actions"], actions_evidence)
raise SystemExit(subprocess.call([
    sys.executable, "-B", "-X", "utf8", "scripts/run_package_validation.py",
    "--input", export["archive"], "--sha256", export["archiveSha256"],
    "--actions", actions_evidence, "--actions-sha256", export["actionsSha256"],
    "--attempt", attempt, "--platform", "web", "--configuration", "Release",
    "--source-sha", os.environ["CAESURA_STUDIO_SOURCE"],
    "--node", node, "--lua", lua, "--browser", chrome,
]))
PY
for receipt in package-run.json static.json runtime.json prepared/preparation.json; do
    if [[ -f "$attempt/$receipt" ]]; then
        target="$result/web-translation/$receipt"
        mkdir -p "$(dirname "$target")"
        cp "$attempt/$receipt" "$target"
    fi
done
if [[ -d "$attempt/runtime" ]]; then
    find "$attempt/runtime" \
        \( -type d \( -name profile -o -name home -o -name temp \) -prune \) -o \
        \( -type f \( -name '*.json' -o -name '*.jsonl' -o -name '*.log' -o -name '*.png' \) -print0 \) |
        while IFS= read -r -d '' receipt; do
            relative="${receipt#"$attempt"/}"
            target="$result/web-translation/$relative"
            mkdir -p "$(dirname "$target")"
            cp "$receipt" "$target"
        done
fi
test "$status" -eq 0
printf 'web_export_from_readonly_install=PASS\n' >> "$result/inputs.txt"
echo "::endgroup::"

echo "::group::Full Web verification on the Apple Silicon worker"
CI=1 PYTHON="$packaged_python" CAESURA_LUA_BIN="$resources/engine/external/lua/lua" \
    CAESURA_TEST_BROWSER="$chrome" npm --prefix web test 2>&1 | tee "$result/web-tests.log"
echo "::endgroup::"
