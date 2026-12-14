#!/bin/bash
# Builds the ScummVM WebAssembly bundle. Runs inside the emscripten/emsdk image (see Dockerfile).
#   SRC = ScummVM source tree, OUT = output folder, ENGINES = comma-separated engine list
set -euo pipefail
SRC="${SRC:-/build/scummvm}"
OUT="${OUT:-/out}"
ENGINES="${ENGINES:?}"
HERE="$(cd "$(dirname "$0")" && pwd)"
# The emsdk image sets EMSDK_NODE etc. only in its entrypoint, which docker build does not run.
if [ -z "${EMSDK_NODE:-}" ]; then set +u; source "${EMSDK:-/emsdk}/emsdk_env.sh" >/dev/null 2>&1; set -u; fi

cd "$SRC"
cp "$HERE/http-fs.cpp" backends/fs/emscripten/http-fs.cpp
cp "$HERE/custom_shell-pre.js" dists/emscripten/custom_shell-pre.js
cat "$HERE/post-hook.js" >> dists/emscripten/custom_shell-post.js
# Use the emsdk already installed in the image instead of downloading another one.
sed -i '/^# Download Emscripten/,/^source "\$DIST_FOLDER\/emsdk-\$EMSDK_VERSION\/emsdk_env.sh"/c\true' dists/emscripten/build.sh
grep -q '^true$' dists/emscripten/build.sh

# Low CPU priority: the build host may be running other services.
nice -n 15 ./dists/emscripten/build.sh configure make dist \
  --enable-release --disable-debug \
  --disable-all-engines --enable-engine="${ENGINES}" --disable-engine=he \
  --disable-detection-full \
  --enable-vorbis --enable-ogg --enable-zlib --enable-png --enable-jpeg --enable-gif \
  --enable-freetype2 --enable-mad --enable-theoradec --disable-flac \
  --disable-cloud --disable-libcurl --disable-sdlnet --disable-enet --disable-discord \
  --disable-tts --disable-eventrecorder --disable-taskbar --disable-system-dialogs \
  --enable-lua --disable-tinygl --disable-opengl-game \
  --disable-hq-scalers --disable-edge-scalers

echo ">> collecting bundle"
rm -rf "$OUT"
mkdir -p "$OUT"
cp build-emscripten/scummvm.js build-emscripten/scummvm.wasm "$OUT/"
cp -r build-emscripten/data "$OUT/data"
rm -rf "$OUT/data/games"
find "$OUT" -name index.json -delete
# Precompress: brotli for HTTPS clients, gzip for plain HTTP.
find "$OUT" -type f \( -name '*.js' -o -name '*.wasm' -o -name '*.dat' -o -name '*.ttf' -o -name '*.ttc' -o -name '*.zip' \) -size +1k \
  -exec sh -c 'brotli -q 11 -k -f "$1" && gzip -9 -k -f "$1"' _ {} \;
echo "$(git -C "$SRC" describe --tags 2>/dev/null || echo unknown) ${ENGINES}" > "$OUT/BUILD_INFO"
ls -la "$OUT" "$OUT/data"
echo ">> done"
