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
[[ "${CAESURA_STUDIO_BASELINE_SOURCE:?}" =~ ^[a-f0-9]{40}$ ]]
test "$(git -C "$source" rev-parse HEAD)" = "$CAESURA_STUDIO_SOURCE"
test "$CAESURA_STUDIO_BASELINE_SOURCE" != "$CAESURA_STUDIO_SOURCE"
git -C "$source" merge-base --is-ancestor "$CAESURA_STUDIO_BASELINE_SOURCE" "$CAESURA_STUDIO_SOURCE"
baseline_source="$work/baseline-source"
git -C "$source" worktree add --detach "$baseline_source" "$CAESURA_STUDIO_BASELINE_SOURCE"
test "$(git -C "$baseline_source" rev-parse HEAD)" = "$CAESURA_STUDIO_BASELINE_SOURCE"
printf 'source %s\nbundle %s\nupgrade_baseline_source %s\n' \
    "$CAESURA_STUDIO_SOURCE" "$CAESURA_STUDIO_ARCHIVE" "$CAESURA_STUDIO_BASELINE_SOURCE" > "$result/inputs.txt"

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
    "-DCMAKE_C_FLAGS=-ffile-prefix-map=$work=SDL3" "-DCMAKE_OBJC_FLAGS=-ffile-prefix-map=$work=SDL3" \
    -DSDL_TESTS=OFF -DSDL_EXAMPLES=OFF -DCMAKE_INSTALL_PREFIX="$work/sdl"
cmake --build "$work/sdl-build" --parallel "$(sysctl -n hw.logicalcpu)"
cmake --install "$work/sdl-build"
build_engine() {
    local checkout="$1" engine="$2"
    local build="$checkout/build/macos-studio"
    cmake -S "$checkout" -B "$build" -DCMAKE_BUILD_TYPE=Release -DCAESURA_ENABLE_FFMPEG=OFF \
        -DSDL3_DIR="$work/sdl/lib/cmake/SDL3" -DCMAKE_PREFIX_PATH="$(brew --prefix openssl@3)" \
        -DPython3_EXECUTABLE="$python"
    cmake --build "$build" --target CaesuraAmeKAG lua_cli --parallel "$(sysctl -n hw.logicalcpu)"
    cmake --install "$build" --prefix "$engine"
}
build_engine "$source" "$work/engine"
otool -L "$work/engine/CaesuraAmeKAG" > "$result/native-loader.txt"
build_engine "$baseline_source" "$work/baseline-engine"
otool -L "$work/baseline-engine/CaesuraAmeKAG" > "$result/baseline-native-loader.txt"
echo "::endgroup::"

