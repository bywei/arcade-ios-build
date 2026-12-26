#!/usr/bin/env bash
# iOS 未签名构建：准备资源 → 生成工程 → 编译 → 打包 IPA。
# 所有输出同时写入 $LOG_FILE，供 ci_report.sh 回传。
set -euo pipefail

ROOT="${GITHUB_WORKSPACE:-$(cd "$(dirname "$0")/../../.." && pwd)}"
ART="$ROOT/artifacts/ci"
LOG="${LOG_FILE:-$ART/xcodebuild.log}"
mkdir -p "$ART"
: >"$LOG"

log() { echo "$*" | tee -a "$LOG"; }

log "=== 环境 ==="
log "workspace=$ROOT"
XCODE=$(ls -d /Applications/Xcode*.app 2>/dev/null | sort -V | tail -1)
log "xcode=$XCODE"
sudo xcode-select -s "$XCODE"
{ xcodebuild -version; sw_vers; uname -m; } 2>&1 | tee -a "$LOG"

log "=== 依赖 ==="
if ! command -v xcodegen >/dev/null 2>&1; then
  HOMEBREW_NO_AUTO_UPDATE=1 brew install xcodegen 2>&1 | tee -a "$LOG"
fi
xcodegen --version 2>&1 | tee -a "$LOG"

log "=== 准备共享资源 ==="
python3 "$ROOT/source/scripts/build-ios.py" --prepare-only 2>&1 | tee -a "$LOG"

log "=== 生成 Xcode 工程 ==="
cd "$ROOT/source/ios"
xcodegen generate 2>&1 | tee -a "$LOG"

log "=== 编译 ==="
set +e
xcodebuild \
  -project Arcade.xcodeproj \
  -scheme Arcade \
  -configuration Release \
  -sdk iphoneos \
  -destination 'generic/platform=iOS' \
  -derivedDataPath "$ART/dd" \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY="" \
  build 2>&1 | tee -a "$LOG" | tail -80
STATUS=${PIPESTATUS[0]}
set -e
log "xcodebuild exit=$STATUS"

APP="$ART/dd/Build/Products/Release-iphoneos/Arcade.app"
if [ "$STATUS" -ne 0 ] || [ ! -d "$APP" ]; then
  log "=== 编译失败 ==="
  grep -n "error:" "$LOG" | head -100 | tee -a "$LOG" || true
  echo failure >"$ART/status.txt"
  exit "$STATUS"
fi

log "=== 打包核心动态库 ==="
# 16 个核心内部有大量同名全局符号，静态强链会 duplicate symbols；
# 这里把每个核心的静态库各自链接成一个独立 dylib，放进 App 的 Frameworks/。
SDK_DIR=$(xcrun --sdk iphoneos --show-sdk-path)
mkdir -p "$APP/Frameworks"
if [ -f Cores/dylib-map.tsv ]; then
  while IFS=$'\t' read -r lib prefix; do
    [ -n "$lib" ] || continue
    [ -f "Cores/$lib" ] || continue
    name="${prefix%_}"
    set +e
    xcrun clang -arch arm64 -isysroot "$SDK_DIR" -miphoneos-version-min=17.0 \
      -dynamiclib -all_load "Cores/$lib" \
      -o "$APP/Frameworks/$name.dylib" \
      -install_name "@rpath/$name.dylib" \
      -Wl,-undefined,dynamic_lookup -Wl,-dead_strip -Os 2>&1 | tee -a "$LOG" | tail -3
    DL_STATUS=${PIPESTATUS[0]}
    set -e
    if [ "$DL_STATUS" = "0" ] && [ -f "$APP/Frameworks/$name.dylib" ]; then
      log "OK dylib $name.dylib $(du -h "$APP/Frameworks/$name.dylib" | cut -f1)"
    else
      log "FAIL dylib $name (exit=$DL_STATUS)"
    fi
  done < Cores/dylib-map.tsv
else
  log "没有 Cores/dylib-map.tsv，跳过核心动态库打包"
fi
ls -lh "$APP/Frameworks" 2>/dev/null | tee -a "$LOG" || true
if [ -z "$(ls -A "$APP/Frameworks" 2>/dev/null)" ]; then
  log "=== 没有任何核心动态库，构建失败 ==="
  echo failure >"$ART/status.txt"
  exit 7
fi

log "=== 打包 IPA ==="
rm -rf "$ART/pkg"
mkdir -p "$ART/pkg/Payload"
cp -R "$APP" "$ART/pkg/Payload/"
cd "$ART/pkg"
zip -qry Arcade-unsigned.ipa Payload
ls -lh Arcade-unsigned.ipa | tee -a "$LOG"
shasum -a 256 Arcade-unsigned.ipa | tee -a "$LOG"
echo success >"$ART/status.txt"
log "=== 完成 ==="
