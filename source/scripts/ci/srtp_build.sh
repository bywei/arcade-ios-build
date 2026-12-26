#!/usr/bin/env bash
# 编译 libsrtp 为 iOS arm64 静态库。
# 安卓端串流用 libSRTP 的 AES_CM_128_HMAC_SHA1_80 保护媒体包，
# iOS 必须用同一实现才能与电视端互通，因此不能用 Swift 手写替代。
set -euo pipefail

ROOT="${GITHUB_WORKSPACE:-$(cd "$(dirname "$0")/../../.." && pwd)}"
OUT="$ROOT/artifacts/srtp"
WORK="${RUNNER_TEMP:-/tmp}/libsrtp"
LOG="$OUT/build.log"

rm -rf "$WORK"
mkdir -p "$OUT"
: >"$LOG"

echo "== clone libsrtp ==" | tee -a "$LOG"
git clone --depth 1 --branch v2.5.0 https://github.com/cisco/libsrtp.git "$WORK" >>"$LOG" 2>&1 \
  || git clone --depth 1 https://github.com/cisco/libsrtp.git "$WORK" >>"$LOG" 2>&1

cd "$WORK"

echo "== cmake configure (iOS arm64) ==" | tee -a "$LOG"
cmake -S . -B build -G "Unix Makefiles" \
  -DCMAKE_SYSTEM_NAME=iOS \
  -DCMAKE_OSX_ARCHITECTURES=arm64 \
  -DCMAKE_OSX_SYSROOT=iphoneos \
  -DCMAKE_OSX_DEPLOYMENT_TARGET=17.0 \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_POLICY_VERSION_MINIMUM=3.5 \
  -DENABLE_OPENSSL=OFF \
  -DBUILD_SHARED_LIBS=OFF \
  -DENABLE_MESON_TESTS=OFF \
  -DBUILD_TESTING=OFF >>"$LOG" 2>&1

echo "== build ==" | tee -a "$LOG"
cmake --build build --config Release -j 4 >>"$LOG" 2>&1

LIB=$(find build -name 'libsrtp2.a' | head -1)
if [ -z "$LIB" ]; then
  echo "error: 未产出 libsrtp2.a" | tee -a "$LOG"
  tail -60 "$LOG"
  exit 1
fi

mkdir -p "$OUT/include"
cp "$LIB" "$OUT/libsrtp2.a"
cp -R include/srtp2 "$OUT/include/"
ls -lh "$OUT/libsrtp2.a" | tee -a "$LOG"
ls "$OUT/include/srtp2" | tee -a "$LOG"