echo "::group::Assemble the offline DMG"
assemble_studio() (
    local checkout="$1" engine="$2" delivery="$3"
    cd "$checkout"
    npm --prefix web ci --no-audit --no-fund
    "$engine/external/lua/lua" scripts/ks_bake.lua --dir demo --web cache/story
    npm --prefix web run build
    npm --prefix editor ci --no-audit --no-fund
    "$python" scripts/package_studio.py --engine "$engine" --python "$python_root" --node "$node_root" \
        --web-dist web/dist --out "$delivery" --unsigned
)
assemble_studio "$baseline_source" "$work/baseline-engine" "$work/baseline-delivery"
baseline_images=("$work"/baseline-delivery/*.dmg)
[[ ${#baseline_images[@]} == 1 && -f "${baseline_images[0]}" ]]
baseline_dmg="${baseline_images[0]}"
hdiutil verify "$baseline_dmg" > "$result/baseline-dmg-verify.txt"
baseline_hash="$(shasum -a 256 "$baseline_dmg")"
printf 'upgrade_baseline_dmg %s\n' "${baseline_hash%% *}" >> "$result/inputs.txt"
assemble_studio "$source" "$work/engine" "$work/delivery"
cd "$source"
dmg=("$work"/delivery/*.dmg)
[[ ${#dmg[@]} == 1 && -f "${dmg[0]}" ]]
hdiutil verify "${dmg[0]}" > "$result/dmg-verify.txt"
cp "${dmg[0]}" "$result/"
(cd "$result" && shasum -a 256 ./*.dmg > SHA256SUMS.txt)
mount="$work/mount"
baseline_mount="$work/baseline"
mkdir "$mount" "$baseline_mount"
candidate_mount_state=idle
baseline_mount_state=idle
detach_studio_mount() {
    local target="$1" state="$2" source_image="$3" observed
    if [[ "$state" == idle ]]; then return 0; fi
    if [[ "$state" == attaching ]]; then
        # An attach may create its mount before returning an error. Check
        # only the unique mountpoint allocated by this job.
        observed=$(hdiutil info -plist | "$python" -I -B -X utf8 -c '
import os, plistlib, sys
target = os.path.realpath(sys.argv[1])
expected = os.path.realpath(sys.argv[2])
images = plistlib.loads(sys.stdin.buffer.read())["images"]
sources = [os.path.realpath(image["image-path"]) for image in images
           for entity in image["system-entities"] if "mount-point" in entity
           and os.path.realpath(entity["mount-point"]) == target]
if sources and sources != [expected]:
    raise ValueError("Unexpected image at the requested mountpoint")
print(bool(sources))
' "$target" "$source_image") || return 1
        if [[ "$observed" == False ]]; then return 0; fi
        [[ "$observed" == True ]] || return 1
    fi
    hdiutil detach "$target" >> "$result/dmg-detach.log" 2>&1
}
detach_studio_mounts() {
    local status=$?
    detach_studio_mount "$baseline_mount" "$baseline_mount_state" "$baseline_dmg" || status=1
    detach_studio_mount "$mount" "$candidate_mount_state" "${dmg[0]}" || status=1
    exit "$status"
}
trap detach_studio_mounts EXIT
candidate_mount_state=attaching
hdiutil attach "${dmg[0]}" -readonly -nobrowse -mountpoint "$mount"
candidate_mount_state=mounted
baseline_mount_state=attaching
hdiutil attach "$baseline_dmg" -readonly -nobrowse -mountpoint "$baseline_mount"
baseline_mount_state=mounted
exe="$mount/Caesura Studio.app/Contents/MacOS/Caesura Studio"
baseline_exe="$baseline_mount/Caesura Studio.app/Contents/MacOS/Caesura Studio"
file "$exe" > "$result/studio-binary.txt"
file "$baseline_exe" > "$result/studio-baseline-binary.txt"
desktop_status=0
node scripts/studio_desktop_smoke.mjs "$exe" "$result/desktop" --visual --canvas --assets --timeline --graph \
    --upgrade-from "$baseline_exe" 2>&1 | tee "$result/desktop-smoke.log" || desktop_status=$?
baseline_detach_status=0
if hdiutil detach "$baseline_mount" >> "$result/dmg-detach.log" 2>&1; then
    baseline_mount_state=idle
else
    baseline_detach_status=$?
fi
printf 'desktop_exit=%s\nbaseline_detach_exit=%s\n' "$desktop_status" "$baseline_detach_status" >> "$result/inputs.txt"
resources="$mount/Caesura Studio.app/Contents/Resources"
packaged_python="$resources/toolchain/python/bin/python3"
packaged_node="$resources/toolchain/node/bin/node"
run_native_checks() {
    node scripts/studio_game_tasks_smoke.mjs "$resources/engine" \
        "$packaged_python" "$work/native-smoke" --frame || return
    mkdir -p "$result/native" || return
    "$packaged_node" scripts/studio_debug_smoke.mjs "$resources/engine" \
        "$packaged_python" "$packaged_node" "$work/integrated-smoke" "$resources/professional" || return
    cp "$work/integrated-smoke/result.json" "$result/native/integrated-debug.json" || return
    "$packaged_node" scripts/studio_terminal_smoke.mjs "$resources" "$work/terminal-smoke" || return
    cp "$work/terminal-smoke/result.json" "$result/native/terminal.json" || return
    "$packaged_node" scripts/studio_desktop_smoke.mjs "$exe" "$work/desktop-tools" \
        --tasks --split --authoring --inline --language --integrated || return
    cp "$work/desktop-tools/"*.png "$work/desktop-tools/"*.log "$result/native/" || return
    cp "$work/native-smoke/native-preview.png" "$work/native-smoke/forest.png" "$work/native-smoke/city.png" "$result/native/" || return
    "$packaged_python" -I -B -X utf8 "$resources/engine/scripts/caesura.py" duplicate \
        "$work/native-smoke/短篇工程" --out "$work/交接副本" || return
    cmp "$work/native-smoke/短篇工程/story.Ksn" "$work/交接副本/story.Ksn"
}
native_status=0
run_native_checks 2>&1 | tee "$result/native-smoke.log" || native_status=$?
printf 'native_exit=%s\n' "$native_status" >> "$result/inputs.txt"
if [[ "$desktop_status:$baseline_detach_status:$native_status" == 0:0:0 ]]; then
    printf 'desktop_and_native=PASS\n' >> "$result/inputs.txt"
fi

translation="$work/translation-smoke"
translation_status=0
"$packaged_node" scripts/studio_translation_smoke.mjs "$resources/engine" "$packaged_python" "$packaged_node" \
    "$translation" | tee "$result/web-translation-export.txt" || translation_status=$?
printf 'translation_export_exit=%s\n' "$translation_status" >> "$result/inputs.txt"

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
status="$translation_status"
mkdir -p "$result/web-translation"
if [[ "$translation_status" -eq 0 ]]; then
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
fi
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
printf 'web_export_exit=%s\n' "$status" >> "$result/inputs.txt"
if [[ "$status" -eq 0 ]]; then
    printf 'web_export_from_readonly_install=PASS\n' >> "$result/inputs.txt"
fi
echo "::endgroup::"

echo "::group::Full Web verification on the Apple Silicon worker"
mkdir "$result/web-story"
web_tests_status=0
CI=1 PYTHON="$packaged_python" CAESURA_LUA_BIN="$resources/engine/external/lua/lua" \
    CAESURA_STORY_BENCHMARK_EVIDENCE="$result/web-story" \
    CAESURA_STORY_BROWSER_MODE=headed CAESURA_TEST_BROWSER="$chrome" \
    npm --prefix web test 2>&1 | tee "$result/web-tests.log" || web_tests_status=$?
printf 'web_tests_exit=%s\n' "$web_tests_status" >> "$result/inputs.txt"
echo "::endgroup::"
test "$desktop_status:$baseline_detach_status:$native_status:$status:$web_tests_status" = 0:0:0:0:0
